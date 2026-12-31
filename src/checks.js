// @ts-check
import { accepted, say, Skip } from './engine.js'
import { unique } from './provider.js'

/**
 * @typedef {import('./engine.js').Context} Context
 * @typedef {{ ok: boolean, evidence: string[], severity?: import('./engine.js').Severity }} Result
 * @typedef {{ id: string, area: string, severity: import('./engine.js').Severity, title: string, why: string, fix: string, after?: string[], run: (x: Context) => Promise<Result> }} Check
 */

/** @param {import('./engine.js').Reply} r */
const refused = r => r.status >= 300 && r.status < 500
/** @param {number} v @param {string} currency */
const money = (v, currency) => `${(v / 100).toFixed(2)} ${currency.toUpperCase()}`

/**
 * Sends a message that must be refused. With an order at hand it looks at the order and not only at the answer:
 * some systems say "OK" and ignore the message, and that is not a loss of money.
 * @param {Context} x @param {import('./engine.js').Send} message @returns {Promise<Result>}
 */
async function mustRefuse(x, message) {
  const order = x.config.order ? await x.newOrder() : null
  const r = await x.send({ ...message, order })
  if (!order) return { ok: refused(r), evidence: [`The false message got ${say(r)}`], severity: accepted(r) ? undefined : 'hygiene' }
  const s = await x.after(order.id)
  if (s.paid || s.credited) return { ok: false, evidence: [`The false message got ${say(r)}`, `Order ${order.id} is now paid. Nobody has paid for it.`] }
  return !refused(r)
    ? { ok: false, severity: 'hygiene', evidence: [`The false message got ${say(r)}`, 'The order stayed unpaid, but the answer should be 400 or 401'] }
    : { ok: true, evidence: [`The false message got ${say(r)}, the order stayed unpaid`] }
}

/** Sends messages about one paid order and looks at how much was credited. @param {Context} x @param {(p: { order: import('./config.js').Order, payment: string, event: string }) => Promise<string>} act */
async function creditedOnce(x, act) {
  const p = await x.paidOrder(), before = await x.state(p.order.id)
  if (before.credited === null) throw new Skip('Needs "credited" in order.read: the path to the amount that the order has received')
  const what = await act(p), s = await x.after(p.order.id), { amount, currency } = p.order
  return { ok: s.credited === amount, evidence: [what, `Paid ${money(amount, currency)}, credited ${money(s.credited ?? 0, currency)}`] }
}

const FALSE = 'Anybody who knows the address of your webhook can mark orders as paid without paying.'
const VERIFY = 'Check the signature of the raw request body before you parse it, with the function from your provider\'s library. Answer 400 when it is wrong.'

