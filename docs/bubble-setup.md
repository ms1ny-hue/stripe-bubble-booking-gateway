# Set up the Bubble frontend

The gateway owns reservation truth. Bubble owns the interface and authenticated member session. This is a reference configuration, not an exported Bubble application.

1. Build a Bubble page for a catalog/repeating group of slots. Store opaque booking IDs in a private BookingReference data type related to Current User. Apply a privacy rule allowing only the related user to find/read a reference; no public search, no user-editable owner field.
2. Install Bubble's official API Connector plugin. Add a new API called Booking Gateway. Choose private key in header authentication, header name Authorization, value Bearer followed by your gateway token. Mark static authorization and any secret parameters private. Bubble's private keys belong in the server-side connector, not option sets, URL parameters, custom states or frontend-embedded scripts. Do not enable browser-direct calls.
3. Add the following calls. Use public HTTPS gateway origin when testing from Bubble. Use synthetic Initialization values only. The connector sends requests from Bubble's servers; the local gateway bind address is deliberately not accessible from the public internet.

| Call | Verb and route | Use as | Initialization data |
|---|---|---|---|
| List slots | GET /v1/slots | Data | None |
| Start booking | POST /v1/bookings | Action | JSON below |
| Read booking status | POST /v1/booking-status | Action or Data | JSON below |

Set Content-Type to application/json for both POST calls. Dynamic parameters are bracketed in Bubble JSON body definitions:

```json
{"member_id":"<member_id>","slot_id":"<slot_id>","request_id":"<request_id>"}
```
For status:
```json
{"member_id":"<member_id>","booking_id":"<booking_id>"}
```

4. The start action must be restricted to authenticated Current User. Pass Current User's opaque unique ID from server-side workflow logic, not a text input or URL param. Derive slot from selected catalog item. Create a durable unique request ID from a server-created BookingReference's unique ID. Persist it before calling the gateway; reuse that ID on retry. Do not regenerate it after a network timeout.
5. Invoke the API Connector action. Save its returned booking_id to that member's BookingReference. If the response contains a checkout_url, navigate to the returned hosted Stripe URL. If a response is 503, retain the current request ID and retry with the same ID; if 409 slot taken, refresh available slots and choose another. Do not bypass these responses or attempt different request IDs for the same hold.
6. Set fixed return pages booking-success and booking-cancel under RETURN_BASE_URL. On either page show the member's latest authorized BookingReference. Invoke Read booking status with Current User and stored booking ID. Ignore session_id from query string as a payment signal. Render state: held (awaiting payment), pending (payment processing), confirmed, expired, failed, review. Poll sparingly, stop on terminal state. Confirmed is the only state permitting fulfillment.
7. Use a separate backend workflow for any appointment notification. Deduplicate it using booking_id and your own delivery record; never send it from a redirect or from a pending state. This adapter does not send emails or invoke Bubble from the webhook; the authenticated UI pulls status.
8. Before any production change, ensure the gateway token and Stripe credentials are environment specific, the gateway enforces rate limiting, the Bubble server-only identity mapping cannot be invoked by unauthenticated users, TLS is valid, the server has a durable backed-up database, and staff can reconcile unknown/late payment conditions.

## Local tests vs Bubble integration
The repository tests the API boundary with a synthetic connector client; no Bubble project was created and no real Bubble server-side call was made. Bubble project plan, plugin availability and deployment eligibility must be verified separately in your own account. The [live planner](https://agenticfinancehq.com/tools/stripe-bubble-planner) helps choose the setup.
