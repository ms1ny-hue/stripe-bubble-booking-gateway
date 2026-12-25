> **Offline experiment only.** Stripe documents idempotency for retries, not as an inventory lock. Do not deploy this design or let this module accept bookings. Use the transactional database gateway for exclusive holds. A sandbox result does not establish production correctness.

# Let Stripe hold the last one

No server and no database rule needed. Works in any tool that can call Stripe itself, set a header and save a text. `src/one-key.mjs` is the same recipe in JavaScript.

**The idea.** Every item has one label (Stripe calls it an idempotency key): the item's ID, plus the last payment page that ended. Stripe gives one payment page for one label. A second customer sends a different request with the same label, so Stripe refuses. The next label exists only once Stripe says that the page has ended.

**Know what this is.** Stripe documents how these keys behave. It does not suggest them as a lock. Run `npm run stripe-check` on your own sandbox first. Limits: Stripe keeps a key for at least 24 hours. A server error is kept too, and can block an item for a day or more. Overlapping times need a database rule: see [one-buyer.sql](one-buyer.sql).

# Worked example: Bubble

Written from Bubble's manuals in December 2026. Not yet built in a live Bubble account.

## 1. Make two data types

In **Data**, **Data types**. One record of Item is one thing that one customer can buy.

| Type | Fields |
| --- | --- |
| **Item** | `name` text, `cents` number, `sold_to` Order, `last_ended` text with the default `start` |
| **Order** | `item` Item, `customer` text, `name` text, `cents` number, `after` text, `ends` number, `session` text, `page` text, `state` text, `canceled` yes/no with the default `no` |

`customer` holds the User’s unique id, as text. In **Privacy**, let people see only the orders where `customer` is the Current User’s unique id. Do not let the browser change either type.

## 2. Connect Stripe

Install the **API Connector** plugin and add an API called Stripe.

- **Authentication:** choose **Private key in header**. The name is `Authorization`, the value is `Bearer`, a space, and your sandbox key. With another choice, the key can reach the browser.
- **Shared header:** `Content-Type` with the value `application/x-www-form-urlencoded`. Stripe does not read JSON here.

Add the call that opens a payment page, **Create page**. Use it as an **Action**, with a **Raw** body, and paste this. The words between < and > become fields.

```
mode=payment&client_reference_id=<order>&expires_at=<ends>&payment_method_types[0]=card&line_items[0][quantity]=1&line_items[0][price_data][currency]=usd&line_items[0][price_data][unit_amount]=<cents>&line_items[0][price_data][product_data][name]=<name>&success_url=<site>/thanks?session_id={CHECKOUT_SESSION_ID}&cancel_url=<site>
```

- Add a header to this call: `Idempotency-Key`. **Untick Private,** so that a workflow can fill it.
- Tick **Include errors in response and allow workflow actions to continue**, here and on Refund. A refusal is a normal answer, not a crash.

Then add three small calls:

| Name | Call | Body |
| --- | --- | --- |
| **Get page** | `GET /v1/checkout/sessions/[session]` | None |
| **Get event** | `GET /v1/events/[id]` | None |
| **Refund** | `POST /v1/refunds`, with its own `Idempotency-Key` | `payment_intent=<payment>` |

Bubble asks you to **initialize** each call. That sends a real request, so use sandbox data.

## 3. Know the privacy switch

You will build three **backend custom events**: `settle`, `check` and `ask`. They run on Bubble’s server, and the workflow that starts them waits for the answer.

**Every time you trigger one, choose to ignore privacy rules.** The switch is on the action **Trigger backend custom event**. API workflows have the same choice on the workflow itself.

Without it, nothing works. Stripe’s message arrives without a signed-in user, so Bubble would find no order at all. And Ben’s workflow could not see Ana’s order.

With it, the events can see everything. So give back plain texts only, never a whole Order.

## 4. Build “settle”: what happened on that page?

It takes a `session` text. Everything that a payment can change goes through here.

**“Has a buyer”** means, here and below: `sold_to` is not empty **and** that Order’s `canceled` is no.

1. **Call “Get page”.** Never use what a message or a web address told you.
2. **Still `open`?** Stop. Nothing has happened.
3. **Find the Order** whose unique id is the page’s `client_reference_id`. None? Then it is not yours. Stop.
4. **`complete` and `paid`, the Order is not canceled,** and the item has no buyer or this Order is the buyer: put the Order into `sold_to`, set `state` to `sold`, and save the session.
5. **The same, but another Order is the buyer:** call “Refund” with the key `refund-` and the session. **Only if Stripe answers `succeeded` or `pending`,** set `canceled` to yes and `state` to `refunded`. If not, set `state` to `refund failed` and email yourself.
6. **`expired`, or the Order is canceled:** only when the item’s `last_ended` is the same as the Order’s `after`, put the session into `last_ended`. Now the item can be sold again. Leave `sold_to` alone here.
7. **Last of all, if it `expired`:** set `state` to `ended`. Not before step 6: “ask” skips orders that have ended.

