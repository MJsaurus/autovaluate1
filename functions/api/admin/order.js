/* /api/admin/order?id=…
   GET  → everything about one order (intake, files, AI review, figures, flags)
   POST → { action: 'approve' } | { action: 'needs_info', message } | { action: 'rerun', from: 'comps'|'documents'|'photos'|'report' }
          | { action: 'continue' } (run the next pending step) */
import { json, errorResponse, fail } from '../../lib/util.js';
import { requireAdmin } from '../../lib/access.js';
import { getOrder, updateOrder, intakeMissing } from '../../lib/orders.js';
import { runNextStep, resetFrom, STEPS } from '../../lib/pipeline.js';

export async function onRequestGet(context) {
  try {
    await requireAdmin(context);
    const o = await getOrder(context.env, new URL(context.request.url).searchParams.get('id'));
    if (!o) fail(404, 'not_found');
    const { token_hash, ...safe } = o;
    if (safe.ai && safe.ai.sel) safe.ai = { ...safe.ai, sel: { count: safe.ai.sel.count, basis: safe.ai.sel.basis, step: safe.ai.sel.step } };
    safe.missing = intakeMissing(o);
    return json({ status: 'ok', order: safe });
  } catch (e) { return errorResponse(e); }
}

export async function onRequestPost(context) {
  try {
    const admin = await requireAdmin(context);
    const env = context.env;
    const o = await getOrder(env, new URL(context.request.url).searchParams.get('id'));
    if (!o) fail(404, 'not_found');
    let body; try { body = await context.request.json(); } catch (e) { fail(400, 'invalid'); }

    if (body.action === 'approve') {
      if (o.status !== 'review' || !o.report || o.report.status !== 'ok') fail(409, 'not_ready');
      await updateOrder(env, o.id, { status: 'approved', approved_at: new Date().toISOString(), error: null,
        report: { ...o.report, approvedBy: admin.email } });
      return json({ status: 'ok' });
    }
    if (body.action === 'needs_info') {
      const message = String(body.message || '').trim().slice(0, 1000);
      if (!message) fail(400, 'message_required');
      await updateOrder(env, o.id, { status: 'needs_info', intake: { ...(o.intake || {}), adminMessage: message } });
      return json({ status: 'ok' });
    }
    if (body.action === 'rerun') {
      if (!STEPS.includes(body.from)) fail(400, 'invalid');
      if (o.status === 'approved') fail(409, 'already_approved');
      await resetFrom(env, o, body.from);
      return json({ status: 'ok' });
    }
    if (body.action === 'continue') {
      if (o.status === 'failed') await updateOrder(env, o.id, { status: 'processing', error: null });
      const r = await runNextStep(context, o.id);
      return json({ status: r.status, done: !!r.done, step: r.step || null, code: r.code || null });
    }
    fail(400, 'invalid');
  } catch (e) { return errorResponse(e); }
}
