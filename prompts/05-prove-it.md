Try to sell one item twice in our checkout. Test mode only. Never against the live site.

1. 20 customers ask for the same item at the same moment, through the real test address, not by calling the function. Count the payment pages. Repeat 10 times with a fresh item each time.
2. Pay in the last seconds before the page ends, while another customer asks.
3. Deliver Stripe's message twice, an old one again, and one never at all.
4. Cancel a sale while someone else presses the button.
5. Stop the server between "hold" and "payment page". Can the item be sold again later?
6. Let a refund fail. The item must stay sold, and a person must hear about it.
7. Lose every message for more than a day, then let two customers ask.
8. Add the classic mistake on purpose, a timer that frees the item while the page is open, and show that your tests catch it. Then remove it.

Give me a table: the test, what should happen, what happened. Say what you could not test. Do not write "safe" because one run went well.
