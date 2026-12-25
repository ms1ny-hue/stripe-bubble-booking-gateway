// Two or three customers want the last one. Each design below is the list of steps the app takes for one customer.
// explore() plays every possible order of those steps and counts how the story ends.
// This is a model. It shows what an order of steps allows. It does not measure how often that order happens in your app.

const first = s => s.held === null && s.booked === null;
const no = 'it is taken';
export const DESIGNS = [
  {id: 'look', name: 'Look first', plain: 'Check that it is free, then open the payment page.', steps: [
    (s, me) => first(s) ? 'looks: it is free' : [`looks: ${no}`],
    () => 'gets a Stripe payment page',
    (s, me) => { s.paid.push(me); return 'pays'; },
    (s, me) => { s.booked = me; return 'is written down as the buyer'; }]},
  {id: 'hold', name: 'Write a hold', plain: 'Check, write “held” on it, then open the payment page.', steps: [
    s => first(s) ? 'looks: it is free' : [`looks: ${no}`],
    (s, me) => { s.held = me; return 'writes “held by me” on it'; },
    () => 'gets a Stripe payment page',
    (s, me) => { s.paid.push(me); return 'pays'; }]},
  {id: 'twice', name: 'Check twice', plain: 'Check, write the hold, check that it is still yours, then open the payment page.', steps: [
    s => first(s) ? 'looks: it is free' : [`looks: ${no}`],
    (s, me) => { s.held = me; return 'writes “held by me” on it'; },
    (s, me) => s.held === me ? 'looks again: the hold is mine. Gets a payment page' : [`looks again: someone else has it. Stops`],
    (s, me) => { s.paid.push(me); return 'pays'; }]},
  {id: 'count', name: 'Count in two moves', plain: 'Read a counter, write it back plus 1. Go on only if it says 1.', steps: [
    (s, me) => { s.saw[me] = s.count; return `reads the counter: ${s.count}`; },
    (s, me) => { s.count = s.saw[me] + 1; return `writes ${s.count}`; },
    (s, me) => s.count === 1 ? 'reads 1. Gets a payment page' : [`reads ${s.count}, not 1`, 'back'],
    (s, me) => { s.paid.push(me); return 'pays'; }]},
  {id: 'atomic', name: 'Count in one move', plain: 'The same, but the database adds the 1 itself, in a single move.', steps: [
    (s, me) => { s.count++; return `adds 1. The counter says ${s.count}`; },
    (s, me) => s.count === 1 ? 'reads 1' : [`reads ${s.count}, not 1`, 'back'],
    () => 'gets a Stripe payment page',
    (s, me) => { s.paid.push(me); return 'pays'; }]},
  {id: 'stripe', name: 'Let Stripe hold it', plain: 'Ask Stripe for a payment page with one label per item. Stripe gives out one page.', steps: [
    s => first(s) ? 'looks: it is free' : [`looks: ${no}`],
    (s, me) => { if (s.key !== null) return [`asks Stripe with the item’s label. Refused: the label is in use`]; s.key = me; return 'asks Stripe with the item’s label. Gets the payment page'; },
    (s, me) => { s.paid.push(me); return 'pays'; },
    (s, me) => { s.booked = me; return 'is written down as the buyer'; }]},
  {id: 'rule', name: 'A database that says no', plain: 'Insert the hold into a database that allows one per item.', steps: [
    (s, me) => { if (s.held !== null) return ['tries to insert a hold. The database refuses']; s.held = me; return 'inserts a hold. The database accepts it'; },
    () => 'gets a Stripe payment page',
    (s, me) => { s.paid.push(me); return 'pays'; },
    (s, me) => { s.booked = me; return 'is written down as the buyer'; }]},
];
export const design = id => DESIGNS.find(d => d.id === id);
export const fresh = () => ({held: null, booked: null, key: null, count: 0, saw: {}, paid: []});
export const start = people => ({slot: fresh(), at: Object.fromEntries(people.map(p => [p, 0]))});

/** Plays the next step of one customer. Returns the new situation and a sentence. Does not change the old one. */
export function play(d, situation, me) {
  if (!canMove(d, situation, me)) return null;
  const next = structuredClone(situation);
  if (next.at[me] === 'back') { next.slot.count--; next.at[me] = 'out'; return {next, says: 'takes its 1 back and stops'}; }
  const said = d.steps[next.at[me]](next.slot, me);
  if (Array.isArray(said)) { next.at[me] = said[1] ?? 'out'; return {next, says: said[0]}; }
  next.at[me]++;
  return {next, says: said};
}
export const canMove = (d, situation, me) => situation.at[me] === 'back' || situation.at[me] < d.steps.length;

/** Every possible order. Counts orders, not chances. */
export function explore(d, people = ['Ana', 'Ben']) {
  const seen = new Map();
  const walk = situation => {
    const key = JSON.stringify(situation);
    if (seen.has(key)) return seen.get(key);
    const movers = people.filter(p => canMove(d, situation, p)), sum = {orders: 0, double: 0, one: 0, nobody: 0};
    if (!movers.length) { const n = situation.slot.paid.length; sum.orders = 1; sum[n > 1 ? 'double' : n ? 'one' : 'nobody'] = 1; }
    for (const p of movers) { const r = walk(play(d, situation, p).next); for (const k in sum) sum[k] += r[k]; }
    seen.set(key, sum);
    return sum;
  };
  return walk(start(people));
}

/** One order that ends the wanted way ('double', 'one' or 'nobody'). `skip` gives the next example. */
export function example(d, want, people = ['Ana', 'Ben'], skip = 0) {
  let left = skip, found = null;
  const walk = (situation, story) => {
    if (found) return;
    const movers = people.filter(p => canMove(d, situation, p));
    if (!movers.length) { const n = situation.slot.paid.length, end = n > 1 ? 'double' : n ? 'one' : 'nobody'; if (end === want && left-- === 0) found = {story, paid: situation.slot.paid}; return; }
    // Start with the orders where people take turns. They are the easiest to follow.
    const last = story.at(-1)?.who;
    for (const p of [...movers.filter(m => m !== last), ...movers.filter(m => m === last)]) { const r = play(d, situation, p); walk(r.next, [...story, {who: p, says: r.says}]); }
  };
  walk(start(people), []);
  return found;
}
