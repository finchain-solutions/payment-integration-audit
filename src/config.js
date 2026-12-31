// @ts-check
/**
 * @typedef {{ url: string, method?: string, headers?: Record<string, string>, body?: unknown }} Call
 * @typedef {{ id: string, amount: number, currency: string }} Order Amounts are whole numbers in the smallest unit: 4200 is 42.00
 * @typedef {{ paid: boolean, credited: number | null, refunded: number | null }} State
 *
 * @typedef {object} Config
 * @property {{ url: string, secret: string, scheme?: import('./sign.js').Scheme['name'] | import('./sign.js').Scheme, headers?: Record<string, string>, events?: Record<string, unknown>, tolerance?: number }} webhook
 * @property {{ create: (Call & { id: string }) | (() => Promise<string | Order>), amount?: number, currency?: string,
 *   read: (Call & { paid: { path: string, equals: unknown }, credited?: string, refunded?: string, scale?: number }) | ((id: string) => Promise<State>) }} [order]
 * @property {Call | ((id: string) => Promise<unknown>)} [checkout]
 * @property {{ port?: number }} [provider]
 * @property {{ webhook?: number, checkout?: number, settle?: number, wait?: number }} [limits] milliseconds
 * @property {string[]} [allowHosts]
 */

export class ConfigError extends Error {}

/** The messages of Stripe. For another provider, describe its messages in `webhook.events` with the same placeholders. */
export const STRIPE_EVENTS = {
  paid: event('payment_intent.succeeded', { id: '{{payment}}', object: 'payment_intent', amount: '{{amount}}', amount_received: '{{amount}}', currency: '{{currency}}', status: 'succeeded', metadata: { order_id: '{{order}}' } }),
  failed: event('payment_intent.payment_failed', { id: '{{payment}}', object: 'payment_intent', amount: '{{amount}}', amount_received: 0, currency: '{{currency}}', status: 'requires_payment_method', metadata: { order_id: '{{order}}' } }),
  refunded: event('charge.refunded', { id: 'ch_{{payment}}', object: 'charge', payment_intent: '{{payment}}', amount: '{{amount}}', amount_captured: '{{amount}}', amount_refunded: '{{refund}}', refunded: false, currency: '{{currency}}', metadata: { order_id: '{{order}}' } }),
  unknown: event('payaudit.unknown_event', { id: '{{payment}}', object: 'thing' }),
}
/** @param {string} type @param {object} object */
function event(type, object) {
  return { id: '{{event}}', object: 'event', type, created: '{{time}}', livemode: false, data: { object } }
}

/** Fills placeholders. A string that is only a placeholder keeps the type of the value. @param {any} t @param {Record<string, unknown>} v @returns {any} */
export function fill(t, v) {
  if (typeof t === 'string') {
    const whole = /^\{\{(\w+)\}\}$/.exec(t)
    return whole ? v[whole[1]] : t.replace(/\{\{(\w+)\}\}/g, (_, k) => String(v[k]))
  }
  if (Array.isArray(t)) return t.map(x => fill(x, v))
  return t && typeof t === 'object' ? Object.fromEntries(Object.entries(t).map(([k, x]) => [k, fill(x, v)])) : t
}
/** `a.b.0.c` @param {any} value @param {string} path */
export const at = (value, path) => path.split('.').reduce((v, k) => v?.[k], value)

/** Local machines, private networks and reserved names. Everything else needs a clear yes. @param {string} host */
export function isLocal(host) {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (/^(localhost|::1|host\.docker\.internal)$/.test(h) || /\.(localhost|test|local|internal)$/.test(h)) return true
  const ip = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(h)
  return !!ip && (ip[1] === '127' || ip[1] === '10' || (ip[1] === '192' && ip[2] === '168') || (ip[1] === '172' && +ip[2] >= 16 && +ip[2] <= 31))
}

/** @param {any} c @returns {Config} */
export function checkConfig(c) {
  /** @param {boolean} ok @param {string} message */
  const must = (ok, message) => { if (!ok) throw new ConfigError(message) }
  must(c?.webhook && typeof c.webhook === 'object', 'The settings need "webhook" with "url" and "secret"')
  must(typeof c.webhook.secret === 'string' && c.webhook.secret.length > 0, 'webhook.secret is empty. Is the environment variable set?')
  must(!/\b[sr]k_live_/.test(JSON.stringify(c)), 'There is a live key in the settings. This tool is only for test systems.')
  const scheme = typeof c.webhook.scheme === 'object' ? c.webhook.scheme.name : c.webhook.scheme ?? 'stripe'
  must(['stripe', 'standard', 'hmac'].includes(scheme), 'webhook.scheme is "stripe", "standard" or "hmac"')
  if (c.webhook.events) must(!!c.webhook.events.paid, 'webhook.events needs at least "paid": the message about a successful payment')
  else must(scheme === 'stripe', `Describe the messages of your provider in "webhook.events" when the scheme is "${scheme}"`)
  if (c.order) {
    must(!!c.order.create && !!c.order.read, '"order" needs "create" and "read"')
    must(typeof c.order.create === 'function' || typeof c.order.create.id === 'string', 'order.create.id is the path to the id in the answer, for example "id" or "data.order_id"')
    must(typeof c.order.read === 'function' || !!c.order.read.paid?.path, 'order.read.paid needs "path" and "equals"')
    must(c.order.amount === undefined || (Number.isInteger(c.order.amount) && c.order.amount >= 200), 'order.amount is a whole number in cents, 200 or more')
  }
  must(!c.checkout || !!c.order, '"checkout" works only together with "order"')
  for (const [name, call] of [['webhook', c.webhook], ['order.create', c.order?.create], ['order.read', c.order?.read], ['checkout', c.checkout]]) {
    if (!call || typeof call === 'function') continue
    let url
    try { url = new URL(call.url) } catch { throw new ConfigError(`${name}.url is not a full address: ${call.url}`) }
    must(isLocal(url.hostname) || !!c.allowHosts?.includes(url.hostname),
      `${url.hostname} does not look like a local machine. The audit creates orders and sends false payment messages.\nIf this is your test system, repeat with --allow-host ${url.hostname}`)
  }
  return c
}
