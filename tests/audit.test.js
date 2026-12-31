// @ts-check
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createShop, FIXES, shopConfig } from '../examples/shop.js'
import { CHECKS } from '../src/checks.js'
import { audit } from '../src/engine.js'
import { createProvider, direct } from '../src/provider.js'
import { serve } from '../src/serve.js'

/** @typedef {import('../examples/shop.js').Fix} Fix */
const ALL = /** @type {Fix[]} */ (Object.keys(FIXES)), secret = 'whsec_test'

/** @param {Fix[]} fixes */
async function run(fixes) {
  const provider = createProvider({ slow: 250 })
  const shop = createShop({ secret, provider: 'http://provider.test', fixes, patience: 60, fetch: direct(provider.handle) })
  const report = await audit({ ...shopConfig('http://shop.test', secret), limits: { settle: 15, wait: 100, checkout: 150 } }, { fetch: direct(shop), provider })
  return { report, failed: report.findings.filter(f => f.status === 'fail').map(f => f.id), skipped: report.findings.filter(f => f.status === 'skip') }
}

/** Which checks must fail when exactly this protection is missing, and no others. @type {Record<Fix, string[]>} */
const MISSING = {
  signature: ['unsigned', 'wrong-secret', 'changed-body', 'old-message'],
  timestamp: ['old-message'],
  payments: ['repeat', 'repeat-parallel', 'two-events'],
  lock: ['repeat-parallel'],
  amount: ['less-money', 'other-currency'],
  statuses: ['late-failure'],
  refunds: ['part-refund'],
  crashes: ['unknown-event', 'broken-body', 'unknown-order'],
  key: ['idempotency-key', 'lost-answer', 'double-click'],
  answers: ['provider-error'],
  timeout: ['slow-provider'],
}

describe('the audit of the example shop', () => {
  it('finds nothing in the repaired shop, and checks everything', async () => {
    const { failed, skipped } = await run(ALL)
    assert.deepEqual(failed, [])
    assert.deepEqual(skipped, [])
  })
  for (const fix of ALL) it(`without "${FIXES[fix]}" finds exactly the right mistakes`, async () => {
    const { failed, skipped } = await run(ALL.filter(f => f !== fix))
    assert.deepEqual(failed.sort(), [...MISSING[fix]].sort())
    assert.deepEqual(skipped, [])
  })
  it('finds all of them together in the broken shop', async () => {
    const { failed, report } = await run([])
    assert.deepEqual(failed.sort(), [...new Set(Object.values(MISSING).flat())].sort())
    assert.equal(report.findings.length, CHECKS.length)
  })
})

it('works over real connections, where the answer is lost with the connection', async () => {
  const provider = createProvider({ slow: 600 }), fake = await serve(provider.handle)
  const good = await serve(createShop({ secret, provider: fake.url, fixes: ALL, patience: 200 })), bad = await serve(createShop({ secret, provider: fake.url }))
  try {
    const limits = { settle: 20, wait: 300, checkout: 400 }
    assert.deepEqual((await audit({ ...shopConfig(good.url, secret), limits }, { provider })).findings.filter(f => f.status !== 'pass'), [])
    const ids = (await audit({ ...shopConfig(bad.url, secret), limits }, { provider })).findings.filter(f => f.status === 'fail').map(f => f.id)
    assert.ok(ids.includes('lost-answer') && ids.includes('slow-provider') && ids.includes('repeat-parallel'), ids.join())
  } finally { fake.close(); good.close(); bad.close() }
})

describe('honest answers', () => {
  it('proves nothing when even a correct message is refused', async () => {
    const r = await audit({ webhook: { url: 'http://shop.test/webhook', secret } }, { fetch: async () => new Response('', { status: 401 }) })
    assert.equal(r.findings[0].status, 'fail')
    assert.equal(r.count.pass, 0)
    assert.ok(r.findings.slice(1).every(f => f.status === 'skip'))
  })
  it('does not call it a loss when a false message gets "OK" but the order stays unpaid', async () => {
    const shop = createShop({ secret, provider: 'http://provider.test', fixes: ALL })
    /** @param {Request} req */
    const polite = async req => { const res = await shop(req); return res.status === 400 ? new Response('{}') : res }
    const { checkout: _, ...config } = shopConfig('http://shop.test', secret)
    const r = await audit({ ...config, limits: { settle: 10, wait: 100 } }, { fetch: polite })
    const f = r.findings.find(x => x.id === 'unsigned')
    assert.deepEqual([f?.status, f?.severity], ['fail', 'hygiene'])
    assert.equal(r.count.loses, 0)
  })
  it('checks only the webhook when it knows nothing about orders', async () => {
    const shop = createShop({ secret, provider: 'http://provider.test', fixes: ALL })
    const r = await audit({ webhook: { url: 'http://shop.test/webhook', secret } }, { fetch: shop })
    assert.deepEqual(r.findings.filter(f => f.status === 'fail'), [])
    assert.equal(r.count.pass, 9)
  })
  it('says what is missing instead of guessing when the credited amount is not visible', async () => {
    const shop = createShop({ secret, provider: 'http://provider.test', fixes: [] }), config = shopConfig('http://shop.test', secret)
    const read = /** @type {any} */ ({ ...config.order?.read, credited: undefined })
    const r = await audit({ webhook: config.webhook, order: /** @type {any} */ ({ ...config.order, read }), limits: { settle: 5, wait: 50 } }, { fetch: shop })
    const f = r.findings.find(x => x.id === 'repeat')
    assert.equal(f?.status, 'skip')
    assert.match(f?.evidence[0] ?? '', /credited/)
  })
  it('waits for a shop that works in the background', async () => {
    const shop = createShop({ secret, provider: 'http://provider.test', fixes: ALL })
    /** @param {Request} req */
    const queued = async req => {
      if (!req.url.endsWith('/webhook')) return shop(req)
      const copy = req.clone(), res = await createShop({ secret, provider: '', fixes: ALL })(req)
      setTimeout(() => shop(copy), 40)
      return res
    }
    const { checkout: _, ...config } = shopConfig('http://shop.test', secret)
    const r = await audit({ ...config, limits: { settle: 80, wait: 500 } }, { fetch: queued })
    assert.deepEqual(r.findings.filter(f => f.status === 'fail'), [])
  })
})