## 5. Build “check”: for an order nobody heard back about

It takes an Order.

1. **It has a `session`:** run `settle` on it.
2. **It has none, and `state` is `asking`:** Stripe’s answer got lost. Call “Create page” again with **exactly the same** label and fields, all taken from the Order. If the page exists, Stripe gives it to you again: save it, then run `settle`. If it never existed, Stripe refuses, because `ends` is in the past: set `state` to `ended`.
3. **The Order is more than 23 hours old and still has no `session`:** do not guess. Email yourself and look in Stripe’s Dashboard.

## 6. Build “ask”: a customer presses the button

It takes an Item and a customer text. It gives back two texts, `page` and `message`. Mark both as optional.

1. **Old business first.** Search for Orders of this Item with `state` `asking` or `open` whose `ends` is in the past. Run `check` on each. This keeps you safe when messages get lost for a day.
2. **If the item has a buyer,** return “It is sold.” and stop.
3. **Create an Order.** Copy the item’s `name`, `cents` and `last_ended` (into `after`). `state` is `asking`. `ends` is Current date/time + 35 minutes, **extract UNIX**, divided by 1000, rounded to 0. (Bubble counts in milliseconds, Stripe in seconds.)
4. **Schedule `check`** for this Order, 37 minutes from now. (A small API workflow that runs `check` does it.) It only looks. Stripe decides.
5. **Call “Create page”** with the Order’s fields. `order` is its unique id. The Idempotency-Key is the Item’s unique id, then `-after-`, then the Order’s `after`. Format the name as **URL encoded**, and test one with a space in it.
6. **If Stripe gave a page:** save its `id` and `url` on the Order, set `state` to `open`, and return the `url`.
7. **If Stripe refused:** set `state` to `refused`. Find the newest Order with the same Item, the same `after` and a `session`, and run `settle` on it. If that Order is this customer’s own and still open, return its page. Otherwise return “Someone is paying for this right now.” If the page had already ended, the next press works.

The normal refusal has the type `idempotency_error`. Any other error is a mistake in your request, not a customer.

The button on your page: run `ask`. If `page` is not empty, open it. If it is empty, show `message`.

**Do not add your own timer that clears the item.** That is the one mistake that sells it twice.

## 7. Let Stripe and the customer ring the doorbell

- **Stripe.** Make a public backend API workflow called `stripe_says`, without authentication, with one text field `id`. It calls “Get event” with that ID and runs `settle` with the event’s `data object id`. A made-up ID gets nowhere, because Stripe does not know it. In your Stripe sandbox, add a webhook to `https://YOURAPP.bubbleapps.io/version-test/api/1.1/wf/stripe_says` for `checkout.session.completed` and `checkout.session.expired`.
- **The customer.** The page `thanks` runs `settle` with the `session_id` from its web address. Then it shows the Order’s `state`. It does not say “paid” just because someone arrived.

Both may ring for the same page, and the scheduled `check` too. That is fine.

## 8. Let staff cancel with one button

Only when the item’s `sold_to` is **this** Order and it is not canceled yet:

1. Call “Refund” with the key `refund-` and the session. If Stripe does not answer `succeeded` or `pending`, **stop**. The item stays sold.
2. Put that Order’s session into the item’s `last_ended`.
3. Then set the Order’s `canceled` to yes.
4. Then empty the item’s `sold_to`.

**Keep this order.** With 3 before 2, someone could use the old label in between. Our program found that one, we did not. Bubble’s older engine does not promise to run steps in order. There, put each step that must wait into its own backend custom event. The same goes for the last two steps of `settle`.

## 9. Try to break it

Make one more API workflow in the development version only, called `race-test`, with two text fields, `item` and `customer`. It finds the Item, runs `ask`, and returns `page` and `message`. Keep authentication on, run the third script (`npm run hammer`) with your token, and **delete it before you go live**.

- 20 customers at once: one page.
- Walk away. After 37 minutes the next customer gets a page.
- In Stripe’s Dashboard, send an old message again. Nothing changes.
- Switch the webhook off for one sale. The scheduled `check` puts it right.
- Cancel, then buy again at once. It works.

Bubble’s free plan limits how many outside calls you can test with, so many runs may reach that limit.
