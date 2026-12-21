/* GET /api/admin/orders?status=review,processing… — order queue for the appraiser. */
import { json, errorResponse } from '../../lib/util.js';
import { requireAdmin } from '../../lib/access.js';
import { listOrders } from '../../lib/orders.js';

const sev = (f) => (f && typeof f === 'object' && f.severity) || 'medium';
const countFlags = (flags) => ({ high: flags.filter((f) => sev(f) === 'high').length, medium: flags.filter((f) => sev(f) === 'medium').length, low: flags.filter((f) => sev(f) === 'low').length });

export async function onRequestGet(context) {
  try {
    await requireAdmin(context);
    const s = new URL(context.request.url).searchParams.get('status');
    const statuses = s ? s.split(',').filter((x) => /^[a-z_]+$/.test(x)) : null;
    const orders = await listOrders(context.env, statuses, 200);
    return json({ status: 'ok', orders: orders.map((o) => {
      const v = (o.estimate && o.estimate.p && o.estimate.p.vehicle) || {};
      return {
        id: o.id, status: o.status, type: o.type, created_at: o.created_at, updated_at: o.updated_at,
        name: o.name, email: o.email, vehicle: [v.year, v.make, v.model, v.trim].filter(Boolean).join(' '),
        value: o.report ? (o.type === 'dv' ? o.report.dv : o.report.gap) : null, flags: countFlags(o.flags), error: o.error,
      };
    }) });
  } catch (e) { return errorResponse(e); }
}
