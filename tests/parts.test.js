// @ts-check
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checksPage } from '../docs/make-checks.js'
import { checkConfig, fill, isLocal } from '../src/config.js'
import { createProvider } from '../src/provider.js'
import { body, html, junit } from '../src/report.js'
import { sign } from '../src/sign.js'

describe('signatures', () => {
  const m = { id: 'msg_1', body: '{"a":1}', at: 1_800_000_000 }
  it('of Stripe, checked against Node.js crypto', async () => {
    const h = await sign({ name: 'stripe' }, { ...m, secrets: ['whsec_a', 'whsec_b'] })
    /** @param {string} s */
    const mac = s => createHmac('sha256', s).update(`${m.at}.${m.body}`).digest('hex')
    assert.equal(h['Stripe-Signature'], `t=${m.at},v1=${mac('whsec_a')},v1=${mac('whsec_b')}`)
  })
  it('of Standard Webhooks: the example from the specification', async () => {
    const h = await sign({ name: 'standard' }, { id: 'msg_p5jXN8AQM9LWM0D4loKWxJek', at: 1614265330, body: '{"test": 2432232314}', secrets: ['whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'] })
    assert.equal(h['webhook-signature'], 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=')
  })
  it('as a plain HMAC with a prefix', async () => {
    const h = await sign({ name: 'hmac', header: 'X-Hub', prefix: 'sha256=', encoding: 'base64' }, { ...m, secrets: ['s'] })
    assert.equal(h['X-Hub'], `sha256=${createHmac('sha256', 's').update(m.body).digest('base64')}`)
  })
})

describe('the settings', () => {
  const webhook = { url: 'http://localhost/w', secret: 's' }
  it('keep the audit away from systems that may be real', () => {
    for (const h of ['localhost', '127.0.0.1', '[::1]', '10.1.2.3', '172.20.0.5', '192.168.1.9', 'shop.test', 'app.localhost']) assert.ok(isLocal(h), h)
    for (const h of ['shop.com', '172.32.0.1', '8.8.8.8', 'localhost.evil.com', 'test', '10.evil.com', '127.0.0.1.evil.com']) assert.ok(!isLocal(h), h)
    assert.throws(() => checkConfig({ webhook: { ...webhook, url: 'https://shop.com/w' } }), /--allow-host shop.com/)
    assert.ok(checkConfig({ webhook: { ...webhook, url: 'https://staging.shop.com/w' }, allowHosts: ['staging.shop.com'] }))
    assert.throws(() => checkConfig({ webhook, checkout: { url: 'https://shop.com/pay' }, order: { create: () => {}, read: () => {} } }), /shop.com/)
  })
  it('refuse a live key and an empty secret', () => {
    assert.throws(() => checkConfig({ webhook: { ...webhook, headers: { Authorization: 'Bearer sk_live_abc' } } }), /live key/)
    assert.throws(() => checkConfig({ webhook: { ...webhook, secret: '' } }), /empty/)
  })
  it('fill a message and keep numbers as numbers', () => {
    assert.deepEqual(fill({ a: '{{amount}}', b: ['ref-{{order}}'], c: 1 }, { amount: 5, order: 'x' }), { a: 5, b: ['ref-x'], c: 1 })
  })
})

describe('the imitation of the provider', () => {
  /** @param {string} path @param {Record<string, string>} b @param {string} [key] */
  const post = (path, b, key) => new Request(`http://p.test/v1${path}`, { method: 'POST', body: new URLSearchParams(b), headers: key ? { 'Idempotency-Key': key } : {} })
  const pay = { amount: '500', currency: 'eur', confirm: 'true' }
  it('charges once for one key, and refuses the key with other parameters', async () => {
    const p = createProvider(), a = await (await p.handle(post('/payment_intents', pay, 'k'))).json(), b = await (await p.handle(post('/payment_intents', pay, 'k'))).json()
    assert.equal(a.id, b.id)
    assert.equal((await p.handle(post('/payment_intents', { ...pay, amount: '600' }, 'k'))).status, 400)
    await p.handle(post('/payment_intents', pay))
    assert.equal(p.charged().length, 2)
  })
  it('takes the money although the answer is lost', async () => {
    const p = createProvider()
    p.fault = 'lost'
    await assert.rejects(p.handle(post('/payment_intents', pay, 'k')))
    assert.equal(p.charged().length, 1)
    assert.equal((await p.handle(post('/payment_intents', pay, 'k'))).status, 200)
    assert.equal(p.charged().length, 1)
  })
  it('creates, confirms, reads and refunds', async () => {
    const p = createProvider(), { id, status } = await (await p.handle(post('/payment_intents', { amount: '500', currency: 'eur' }))).json()
    assert.equal(status, 'requires_confirmation')
    assert.equal((await (await p.handle(post(`/payment_intents/${id}/confirm`, {}))).json()).status, 'succeeded')
    assert.equal((await p.handle(post('/refunds', { payment_intent: id, amount: '600' }))).status, 400)
    assert.equal((await p.handle(post('/refunds', { payment_intent: id, amount: '200' }))).status, 200)
    assert.equal((await p.handle(new Request('http://p.test/v1/payment_intents/pi_none'))).status, 404)
  })
})

it('a report never runs what the tested system has written', () => {
  const bad = '<img src=x onerror=alert(1)>', f = /** @type {import('../src/engine.js').Finding} */ ({ id: 'x', area: 'A', title: 'T', severity: 'loses', status: 'fail', evidence: [bad], why: 'w', fix: 'f', ms: 1 })
  const r = { tool: 't', target: bad, at: '2027-01-01T00:00:00Z', findings: [f], count: { loses: 1, risk: 0, hygiene: 0, pass: 0, skip: 0 } }
  for (const out of [html(r), body(r), junit(r)]) assert.ok(!out.includes('<img'))
})

describe('the command', () => {
  const bin = fileURLToPath(new URL('../bin/payaudit.js', import.meta.url))
  /** @param {string[]} args @param {string} [cwd] @returns {Promise<{ code: number, out: string }>} */
  const run = (args, cwd) => new Promise(done => execFile(process.execPath, [bin, ...args], { cwd }, (e, out, err) => done({ code: Number(e?.code ?? 0), out: out + err })))
  it('finds the mistakes of the example, saves reports and tells CI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'payaudit-'))
    try {
      const { code, out } = await run(['demo', '--html', 'r.html', '--json', 'r.json', '--junit', 'r.xml'], dir)
      assert.equal(code, 1)
      assert.match(out, /ways to lose money/)
      assert.equal(JSON.parse(readFileSync(join(dir, 'r.json'), 'utf8')).tool, 'payment-integration-audit')
      assert.match(readFileSync(join(dir, 'r.html'), 'utf8'), /How to fix/)
      assert.match(readFileSync(join(dir, 'r.xml'), 'utf8'), /<failure type="loses"/)
      assert.equal((await run(['demo', '--fixed'], dir)).code, 0)
      assert.equal((await run(['init'], dir)).code, 0)
      assert.equal((await run(['init'], dir)).code, 2)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('explains what is wrong instead of a stack trace', async () => {
    const { code, out } = await run(['--url', 'https://example.com/webhook'])
    assert.equal(code, 2)
    assert.match(out, /secret is empty/)
    assert.ok(!out.includes('at '))
  })
})

it('the list of checks in the documentation is up to date', () => {
  assert.equal(readFileSync(new URL('../docs/CHECKS.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n'), checksPage())
})
