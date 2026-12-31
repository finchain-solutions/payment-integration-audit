// @ts-check
/**
 * An imitation of a payment provider with an API like Stripe's: payment intents, confirmation, refunds, idempotency keys.
 * It can fail on purpose. `handle` takes a Request and returns a Response, so the same code runs behind a real port and in a browser.
 *
 * @typedef {'none' | 'lost' | 'error' | 'slow'} Fault lost: the money is charged, but the answer never arrives
 * @typedef {{ method: string, path: string, key: string | null, params: Record<string, string> }} Call
 */

export class AnswerLost extends Error { constructor() { super('The connection was closed before the answer') } }

/** @param {{ slow?: number }} [o] */
export function createProvider(o = {}) {
  /** @type {Map<string, any>} */
  const payments = new Map()
  /** @type {Map<string, { print: string, status: number, body: any }>} */
  const answers = new Map()
  const provider = {
    /** What goes wrong with the next request that creates or confirms a payment. After it everything works again. @type {Fault} */
    fault: 'none',
    /** @type {Call[]} */
    calls: [],
    payments,
    /** Payments that took money. */
    charged: () => [...payments.values()].filter(p => p.status === 'succeeded'),
    reset() { payments.clear(); answers.clear(); provider.calls = []; provider.fault = 'none' },

    /** @param {Request} req @returns {Promise<Response>} */
    async handle(req) {
      const { pathname } = new URL(req.url), params = await read(req), key = req.headers.get('idempotency-key')
      const path = pathname.replace(/^\/v1(?=\/)/, '')
      provider.calls.push({ method: req.method, path, key, params })
      const moves = req.method === 'POST' && path.startsWith('/payment_intents')
      const fault = moves ? provider.fault : 'none'
      if (moves) provider.fault = 'none'

      if (fault === 'error') return json(500, { error: { type: 'api_error', message: 'Something went wrong on our side' } })
      if (fault === 'slow') await new Promise(r => setTimeout(r, o.slow ?? 20_000))

      const print = JSON.stringify([req.method, path, params]), before = key && req.method === 'POST' ? answers.get(key) : undefined
      let answer
      if (before) {
        answer = before.print === print ? before : { status: 400, body: { error: { type: 'idempotency_error', message: 'This key was already used with other parameters' } } }
      } else {
        answer = route(req.method, path, params)
        if (key && req.method === 'POST') answers.set(key, { print, ...answer })
      }
      if (fault === 'lost') throw new AnswerLost()
      return json(answer.status, answer.body)
    },
  }

  /** @param {string} method @param {string} path @param {Record<string, string>} p */
  function route(method, path, p) {
    const [, kind, id, action] = path.split('/')
    if (kind === 'payment_intents' && method === 'POST' && !id) {
      const amount = Number(p.amount)
      if (!Number.isInteger(amount) || amount <= 0 || !p.currency) return bad('Send a whole amount and a currency')
      const metadata = Object.fromEntries(Object.entries(p).flatMap(([k, v]) => { const m = /^metadata\[(.+)\]$/.exec(k); return m ? [[m[1], v]] : [] }))
      const x = { id: `pi_${unique()}`, object: 'payment_intent', amount, amount_received: 0, currency: p.currency, status: 'requires_confirmation', client_secret: `pi_secret_${unique()}`, metadata, livemode: false }
      payments.set(x.id, x)
      if (p.confirm === 'true') take(x)
      return { status: 200, body: { ...x } }
    }
    const x = payments.get(kind === 'refunds' ? p.payment_intent : id)
    if (kind === 'payment_intents' && id && !x) return { status: 404, body: { error: { type: 'invalid_request_error', message: 'No such payment' } } }
    if (kind === 'payment_intents' && method === 'GET') return { status: 200, body: { ...x } }
    if (kind === 'payment_intents' && action === 'confirm') {
      if (x.status !== 'requires_confirmation') return bad(`This payment is already ${x.status}`)
      take(x)
      return { status: 200, body: { ...x } }
    }
    if (kind === 'refunds' && method === 'POST' && x) {
      const amount = Number(p.amount ?? x.amount_received), before = x.amount_refunded ?? 0
      if (!(amount > 0) || before + amount > x.amount_received) return bad('More than was paid')
      x.amount_refunded = before + amount
      return { status: 200, body: { id: `re_${unique()}`, object: 'refund', amount, payment_intent: x.id, status: 'succeeded' } }
    }
    return { status: 404, body: { error: { type: 'invalid_request_error', message: `The imitation does not know ${method} ${path}` } } }
  }
  return provider
}
/** @typedef {ReturnType<typeof createProvider>} Provider */

/**
 * Uses a Request → Response function in place of `fetch`, without a network. Like `fetch`, it stops waiting when the signal says so.
 * @param {(req: Request) => Promise<Response>} handle @returns {(req: Request) => Promise<Response>}
 */
export const direct = handle => req => new Promise((done, fail) => {
  req.signal.addEventListener('abort', () => fail(req.signal.reason), { once: true })
  handle(req).then(done, fail)
})

/** @param {any} x */
function take(x) { x.status = 'succeeded'; x.amount_received = x.amount }
/** @param {string} message */
const bad = message => ({ status: 400, body: { error: { type: 'invalid_request_error', message } } })
/** @param {number} status @param {unknown} body */
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
export const unique = () => crypto.randomUUID().replaceAll('-', '').slice(0, 24)

/** Reads form fields, as Stripe's libraries send them, or JSON. @param {Request} req @returns {Promise<Record<string, string>>} */
async function read(req) {
  const body = await req.text()
  if (!req.headers.get('content-type')?.includes('json')) return Object.fromEntries(new URLSearchParams(body))
  /** @type {Record<string, string>} */
  const flat = {}
  let parsed
  try { parsed = JSON.parse(body) } catch { return flat }
  for (const [k, v] of Object.entries(parsed ?? {})) {
    if (v && typeof v === 'object') for (const [k2, v2] of Object.entries(v)) flat[`${k}[${k2}]`] = String(v2)
    else flat[k] = String(v)
  }
  return flat
}
