# Stripe + Bubble booking gateway

**Keep two buyers from paying for the same appointment.** An independent, runnable starter for Bubble builders who need exclusive reservations, hosted Checkout and an authoritative payment state. It separates the no-code interface from the small server that owns inventory.

| Use case | What this prevents |
|---|---|
| Photo studio or sports court | Two bookings against the same time slot |
| Equipment rental | Duplicate pickup reservation |
| Paid training workshop | Confirming attendance before a delayed payment succeeds |
| Professional consultation | Releasing an appointment on a browser redirect or failed payment |

![Booking lab](docs/booking-lab.svg)

## Run the interactive lab without accounts
[Open the live, no-credentials booking lab](https://ms1ny-hue.github.io/stripe-bubble-booking-gateway/). You can use it immediately or run the source locally.

Requires Node.js 22.13+, tested on 26.8.1.
```bash
npm ci
npm test
npm run demo
```
Open http://127.0.0.1:8792/. Alternatively open `demo/index.html` in a browser. Select a service, reserve as member A, try the competing member, confirm A, replay the event. Run the delayed-payment and expiration paths. The demo is a browser-only simulation; it calls neither Stripe nor Bubble and its event log is not a ledger.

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

**Failure handling:** A timeout while creating Checkout can mean the provider actually created it. Preserve the hold and retry the same request and Stripe idempotency key; if the retry cannot establish the provider's state, reconcile manually in the sandbox dashboard. Do not release inventory on a local timer, because delayed payment could still succeed. An expired unpaid Stripe event releases a held slot. A pending delayed payment stays reserved until an authoritative outcome. A late payment after release requires staff review. Refunds, disputes and cancellations require separate workflows; they are not treated as automatic release events.

## Tests and scope boundaries
`npm test` runs 14 tests including real on-disk-capable SQLite constraints/transactions, duplicate event IDs, cross-member status access, delayed payment, amount/currency/session guards, late success, SDK validation of raw signed fixture bytes, and a real loopback HTTP boundary using an injected synthetic Stripe adapter. Tests make no network calls to Stripe. The sandbox adapter is real but not verified against a live Bubble editor or external Stripe sandbox. Bubble access required sign-in, so nothing was created in Bubble.

Single process SQLite reference only. Before production: authenticated server-only Bubble workflows with identity binding and authorization, https reverse proxy and rate limits, encrypted secrets and token rotation, database backup/recovery, reconciliation for orphan holds, monitoring/alerts, catalog/time-slot administration, refunds and disputes, retention and privacy review, inventory capacity model and independent security review. Do not use this starter to accept real payments without that additional work.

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
