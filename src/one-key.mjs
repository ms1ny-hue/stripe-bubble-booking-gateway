// EXPERIMENTAL OFFLINE MODEL ONLY. Stripe idempotency is a retry mechanism, not a documented inventory lock.
// Do not use this module to accept bookings or payments.
// Every item has one label at a time. Only one customer can get a payment page with it. The next label exists once that page has ended.
// `store` is any database, even one with no locks and no unique fields. `stripe` needs create, get and refund.
// This uses Stripe's idempotency keys for something Stripe does not describe. Run `npm run stripe-check` on your own sandbox first.
const MINUTES = 35; // Stripe allows 30 minutes to 24 hours. 35 leaves room for a slow request.
const LABEL_IS_SAFE = 23 * 3600; // Stripe keeps a label for at least 24 hours
const clock = () => Math.floor(Date.now() / 1000);

/** Who has it. An order that was canceled does not count, whatever the item's record says. */
const owner = async (store, item) => { const t = item.soldTo && await store.order(item.soldTo); return t && !t.canceled ? t : null; };

/** A customer presses Buy. Returns {go: url}, or {no: reason}. */
export async function ask(shop, {itemId, customer}, again = true) {
  const {store, stripe, now = clock} = shop;
  // 1. Orders whose page should be over by now, and nobody told us how it ended.
  for (const t of await store.unfinished(itemId, now())) if (await recheck(shop, t) === 'needs a person') return {no: 'we are checking something first', alert: t.id};
  // 2. Is it sold?
  const item = await store.item(itemId);
  if (await owner(store, item)) return {no: 'sold'};
  // 3. Write the order first, with everything the request needs. Then ask Stripe.
  const at = now(), t = await store.addOrder({itemId, customer, name: item.name, price: item.price, after: item.lastEnded, at, ends: at + MINUTES * 60, state: 'asking', canceled: false});
  const answer = await open(shop, t);
  if (answer.status === 200) { await store.changeOrder(t.id, {state: 'open', session: answer.body.id, url: answer.body.url}); return {go: answer.body.url}; }
  if (!refused(answer)) return {no: 'something went wrong', error: answer.body.error}; // a mistake in the request, or Stripe is down
  await store.changeOrder(t.id, {state: 'refused'});
  // 4. Refused: someone else has this label. Look at their page. It may be over, and we missed the message.
  const holder = await store.orderWithPage(itemId, t.after);
  if (holder) {
    const found = await settle(shop, holder.session);
    if (found === 'open' && holder.customer === customer) return {go: holder.url}; // it is this customer's own page
    if (found !== 'open' && again) return ask(shop, {itemId, customer}, false);
  }
  return {no: 'someone is paying for it right now'};
}

/** A page may have ended. Called by Stripe's message, by the thank-you page and by a timer. Safe to call twice, late, or for nothing. */
export async function settle({store, stripe}, sessionId) {
  const {status, body: page} = await stripe.get(sessionId); // never trust the message, always ask Stripe
  if (status !== 200) throw new Error(`Stripe did not answer for ${sessionId}`);
  if (page.status === 'open') return 'open';
  const t = await store.order(page.client_reference_id);
  if (!t) return 'not ours';
  const item = await store.item(t.itemId), has = await owner(store, item);
  if (page.status === 'complete' && !t.canceled) {
    if (page.payment_status !== 'paid') return 'waiting for the money';
    if (has && has.id !== t.id) return await giveBack({store, stripe}, t, page) ? 'refunded' : 'needs a person';
    await store.changeItem(t.itemId, {soldTo: t.id}); await store.changeOrder(t.id, {state: 'sold', session: sessionId}); return 'sold';
  }
  // The item first, the order last. The other way round, someone could skip this order in step 1 of ask() and still use the old label.
  if (item.lastEnded === t.after) await store.changeItem(t.itemId, {lastEnded: sessionId}); // now, and only now, there is a new label
  if (!t.canceled) await store.changeOrder(t.id, {state: 'ended', session: sessionId});
  return 'ended';
}

/** You cancel a sale. If the refund does not work, nothing else changes. */
export async function cancel(shop, itemId, orderId) {
  const {store, stripe} = shop, item = await store.item(itemId), t = await owner(store, item);
  if (!t || t.id !== orderId) return 'not the buyer';
  const {body: page} = await stripe.get(t.session);
  if (!await refund(stripe, page)) return 'needs a person';
  // The new label first, "canceled" second. The other way round, someone could use the old label in between.
  await store.changeItem(itemId, {lastEnded: t.session});
  await store.changeOrder(t.id, {canceled: true, state: 'canceled'});
  await store.changeItem(itemId, {soldTo: null});
  return 'canceled';
}

/** For the timer, 37 minutes after an order was written, and for step 1 above. */
export async function recheck(shop, t) {
  const {store, now = clock} = shop;
  if (t.session) return settle(shop, t.session);
  // Stripe's answer never reached us. Ask the same question again, with the same label. If the page exists, Stripe answers with it.
  // If it never did, Stripe refuses, because the end time is in the past by now.
  if (now() - t.at > LABEL_IS_SAFE) return 'needs a person';
  const answer = await open(shop, t);
  if (answer.status === 200) { await store.changeOrder(t.id, {session: answer.body.id, url: answer.body.url}); return settle(shop, answer.body.id); }
  if (answer.status >= 500) return 'needs a person';
  await store.changeOrder(t.id, {state: refused(answer) ? 'refused' : 'never opened'});
  return 'ended';
}

const refused = a => a.status === 409 || a.body.error?.type === 'idempotency_error';
/** pending counts: the money is on its way back. */
async function refund(stripe, page) { const r = await stripe.refund(page.payment_intent, `refund-${page.id}`); return r.body.error?.code === 'charge_already_refunded' || (r.status === 200 && ['succeeded', 'pending'].includes(r.body.status)); }
async function giveBack({store, stripe}, t, page) { const ok = await refund(stripe, page); await store.changeOrder(t.id, ok ? {canceled: true, state: 'refunded', session: page.id} : {state: 'refund failed', session: page.id}); return ok; }
const open = ({stripe, site}, t) => stripe.create(new URLSearchParams({
  mode: 'payment', client_reference_id: t.id, expires_at: String(t.ends), 'payment_method_types[0]': 'card',
  'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': String(t.price), 'line_items[0][price_data][product_data][name]': t.name,
  success_url: `${site}/thanks?session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${site}/`,
}).toString(), `item-${t.itemId}-after-${t.after}`);
