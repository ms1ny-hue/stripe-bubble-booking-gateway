// npm run race: every order of two and three customers, a crowd of 20, and the whole booking with everything that can go wrong.
import {DESIGNS, explore} from './orders.mjs';
import {crowd} from './crowd.mjs';
import {check} from './flow.mjs';
const n = x => x.toLocaleString('en-US'), pad = (x, w) => String(x).padEnd(w);
console.log('\n1. Every possible order. How many end with two people paying for the last one?\n');
console.log(pad('', 24) + pad('2 customers', 18) + '3 customers');
for (const d of DESIGNS) { const [a, b] = [explore(d), explore(d, ['Ana', 'Ben', 'Cleo'])]; console.log(pad(d.name, 24) + pad(`${n(a.double)} of ${n(a.orders)}`, 18) + `${n(b.double)} of ${n(b.orders)}`); }
console.log('\n2. A crowd of 20 for the last one, 200 times. A simulation with a sloppy stand-in for the database and for Stripe.\n');
console.log(pad('', 24) + pad('double paid', 18) + pad('nobody got it', 18) + 'most payments');
for (const r of await Promise.all(DESIGNS.map(d => crowd(d.id)))) console.log(pad(DESIGNS.find(d => d.id === r.id).name, 24) + pad(`${r.double} of ${r.rounds}`, 18) + pad(r.nobody, 18) + r.most);
console.log('\n3. The whole sale, with Stripe holding the item. Walk-aways, repeated and late messages, one canceled sale, a day without any message.\n');
const flow = check({asks: 1, settles: 2, cancels: 1, atOnce: 3}), more = check({asks: 1, settles: 1, cancels: 1, days: 1, atOnce: 2}), broken = check({asks: 1, settles: 1, cancels: 0, atOnce: 2, ownTimer: true});
for (const r of [flow, more]) console.log(`${n(r.situations)} situations tried. Two customers paid: ${r.double ? 'YES' : 'never'}. Stuck for good: ${r.stuck ? 'YES' : 'never'}. Paid but not theirs: ${r.wrong ? 'YES' : 'never'}.`);
console.log(`\nWith one classic mistake added, an app that frees the item on its own timer: ${broken.double ? 'two customers paid. This is how:' : 'nothing found'}\n  ${broken.double?.join('\n  ')}\n`);
