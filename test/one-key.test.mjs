// The one-key route under pressure: real parallel requests over HTTP against a stand-in for Stripe, and a database that is slow, stale and has no locks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {FakeStripe} from '../race/fake-stripe.mjs';
import {ask, settle, cancel, recheck} from '../src/one-key.mjs';
import {check} from '../race/flow.mjs';
import {explore, DESIGNS} from '../race/orders.mjs';
import {crowd} from '../race/crowd.mjs';
const wait = ms => new Promise(r => setTimeout(r, Math.random() * ms));
/** No transactions, no unique fields. Reads and writes land at a random moment. */
class SloppyStore {
  items = new Map([['7', {id: '7', name: 'Table 7, Friday 8 PM', price: 4000, soldTo: null, lastEnded: 'start'}]]); orders = new Map(); n = 0;
  async item(id) { await wait(3); const x = {...this.items.get(id)}; await wait(3); return x; }
  async changeItem(id, c) { await wait(3); Object.assign(this.items.get(id), c); await wait(2); }
  async order(id) { await wait(3); const x = this.orders.get(id); return x && {...x}; }
  async orderWithPage(itemId, after) { await wait(3); const x = [...this.orders.values()].reverse().find(t => t.itemId === itemId && t.after === after && t.session); return x && {...x}; }
  async unfinished(itemId, now) { await wait(3); return [...this.orders.values()].filter(t => t.itemId === itemId && ['asking', 'open', 'refund failed'].includes(t.state) && t.ends < now).map(t => ({...t})); }
  async addOrder(t) { const x = {...t, id: `order_${++this.n}`}; await wait(3); this.orders.set(x.id, x); return {...x}; }
  async changeOrder(id, c) { await wait(3); Object.assign(this.orders.get(id), c); }
}
const http = url => { const call = async (method, path, body, key) => { const r = await fetch(url + path, {method, body, headers: {'content-type': 'application/x-www-form-urlencoded', ...(key ? {'idempotency-key': key} : {})}}); return {status: r.status, body: await r.json()}; };
  return {create: (b, k) => call('POST', '/v1/checkout/sessions', b, k), get: id => call('GET', `/v1/checkout/sessions/${id}`)}; };
async function world(t) { const w = {later: 0, site: 'https://example.test', store: new SloppyStore(), now: () => Math.floor(Date.now() / 1000) + w.later}; const fake = w.fake = new FakeStripe({now: w.now}), net = await fake.listen(); t.after(net.close); w.stripe = {...http(net.url), refund: async (p, k) => fake.refund(p, k)}; return w; }
const many = (n, f) => Promise.all(Array.from({length: n}, (_, i) => f(i)));

