// @ts-check
import { at, checkConfig, fill, STRIPE_EVENTS } from './config.js'
import { CHECKS } from './checks.js'
import { sign } from './sign.js'
import { unique } from './provider.js'

/**
 * @typedef {import('./config.js').Config} Config
 * @typedef {import('./config.js').Order} Order
 * @typedef {'loses' | 'risk' | 'hygiene'} Severity
 * @typedef {{ id: string, area: string, title: string, severity: Severity, status: 'pass' | 'fail' | 'skip', evidence: string[], why: string, fix: string, ms: number }} Finding
 * @typedef {{ tool: string, target: string, at: string, findings: Finding[], count: Record<Severity | 'pass' | 'skip', number> }} Report
 * @typedef {{ status: number, ms: number, error: string, text: string }} Reply status 0 means no answer
 * @typedef {{ kind?: string, order?: Order | null, payment?: string, event?: string, amount?: number, currency?: string, refund?: number, raw?: string, at?: number,
 *   secrets?: string[], unsigned?: boolean, tamper?: (body: string) => string }} Send
 */

/** Stops a check that cannot give an honest answer. */
export class Skip extends Error {}

export class Context {
  /** @param {Config} config @param {{ fetch: (req: Request) => Promise<Response>, provider?: import('./provider.js').Provider }} o */
  constructor(config, o) {
    this.config = config
    this.fetch = o.fetch
    this.provider = o.provider
    this.scheme = typeof config.webhook.scheme === 'object' ? config.webhook.scheme : { name: config.webhook.scheme ?? /** @type {const} */ ('stripe') }
    this.events = /** @type {Record<string, unknown>} */ (config.webhook.events ?? STRIPE_EVENTS)
    this.limits = { webhook: 3000, checkout: 15_000, settle: 300, wait: 5000, ...config.limits }
    /** Results that later checks depend on. @type {Set<string>} */
    this.passed = new Set()
  }

  /** @param {import('./config.js').Call} call @param {number} timeout @returns {Promise<Reply>} */
  async call(call, timeout = 30_000) {
    const started = performance.now(), body = call.body === undefined ? undefined : typeof call.body === 'string' ? call.body : JSON.stringify(call.body)
    const req = new Request(call.url, {
      method: call.method ?? (body === undefined ? 'GET' : 'POST'), headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...call.headers }, body, redirect: 'manual', signal: AbortSignal.timeout(timeout),
    })
    try {
      const res = await this.fetch(req)
      return { status: res.status, text: await res.text(), ms: Math.round(performance.now() - started), error: '' }
    } catch (e) {
      const x = /** @type {any} */ (e)
      return { status: 0, text: '', ms: Math.round(performance.now() - started), error: x?.name === 'TimeoutError' ? `no answer in ${timeout / 1000} s` : x?.cause?.code ?? x?.message ?? String(e) }
    }
  }

  /** Builds, signs and sends one message of the provider. @param {Send} [m] */
  async send(m = {}) {
    const w = this.config.webhook, time = m.at ?? Math.floor(Date.now() / 1000), event = m.event ?? `evt_${unique()}`
    const order = m.order ?? { id: `payaudit-${unique()}`, amount: 4200, currency: 'eur' }
    const kind = m.kind ?? 'paid'
    const body = m.raw ?? JSON.stringify(fill(this.events[kind], {
      event, time, order: order.id, payment: m.payment ?? `pi_${unique()}`, amount: m.amount ?? order.amount, currency: m.currency ?? order.currency, refund: m.refund ?? 0,
    }))
    const headers = m.unsigned ? {} : await sign(this.scheme, { id: event, body, secrets: m.secrets ?? [w.secret], at: time })
    return this.call({ url: w.url, method: 'POST', headers: { ...w.headers, ...headers }, body: m.tamper ? m.tamper(body) : body })
  }

  /** @returns {Promise<Order>} */
  async newOrder() {
    const o = this.config.order
    if (!o) throw new Skip('Needs "order" in the settings, to see what really happened to an order')
    const usual = { amount: o.amount ?? 4200, currency: o.currency ?? 'eur' }
    if (typeof o.create === 'function') { const x = await o.create(); return typeof x === 'string' ? { id: x, ...usual } : x }
    const r = await this.call({ method: 'POST', ...o.create }), id = r.status >= 200 && r.status < 300 ? at(parse(r.text), o.create.id) : undefined
    if (id === undefined || id === null) throw new Skip(`Could not create an order: ${say(r)}`)
    return { id: String(id), ...usual }
  }
  /** @param {string} id @returns {Promise<import('./config.js').State>} */
  async state(id) {
    const o = /** @type {NonNullable<Config['order']>} */ (this.config.order)
    if (typeof o.read === 'function') return o.read(id)
    const r = await this.call({ ...o.read, url: o.read.url.replaceAll('{order}', encodeURIComponent(id)) }), v = parse(r.text), { scale = 1, credited, refunded, paid } = o.read
    if (r.status < 200 || r.status > 299) throw new Skip(`Could not read the order: ${say(r)}`)
    /** @param {string | undefined} path */
    const number = path => { const n = path ? Number(at(v, path) ?? 0) : NaN; return Number.isFinite(n) ? Math.round(n * scale) : null }
    return { paid: at(v, paid.path) === paid.equals, credited: number(credited), refunded: number(refunded) }
  }
  /** Reads the order after giving a background job time to finish. @param {string} id */
  async after(id) {
    await sleep(this.limits.settle)
    return this.state(id)
  }
  /** Waits until the order is paid, because many systems do the work after they answer. @param {string} id */
  async untilPaid(id) {
    const end = Date.now() + this.limits.wait
    for (;;) {
      const s = await this.state(id)
      if (s.paid || Date.now() > end) return s
      await sleep(Math.min(200, this.limits.wait / 5))
    }
  }
  /** An order that is paid in the ordinary way. */
  async paidOrder() {
    const order = await this.newOrder(), payment = `pi_${unique()}`, event = `evt_${unique()}`
    await this.send({ order, payment, event })
    if (!(await this.untilPaid(order.id)).paid) throw new Skip('An ordinary payment did not mark the order as paid, so this proves nothing')
    return { order, payment, event }
  }
  /** Presses "pay" in the application under test. @param {string} id */
  async checkout(id) {
    const c = this.config.checkout, limit = this.limits.checkout * 2
    if (typeof c === 'function') {
      const started = performance.now()
      try { await c(id); return { status: 200, ms: Math.round(performance.now() - started), error: '', text: '' } } catch (e) { return { status: 500, ms: Math.round(performance.now() - started), error: String(e), text: '' } }
    }
    const x = /** @type {import('./config.js').Call} */ (c)
    return this.call({ method: 'POST', ...x, url: x.url.replaceAll('{order}', encodeURIComponent(id)), body: fill(x.body, { order: id }) }, limit)
  }
  /** Payments that took money for this order. The provider may be shared by several checks, so it is cleaned before each. */
  charges() { return this.need().charged() }
  need() {
    if (!this.provider || !this.config.checkout) throw new Skip('Needs "checkout" in the settings, and your application pointed at the imitation of the provider')
    return this.provider
  }
}

