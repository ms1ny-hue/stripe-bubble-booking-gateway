// The two scripts, run as separate programs against stand-ins on this computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFile} from 'node:child_process';
import {FakeStripe} from '../race/fake-stripe.mjs';
const run = (file, args = [], env = {}) => new Promise(r => execFile(process.execPath, [new URL(`../tools/${file}`, import.meta.url).pathname, ...args], {env: {PATH: process.env.PATH, ...env}}, (e, out, err) => r({code: e?.code ?? 0, out, err})));
test('stripe-check passes against a Stripe that follows its own docs', async t => { const f = new FakeStripe(), s = await f.listen(); t.after(s.close); const r = await run('stripe-key-check.mjs', [], {STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_TEST_BASE: s.url}); assert.equal(r.code, 0, r.out + r.err); assert.equal([...f.sessions.values()].filter(x => x.status === 'open').length, 0); });
test('stripe-check fails when keys do not hold', async t => { const f = new FakeStripe(), create = f.create.bind(f); f.create = b => create(b); const s = await f.listen(); t.after(s.close); const r = await run('stripe-key-check.mjs', [], {STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_TEST_BASE: s.url}); assert.equal(r.code, 1); assert.match(r.out, /Do not use/); });
test('stripe-check refuses live keys', async () => { for (const k of ['sk_live_x', 'rk_live_x', '']) assert.equal((await run('stripe-key-check.mjs', [], {STRIPE_SECRET_KEY: k})).code, 2); });
const app = safe => { let held = false; return createServer(async (q, r) => { let b = ''; for await (const c of q) b += c; const {customer} = JSON.parse(b), free = !held; if (safe && free) held = true; await new Promise(d => setTimeout(d, 20)); held = true; r.end(JSON.stringify(free ? {response: {go: `https://checkout.stripe.test/${customer}`}} : {response: {no: 'taken'}})); }); };
for (const safe of [true, false]) test(`hammer tells a ${safe ? 'safe' : 'leaky'} app apart`, async t => { const s = app(safe); await new Promise(r => s.listen(0, '127.0.0.1', r)); t.after(() => s.closeAllConnections() ?? s.close()); const r = await run('hammer.mjs', [`http://127.0.0.1:${s.address().port}/x`, '--item', '7']); assert.equal(r.code, safe ? 0 : 1, r.out + r.err); });
test('hammer refuses a live Bubble app and a site it was not told is yours', async () => { for (const u of ['https://a.bubbleapps.io/api/1.1/wf/x', 'https://example.test/x', 'nonsense']) assert.equal((await run('hammer.mjs', [u, '--item', '7'])).code, 2); });
