// @ts-check
import { hmac } from '../src/sign.js'

/**
 * A small shop with the mistakes that we meet in real payment code. Every fix can be switched on separately.
 * It is written to be broken in understandable ways. Do not copy it into a product.
 */
export const FIXES = /** @type {const} */ ({
  signature: 'Check the signature of messages',
  timestamp: 'Refuse old messages',
  payments: 'Credit each payment once',
  lock: 'Lock the order while it changes',
  amount: 'Compare amount and currency with the order',
  statuses: 'Never turn "paid" back into "failed"',
  refunds: 'Book the refunded amount, not the whole order',
  crashes: 'Answer politely to unknown and broken messages',
  key: 'Send an idempotency key made from the order',
  answers: 'Look at the status of the provider\'s answer',
  timeout: 'Stop waiting for a slow provider',
})
/** @typedef {keyof typeof FIXES} Fix */

/**
 * @param {{ secret: string, provider: string, fixes?: Iterable<Fix>, fetch?: (req: Request) => Promise<Response>, patience?: number }} o
 * @returns {(req: Request) => Promise<Response>}
 */
export function createShop({ secret, provider, fixes = [], fetch: call = r => fetch(r), patience = 5000 }) {
  const on = new Set(fixes)
  /** @type {Map<string, { id: string, amount: number, currency: string, status: string, paid: number, refunded: number, payments: string[] }>} */
  const orders = new Map()
  /** @type {Map<string, Promise<unknown>>} */
  const queue = new Map()
  let last = 0
  /** A database takes a moment. Mistakes of parallel requests live exactly here. */
  const database = () => new Promise(r => setTimeout(r, 2))
  /** @param {string} id @param {() => Promise<Response>} work @returns {Promise<Response>} */
  const locked = (id, work) => {
    if (!on.has('lock')) return work()
    const next = (queue.get(id) ?? Promise.resolve()).then(work, work)
    queue.set(id, next)
    return next
  }

  /** @param {Request} req */
  async function webhook(req) {
    const body = await req.text()
    if (on.has('signature')) {
      const parts = (req.headers.get('stripe-signature') ?? '').split(',').map(p => p.split('='))
      const t = parts.find(p => p[0] === 't')?.[1] ?? '', right = Array.from(await hmac(secret, `${t}.${body}`), x => x.toString(16).padStart(2, '0')).join('')
      if (!parts.some(p => p[0] === 'v1' && p[1] === right)) return json(400, { error: 'Wrong signature' })
      if (on.has('timestamp') && Math.abs(Date.now() / 1000 - Number(t)) > 300) return json(400, { error: 'Too old' })
    }
    let event
    try { event = JSON.parse(body) } catch (e) { if (on.has('crashes')) return json(400, { error: 'Not JSON' }); throw e }
    const object = event.data?.object, id = object?.metadata?.order_id
    if (on.has('crashes') && !orders.has(id)) return json(200, { received: true })
    return locked(id, async () => {
      const order = orders.get(id)
      if (!order) throw new TypeError("Cannot read properties of undefined (reading 'status')")
      if (event.type === 'payment_intent.succeeded') {
        if (on.has('payments') && order.payments.includes(object.id)) return json(200, { received: true })
        if (on.has('amount') && (object.amount_received !== order.amount || object.currency !== order.currency)) return json(200, { received: true, note: 'Wrong amount, a person will look at it' })
        await database()
        order.status = 'paid'
        order.paid += object.amount_received
        order.payments.push(object.id)
      }
      if (event.type === 'payment_intent.payment_failed' && !(on.has('statuses') && order.status === 'paid')) order.status = 'failed'
      if (event.type === 'charge.refunded') order.refunded = on.has('refunds') ? object.amount_refunded : order.amount
      return json(200, { received: true })
    })
  }

  /** @param {string} id */
  const checkout = id => locked(id, async () => {
    const order = orders.get(id)
    if (!order) return json(404, { error: 'No such order' })
    const body = new URLSearchParams({ amount: String(order.amount), currency: order.currency, confirm: 'true', 'metadata[order_id]': id })
    let res
    try {
      res = await call(new Request(`${provider}/v1/payment_intents`, {
        method: 'POST', body, headers: on.has('key') ? { 'Idempotency-Key': `order-${id}` } : {}, signal: on.has('timeout') ? AbortSignal.timeout(patience) : undefined,
      }))
    } catch { return json(502, { error: 'We do not know yet whether the payment went through. Try again.' }) }
    const payment = await res.json()
    if (on.has('answers') && (!res.ok || payment.status !== 'succeeded')) return json(502, { error: 'The payment did not go through' })
    order.status = 'paid'
    return json(200, { status: 'paid' })
  })

  return async req => {
    const [, kind, id] = new URL(req.url).pathname.split('/')
    try {
      if (req.method === 'POST' && kind === 'webhook') return await webhook(req)
      if (req.method === 'POST' && kind === 'checkout') return await checkout((await req.json()).order)
      if (req.method === 'POST' && kind === 'orders') {
        const order = { id: `order-${++last}`, amount: 4200, currency: 'eur', status: 'new', paid: 0, refunded: 0, payments: [] }
        orders.set(order.id, order)
        return json(201, { id: order.id })
      }
      const order = kind === 'orders' && orders.get(id)
      return order ? json(200, order) : json(404, { error: 'Not found' })
    } catch (e) { return json(500, { error: String(e) }) }
  }
}
/** @param {number} status @param {unknown} body */
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** The settings of the audit for this shop. @param {string} base @param {string} secret @returns {import('../src/config.js').Config} */
export const shopConfig = (base, secret) => ({
  webhook: { url: `${base}/webhook`, secret },
  order: {
    create: { url: `${base}/orders`, id: 'id' }, amount: 4200, currency: 'eur',
    read: { url: `${base}/orders/{order}`, paid: { path: 'status', equals: 'paid' }, credited: 'paid', refunded: 'refunded' },
  },
  checkout: { url: `${base}/checkout`, body: { order: '{{order}}' } },
})
