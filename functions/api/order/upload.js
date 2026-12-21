/* /api/order/upload?id=…&t=…&kind=photo|estimate|letter
   POST   raw file body (Content-Type + X-File-Name headers) → stored in R2
   DELETE &key=… → removes one of the order's uploads
   Photos arrive already resized to JPEG by the browser. */
import { json, errorResponse, fail, randomToken } from '../../lib/util.js';
import { getOrderForCustomer, updateOrder, publicOrder } from '../../lib/orders.js';

const LIMITS = {
  photo: { max: 15, types: ['image/jpeg', 'image/png', 'image/webp'], bytes: 5 * 1024 * 1024 },
  estimate: { max: 8, types: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'], bytes: 20 * 1024 * 1024 },
  letter: { max: 8, types: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'], bytes: 20 * 1024 * 1024 },
};
const EXT = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

function sniff(buf) {
  const b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'application/pdf';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

async function load(context) {
  const { env, request } = context;
  if (!env.FILES) fail(503, 'unavailable');
  const u = new URL(request.url);
  const o = await getOrderForCustomer(env, u.searchParams.get('id'), u.searchParams.get('t'));
  const editable = o.status === 'needs_info' || (o.status === 'paid' && !o.submitted_at);
  if (!editable) fail(409, 'locked');
  return { o, u };
}

export async function onRequestPost(context) {
  try {
    const { o, u } = await load(context);
    const kind = u.searchParams.get('kind');
    const lim = LIMITS[kind]; if (!lim) fail(400, 'invalid');
    if (o.files.filter((f) => f.kind === kind).length >= lim.max) fail(400, 'too_many');
    const len = Number(context.request.headers.get('Content-Length') || 0);
    if (len > lim.bytes) fail(413, 'too_large');
    const buf = await context.request.arrayBuffer();
    if (!buf.byteLength) fail(400, 'empty');
    if (buf.byteLength > lim.bytes) fail(413, 'too_large');
    const type = sniff(buf);
    if (!type || !lim.types.includes(type)) fail(415, 'unsupported');
    const name = String(context.request.headers.get('X-File-Name') || kind).replace(/[^\w .()-]/g, '').slice(0, 80) || kind;
    const key = 'orders/' + o.id + '/' + kind + '/' + randomToken(9) + '.' + EXT[type];
    await context.env.FILES.put(key, buf, { httpMetadata: { contentType: type } });
    const files = o.files.concat([{ key, kind, name, type, size: buf.byteLength, at: new Date().toISOString() }]);
    await updateOrder(context.env, o.id, { files });
    return json({ status: 'ok', order: publicOrder({ ...o, files }) });
  } catch (e) { return errorResponse(e); }
}

export async function onRequestDelete(context) {
  try {
    const { o, u } = await load(context);
    const key = u.searchParams.get('key');
    const f = o.files.find((x) => x.key === key); if (!f) fail(404, 'not_found');
    await context.env.FILES.delete(key);
    const files = o.files.filter((x) => x.key !== key);
    await updateOrder(context.env, o.id, { files });
    return json({ status: 'ok', order: publicOrder({ ...o, files }) });
  } catch (e) { return errorResponse(e); }
}
