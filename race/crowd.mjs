// A crowd for the last one, at the same moment, for each design. A simulation: the database here is a sloppy stand-in, not Bubble or any other product.
// Reads and writes take a random moment, and nothing waits for anyone, which is the situation the designs have to survive.
import {FakeStripe} from './fake-stripe.mjs';
const wait = ms => new Promise(r => setTimeout(r, Math.random() * ms));
class SloppyRecord {
  #now = {held: null, booked: null, count: 0, claimed: null};
  async read() { await wait(4); const copy = {...this.#now}; await wait(4); return copy; }
  async write(change) { await wait(4); Object.assign(this.#now, change); await wait(2); }
  async add(n) { await wait(4); this.#now.count += n; await wait(2); }                          // one move
  async claim(me) { await wait(4); if (this.#now.claimed) return false; this.#now.claimed = me; return true; } // a database with a unique rule
}
const body = me => new URLSearchParams({mode: 'payment', client_reference_id: me, success_url: 'https://example.test/booked', 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': '6000', 'line_items[0][price_data][product_data][name]': 'Order'}).toString();

/** One customer. Returns the payment page they may pay on, or nothing. */
const TRY = {
  async look(slot, page) { if ((await slot.read()).booked) return; return page(); },
  async hold(slot, page, me) { const s = await slot.read(); if (s.booked || s.held) return; await slot.write({held: me}); return page(); },
  async twice(slot, page, me) { const s = await slot.read(); if (s.booked || s.held) return; await slot.write({held: me}); if ((await slot.read()).held !== me) return; return page(); },
  async count(slot, page) { await slot.write({count: (await slot.read()).count + 1}); const n = (await slot.read()).count; if (n === 1) return page(); await slot.write({count: (await slot.read()).count - 1}); },
  async atomic(slot, page) { await slot.add(1); if ((await slot.read()).count === 1) return page(); await slot.add(-1); },
  async stripe(slot, page) { if ((await slot.read()).booked) return; return page('item-1-after-start'); },
  async rule(slot, page, me) { if (!await slot.claim(me)) return; return page(); },
};
export async function round(id, people) {
  const stripe = new FakeStripe(), slot = new SloppyRecord();
  await Promise.all(Array.from({length: people}, async (_, i) => {
    const me = `customer-${i + 1}`; await wait(3);
    const answer = await TRY[id](slot, key => stripe.create(body(me), key), me);
    if (answer?.status !== 200) return;
    await wait(20);
    if (stripe.pay(answer.body.id)) await slot.write({booked: me});
  }));
  return stripe.paid.length;
}
export async function crowd(id, {people = 20, rounds = 200} = {}) {
  const paid = [];
  while (paid.length < rounds) paid.push(...await Promise.all(Array.from({length: Math.min(20, rounds - paid.length)}, () => round(id, people))));
  return {id, people, rounds, double: paid.filter(n => n > 1).length, nobody: paid.filter(n => n === 0).length, most: Math.max(...paid)};
}
