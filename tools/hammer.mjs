// Presses Buy many times at the same moment, on your own test app, and counts how many customers were let through.
//   npm run hammer -- https://yourapp.bubbleapps.io/version-test/api/1.1/wf/race-test --item ITEM_ID --people 20
// Each request sends {"item": "...", "customer": "race-1"} and so on. A customer is let through when the answer holds a web address (http...).
const [url, ...rest] = process.argv.slice(2), opt = Object.fromEntries(rest.map((a, i) => a.startsWith('--') ? [a.slice(2), rest[i + 1]] : null).filter(Boolean));
const people = Math.min(50, Math.max(2, Number(opt.people ?? 20))), stop = m => { console.error(m); process.exit(2); };
let u; try { u = new URL(url); } catch { stop('Give the address of your own test endpoint first.'); }
const local = ['localhost', '127.0.0.1'].includes(u.hostname);
if (!local && u.protocol !== 'https:') stop('Use https, or an address on this computer.');
if (u.hostname.endsWith('.bubbleapps.io') && !u.pathname.startsWith('/version-')) stop('That is your live app. Use the development version: the address has /version-test/ in it.');
if (!local && !u.pathname.startsWith('/version-') && opt.mine !== 'yes') stop('This sends many requests at once. If this is your own test app, add: --mine yes');
if (!opt.item) stop('Add --item and the ID of a test item that is not sold.');
const headers = {'content-type': 'application/json', ...(process.env.TEST_TOKEN ? {authorization: `Bearer ${process.env.TEST_TOKEN}`} : {})};
const from = performance.now();
const answers = await Promise.all(Array.from({length: people}, async (_, i) => {
  const customer = `race-${i + 1}`, begin = performance.now();
  try { const r = await fetch(u, {method: 'POST', headers, body: JSON.stringify({item: opt.item, customer}), signal: AbortSignal.timeout(60000)}); const text = await r.text(); return {customer, status: r.status, page: text.match(/https?:[^"\s]+/)?.[0]?.replaceAll('\\/', '/'), text, begin, end: performance.now()}; }
  catch (e) { return {customer, status: 'no answer', text: e.name, begin, end: performance.now()}; }
}));
const through = answers.filter(a => a.status === 200 && a.page), pages = new Set(through.map(a => a.page));
const together = Math.max(...answers.map(a => answers.filter(b => b.begin <= a.begin && b.end >= a.begin).length));
console.log(`${people} customers asked. Up to ${together} at the same moment. ${Math.round(performance.now() - from)} ms.`);
for (const [k, v] of Object.entries(Object.groupBy(answers, a => a.status === 200 ? (a.page ? '200, got a payment page' : '200, told no') : String(a.status)))) console.log(`  ${v.length} x ${k}`);
if (!through.length) { console.log('\nNobody got a payment page. Is the item already sold or held? First answer:', answers[0].text.slice(0, 200)); process.exit(1); }
console.log(pages.size === 1 && through.length === 1 ? '\nOne customer got through. Run it again on a fresh item, at least ten times: one good run proves little.' : `\n${through.length} customers got through${pages.size === 1 ? ', all with the same page' : ''}. Your app can sell this item more than once.`);
process.exit(through.length === 1 ? 0 : 1);
