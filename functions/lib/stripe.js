/* Stripe Checkout (hosted payment page) via Stripe's REST API. Card data never touches our site.
   Needs STRIPE_SECRET_KEY (sk_test_… while testing) and, for the webhook, STRIPE_WEBHOOK_SECRET. */
import { hmacHex, timingSafeEqual } from './util.js';

const API = 'https://api.stripe.com/v1';

function form(obj, prefix, out) {
  out = out || new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    const key = prefix ? prefix + '[' + k + ']' : k;
    if (typeof v === 'object') form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function stripe(env, method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: { Authorization: 'Bearer ' + env.STRIPE_SECRET_KEY, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body ? form(body).toString() : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error('Stripe ' + r.status + ' ' + ((data.error && data.error.message) || '')); e.status = r.status; throw e; }
  return data;
}

export async function createCheckoutSession(env, { orderId, token, origin, type, label, priceCents }) {
  const q = 'id=' + encodeURIComponent(orderId) + '&t=' + encodeURIComponent(token);
  return stripe(env, 'POST', '/checkout/sessions', {
    mode: 'payment',
    client_reference_id: orderId,
    success_url: origin + '/order/?' + q + '&paid=1',
    cancel_url: origin + '/estimate/?type=' + type + '&canceled=1',
    metadata: { order_id: orderId },
    payment_intent_data: { metadata: { order_id: orderId } },
    line_items: { 0: { quantity: 1, price_data: { currency: 'usd', unit_amount: priceCents, product_data: { name: label } } } },
  });
}

export async function getCheckoutSession(env, id) {
  return stripe(env, 'GET', '/checkout/sessions/' + encodeURIComponent(id));
}

/* Verify the Stripe-Signature header against the raw body (tolerance 5 minutes). */
export async function verifyWebhook(env, rawBody, header) {
  if (!env.STRIPE_WEBHOOK_SECRET || !header) return false;
  const parts = Object.create(null); const sigs = [];
  for (const kv of header.split(',')) {
    const [k, v] = kv.split('=');
    if (k === 'v1') sigs.push(v); else parts[k] = v;
  }
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const expected = await hmacHex(env.STRIPE_WEBHOOK_SECRET, t + '.' + rawBody);
  return sigs.some((s) => timingSafeEqual(s, expected));
}
