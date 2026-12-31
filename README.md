# Payment integration audit in one command

Sends your **test** system the messages that real life sends sooner or later: forged, repeated, late, for the wrong amount. It
breaks the connection to the payment provider at the worst moment. Then it looks at what happened to the order and tells you
where you lose money, why, and how to fix it.

**[Open the live demo](https://finchain-solutions.github.io/payment-integration-audit/)**: a small shop and the audit that
attacks it, in your browser. Switch protections on and off and watch the report change.

![The report changes while protections of the shop are switched on](docs/demo.gif)

## Try it in a minute

You need Node.js 22 or newer. Nothing else is installed: the tool has no dependencies.

```bash
npx github:finchain-solutions/payment-integration-audit demo
```

This starts an example shop with typical mistakes and checks it:

```
What happens to the order
  ✓ A payment marks the order as paid
  ✗ The same message twice is credited once
  ✗ Ten copies at the same moment are credited once
  ...
Found 12 ways to lose money

LOSES MONEY  A lost answer does not lead to a second charge
  The money was charged and the answer was lost: the checkout got answer 502 in 41 ms
  The customer tried again and got answer 200 in 9 ms
  Charges for one order: 2
  How to fix: Use the same idempotency key for the second attempt, or ask the provider
  about the first payment before creating another.
```

## Check your own system

**Step 1: only the webhook.** Takes a minute and needs the address and the secret:

```bash
export PAYAUDIT_SECRET=whsec_...
npx github:finchain-solutions/payment-integration-audit --url http://localhost:3000/webhooks/stripe
```

**Step 2: what happens to the order.** Tell the tool how to create an order and how to read it. `payaudit init` creates the file:

```js
// payaudit.config.js
export default {
  webhook: { url: 'http://localhost:3000/webhooks/stripe', secret: process.env.STRIPE_WEBHOOK_SECRET },
  order: {
    create: { url: 'http://localhost:3000/test/orders', body: { amount: 4200 }, id: 'id' },
    amount: 4200, currency: 'eur',
    read: {
      url: 'http://localhost:3000/test/orders/{order}',
      paid: { path: 'status', equals: 'paid' }, credited: 'amount_paid', refunded: 'amount_refunded',
    },
  },
}
```

No such address in your application? `create` and `read` can be functions that ask the database.

**Step 3: your requests to the provider.** Add `checkout` and point your payment library at `http://127.0.0.1:4300`. There the
tool runs an imitation of the provider that loses answers, fails and slows down on purpose:

```js
  checkout: { url: 'http://localhost:3000/checkout', body: { order: '{{order}}' } },
```

What is not configured is reported as "not checked", never as passed.

## What is checked

| Part | Examples | Needs |
|---|---|---|
| Messages from the provider, 9 checks | No signature, wrong secret, changed body, old message, change of the secret, broken JSON, slow answer | Address and secret |
| What happens to the order, 9 checks | Repeats, ten copies at once, two messages about one payment, less money, another currency, late failure, partial refund | How to create and read an order |
| Your requests to the provider, 6 checks | Idempotency key, lost answer, double click, provider error, slow provider | How to press "pay" |

Every check with its reason and its fix: [docs/CHECKS.md](docs/CHECKS.md).

**It looks at the order, not only at the answer.** Some systems answer "200 OK" to a forged message and ignore it. That is
untidy, but no money is lost, and the report says so.

## In CI

```yaml
- run: npx github:finchain-solutions/payment-integration-audit --junit payaudit.xml --html payaudit.html
```

The exit code is 0 when all is fine, 1 when there are problems, 2 when the audit could not run or your webhook refused even a
correct message. `--fail-on loses` reacts only to findings that lose money.

## Other providers

| `scheme` | For |
|---|---|
| `'stripe'` | Stripe. The messages are built in |
| `'standard'` | Everybody who follows [Standard Webhooks](https://www.standardwebhooks.com) |
| `{ name: 'hmac', header: 'X-Signature', prefix: 'sha256=' }` | One header with an HMAC-SHA256 of the body, hex or base64 |

For the last two, describe the messages of your provider once:

```js
events: {
  paid: { type: 'payment.paid', payment_id: '{{payment}}', order: '{{order}}', amount: '{{amount}}', currency: '{{currency}}' },
  failed: { ... }, refunded: { ... }, unknown: { ... },   // optional
}
```

The imitation of the provider speaks the Stripe API for payment intents and refunds.

## Safety

- It creates orders and marks them as paid. **Use it only on a test system that you own or may test.**
- It works with this machine and private networks. Any other host has to be named: `--allow-host staging.example.com`.
- It stops when it sees a live Stripe key in the settings.
- Nothing is sent to us or to anybody else. The secret stays on your machine and is not written to reports.

## What was checked, and what was not

- The example shop has 11 protections. For each of them a test removes exactly one and expects exactly the right findings and
  no others. That covers both missed mistakes and false alarms. CI runs on Node.js 22 and 24, on Linux and Windows.
- Signatures were compared with Node.js crypto and with the example from the Standard Webhooks specification.
- **It has not been run against the official Stripe libraries or a real provider.** We are not affiliated with Stripe.
- A clean report means that these 24 mistakes were not found. It does not prove that there are no others: access rights, refunds
  started by staff, reconciliation and stored card data need a person who reads the code.

## When a tool is not enough

Our engineers read the payment code from checkout to refund, find what can lose money and say what it takes to fix.
Five working days, from $520: [payment integration audit](https://finchain-solutions.com/en/services/payments/payment-integration-audit/).

More from FinChain Solutions: [payment-reliability-kit](https://github.com/finchain-solutions/payment-reliability-kit) and
[payment-webhook-verifier](https://github.com/finchain-solutions/payment-webhook-verifier) show the repaired side,
[stablecoin-neobank](https://github.com/finchain-solutions/stablecoin-neobank) is a digital bank with a card that spends USDC.

## Licence

[MIT](LICENSE)
