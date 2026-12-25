// The gateway under pressure: parallel HTTP requests, two separate programs on one database file, lost pages and messages of other products.
import test from 'node:test';
import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {BookingStore} from '../src/store.mjs';
import {createApi} from '../src/server.mjs';
import {sweep} from '../src/sweep.mjs';
const token = 'synthetic_fixture_bubble_token_not_secret';
const page = b => ({id: 'cs_test_' + b.id, object: 'checkout.session', livemode: false, client_reference_id: b.id, metadata: {booking_id: b.id}, mode: 'payment', amount_total: b.amount, currency: b.currency, payment_status: 'unpaid', status: 'open', url: 'https://checkout.stripe.test/x'});
const ask = (url, i) => fetch(url + '/v1/bookings', {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + token}, body: JSON.stringify({member_id: `member-${i}`, slot_id: 'photo-am', request_id: `request-number-${i}`})});
if (process.argv[2] === 'server') { // a separate program
  const store = new BookingStore(process.argv[3]);
  const s = createApi({store, bubbleToken: token, gateway: {create: async b => { await new Promise(r => setTimeout(r, Math.random() * 20)); return page(b); }}}).listen(0, '127.0.0.1', () => process.send(s.address().port));
} else {
  test('100 customers, two separate servers, one database file: exactly one gets the slot', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'race-')), file = join(dir, 'b.sqlite'); new BookingStore(file).db.close();
    const kids = [0, 1].map(() => fork(new URL(import.meta.url), ['server', file], {execArgv: []}));
    try {
      const ports = await Promise.all(kids.map(k => new Promise(r => k.once('message', r))));
      const codes = await Promise.all(Array.from({length: 100}, async (_, i) => (await ask(`http://127.0.0.1:${ports[i % 2]}`, i)).status));
      assert.equal(codes.filter(c => c === 200).length, 1); assert.equal(codes.filter(c => c === 409).length, 99);
    } finally { await Promise.all(kids.map(k => new Promise(r => { k.once('exit', r); k.kill(); }))); rmSync(dir, {recursive: true, force: true}); }
  });
  const held = () => { const store = new BookingStore(':memory:'); return {store, b: store.reserve({owner: 'member-a', slot: 'photo-am', request: 'request-1234567890'})}; };
  const later = b => b.expires + 600, again = store => store.reserve({owner: 'member-b', slot: 'photo-am', request: 'request-0987654321'});
  test('sweep: validation failure does not prove no page existed; hold stays exclusive', async () => { const {store, b} = held(); const e = Object.assign(new Error('past'), {type: 'StripeInvalidRequestError', param: 'expires_at'}); await sweep({store, now: later(b), gateway: {create: async () => { throw e; }}}); assert.equal(store.row(b.id).state, 'held'); assert.throws(() => again(store)); });
  test('sweep never creates again after the safe retry window', async () => { const {store,b}=held(); let calls=0; const result=await sweep({store,now:b.expires+24*3600,gateway:{create:async()=>{calls++;return page(b);}}}); assert.equal(calls,0);assert.equal(result[0].state,'manual_review');assert.equal(store.row(b.id).state,'held');assert.throws(()=>again(store)); });
  test('scheduled sweep without now stops retrying an unbound hold older than 23 hours and logs review', async () => {
    const {store,b}=held();
    store.db.prepare('UPDATE booking SET expires=? WHERE id=?').run(Math.floor(Date.now()/1000)-24*3600,b.id);
    let calls=0; const messages=[]; const original=console.error;
    console.error=(...args)=>messages.push(args.join(' '));
    try {
      const result=await sweep({store,gateway:{create:async()=>{calls++;return page(b);},retrieve:async()=>{calls++;return page(b);}}});
      assert.equal(calls,0);
      assert.deepEqual(result,[{id:b.id,state:'manual_review'}]);
      assert.ok(messages.some(message=>message.includes(b.id)));
      assert.equal(store.row(b.id).state,'held');
      assert.throws(()=>again(store));
    } finally {console.error=original;store.db.close();}
  });
  test('sweep: a page whose answer was lost is found again, and a payment on it counts', async () => { const {store, b} = held(); await sweep({store, now: later(b), gateway: {create: async () => page(b), retrieve: async () => ({...page(b), status: 'complete', payment_status: 'paid'})}}); assert.equal(store.row(b.id).state, 'confirmed'); assert.throws(() => again(store)); });
  test('sweep: a lost “expired” message frees the slot, and Stripe being down frees nothing', async () => { const {store, b} = held(); store.bind(b.id, page(b)); const down = console.error; console.error = () => {}; await sweep({store, now: later(b), gateway: {retrieve: async () => { throw new Error('down'); }}}); console.error = down; assert.equal(store.row(b.id).state, 'held'); await sweep({store, now: later(b), gateway: {retrieve: async () => ({...page(b), status: 'expired'})}}); assert.equal(store.row(b.id).state, 'expired'); });
  test('sweep leaves a hold alone while its page can still be paid', async () => { const {store, b} = held(); assert.deepEqual(await sweep({store, now: b.expires - 60, gateway: {}}), []); assert.equal(store.row(b.id).state, 'held'); });
  test('sweep: a pending payment whose last message was lost is settled too', async () => { const {store, b} = held(); store.bind(b.id, page(b)); store.apply({id: 'evt_1', type: 'checkout.session.completed', livemode: false, data: {object: {...page(b), status: 'complete'}}}); assert.equal(store.row(b.id).state, 'pending'); await sweep({store, now: later(b), gateway: {retrieve: async () => ({...page(b), status: 'complete', payment_status: 'paid'})}}); assert.equal(store.row(b.id).state, 'confirmed'); });
  test('a Checkout session of another product is ignored, not refused', () => { const {store} = held(); assert.deepEqual(store.apply({id: 'evt_x', type: 'checkout.session.completed', livemode: false, data: {object: {id: 'cs_test_shop', object: 'checkout.session', livemode: false, metadata: {}}}}), {ignored: true}); });
}
