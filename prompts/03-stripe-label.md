> Offline simulation only. Do not implement this as a checkout lock or run it against live Stripe, even if the mock or sandbox test passes. Use a transactional inventory store for real reservations.

Use Stripe's idempotency key so that only one customer at a time can get a payment page for an item. Use this only if our database cannot enforce "one per item". Work in a Stripe sandbox.

First read https://docs.stripe.com/api/idempotent_requests and tell me if anything there no longer fits this plan.

1. Give each item two fields: sold_to, and last_ended, which starts as "start".
2. When a customer presses the button and sold_to is empty, save an order with a copy of last_ended (call it after) and an end time 35 minutes from now.
3. Create a Checkout Session with the key "<item id>-after-<after>". Put the order's ID in client_reference_id, so that two customers never send the same request. Send the saved end time as expires_at. Cards and wallets only.
4. A page came back: save its ID and address, and send the customer there. An error came back: find the order that has the page for this key, ask Stripe about that page, and tell this customer that someone is paying right now.
5. Never make up a new key to get around a refusal. The refusal is the lock.

Do not write code that frees an item yet. That is the next prompt.
