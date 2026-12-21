/* /api/order?id=…&t=…
   GET  → order status and what's still needed (customer's private link)
   POST → { action: 'save', name, email, dateOfLoss, vin, insurer, claimNumber }
          { action: 'submit' }  (locks the intake and queues processing) */
import { json, errorResponse, fail } from '../../lib/util.js';
import { getOrderForCustomer, updateOrder, publicOrder, intakeMissing, markPaid } from '../../lib/orders.js';
import { getCheckoutSession } from '../../lib/stripe.js';
import { resetFrom } from '../../lib/pipeline.js';

const params = (request) => { const u = new URL(request.url); return { id: u.searchParams.get('id'), t: u.searchParams.get('t') }; };

export async function onRequestGet(context) {
  const { env, request } = context;
  try {
    const { id, t } = params(request);
    let o = await getOrderForCustomer(env, id, t);
    // Don't wait on the webhook: confirm directly with Stripe when we return from checkout.
    if (o.status === 'pending_payment' && o.stripe_session && env.STRIPE_SECRET_KEY && o.stripe_session !== 'test-bypass') {
      try {
        const s = await getCheckoutSession(env, o.stripe_session);
        if (s.payment_status === 'paid' && s.client_reference_id === o.id) {
          await markPaid(env, o.id, { email: s.customer_details && s.customer_details.email, session: s.id });
          o = await getOrderForCustomer(env, id, t);
        }
      } catch (e) { /* webhook will catch up */ }
    }
    const out = publicOrder(o);
    if (!o.intake && o.email) out.intake = { email: o.email };
    return json({ status: 'ok', order: out });
  } catch (e) { return errorResponse(e); }
}

const VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

export async function onRequestPost(context) {
  const { env, request } = context;
  try {
    const { id, t } = params(request);
    const o = await getOrderForCustomer(env, id, t);
    let body; try { body = await request.json(); } catch (e) { fail(400, 'invalid'); }
    if (!['paid', 'needs_info'].includes(o.status) || (o.submitted_at && o.status !== 'needs_info')) fail(409, 'locked');

    if (body.action === 'save') {
      const it = {
        name: clean(body.name, 120),
        email: clean(body.email, 200).toLowerCase(),
        dateOfLoss: clean(body.dateOfLoss, 10),
        vin: clean(body.vin, 17).toUpperCase(),
        insurer: clean(body.insurer, 120),
        claimNumber: clean(body.claimNumber, 60),
      };
      const errors = {};
      if (!it.name) errors.name = 'required';
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(it.email)) errors.email = 'invalid';
      const d = Date.parse(it.dateOfLoss);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(it.dateOfLoss) || !(d <= Date.now()) || d < Date.parse('2015-01-01')) errors.dateOfLoss = 'invalid';
      if (!VIN_RE.test(it.vin)) errors.vin = 'invalid';
      if (Object.keys(errors).length) return json({ status: 'invalid', errors }, 400);
      await updateOrder(env, o.id, { intake: { ...it, adminMessage: (o.intake || {}).adminMessage || undefined }, name: it.name, email: it.email });
      const fresh = await getOrderForCustomer(env, id, t);
      return json({ status: 'ok', order: publicOrder(fresh) });
    }

    if (body.action === 'submit') {
      const missing = intakeMissing(o);
      if (missing.length) return json({ status: 'incomplete', missing }, 400);
      if (o.status === 'needs_info') await resetFrom(env, o, 'documents'); // re-read the new documents
      await updateOrder(env, o.id, { status: 'processing', submitted_at: new Date().toISOString(), error: null });
      return json({ status: 'ok' });
    }
    fail(400, 'invalid');
  } catch (e) { return errorResponse(e); }
}
