// The whole sale, with Stripe holding the item: ask, pay, walk away, come back, repeated messages, lost messages, a canceled sale, a day without messages.
// Three workflows do the work, exactly as in docs/one-key-route.md: ask, settle and cancel.
// Every workflow is cut into its single reads and writes, so that others can come in between. check() tries every order.
// It assumes that a refund works. src/one-key.mjs handles refunds that fail, and test/one-key.test.mjs covers them.

export const begin = () => ({
  slot: {bookedBy: null, lastClosed: 'start'},          // the record of the thing you sell
  bookings: [],                                         // one order per try
  sessions: [],                                         // Stripe: payment pages
  keys: {},                                             // Stripe: which label belongs to which order
  running: [],                                          // workflows that have started and not finished
});
const booking = (s, id) => s.bookings[id - 1], session = (s, id) => s.sessions[id - 1];
export const open = s => s.sessions.filter(x => x.status === 'open');
export const paidNow = s => s.sessions.filter(x => x.paid && !x.refunded);
/** Who has it. An order that was canceled does not count, whatever the item's record says. */
export const owner = s => { const id = s.slot.bookedBy; return id && !booking(s, id).canceled ? id : null; };

const SETTLE = [
  (s, r) => { const x = session(s, r.session); r.found = x.status; r.booking = x.booking; if (x.status === 'open') { r.done = 1; return `Your app asks Stripe about page ${x.id}: still open. Nothing to do.`; } return `Your app asks Stripe about page ${x.id}: ${x.status === 'expired' ? 'closed, not paid' : 'paid'}.`; },
  (s, r) => { const b = booking(s, r.booking); r.owner = owner(s); r.lastClosed = s.slot.lastClosed; if (b.canceled) r.found = 'given back'; if (r.early) b.settled = true; return 'Your app reads its own records.'; },
  // Two writes, in this order: the item first, "this order is finished" last. The other way round, someone could skip the order and use the old label.
  (s, r) => { const b = booking(s, r.booking), x = session(s, r.session);
    if (r.found === 'complete') {
      if (r.owner && r.owner !== b.id) { x.refunded = true; b.canceled = true; return `It belongs to someone else. ${b.who} gets the money back.`; }
      const again = s.slot.bookedBy === b.id; s.slot.bookedBy = b.id; return again ? 'Already sold to this customer. Nothing changes.' : `It is sold to ${b.who}.`;
    }
    if (r.lastClosed !== b.after) return 'Things have moved on since. Nothing changes.';
    s.slot.lastClosed = `page ${x.id}`; return `It can be sold again. The next label is “item 7, after page ${x.id}”.`; },
  (s, r) => { booking(s, r.booking).settled = true; r.done = 1; return ''; },
];
/** The steps of each workflow. Each returns a sentence, and moves `run.at` on or ends the run. */
const WORK = {
  ask: [
    // Pages that should be over by now and were never settled: look at them first. Otherwise a label that Stripe has forgotten could be used twice.
    (s, r) => { r.inner ??= null; if (!r.inner) { const b = s.bookings.find(b => b.overdue && !b.settled); if (!b) return ''; r.inner = {session: b.session, at: 0, early: r.early}; }
      const says = SETTLE[r.inner.at](s, r.inner); r.inner.at++; if (r.inner.done) r.inner = null; r.at--; return says; },
    (s, r) => { if (owner(s)) { r.done = 1; return 'Your app looks: it is sold. Stop.'; }
      s.bookings.push({id: s.bookings.length + 1, who: r.who, after: s.slot.lastClosed, session: null, canceled: false, settled: false}); r.booking = s.bookings.length; return `Your app looks: it is not sold. It writes an order for ${r.who}.`; },
    (s, r) => { const b = booking(s, r.booking), key = `item 7, after ${b.after}`, holder = s.keys[key];
      if (holder && holder !== b.id) { b.settled = true; r.done = 1; return `Stripe refuses: ${booking(s, holder).who} already used the label “${key}”.`; }
      s.keys[key] = b.id; s.sessions.push({id: s.sessions.length + 1, booking: b.id, status: 'open', paid: false, refunded: false}); r.session = s.sessions.length; return `Stripe opens payment page ${r.session} for ${r.who}, with the label “${key}”.`; },
    (s, r) => { booking(s, r.booking).session = r.session; r.done = 1; return `Your app saves the page and sends ${r.who} there.`; },
  ],
  settle: SETTLE,
  // The order of these steps matters: the new label first, "canceled" second. The other way round, someone could use the old label in between.
  cancel: [
    (s, r) => { if (s.slot.bookedBy !== r.booking) { r.done = 1; return 'The item has a new buyer already. Leave it alone.'; } const b = booking(s, r.booking), x = s.sessions.find(x => x.booking === b.id); x.refunded = true; r.session = x.id; return `You refund ${b.who}.`; },
    (s, r) => { s.slot.lastClosed = `page ${r.session}`; return `The next label is “item 7, after page ${r.session}”.`; },
    (s, r) => { booking(s, r.booking).canceled = true; return 'The order is marked as canceled, for good.'; },
    (s, r) => { r.done = 1; if (s.slot.bookedBy === r.booking) s.slot.bookedBy = null; return 'It can be sold again.'; },
  ],
};
/** One step of one running workflow. */
export function step(s, i) { const r = s.running[i]; const says = WORK[r.kind][r.at](s, r); r.at++; if (r.done) s.running.splice(i, 1); return says; }
/** Runs a workflow from start to end without anyone coming in between. Used by the playground on the page. */
export function run(s, r) { const says = []; s.running.push({...r, at: 0}); while (s.running.length) says.push(step(s, 0)); return says.filter(Boolean); }
export function pay(s, id) { const x = session(s, id); if (x.status !== 'open') return false; x.status = 'complete'; x.paid = true; return true; }
export function expire(s, id) { const x = session(s, id); if (x.status !== 'open') return false; x.status = 'expired'; return true; }
/** More than a day passes with no message at all. Stripe may have forgotten every label. */
export function day(s) { s.keys = {}; for (const b of s.bookings) if (b.session) b.overdue = true; }

