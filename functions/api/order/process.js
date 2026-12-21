/* POST /api/order/process?id=…&t=… — runs the next production step for a submitted order.
   The order page calls this repeatedly until done. */
import { json, errorResponse } from '../../lib/util.js';
import { getOrderForCustomer } from '../../lib/orders.js';
import { runNextStep } from '../../lib/pipeline.js';

export async function onRequestPost(context) {
  try {
    const u = new URL(context.request.url);
    const o = await getOrderForCustomer(context.env, u.searchParams.get('id'), u.searchParams.get('t'));
    const r = await runNextStep(context, o.id);
    // The customer only needs to know whether to keep waiting.
    return json({ status: r.status, done: !!r.done, step: r.step || null });
  } catch (e) { return errorResponse(e); }
}
