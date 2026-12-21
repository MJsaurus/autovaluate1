/* GET /api/admin/report?id=… — the draft report exactly as the customer will see it (watermarked until approved). */
import { errorResponse, fail } from '../../lib/util.js';
import { requireAdmin } from '../../lib/access.js';
import { getOrder } from '../../lib/orders.js';
import { renderReport } from '../../lib/report.js';

export async function onRequestGet(context) {
  try {
    await requireAdmin(context);
    const o = await getOrder(context.env, new URL(context.request.url).searchParams.get('id'));
    if (!o || !o.report || o.report.status !== 'ok') fail(404, 'not_found');
    const html = renderReport(o.report, { appraiser: context.env.APPRAISER_NAME || 'AutoValuate Appraiser', approval: o.approved_at, draft: !o.approved_at });
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store' } });
  } catch (e) { return errorResponse(e); }
}
