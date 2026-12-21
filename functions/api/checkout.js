/* POST /api/checkout — start a purchase from a signed estimate.
   Body: { token, terms: true, atFaultAck?: true }
   The estimate token was signed by /api/estimate, so price, vehicle and eligibility can't be edited. */
import { json, errorResponse, fail, verifyBlob, PRICE_CENTS } from '../lib/util.js';
import { testPurchaseAllowed } from '../lib/access.js';
import { createOrder, markPaid, updateOrder } from '../lib/orders.js';
import { createCheckoutSession } from '../lib/stripe.js';
import { purchasable, OFFER_MAX_AGE } from './estimate.js';

export async function onRequestPost(context) {
  const { env, request } = context;
  try {
    let body; try { body = await request.json(); } catch (e) { fail(400, 'invalid'); }
    const blob = await verifyBlob(env.ORDER_SIGNING_KEY, body && body.token, OFFER_MAX_AGE);
    if (!blob || !blob.p || !purchasable(blob.est)) fail(400, 'expired');
    if (body.terms !== true) fail(400, 'terms_required');
    if (blob.p.type === 'dv' && blob.p.atFault && body.atFaultAck !== true) fail(400, 'ack_required');

    const bypass = await testPurchaseAllowed(context);
    if (!bypass && !env.STRIPE_SECRET_KEY) fail(503, 'payments_unavailable');

    const p = blob.p;
    const { id, token } = await createOrder(env, {
      type: p.type,
      estimate: { p, est: blob.est, signedAt: blob.iat, terms: { accepted: true, at: new Date().toISOString(), atFaultAck: !!body.atFaultAck } },
    });
    const origin = new URL(request.url).origin;
    const orderUrl = origin + '/order/?id=' + encodeURIComponent(id) + '&t=' + encodeURIComponent(token);

    if (bypass) {
      await markPaid(env, id, { session: 'test-bypass' });
      return json({ status: 'ok', url: orderUrl, id, token, test: true });
    }
    const v = p.vehicle;
    const label = (p.type === 'dv' ? 'Diminished Value Report' : 'Total Loss Valuation Report') + ' — ' + [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ');
    const session = await createCheckoutSession(env, { orderId: id, token, origin, type: p.type, label, priceCents: PRICE_CENTS(env) });
    await updateOrder(env, id, { stripe_session: session.id });
    return json({ status: 'ok', url: session.url, id, token });
  } catch (e) { return errorResponse(e); }
}
