/* GET /api/trims?year=2020&make=Toyota&model=Camry[&zip=75201]
   Trims that actually appear in MarketCheck used listings for this vehicle, most common first.
   With a ZIP, the list is limited to the 100-mile market used for comps.
   Requires a Turnstile token in the X-Turnstile-Token header; counts toward usage limits. */
import { mcGet, RULES, guardRequest, LimitError, CACHE_TTL } from './estimate.js';

const json = (obj, status, maxAge) => new Response(JSON.stringify(obj), {
  status: status || 200,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': maxAge ? 'public, max-age=' + maxAge : 'no-store' },
});

export async function onRequestGet(context) {
  if (!context.env.MARKETCHECK_API_KEY) return json({ status: 'unavailable' }, 503);
  const q = new URL(context.request.url).searchParams;
  const year = Number(q.get('year')), make = (q.get('make') || '').slice(0, 40), model = (q.get('model') || '').slice(0, 60);
  const zip = q.get('zip') || '';
  if (!(year >= 1990 && year <= new Date().getFullYear() + 1) || !make || !model || (zip && !/^\d{5}$/.test(zip))) {
    return json({ status: 'invalid' }, 400);
  }
  try { await guardRequest(context, 'trims', context.request.headers.get('X-Turnstile-Token')); }
  catch (e) { return json({ status: e.status || 'unavailable' }, e.http || 503); }
  const params = { car_type: 'used', year: String(year), make, model, rows: '0', facets: 'trim|0|100|1' };
  if (zip) Object.assign(params, { zip, radius: String(RULES.radius) });
  try {
    const d = await mcGet(context, '/v2/search/car/active', params, CACHE_TTL, 'free');
    const trims = ((d.facets && d.facets.trim) || []).filter((f) => f.item).map((f) => f.item);
    return json({ status: 'ok', trims });
  } catch (e) {
    if (e instanceof LimitError) return json({ status: e.status }, e.http);
    return json({ status: 'unavailable' }, 502);
  }
}