/** @param {string} text */
const parse = text => { try { return JSON.parse(text) } catch { return undefined } }
/** @param {number} ms */
export const sleep = ms => new Promise(r => setTimeout(r, ms))
/** @param {Reply} r */
export const say = r => (r.status ? `answer ${r.status} in ${r.ms} ms` : `no answer (${r.error})`)
/** @param {Reply} r */
export const accepted = r => r.status >= 200 && r.status < 300

/**
 * Runs every check, one after another, and returns the report.
 * @param {Config} config
 * @param {{ fetch?: (req: Request) => Promise<Response>, provider?: import('./provider.js').Provider, onFinding?: (f: Finding) => void }} [o]
 * @returns {Promise<Report>}
 */
export async function audit(config, o = {}) {
  const ctx = new Context(checkConfig(config), { fetch: o.fetch ?? (req => fetch(req)), provider: o.provider })
  /** @type {Finding[]} */
  const findings = []
  for (const c of CHECKS) {
    const started = performance.now()
    /** @type {{ ok: boolean, evidence: string[], severity?: Severity } | { skip: string }} */
    let result
    try {
      const missing = c.after?.find(id => !ctx.passed.has(id))
      if (missing) throw new Skip(`Not checked, because "${CHECKS.find(x => x.id === missing)?.title}" did not pass`)
      o.provider?.reset()
      result = await c.run(ctx)
    } catch (e) {
      result = { skip: e instanceof Skip ? e.message : `The check could not finish: ${e instanceof Error ? e.message : e}` }
    }
    const base = { id: c.id, area: c.area, title: c.title, why: c.why, fix: c.fix, ms: Math.round(performance.now() - started) }
    /** @type {Finding} */
    const f = 'skip' in result ? { ...base, severity: c.severity, status: 'skip', evidence: [result.skip] } : { ...base, severity: result.severity ?? c.severity, status: result.ok ? 'pass' : 'fail', evidence: result.evidence }
    if (f.status === 'pass') ctx.passed.add(c.id)
    findings.push(f)
    o.onFinding?.(f)
  }
  /** @param {(f: Finding) => boolean} test */
  const n = test => findings.filter(test).length
  /** @param {Severity} s */
  const failed = s => n(f => f.status === 'fail' && f.severity === s)
  return {
    tool: 'payment-integration-audit', target: new URL(config.webhook.url).host, at: new Date().toISOString(), findings,
    count: { loses: failed('loses'), risk: failed('risk'), hygiene: failed('hygiene'), pass: n(f => f.status === 'pass'), skip: n(f => f.status === 'skip') },
  }
}
