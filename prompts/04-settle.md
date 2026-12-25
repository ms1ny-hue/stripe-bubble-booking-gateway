> Offline experiment for the one-label model. Do not use it to release production inventory or issue real refunds. In the transactional gateway, unknown session state requires manual reconciliation.

Write one function, settle(session ID), that decides what happened to a payment page. Everything that changes an item goes through it.

1. Ask Stripe for the session. Never act on the content of a message or a web address.
2. open: do nothing.
3. complete and paid: if the item has no buyer, or this order is the buyer, record the sale. If another order is the buyer, refund this payment with the key "refund-<session ID>". Mark the order refunded only if the refund succeeded or is pending. Otherwise tell a person.
4. expired: only if the item's last_ended still equals the order's "after", set last_ended to this session ID. After that, mark the order ended. (With the database rule instead: end this hold.)
5. If the order was canceled or refunded before, never sell it again. Keep "canceled" as its own field that this function never sets back. An item whose buyer is a canceled order has no buyer.

Call it from three places: Stripe's webhook, the thank-you page, and a job that runs two minutes after a page should have ended. It must be safe to call twice, late, or at the same time. Before the checkout opens a new page, let it settle every old order of that item that nobody heard back about.

Add a cancel button for staff. It works only if this order is the buyer now. In this order: refund, and stop if that fails; set last_ended to that session; mark the order canceled; empty the buyer.

Work in a sandbox. Ask me before you refund or change anything real.
