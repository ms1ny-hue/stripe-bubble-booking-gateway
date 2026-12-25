# Sell it once: stop two customers from paying for the same thing

Two people can pay for the same table, room, seat or last item. This repository shows how it happens, proves which fixes hold, and gives you three to use. It works offline first. No account needed.

```bash
npm ci
npm test       # 42 tests
npm run race   # every order of steps, a crowd of 20, and a whole sale
npm run race:all   # 2.2 million situations of the whole sale, a minute or two
```

Requires Node.js 22.13+.

## Which one do you need?

| You have | Use | Where |
|---|---|---|
| Your own database | A rule in the database: one buyer per item, or no overlapping times. Works with any payment company | [docs/one-buyer.sql](docs/one-buyer.sql) |
| An app builder without such a rule, such as Bubble | Use the transactional gateway below; the one-label design is an offline experiment only | [docs/one-key-route.md](docs/one-key-route.md), [src/one-key.mjs](src/one-key.mjs) |
| An app builder, and you can run a small server | The gateway below: the rule, the holds and the Stripe messages in one place | [src/](src), [docs/bubble-setup.md](docs/bubble-setup.md) |

## Seven checkouts, every order of steps

How many orders of steps end with two payments for one item?

| The checkout | 2 customers | 3 customers |
|---|---|---|
| Look first, then pay | 68 of 70 | 32,616 of 32,622 |
| Write a hold | 40 of 46 | 10,800 of 10,836 |
| Check twice | 16 of 34 | 2,808 of 3,564 |
| Count in two moves | 40 of 70 | 20,772 of 34,650 |
| Count in one move | 0 of 32, but nobody gets it in 8 | 0 of 3,012, but nobody gets it in 936 |
| Let Stripe hold it | 0 of 24 | 0 of 810 |
| A database that says no | 0 of 8 | 0 of 60 |

These are models of the steps ([race/orders.mjs](race/orders.mjs)). They show what can happen, not how often.

## Try it on your own app

```bash
STRIPE_SECRET_KEY=sk_test_... npm run stripe-check   # does your Stripe sandbox behave the way the label route needs?
TEST_TOKEN=... npm run hammer -- https://YOUR-TEST-ENDPOINT --item ITEM_ID --mine yes   # 20 customers at once. How many get through?
```

`stripe-check` opens two unpaid payment pages in a sandbox and closes them. It refuses live keys. Run only with your own authorized sandbox. `hammer` refuses a live Bubble app. Prompts for an AI builder are in [prompts/](prompts).

## What was run, and what was not

All tests run against a stand-in for Stripe that follows its documentation. Nothing here has been run against a real Stripe sandbox or inside a live Bubble app. The label route is an exploratory model of a retry mechanism, not a provider-supported inventory lock. A sandbox check cannot establish production correctness. Choose the atomic database constraint for actual reservations.

# The gateway