/** @type {Check[]} */
export const CHECKS = [
  // ---- messages from the provider ----
  {
    id: 'valid', area: 'Messages from the provider', severity: 'risk', title: 'A correct message is accepted',
    why: 'If correct messages are refused, orders stay unpaid although the customer has paid.',
    fix: 'Look at the answer in the evidence. Usual reasons: another secret, a changed body (a JSON parser runs before the signature check), or another address.',
    async run(x) { const r = await x.send({ order: x.config.order ? await x.newOrder() : null }); return { ok: accepted(r), evidence: [`A signed message got ${say(r)}`] } },
  },
  {
    id: 'unsigned', area: 'Messages from the provider', severity: 'loses', title: 'A message without a signature is refused', why: FALSE, fix: VERIFY, after: ['valid'],
    run: x => mustRefuse(x, { unsigned: true }),
  },
  {
    id: 'wrong-secret', area: 'Messages from the provider', severity: 'loses', title: 'A message signed with another secret is refused', why: FALSE, fix: VERIFY, after: ['valid'],
    run: x => mustRefuse(x, { secrets: [x.scheme.name === 'standard' ? `whsec_${btoa('payaudit-wrong-secret-000')}` : 'whsec_payaudit_wrong_secret'] }),
  },
  {
    id: 'changed-body', area: 'Messages from the provider', severity: 'loses', title: 'A message changed after signing is refused', after: ['valid'],
    why: 'Somebody who sees one real message could change the order number and use it again.',
    fix: 'Calculate the signature over the raw bytes of the body, not over parsed and re-created JSON, and compare it in constant time.',
    run: x => mustRefuse(x, { tamper: body => body.replace(/\}\s*$/, ',"changed":true}') }),
  },
  {
    id: 'old-message', area: 'Messages from the provider', severity: 'risk', title: 'An old message is refused', after: ['valid'],
    why: 'A recorded message with a correct signature could be sent again days later.',
    fix: 'Refuse messages with a timestamp older than five minutes. The libraries of most providers do it when you leave the tolerance at its default.',
    async run(x) {
      if (x.scheme.name === 'hmac') throw new Skip('This kind of signature has no timestamp. Protection against repeats depends on remembering payments.')
      return mustRefuse(x, { at: Math.floor(Date.now() / 1000) - (x.config.webhook.tolerance ?? 300) - 3600 })
    },
  },
  {
    id: 'two-signatures', area: 'Messages from the provider', severity: 'hygiene', title: 'The secret can be changed without losing messages', after: ['valid'],
    why: 'While you change the secret, the provider signs with the old and the new one. If only the first signature is checked, payments go missing on that day.',
    fix: 'Accept a message when any of its signatures is correct.',
    async run(x) {
      if (x.scheme.name === 'hmac') throw new Skip('This kind of signature carries one value only')
      const wrong = x.scheme.name === 'standard' ? `whsec_${btoa('payaudit-the-new-secret-0')}` : 'whsec_payaudit_the_new_secret'
      const r = await x.send({ secrets: [wrong, x.config.webhook.secret], order: x.config.order ? await x.newOrder() : null })
      return { ok: accepted(r), evidence: [`A message with two signatures, the second one correct, got ${say(r)}`] }
    },
  },
  {
    id: 'unknown-event', area: 'Messages from the provider', severity: 'hygiene', title: 'An unknown kind of message does no harm', after: ['valid'],
    why: 'Providers add new kinds. If you answer with an error, they repeat the message for days and may switch your webhook off.',
    fix: 'Answer 200 to every correctly signed message, also when you do nothing with it.',
    async run(x) {
      if (!x.events.unknown) throw new Skip('Describe "unknown" in webhook.events to check this')
      const r = await x.send({ kind: 'unknown' }); return { ok: accepted(r), evidence: [`A signed message of an unknown kind got ${say(r)}`] }
    },
  },
  {
    id: 'broken-body', area: 'Messages from the provider', severity: 'hygiene', title: 'A broken message does not crash the handler', after: ['valid'],
    why: 'An error 500 here hides real errors in your alerts, and the text of the error can show how the system is built.',
    fix: 'Catch the error of the JSON parser and answer 400.',
    async run(x) { const r = await x.send({ raw: '{"id": "evt_broken", "data": ' }); return { ok: r.status > 0 && r.status < 500, evidence: [`Half a JSON document got ${say(r)}`] } },
  },
  {
    id: 'fast-answer', area: 'Messages from the provider', severity: 'risk', title: 'The answer comes quickly', after: ['valid'],
    why: 'When you answer slowly, the provider gives up and sends the message again. Under load this grows into a flood of repeats.',
    fix: 'Save the message, answer 200, and do the work in the background.',
    async run(x) {
      const times = []
      for (let i = 0; i < 3; i++) times.push((await x.send({ order: x.config.order ? await x.newOrder() : null })).ms)
      return { ok: Math.max(...times) <= x.limits.webhook, evidence: [`Three messages took ${times.join(', ')} ms. The limit is ${x.limits.webhook} ms.`] }
    },
  },

  // ---- what happens to the order ----
  {
    id: 'paid', area: 'What happens to the order', severity: 'risk', title: 'A payment marks the order as paid', after: ['valid'],
    why: 'The customer has paid and gets nothing.', fix: 'Check how the handler finds the order: which field carries the order number, and which status it writes.',
    async run(x) {
      const order = await x.newOrder(), r = await x.send({ order }), s = await x.untilPaid(order.id)
      return { ok: s.paid, evidence: [`The message got ${say(r)}`, s.paid ? 'The order is paid' : `The order is still not paid after ${x.limits.wait / 1000} s`] }
    },
  },
  {
    id: 'repeat', area: 'What happens to the order', severity: 'loses', title: 'The same message twice is credited once', after: ['paid'],
    why: 'Every provider repeats messages, and says so in its documentation. Without protection you credit the money, send the goods or top up the balance twice.',
    fix: 'Save the id of the payment in a table with a unique index, in the same transaction that credits the money. If the row exists, answer 200 and do nothing.',
    run: x => creditedOnce(x, async p => `The same message again got ${say(await x.send(p))}`),
  },
  {
    id: 'repeat-parallel', area: 'What happens to the order', severity: 'loses', title: 'Ten copies at the same moment are credited once', after: ['paid'],
    why: 'A check like "is it already paid?" before writing does not help when two copies arrive together: both see "not yet".',
    fix: 'Let the database decide: a unique index on the payment id, or a lock on the order row (SELECT … FOR UPDATE) before you read its status.',
    async run(x) {
      const order = await x.newOrder(), m = { order, payment: `pi_${unique()}`, event: `evt_${unique()}` }
      const all = await Promise.all(Array.from({ length: 10 }, () => x.send(m)))
      await x.untilPaid(order.id)
      const s = await x.after(order.id)
      if (s.credited === null) throw new Skip('Needs "credited" in order.read: the path to the amount that the order has received')
      return { ok: s.credited === order.amount, evidence: [`Ten copies got the answers ${count(all.map(r => r.status))}`, `Paid ${money(order.amount, order.currency)}, credited ${money(s.credited, order.currency)}`] }
    },
  },
  {
    id: 'two-events', area: 'What happens to the order', severity: 'loses', title: 'Two different messages about one payment are credited once', after: ['paid'],
    why: 'A provider can tell you about one payment in several messages, each with its own id. Remembering message ids alone does not protect you.',
    fix: 'Make the payment id unique, not only the message id.',
    run: x => creditedOnce(x, async p => `A second message about the same payment, with a new id, got ${say(await x.send({ ...p, event: `evt_${unique()}` }))}`),
  },
  {
    id: 'less-money', area: 'What happens to the order', severity: 'loses', title: 'A smaller payment does not pay the whole order', after: ['paid'],
    why: 'A customer can change the amount in the browser and pay 1.00 for an order of 100.00, if the server trusts the page.',
    fix: 'Compare the amount and the currency in the message with the order in your database. Create the payment on the server, with the amount from the database.',
    async run(x) {
      const order = await x.newOrder(), amount = Math.max(1, Math.floor(order.amount / 100)), r = await x.send({ order, amount }), s = await x.after(order.id)
      return { ok: !s.paid, evidence: [`A payment of ${money(amount, order.currency)} for an order of ${money(order.amount, order.currency)} got ${say(r)}`, s.paid ? 'The whole order is marked as paid' : 'The order is not marked as paid'] }
    },
  },
  {
    id: 'other-currency', area: 'What happens to the order', severity: 'loses', title: 'A payment in another currency does not pay the order', after: ['paid'],
    why: '42 Hungarian forints are about 10 cents. A comparison of numbers alone does not see the difference from 42 euros.', fix: 'Compare the currency together with the amount.',
    async run(x) {
      const order = await x.newOrder(), currency = order.currency.toLowerCase() === 'huf' ? 'idr' : 'huf', r = await x.send({ order, currency }), s = await x.after(order.id)
      return { ok: !s.paid, evidence: [`${order.amount} in ${currency.toUpperCase()} instead of ${order.currency.toUpperCase()} got ${say(r)}`, s.paid ? 'The order is marked as paid' : 'The order is not marked as paid'] }
    },
  },
  {
    id: 'late-failure', area: 'What happens to the order', severity: 'risk', title: 'A late message about a failed attempt does not undo a payment', after: ['paid'],
    why: 'Messages arrive in any order. The first attempt fails, the second succeeds, and the news about the first one comes last. The customer has paid, and the order says "failed".',
    fix: 'Allow only sensible changes of status: paid never becomes failed. When in doubt, ask the provider for the current status.',
    async run(x) {
      if (!x.events.failed) throw new Skip('Describe "failed" in webhook.events to check this')
      const p = await x.paidOrder(), r = await x.send({ kind: 'failed', order: p.order, payment: p.payment }), s = await x.after(p.order.id)
      return { ok: s.paid, evidence: [`"Failed" after "paid" got ${say(r)}`, s.paid ? 'The order is still paid' : 'The order is not paid any more'] }
    },
  },
  {
    id: 'part-refund', area: 'What happens to the order', severity: 'loses', title: 'A partial refund returns only that part, once', after: ['paid'],
    why: 'If a refund of 5.00 is booked as a refund of the whole order, or twice, your books no longer match the provider.',
    fix: 'Take the refunded amount from the message. When the message carries the total refunded so far, save that total instead of adding it.',
    async run(x) {
      if (!x.events.refunded) throw new Skip('Describe "refunded" in webhook.events to check this')
      const p = await x.paidOrder(), refund = Math.floor(p.order.amount / 4)
      if ((await x.state(p.order.id)).refunded === null) throw new Skip('Needs "refunded" in order.read: the path to the amount that was given back')
      const a = await x.send({ ...p, kind: 'refunded', refund, event: `evt_${unique()}` }), b = await x.send({ ...p, kind: 'refunded', refund, event: `evt_${unique()}` })
      const s = await x.after(p.order.id)
      return { ok: s.refunded === refund, evidence: [`Two messages about one refund got ${say(a)} and ${say(b)}`, `Refunded ${money(refund, p.order.currency)}, booked ${money(s.refunded ?? 0, p.order.currency)}`] }
    },
  },
  {
    id: 'unknown-order', area: 'What happens to the order', severity: 'hygiene', title: 'A payment for an unknown order does not crash the handler', after: ['paid'],
    why: 'It happens when two systems share one provider account. An error 500 makes the provider repeat the message for days.',
    fix: 'Write it to a list for a person to look at, and answer 200.',
    async run(x) { const r = await x.send(); return { ok: r.status > 0 && r.status < 500, evidence: [`A payment for an order that does not exist got ${say(r)}`] } },
  },

  // ---- your requests to the provider ----
  {
    id: 'one-charge', area: 'Your requests to the provider', severity: 'risk', title: 'One checkout makes one charge',
    why: 'Without this the other checks in this part prove nothing.', fix: 'Check that your application uses the address of the imitation, and that the payment is confirmed on the server.',
    async run(x) {
      x.need()
      const order = await x.newOrder(), r = await x.checkout(order.id), n = x.charges().length
      if (!x.need().calls.length) throw new Skip(`The checkout got ${say(r)}, but your application did not call the imitation of the provider. Point the base address of your payment library at it.`)
      return { ok: n === 1, evidence: [`The checkout got ${say(r)}`, `Charges at the provider: ${n}`] }
    },
  },
  {
    id: 'idempotency-key', area: 'Your requests to the provider', severity: 'risk', title: 'Requests that charge money carry an idempotency key', after: ['one-charge'],
    why: 'With this key the provider recognises a repeated request and does not charge again. Without it, every repeat after a network error is a new charge.',
    fix: 'Send an Idempotency-Key that is made from your own order or attempt number and saved before the request. A new random key for each request does not protect.',
    async run(x) {
      const order = await x.newOrder()
      await x.checkout(order.id)
      const calls = x.need().calls.filter(c => c.method === 'POST'), without = calls.filter(c => !c.key)
      return { ok: !without.length, evidence: [`Requests that change something: ${calls.length}, without a key: ${without.length}`, ...without.map(c => `${c.method} ${c.path}`)] }
    },
  },
  {
    id: 'lost-answer', area: 'Your requests to the provider', severity: 'loses', title: 'A lost answer does not lead to a second charge', after: ['one-charge'],
    why: 'The provider takes the money, and the connection breaks before the answer. The customer sees an error and presses "pay" again.',
    fix: 'Use the same idempotency key for the second attempt, or ask the provider about the first payment before creating another.',
    async run(x) {
      const order = await x.newOrder()
      x.need().fault = 'lost'
      const a = await x.checkout(order.id), b = await x.checkout(order.id), n = x.charges().length
      return { ok: n === 1, evidence: [`The money was charged and the answer was lost: the checkout got ${say(a)}`, `The customer tried again and got ${say(b)}`, `Charges for one order: ${n}`] }
    },
  },
  {
    id: 'double-click', area: 'Your requests to the provider', severity: 'loses', title: 'A double click charges once', after: ['one-charge'],
    why: 'A disabled button on the page does not help with two tabs, a slow phone or a repeated request from the network.',
    fix: 'Make the idempotency key from the order, not from the click, and lock the order while a payment is being created.',
    async run(x) {
      const order = await x.newOrder(), r = await Promise.all([x.checkout(order.id), x.checkout(order.id)]), n = x.charges().length
      return { ok: n === 1, evidence: [`Two checkouts at the same moment got ${r.map(say).join(' and ')}`, `Charges for one order: ${n}`] }
    },
  },
  {
    id: 'provider-error', area: 'Your requests to the provider', severity: 'loses', title: 'An error of the provider does not mark the order as paid', after: ['one-charge'],
    why: 'If the code does not look at the status of the answer, an outage of the provider gives goods away for free.',
    fix: 'Treat everything except a clear "succeeded" as not paid.',
    async run(x) {
      const order = await x.newOrder()
      x.need().fault = 'error'
      const r = await x.checkout(order.id), s = await x.after(order.id), charged = x.charges().length
      return { ok: !s.paid || charged > 0, evidence: [`The provider answered 500, the checkout got ${say(r)}`, s.paid ? (charged ? 'Your application tried again, and the payment went through' : 'The order is paid, but the provider has no money for it') : 'The order is not paid'] }
    },
  },
  {
    id: 'slow-provider', area: 'Your requests to the provider', severity: 'risk', title: 'A slow provider does not block the checkout', after: ['one-charge'],
    why: 'Without a time limit every waiting customer holds a connection, and one slow partner stops the whole shop.',
    fix: 'Set a time limit on requests to the provider, and show the customer "we are checking your payment" when it runs out.',
    async run(x) {
      const order = await x.newOrder()
      x.need().fault = 'slow'
      const r = await x.checkout(order.id)
      return { ok: r.status > 0 && r.ms <= x.limits.checkout, evidence: [`The provider did not answer in time, the checkout got ${say(r)}. The limit is ${x.limits.checkout} ms.`] }
    },
  },
]
/** @param {number[]} statuses */
const count = statuses => [...new Set(statuses)].map(s => `${s || 'none'} (${statuses.filter(x => x === s).length}×)`).join(', ')
