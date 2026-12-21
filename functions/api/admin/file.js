/* GET /api/admin/file?key=orders/… — view an uploaded document or photo. */
import { errorResponse, fail } from '../../lib/util.js';
import { requireAdmin } from '../../lib/access.js';

export async function onRequestGet(context) {
  try {
    await requireAdmin(context);
    const key = new URL(context.request.url).searchParams.get('key') || '';
    if (!/^orders\/AV\d{6}-[A-Z0-9X]+\/(photo|estimate|letter)\/[\w-]+\.(pdf|jpg|png|webp)$/.test(key)) fail(400, 'invalid');
    if (!context.env.FILES) fail(503, 'unavailable');
    const obj = await context.env.FILES.get(key);
    if (!obj) fail(404, 'not_found');
    return new Response(obj.body, { headers: { 'Content-Type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'application/octet-stream', 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff' } });
  } catch (e) { return errorResponse(e); }
}