**For apps that cannot hold the rule themselves.** A small server that owns the inventory. It separates the app from the payment state. Try the [live, no-credentials booking lab](https://ms1ny-hue.github.io/stripe-bubble-booking-gateway/), or run `npm run demo` and open http://127.0.0.1:8792/. The lab is a browser-only simulation: it calls neither Stripe nor Bubble.

![Booking lab](docs/booking-lab.svg)

## Architecture
```mermaid
flowchart LR
    U["Bubble app: Current User"] --> W["Bubble server workflow / API Connector"]
    W --> R["Booking gateway"]
    R --> D["SQLite: unique active slot + event IDs"]
    R --> S["Stripe Checkout Session (sandbox)"]
    S --> U
    S --> H["Raw webhook + SDK verification"]
    H --> R
    W --> Q["Booking status endpoint"]
    Q --> D
```
The gateway first commits an exclusive hold with a unique active-slot database index, then creates a Checkout Session with an idempotency key based on the persisted booking. The catalog lives on the server. Stripe webhooks are verified over their raw bytes using the official Stripe SDK. In one SQLite transaction, the gateway records each event ID and updates the booking state. It matches the server-selected amount, currency, mode, booking reference and session. When the browser returns from checkout, Bubble polls the owner-scoped status endpoint. It never confirms the booking from an untrusted success URL.

The schema deliberately uses an immutable synthetic set of one-capacity slots; replace the server catalog and add real availability, time zones and allocation rules before using it for real customers.

## Sandbox setup
1. Use a Stripe sandbox, not production. Configure the two event endpoints only for sandbox; this server refuses live API keys/events. Generate a strong random gateway-only bearer credential locally (`openssl rand -hex 32`). Don't paste this into page elements or public Bubble fields.
2. Copy `.env.example` to `.env`. Use a sandbox `sk_test_…`, a webhook signing secret, your gateway token, and the Bubble app's fixed, allowlisted return-base URL. For local experiments, return-base may use loopback HTTP. A deployed Bubble app requires public HTTPS access to the gateway; the starter binds only to loopback and does not ship a production reverse proxy.
3. Run `node --env-file=.env src/server.mjs`. Test locally with the Stripe CLI webhook forwarder:
```bash
stripe listen --forward-to http://127.0.0.1:8787/stripe/webhook --events checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired
```
The CLI prints a webhook secret. Configure it locally and restart the server with the correct signing secret. Use only sandbox test payment instruments per Stripe documentation. This repository has not made a Stripe API call or charged an account.
4. In Bubble, follow [the exact API Connector and workflow setup](docs/bubble-setup.md). The OpenAPI document [docs/openapi.json](docs/openapi.json) is a machine-readable schema for API tooling and documents the request types; Bubble API Connector uses manual call initialization, not an assumed built-in OpenAPI import.
5. Test the HTTP API from a separate terminal. Replace the env token locally, never with a real key in this README:
```bash
curl -H "Authorization: Bearer $BUBBLE_SERVER_TOKEN" http://127.0.0.1:8787/v1/slots
curl -X POST http://127.0.0.1:8787/v1/bookings \
  -H "Authorization: Bearer $BUBBLE_SERVER_TOKEN" -H 'Content-Type: application/json' \
  -d '{"member_id":"member-a","slot_id":"photo-am","request_id":"request-example-001"}'
```
Set your shell variable securely before running. The same member and request ID retrieve the same hold. Changing slot with the same ID produces a conflict.

### State transitions
| Event | Old state | Result |
|---|---|---|
| New valid request | available | held |
| Checkout browser redirect | any | no change |
| Completed / unpaid | held | pending |
| Completed / paid or async success | held, pending | confirmed |
| Expired / unpaid | held | expired; release |
| Async failure / unpaid | held, pending | failed; release |
| Paid event after expiry or failure | expired, failed | review; do not grant slot |
| Duplicate ID or stale terminal event | any | no duplicate grant |

**Failure handling:** A timeout while creating Checkout can mean the provider actually created it. Preserve the hold and retry the same request and Stripe idempotency key; if the retry cannot establish the provider's state, reconcile manually in the sandbox dashboard. Do not release inventory on a local timer, because delayed payment could still succeed. Every five minutes the server looks for holds that should be over and asks Stripe what happened. If no session can be authoritatively identified, the hold is retained for manual reconciliation. A validation failure is not proof that a previous request never created a page. An expired unpaid Stripe event releases a held slot. A pending delayed payment stays reserved until an authoritative outcome. A late payment after release requires staff review. Refunds, disputes and cancellations require separate workflows; they are not treated as automatic release events.

## Tests and scope boundaries
`npm test` runs 42 tests. Fourteen cover the gateway itself, including real on-disk-capable SQLite constraints/transactions, duplicate event IDs, cross-member status access, delayed payment, amount/currency/session guards, late success, SDK validation of raw signed fixture bytes, and a real loopback HTTP boundary using an injected synthetic Stripe adapter. Tests make no network calls to Stripe. The sandbox adapter is real but not verified against a live Bubble editor or external Stripe sandbox. Bubble access required sign-in, so nothing was created in Bubble.

Single process SQLite reference only. Before production: authenticated server-only Bubble workflows with identity binding and authorization, https reverse proxy and rate limits, encrypted secrets and token rotation, database backup/recovery, monitoring/alerts, catalog/time-slot administration, refunds and disputes, retention and privacy review, inventory capacity model and independent security review. Do not use this starter to accept real payments without that additional work.

### Official references
- [Stripe Checkout Sessions create API](https://docs.stripe.com/api/checkout/sessions/create)
- [Stripe Checkout fulfillment](https://docs.stripe.com/checkout/fulfillment)
- [Stripe webhook signature verification](https://docs.stripe.com/webhooks/signature)
- [Bubble API Connector](https://manual.bubble.io/core-resources/api/the-api-connector)
- [Bubble API Connector security](https://manual.bubble.io/help-guides/security/api-security/api-connector-security)
- [Bubble Workflow API](https://manual.bubble.io/help-guides/integrations/api/the-bubble-api/the-workflow-api)

Independent educational build by [Agentic Finance HQ](https://agenticfinancehq.com/). No affiliation with or endorsement by Stripe or Bubble. Pair with the existing [Stripe + Bubble planner](https://agenticfinancehq.com/tools/stripe-bubble-planner).

## Related implementation guides

- [Model reservations and capacity](https://agenticfinancehq.com/resources/build-notes#stripe-custom-objects-reservations)
- [Sell limited-capacity workshops](https://agenticfinancehq.com/resources/build-notes#stripe-payment-links-workshop)