test('50 people press Buy at the same moment, 20 times over: one payment page each time', async t => {
  for (let round = 0; round < 20; round++) {
    const w = await world(t);
    const got = await many(50, i => ask(w, {itemId: '7', customer: `c${i}`}));
    assert.equal(got.filter(g => g.go).length, 1); assert.equal(w.fake.sessions.size, 1);
   
  }
});
test('24 busy days: people buy, walk away and press twice, messages repeat, sales are canceled. Never two buyers, and never stuck', async t => {
  let pages = 0;
  const day = async run => {
    const w = await world(t);
    for (let hour = 0; hour < 8; hour++) {
      // No repair in between: messages of the last hour may be lost, and people pressing Buy have to put things right themselves.
      for (let more = 0; more < 4; more++) await many(8, i => ask(w, {itemId: '7', customer: `h${hour}c${i % 6}`}));
      const pages = [...w.fake.sessions.values()].filter(s => s.status === 'open');
      if (!(await w.store.item('7')).soldTo) assert.equal(pages.length, 1, 'one page is open: somebody can buy');
      for (const p of pages) Math.random() < .5 ? w.fake.pay(p.id) : w.fake.expire(p.id);
      // Messages arrive: some twice, some about old pages, while other people press Buy.
      const all = [...w.fake.sessions.keys()];
      await many(6, async i => { await wait(5); return i < 4 ? settle(w, all[Math.floor(Math.random() * all.length)]) : ask(w, {itemId: '7', customer: `late${hour}${i}`}); });
      assert.ok(w.fake.kept.length <= 1, `two buyers on day ${run}`);
      if (!w.fake.kept.length) continue;
      await settle(w, w.fake.kept[0].id);
      assert.equal((await w.store.order((await w.store.item('7')).soldTo)).session, w.fake.kept[0].id);
      if (Math.random() < .6) { assert.equal(await cancel(w, '7', (await w.store.item('7')).soldTo), 'canceled'); assert.equal(w.fake.kept.length, 0); }
    }
    pages += w.fake.sessions.size;
  };
  for (let i = 0; i < 24; i += 8) await many(8, k => day(i + k));
  assert.ok(pages > 48, 'the days were busy');
});
test('the same customer pressing twice, one after the other, gets the same page', async t => { const w = await world(t); const a = await ask(w, {itemId: '7', customer: 'ana'}), b = await ask(w, {itemId: '7', customer: 'ana'}); assert.equal(a.go, b.go); assert.ok((await ask(w, {itemId: '7', customer: 'ben'})).no); });
const start = async t => { const w = await world(t), page = async who => { const r = await ask(w, {itemId: '7', customer: who}); return r.go ? r.go.split('/').at(-1) : r; }; return {w, page}; };
const DAY = 25 * 3600, buyer = async w => { const o = await w.store.order((await w.store.item('7')).soldTo); return o && !o.canceled ? o.customer : null; };
test('a refund that fails: the item stays sold, the extra buyer is not forgotten', async t => {
  const {w, page} = await start(t), a = await page('ana'); w.fake.pay(a); await settle(w, a); w.fake.refundsFail = true;
  assert.equal(await cancel(w, '7', (await w.store.item('7')).soldTo), 'needs a person'); assert.equal(await buyer(w), 'ana'); assert.deepEqual(await page('ben'), {no: 'sold'});
  // An extra paid page, forced from outside. It is tried again until the money is back.
  const extra = await w.store.addOrder({itemId: '7', customer: 'cleo', after: 'elsewhere', ends: 0, state: 'open'}), p = (await w.fake.create(new URLSearchParams({success_url: 'https://x.test', client_reference_id: extra.id, 'line_items[0][price_data][unit_amount]': '4000'}).toString(), 'other')).body.id;
  w.fake.pay(p); assert.equal(await settle(w, p), 'needs a person'); assert.equal((await w.store.order(extra.id)).state, 'refund failed'); w.fake.refundsFail = false; assert.equal(await settle(w, p), 'refunded'); assert.equal(w.fake.kept.length, 1);
});
test('cancel meets a late message: the item can be sold again', async t => {
  const {w, page} = await start(t), a = await page('ana'); w.fake.pay(a); await settle(w, a); const id = (await w.store.item('7')).soldTo;
  await cancel(w, '7', id); await w.store.changeItem('7', {soldTo: id}); // the late write of a settle that had read before the cancel
  const b = await page('ben'); w.fake.pay(b); assert.equal(await settle(w, b), 'sold'); assert.equal(await settle(w, a), 'ended'); assert.equal(await buyer(w), 'ben'); assert.equal(w.fake.kept.length, 1);
});
test('canceling an old order does nothing to the new buyer', async t => { const {w, page} = await start(t), a = await page('ana'); w.fake.pay(a); await settle(w, a); const old = (await w.store.item('7')).soldTo; await cancel(w, '7', old); const b = await page('ben'); w.fake.pay(b); await settle(w, b); assert.equal(await cancel(w, '7', old), 'not the buyer'); assert.equal(await buyer(w), 'ben'); });
for (const how of ['pay', 'expire']) test(`no message at all, more than a day passes, Stripe forgets the labels (${how})`, async t => {
  const {w, page} = await start(t), a = await page('ana'); w.fake[how](a); w.later = DAY; w.fake.forget();
  await many(8, i => ask(w, {itemId: '7', customer: `c${i}`}));
  assert.equal([...w.fake.sessions.values()].filter(s => s.status === 'open').length, how === 'pay' ? 0 : 1); if (how === 'pay') assert.equal(await buyer(w), 'ana');
});
test('Stripe’s answer is lost: the timer finds the page again, and a day later a person is asked', async t => {
  const {w} = await start(t), create = w.stripe.create; w.stripe.create = async (...x) => { await create(...x); throw new Error('connection lost'); };
  await assert.rejects(ask(w, {itemId: '7', customer: 'ana'})); w.stripe.create = create;
  assert.equal((await ask(w, {itemId: '7', customer: 'ben'})).no, 'someone is paying for it right now');
  const [o] = [...w.store.orders.values()]; w.fake.expire([...w.fake.sessions.keys()][0]); w.later = 37 * 60;
  assert.equal(await recheck(w, {...o}), 'ended'); assert.ok((await ask(w, {itemId: '7', customer: 'ben'})).go);
  w.later = 2 * DAY; assert.equal(await recheck(w, {...o, session: undefined}), 'needs a person');
});
test('model: every order of the whole sale, no double sale, nothing stuck, the buyer has the item', () => { const r = check({asks: 1, settles: 2, cancels: 1, atOnce: 3}); assert.equal(r.double, null); assert.equal(r.stuck, null); assert.equal(r.wrong, null); assert.ok(r.situations > 10000); });
test('model: a day without messages is safe, but only when old orders are looked at first, and marked as finished last', () => { assert.ok(check({people: ['Ana', 'Ben', 'Cleo'], asks: 1, settles: 0, cancels: 0, days: 1, atOnce: 2, early: true}).double); const c = {asks: 1, settles: 1, cancels: 1, days: 1, atOnce: 2}, r = check(c); assert.equal(r.double ?? r.stuck ?? r.wrong, null); assert.ok(check({...c, asks: 2, settles: 0, cancels: 0, skipOverdue: true}).double); });
test('model: the same check does find the classic mistake, an app that frees the item on its own timer', () => assert.ok(check({asks: 1, settles: 1, cancels: 0, atOnce: 2, ownTimer: true}).double));
test('orders: only three designs survive every order of three customers', () => assert.deepEqual(DESIGNS.filter(d => !explore(d, ['a', 'b', 'c']).double).map(d => d.id), ['atomic', 'stripe', 'rule']));
test('crowd: one buyer for the two safe designs, more than one for the usual one', async t => { assert.equal((await crowd('stripe', {rounds: 40})).double, 0); assert.equal((await crowd('rule', {rounds: 40})).double, 0); assert.ok((await crowd('look', {rounds: 40})).double > 30); });