/**
 * Tries every order. asks per customer, settles per payment page, cancellations, days without messages, workflows at the same time.
 * double: at some point two customers have both paid and not been refunded.
 * stuck:  once everything is quiet and every finished page was settled once more, nobody owns the item and still nobody can buy it.
 * wrong:  at that same moment, someone has paid and the item is not theirs.
 */
export function check({people = ['Ana', 'Ben'], asks = 2, settles = 2, cancels = 1, days = 0, atOnce = 3, ownTimer = false, skipOverdue = false, early = false} = {}) {
  const first = {...begin(), used: {asks: Object.fromEntries(people.map(p => [p, 0])), settles: {}, cancels: 0, days: 0}};
  const seen = new Set(), todo = [{s: first, text: JSON.stringify(first), story: null}];
  const result = {situations: 0, double: null, stuck: null, wrong: null};
  const telling = n => { const out = []; for (; n; n = n.story) if (n.says) out.unshift(n.says); return out; };
  const add = (from, says, change) => { const s = JSON.parse(from.text); const more = change(s); const key = JSON.stringify(s); if (seen.has(key)) return; seen.add(key); todo.push({s, text: key, story: from, says: more ?? says}); };
  while (todo.length) {
    const node = todo.pop(), {s} = node; node.s = null; result.situations++;
    if (paidNow(s).length > 1) { result.double ??= telling(node); continue; }
    for (let i = 0; i < s.running.length; i++) add(node, '', n => step(n, i));
    for (const x of open(s)) { add(node, `${booking(s, x.booking).who} pays on page ${x.id}.`, n => { pay(n, x.id); }); add(node, `Stripe closes page ${x.id}.`, n => { expire(n, x.id); }); }
    if (s.running.length < atOnce) {
      for (const who of people) if (s.used.asks[who] < asks) add(node, `${who} presses Buy.`, n => { n.used.asks[who]++; n.running.push({kind: 'ask', who, at: skipOverdue ? 1 : 0, ...(early ? {early} : {})}); });
      for (const x of s.sessions) if (x.status !== 'open' && (s.used.settles[x.id] ?? 0) < settles) add(node, `A message about page ${x.id} arrives.`, n => { n.used.settles[x.id] = (n.used.settles[x.id] ?? 0) + 1; n.running.push({kind: 'settle', session: x.id, at: 0, ...(early ? {early} : {})}); });
      // The classic mistake, to prove that this check can find one: the app frees the item by itself while the payment page is still open.
      if (ownTimer && !s.used.timer && open(s).length) add(node, 'Your app’s own timer frees it.', n => { n.used.timer = 1; n.slot.lastClosed = 'my own timer'; });
      if (s.used.cancels < cancels && owner(s)) add(node, 'The owner cancels the sale.', n => { n.used.cancels++; n.running.push({kind: 'cancel', booking: owner(n), at: 0}); });
    }
    // Workflows and pages end long before a day has passed.
    if (s.used.days < days && !s.running.length && !open(s).length && s.sessions.length) add(node, 'More than a day passes. Stripe forgets the labels.', n => { n.used.days++; day(n); });
    if (!s.running.length && !open(s).length) {
      const end = structuredClone(s);
      for (const x of end.sessions) run(end, {kind: 'settle', session: x.id});
      const paid = paidNow(end);
      if (paid.length === 1 && owner(end) !== paid[0].booking) result.wrong ??= [...telling(node), 'Someone has paid, and the item is not theirs.'];
      if (!paid.length) { const before = end.sessions.length; run(end, {kind: 'ask', who: 'Next', at: 0}); if (end.sessions.length === before) result.stuck ??= [...telling(node), 'Now nobody can buy it.']; }
    }
  }
  return result;
}
