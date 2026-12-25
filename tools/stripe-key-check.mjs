// Does your own Stripe sandbox behave the way the one-key route needs? This asks it. No money moves and no card is used.
//   STRIPE_SECRET_KEY=sk_test_... npm run stripe-check
// It creates two unpaid payment pages in your sandbox and closes them again. Live keys are refused.
const key = process.env.STRIPE_SECRET_KEY ?? '', base = process.env.STRIPE_TEST_BASE ?? 'https://api.stripe.com';
if (!/^(sk|rk)_test_/.test(key)) { console.error('Set STRIPE_SECRET_KEY to a sandbox key (it starts with sk_test_ or rk_test_). Live keys are refused.'); process.exit(2); }
if (base !== 'https://api.stripe.com' && !base.startsWith('http://127.0.0.1:')) { console.error('STRIPE_TEST_BASE may only point at this computer.'); process.exit(2); }
const call = async (path, body, idem) => { const r = await fetch(`${base}/v1/checkout/sessions${path}`, {method: 'POST', body: body ?? '', headers: {authorization: `Bearer ${key}`, 'content-type': 'application/x-www-form-urlencoded', ...(idem ? {'idempotency-key': idem} : {})}, signal: AbortSignal.timeout(30000)}); return {status: r.status, body: await r.json()}; };
const run = `key-check-${Date.now()}`, ends = Math.floor(Date.now() / 1000) + 40 * 60;
const page = (who, extra = {}) => new URLSearchParams({mode: 'payment', client_reference_id: who, expires_at: String(ends), 'payment_method_types[0]': 'card', 'line_items[0][quantity]': '1', 'line_items[0][price_data][currency]': 'usd', 'line_items[0][price_data][unit_amount]': '6000', 'line_items[0][price_data][product_data][name]': 'Key check, not for sale', success_url: 'https://example.com/thanks', ...extra}).toString();
const results = [], say = (ok, text, more = '') => { results.push(ok); console.log(`${ok ? 'yes' : 'NO '}  ${text}${more ? `\n     ${more}` : ''}`); };
const kinds = list => Object.entries(Object.groupBy(list, r => r.status === 200 ? 'got a page' : `${r.status} ${r.body.error?.code ?? r.body.error?.type}`)).map(([k, v]) => `${v.length} x ${k}`).join(', ');

const wrong = await call('', page('customer-0', {expires_at: '1'}), `${run}-after-start`);
if (wrong.status === 401) { console.error('Stripe does not accept this key.'); process.exit(2); }
const crowd = await Promise.all(Array.from({length: 10}, (_, i) => call('', page(`customer-${i + 1}`), `${run}-after-start`)));
const won = crowd.filter(r => r.status === 200);
say(won.length === 1, 'Ten customers ask at the same moment with one key: exactly one gets a payment page', kinds(crowd));
say(wrong.status === 400 && won.length > 0, 'A request with a mistake in it does not use up the key');
if (won.length) {
  const first = won[0].body, who = first.client_reference_id;
  const late = await call('', page('customer-late'), `${run}-after-start`);
  say(late.status !== 200, 'Someone who asks later is refused too', kinds([late]));
  const again = await call('', page(who), `${run}-after-start`);
  say(again.body.id === first.id, 'The winner asks again and gets the same page back');
  const ended = await call(`/${first.id}/expire`);
  say(ended.body.status === 'expired', 'The page can be closed');
  const next = await call('', page('customer-next'), `${run}-after-${first.id}`);
  say(next.status === 200 && next.body.id !== first.id, 'After that, the next key gives the next customer a new page');
  for (const r of [...won.slice(1), next]) if (r.status === 200) await call(`/${r.body.id}/expire`);
}
const good = results.every(Boolean);
console.log(good ? '\nYour sandbox behaves the way the one-key route needs.' : '\nDo not use the one-key route yet. Something above is different from what it needs.');
process.exit(good ? 0 : 1);
