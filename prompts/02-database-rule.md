Make our database refuse a second buyer for the same item. First check that our database enforces unique rules. If it does not, stop and say so.

1. Add a table of holds with the item, the customer, a state (held, sold, ended) and the payment page's ID.
2. Add the rule in the database, not in code: among holds that are held or sold, each item appears once. If customers choose a start and an end, use a rule against overlapping times instead (in PostgreSQL, an exclusion constraint).
3. Change the checkout: insert the hold first. Create the payment page only if the insert worked. Save the page's ID on the hold.
4. If the insert is refused, tell the customer that someone is paying right now. Do not create a payment page.
5. Do not free a hold by our own clock. Only the payment company can say that a page has ended.

Write a migration that can be undone. Show me items that are already sold twice in our data before you add the rule, and change none of them. Work on a branch and in test mode. Ask me before anything goes live.
