#!/usr/bin/env node
// @ts-check
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { createShop, FIXES, shopConfig } from '../examples/shop.js'
import { ConfigError } from '../src/config.js'
import { audit } from '../src/engine.js'
import { createProvider } from '../src/provider.js'
import { html, junit, line, painter, text } from '../src/report.js'
import { serve } from '../src/serve.js'

const HELP = `Checks a payment integration on a test system.

  payaudit                    run with the settings from payaudit.config.js
  payaudit --url <address>    check a webhook only; the secret comes from PAYAUDIT_SECRET
  payaudit init               create payaudit.config.js
  payaudit demo [--fixed]     check the example shop, with its mistakes or without

  --config <file>       another file with settings
  --scheme <name>       stripe (default), standard or hmac; with --url
  --allow-host <name>   allow a test system that is not on this machine
  --html <file>         save the report as a page
  --json <file>         save the report as JSON
  --junit <file>        save the report for a CI system
  --fail-on <level>     loses, risk (default), hygiene or never: when to exit with code 1

Exit codes: 0 fine, 1 problems found, 2 the audit could not run.`

const STARTER = `// Settings of payment-integration-audit. Only for a test system: the audit creates orders and sends false messages.
export default {
  webhook: {
    url: 'http://localhost:3000/webhooks/stripe',
    secret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
    scheme: 'stripe', // or 'standard' (Standard Webhooks), or { name: 'hmac', header: 'X-Signature' }
  },

  // How to create an order and to see what happened to it. Without this only the webhook itself is checked.
  // Both can also be functions: create: async () => 'order id', read: async id => ({ paid, credited, refunded })
  // order: {
  //   create: { url: 'http://localhost:3000/test/orders', body: { amount: 4200 }, id: 'id' },
  //   amount: 4200, currency: 'eur', // whole numbers: 4200 is 42.00
  //   read: { url: 'http://localhost:3000/test/orders/{order}', paid: { path: 'status', equals: 'paid' }, credited: 'amount_paid', refunded: 'amount_refunded' },
  // },

  // How to press "pay". Your application must call http://127.0.0.1:4300 instead of the provider while the audit runs.
  // checkout: { url: 'http://localhost:3000/checkout', body: { order: '{{order}}' } },
}
`

/** @returns {Promise<number>} */
async function main() {
  const { values: o, positionals: [command = 'run'] } = parseArgs({
    allowPositionals: true,
    options: {
      config: { type: 'string', default: 'payaudit.config.js' }, url: { type: 'string' }, scheme: { type: 'string', default: 'stripe' }, 'allow-host': { type: 'string', multiple: true, default: [] },
      html: { type: 'string' }, json: { type: 'string' }, junit: { type: 'string' }, 'fail-on': { type: 'string', default: 'risk' }, fixed: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' },
    },
  })
  if (o.help) return say(HELP)
  if (o.version) return say(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version)
  if (!['loses', 'risk', 'hygiene', 'never'].includes(o['fail-on'])) throw new ConfigError('--fail-on is loses, risk, hygiene or never')
  if (command === 'init') {
    if (existsSync(o.config)) throw new ConfigError(`${o.config} already exists`)
    writeFileSync(o.config, STARTER)
    return say(`Created ${o.config}. Fill it in and run payaudit again.`)
  }
  const demo = command === 'demo'
  if (!demo && command !== 'run') throw new ConfigError(`Unknown command "${command}". See payaudit --help`)

  const provider = createProvider(demo ? { slow: 1200 } : {})
  /** @type {import('../src/config.js').Config} */
  let config
  /** @type {{ close(): void }[]} */
  const open = []
  if (demo) {
    const fake = await serve(provider.handle), secret = 'whsec_demo'
    const shop = await serve(createShop({ secret, provider: fake.url, patience: 400, fixes: /** @type {(keyof typeof FIXES)[]} */ (o.fixed ? Object.keys(FIXES) : []) }))
    open.push(fake, shop)
    config = { ...shopConfig(shop.url, secret), limits: { checkout: 800, settle: 30, wait: 500 } }
  } else {
    if (o.url) config = { webhook: { url: o.url, secret: process.env.PAYAUDIT_SECRET ?? '', scheme: /** @type {any} */ (o.scheme) } }
    else {
      if (!existsSync(o.config)) throw new ConfigError(`There is no ${o.config}. Create it with "payaudit init", or try "payaudit demo".`)
      const loaded = await import(pathToFileURL(resolve(o.config)).href)
      config = loaded.default
    }
    if (config) config.allowHosts = [...config.allowHosts ?? [], ...o['allow-host']]
    if (config?.checkout) {
      const fake = await serve(provider.handle, config.provider?.port ?? 4300)
      open.push(fake)
      console.error(`The imitation of the provider listens on ${fake.url}`)
    }
  }

  try {
    const p = painter(!!process.stdout.isTTY && !process.env.NO_COLOR)
    let area = ''
    const report = await audit(config, { provider, onFinding(f) {
      if (f.area !== area) console.log(`\n${p.bold(area = f.area)}`)
      console.log(line(f, p))
    } })
    console.log(text(report, p))
    if (o.html) writeFileSync(o.html, html(report))
    if (o.json) writeFileSync(o.json, JSON.stringify(report, null, 2))
    if (o.junit) writeFileSync(o.junit, junit(report))
    // Without one correct message nothing was really checked, and that must not look like success.
    if (report.findings[0].status !== 'pass') return 2
    const levels = /** @type {const} */ (['loses', 'risk', 'hygiene']), bad = levels.slice(0, levels.indexOf(/** @type {any} */ (o['fail-on'])) + 1)
    return bad.some(l => report.count[l]) ? 1 : 0
  } finally { open.forEach(s => s.close()) }
}
/** @param {string} message */
const say = message => { console.log(message); return 0 }

main().then(code => { process.exitCode = code }, e => {
  console.error(e instanceof ConfigError || e?.code?.startsWith?.('ERR_PARSE_ARGS') ? e.message : e)
  process.exitCode = 2
})
