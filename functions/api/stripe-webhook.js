/* POST /api/stripe-webhook — Stripe tells us a payment completed. Signature-verified; idempotent. */
import { json } from '../lib/util.js';
import { markPaid } from '../lib/orders.js';
import { verifyWebhook } from '../lib/stripe.js';

export async function onRequestPost(context) {
  const { env, request } = context;
  const raw = await request.text();
  if (!(await verifyWebhook(env, raw, request.headers.get('Stripe-Signature')))) return json({ status: 'bad_signature' }, 400);
  let evt; try { evt = JSON.parse(raw); } catch (e) { return json({ status: 'invalid' }, 400); }
  if (evt.type === 'checkout.session.completed' || evt.type === 'checkout.session.async_payment_succeeded') {
    const s = evt.data && evt.data.object;
    if (s && s.payment_status === 'paid' && s.client_reference_id) {
      await markPaid(env, s.client_reference_id, { email: s.customer_details && s.customer_details.email, session: s.id });
    }
  }
  return json({ received: true });
}
