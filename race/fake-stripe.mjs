// A stand-in for four Stripe calls, for tests without an account. It follows Stripe's docs on idempotency keys as read on December 25, 2026:
// same key and same request: the first answer again. Same key, other request: error. Same key while the first is still running: 409.
// It is not Stripe. Run tools/sandbox-key-check.mjs to see what Stripe itself does.
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
const wait = ms => new Promise(r => setTimeout(r, ms));

export class FakeStripe {
  constructor({slow = 5, now = () => Date.now() / 1000} = {}) { this.slow = slow; this.now = now; this.keys = new Map(); this.sessions = new Map(); this.refunds = []; this.calls = 0; }
  async create(body, key) {
    this.calls++;
    const params = new URLSearchParams(body);
    const known = key && this.keys.get(key);
    if (!params.get('line_items[0][price_data][unit_amount]') || !params.get('success_url')) return error(400, 'invalid_request_error', null, 'Missing required param.');
    if (known && known.body !== body) return error(400, 'idempotency_error', null, 'Keys for idempotent requests can only be used with the same parameters they were first used with.');
    if (known && !known.answer) return error(409, 'idempotency_error', 'idempotency_key_in_use', 'There is currently another in-progress request using this Idempotent Key.');
    if (known) return {...known.answer, replayed: true};
    if (Number(params.get('expires_at') ?? 1e12) < this.now() + 1800) return error(400, 'invalid_request_error', null, 'The `expires_at` timestamp must be at least 30 minutes from Checkout Session creation.');
    const entry = {body, answer: null}; if (key) this.keys.set(key, entry);
    await wait(Math.random() * this.slow);
    const id = `cs_test_${randomUUID().replaceAll('-', '')}`;
    const session = {id, object: 'checkout.session', livemode: false, mode: 'payment', status: 'open', payment_status: 'unpaid', url: `https://checkout.stripe.test/${id}`, payment_intent: null,
      client_reference_id: params.get('client_reference_id'), amount_total: Number(params.get('line_items[0][price_data][unit_amount]')), currency: params.get('line_items[0][price_data][currency]'),
      expires_at: Number(params.get('expires_at')) || Math.floor(this.now()) + 86400, metadata: Object.fromEntries([...params].filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v]))};
    this.sessions.set(id, session);
    return entry.answer = {status: 200, body: structuredClone(session)};
  }
  get(id) { const s = this.sessions.get(id); return s ? {status: 200, body: structuredClone(s)} : error(404, 'invalid_request_error', 'resource_missing', 'No such checkout.session'); }
  expire(id) { const s = this.sessions.get(id); if (s?.status !== 'open') return error(400, 'invalid_request_error', null, 'Only Checkout Sessions with a status in ["open"] can be expired.'); s.status = 'expired'; s.url = null; return this.get(id); }
  refund(payment, key) { if (this.refundsFail) return error(402, 'invalid_request_error', 'insufficient_funds', 'Insufficient funds in your Stripe balance to refund this amount.'); const old = this.refunds.find(r => r.key === key); if (old) return {status: 200, body: old}; if (this.refunds.some(r => r.payment === payment)) return error(400, 'invalid_request_error', 'charge_already_refunded', 'Charge has already been refunded.'); const r = {id: `re_${this.refunds.length + 1}`, status: 'succeeded', payment, key}; this.refunds.push(r); return {status: 200, body: r}; }
  /** More than a day later. Stripe may remove labels that are at least 24 hours old. */
  forget() { this.keys.clear(); }
  /** What the customer does on the payment page. */
  pay(id) { const s = this.sessions.get(id); if (s?.status !== 'open') return false; Object.assign(s, {status: 'complete', payment_status: 'paid', payment_intent: `pi_${id.slice(8)}`, url: null}); return true; }
  /** Paid and not given back. */
  get kept() { return this.paid.filter(s => !this.refunds.some(r => r.payment === s.payment_intent)); }
  get paid() { return [...this.sessions.values()].filter(s => s.payment_status === 'paid'); }

  /** The same over HTTP, so that separate programs can hit it at the same time. */
  listen(port = 0) {
    const server = createServer(async (req, res) => {
      let body = ''; for await (const c of req) body += c;
      const [, , , , id, verb] = new URL(req.url, 'http://x').pathname.split('/'); let out;
      if (req.method === 'POST' && verb === 'expire') out = this.expire(id);
      else if (req.method === 'POST' && verb === 'pay') out = {status: this.pay(id) ? 200 : 400, body: {}};
      else if (req.method === 'POST' && !id) out = await this.create(body, req.headers['idempotency-key']);
      else out = this.get(id);
      res.writeHead(out.status, {'content-type': 'application/json', ...(out.replayed ? {'idempotent-replayed': 'true'} : {})}); res.end(JSON.stringify(out.body));
    });
    return new Promise(r => server.listen(port, '127.0.0.1', () => r({url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(d => { server.close(() => d()); server.closeAllConnections(); })})));
  }
}
const error = (status, type, code, message) => ({status, body: {error: {type, ...(code ? {code} : {}), message}}});
