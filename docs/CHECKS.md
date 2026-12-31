# What is checked

<!-- Made by "npm run docs" from src/checks.js -->

## Messages from the provider

### A correct message is accepted

`valid`, can lose money

**Why it matters.** If correct messages are refused, orders stay unpaid although the customer has paid.

**How to fix.** Look at the answer in the evidence. Usual reasons: another secret, a changed body (a JSON parser runs before the signature check), or another address.

### A message without a signature is refused

`unsigned`, loses money

**Why it matters.** Anybody who knows the address of your webhook can mark orders as paid without paying.

**How to fix.** Check the signature of the raw request body before you parse it, with the function from your provider's library. Answer 400 when it is wrong.

### A message signed with another secret is refused

`wrong-secret`, loses money

**Why it matters.** Anybody who knows the address of your webhook can mark orders as paid without paying.

**How to fix.** Check the signature of the raw request body before you parse it, with the function from your provider's library. Answer 400 when it is wrong.

### A message changed after signing is refused

`changed-body`, loses money

**Why it matters.** Somebody who sees one real message could change the order number and use it again.

**How to fix.** Calculate the signature over the raw bytes of the body, not over parsed and re-created JSON, and compare it in constant time.

### An old message is refused

`old-message`, can lose money

**Why it matters.** A recorded message with a correct signature could be sent again days later.

**How to fix.** Refuse messages with a timestamp older than five minutes. The libraries of most providers do it when you leave the tolerance at its default.

### The secret can be changed without losing messages

`two-signatures`, worth fixing

**Why it matters.** While you change the secret, the provider signs with the old and the new one. If only the first signature is checked, payments go missing on that day.

**How to fix.** Accept a message when any of its signatures is correct.

### An unknown kind of message does no harm

`unknown-event`, worth fixing

**Why it matters.** Providers add new kinds. If you answer with an error, they repeat the message for days and may switch your webhook off.

**How to fix.** Answer 200 to every correctly signed message, also when you do nothing with it.

### A broken message does not crash the handler

`broken-body`, worth fixing

**Why it matters.** An error 500 here hides real errors in your alerts, and the text of the error can show how the system is built.

**How to fix.** Catch the error of the JSON parser and answer 400.

### The answer comes quickly

`fast-answer`, can lose money

**Why it matters.** When you answer slowly, the provider gives up and sends the message again. Under load this grows into a flood of repeats.

**How to fix.** Save the message, answer 200, and do the work in the background.

## What happens to the order

### A payment marks the order as paid

`paid`, can lose money

**Why it matters.** The customer has paid and gets nothing.

**How to fix.** Check how the handler finds the order: which field carries the order number, and which status it writes.

### The same message twice is credited once

`repeat`, loses money

**Why it matters.** Every provider repeats messages, and says so in its documentation. Without protection you credit the money, send the goods or top up the balance twice.

**How to fix.** Save the id of the payment in a table with a unique index, in the same transaction that credits the money. If the row exists, answer 200 and do nothing.

### Ten copies at the same moment are credited once

`repeat-parallel`, loses money

**Why it matters.** A check like "is it already paid?" before writing does not help when two copies arrive together: both see "not yet".

**How to fix.** Let the database decide: a unique index on the payment id, or a lock on the order row (SELECT … FOR UPDATE) before you read its status.

### Two different messages about one payment are credited once

`two-events`, loses money

**Why it matters.** A provider can tell you about one payment in several messages, each with its own id. Remembering message ids alone does not protect you.

**How to fix.** Make the payment id unique, not only the message id.

### A smaller payment does not pay the whole order

`less-money`, loses money

**Why it matters.** A customer can change the amount in the browser and pay 1.00 for an order of 100.00, if the server trusts the page.

**How to fix.** Compare the amount and the currency in the message with the order in your database. Create the payment on the server, with the amount from the database.

### A payment in another currency does not pay the order

`other-currency`, loses money

**Why it matters.** 42 Hungarian forints are about 10 cents. A comparison of numbers alone does not see the difference from 42 euros.

**How to fix.** Compare the currency together with the amount.

### A late message about a failed attempt does not undo a payment

`late-failure`, can lose money

**Why it matters.** Messages arrive in any order. The first attempt fails, the second succeeds, and the news about the first one comes last. The customer has paid, and the order says "failed".

**How to fix.** Allow only sensible changes of status: paid never becomes failed. When in doubt, ask the provider for the current status.

### A partial refund returns only that part, once

`part-refund`, loses money

**Why it matters.** If a refund of 5.00 is booked as a refund of the whole order, or twice, your books no longer match the provider.

**How to fix.** Take the refunded amount from the message. When the message carries the total refunded so far, save that total instead of adding it.

### A payment for an unknown order does not crash the handler

`unknown-order`, worth fixing

**Why it matters.** It happens when two systems share one provider account. An error 500 makes the provider repeat the message for days.

**How to fix.** Write it to a list for a person to look at, and answer 200.

## Your requests to the provider

### One checkout makes one charge

`one-charge`, can lose money

**Why it matters.** Without this the other checks in this part prove nothing.

**How to fix.** Check that your application uses the address of the imitation, and that the payment is confirmed on the server.

### Requests that charge money carry an idempotency key

`idempotency-key`, can lose money

**Why it matters.** With this key the provider recognises a repeated request and does not charge again. Without it, every repeat after a network error is a new charge.

**How to fix.** Send an Idempotency-Key that is made from your own order or attempt number and saved before the request. A new random key for each request does not protect.

### A lost answer does not lead to a second charge

`lost-answer`, loses money

**Why it matters.** The provider takes the money, and the connection breaks before the answer. The customer sees an error and presses "pay" again.

**How to fix.** Use the same idempotency key for the second attempt, or ask the provider about the first payment before creating another.

### A double click charges once

`double-click`, loses money

**Why it matters.** A disabled button on the page does not help with two tabs, a slow phone or a repeated request from the network.

**How to fix.** Make the idempotency key from the order, not from the click, and lock the order while a payment is being created.

### An error of the provider does not mark the order as paid

`provider-error`, loses money

**Why it matters.** If the code does not look at the status of the answer, an outage of the provider gives goods away for free.

**How to fix.** Treat everything except a clear "succeeded" as not paid.

### A slow provider does not block the checkout

`slow-provider`, can lose money

**Why it matters.** Without a time limit every waiting customer holds a connection, and one slow partner stops the whole shop.

**How to fix.** Set a time limit on requests to the provider, and show the customer "we are checking your payment" when it runs out.
