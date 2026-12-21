/* POST /api/estimate
   Free preliminary estimate. Calls MarketCheck server-side (the API key never reaches the browser),
   then applies AutoValuate's valuation rules. The rules below are the approved methodology (2026-12-18). */

import { signBlob, PRICE_CENTS, BUY_MINIMUM } from '../lib/util.js';
import { isAdmin } from '../lib/access.js';

// ---------- methodology constants ----------
export const RULES = {
  radius: 100,                 // MarketCheck free plan cap: never search wider
  milesNarrow: 15000,          // step 1 mileage window (±)
  milesWide: 25000,            // steps 2-4 mileage window (±)
  similarTrim: 0.15,           // "similar" = local typical price within 15% of the customer's trim
  targetComps: 8,
  minComps: 5,                 // fewer than this: no estimate
  rateFallback: 0.002,         // value lost per 1,000 miles when comps can't measure it (0.2%)
  rateMax: 0.004,              // clamp for measured mileage rate (0.4% per 1,000 miles)
  rangeNormal: 0.20,           // ±20% around the DV point estimate
  rangeWide: 0.30,             // ±30% when local data is limited or trim is unknown
  dvTiers: [[0.05, 0.03], [0.10, 0.06], [0.20, 0.10], [0.35, 0.15], [Infinity, 0.20]], // repair cost ÷ clean value
  frameBase: 0.37,             // frame/structural repaired: dealers offer ~60-65% of clean value
  airbags: 0.05,
  luxury: 0.02,
  exotic: 0.05,
  cap: 0.45,
  midAgeValueLimit: 30000,     // 5-8 yr discount only below this clean value (dealers discount by dollars, not age)
  prior: { yes: 0.7, unsure: 0.85, no: 1 },
  condition: { excellent: 1.03, good: 1, fair: 0.95 },
};
const LUXURY = ['acura', 'alfa romeo', 'audi', 'bmw', 'cadillac', 'genesis', 'infiniti', 'jaguar', 'land rover',
  'lexus', 'lincoln', 'lucid', 'mercedes-benz', 'polestar', 'rivian', 'volvo'];
const EXOTIC = ['aston martin', 'bentley', 'ferrari', 'lamborghini', 'maserati', 'mclaren', 'porsche', 'rolls-royce'];

// ---------- small math helpers ----------
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const round100 = (n) => Math.round(n / 100) * 100;
function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const sortNum = (a) => a.slice().sort((x, y) => x - y);
const median = (a) => quantile(sortNum(a), 0.5);

/* Dollars of value per mile for this vehicle, measured from the comps when possible. */
export function mileageRate(list) {
  const prices = list.map((c) => c.price);
  const med = median(prices);
  const fallback = (RULES.rateFallback * med) / 1000;
  const miles = list.map((c) => c.miles);
  if (list.length < RULES.targetComps || Math.max(...miles) - Math.min(...miles) < 10000) return fallback;
  const mx = miles.reduce((a, b) => a + b, 0) / miles.length;
  const my = prices.reduce((a, b) => a + b, 0) / prices.length;
  let sxy = 0, sxx = 0;
  list.forEach((c) => { sxy += (c.miles - mx) * (c.price - my); sxx += (c.miles - mx) ** 2; });
  if (!sxx) return fallback;
  const perMile = -sxy / sxx; // positive = price drops as miles rise
  return Math.min(Math.max(perMile, 0), (RULES.rateMax * med) / 1000);
}

/* Adjust each comp to the customer's mileage (and trim, via factor), then drop outliers (1.5 × IQR). */
function adjustAndClean(list, custMiles, factorOf) {
  if (!list.length) return [];
  const priced = list.map((c) => ({ ...c, price: c.price * factorOf(c) }));
  const rate = mileageRate(priced);
  const adj = priced.map((c) => ({ ...c, adj: c.price + rate * (c.miles - custMiles) }));
  const s = sortNum(adj.map((c) => c.adj));
  const q1 = quantile(s, 0.25), q3 = quantile(s, 0.75), iqr = q3 - q1;
  return adj.filter((c) => c.adj >= q1 - 1.5 * iqr && c.adj <= q3 + 1.5 * iqr);
}

/* Normalize MarketCheck listings; keep only priced, mileage-known cars (in the ±25k window unless anyMileage). */
export function toComps(listings, custMiles, anyMileage) {
  const seen = new Set();
  return (listings || []).filter((l) => {
    if (!(l && l.price > 0 && l.miles >= 0 && l.vin) || seen.has(l.vin)) return false;
    seen.add(l.vin);
    return anyMileage || Math.abs(l.miles - custMiles) <= RULES.milesWide;
  }).map((l) => ({ vin: l.vin, price: l.price, miles: l.miles, trim: (l.build && l.build.trim) || '' }));
}

/* The approved comp ladder (all within 100 miles):
   1 exact trim ±15k mi · 2 exact trim ±25k mi · 3 + similar trims · 4 all trims (trim-adjusted).
   Trim price gaps are measured from ALL local listings (any mileage, mileage-adjusted); the comps
   themselves stay within ±25k miles. Unknown trim, or a trim too rare locally to measure:
   all trims, unadjusted, with a wider range. allPool may include any mileage. */
export function selectComps(custTrim, custMiles, exactPool, allPool) {
  const inWindow = (c) => Math.abs(c.miles - custMiles) <= RULES.milesWide;
  const one = () => 1;
  const steps = [];
  const trimKnown = !!norm(custTrim);
  if (trimKnown) {
    const exact = exactPool.filter((c) => norm(c.trim) === norm(custTrim));
    steps.push({ step: 1, basis: 'exact', comps: adjustAndClean(exact.filter((c) => Math.abs(c.miles - custMiles) <= RULES.milesNarrow), custMiles, one) });
    steps.push({ step: 2, basis: 'exact', comps: adjustAndClean(exact, custMiles, one) });
    const done = steps.find((s) => s.comps.length >= RULES.targetComps);
    if (done) return finish(done, { trimUnknown: false, trimNoLocal: false });

    // typical local price per trim (mileage-adjusted, any mileage), trims with 2+ listings
    const pool = dedupe(exact.concat(allPool));
    const windowed = pool.filter(inWindow);
    const rate = pool.length ? mileageRate(pool) : 0;
    const byTrim = {};
    pool.forEach((c) => { (byTrim[norm(c.trim)] = byTrim[norm(c.trim)] || []).push(c.price + rate * (c.miles - custMiles)); });
    const typical = {};
    Object.keys(byTrim).forEach((t) => { if (t && byTrim[t].length >= 2) typical[t] = median(byTrim[t]); });
    const mine = typical[norm(custTrim)];
    if (mine) {
      const factor = (c) => (norm(c.trim) === norm(custTrim) ? 1 : mine / typical[norm(c.trim)]);
      const similar = windowed.filter((c) => typical[norm(c.trim)] && Math.abs(mine / typical[norm(c.trim)] - 1) <= RULES.similarTrim);
      steps.push({ step: 3, basis: 'similar', comps: adjustAndClean(similar, custMiles, factor) });
      steps.push({ step: 4, basis: 'all', comps: adjustAndClean(windowed.filter((c) => typical[norm(c.trim)]), custMiles, factor) });
      const ok = steps.find((s) => s.comps.length >= RULES.targetComps);
      return finish(ok || best(steps), { trimUnknown: false, trimNoLocal: false });
    }
    steps.push({ step: 4, basis: 'all-unadjusted', comps: adjustAndClean(windowed, custMiles, one) });
    return finish(best(steps), { trimUnknown: false, trimNoLocal: true });
  }
  steps.push({ step: 4, basis: 'all-unadjusted', comps: adjustAndClean(dedupe(allPool).filter(inWindow), custMiles, one) });
  return finish(steps[0], { trimUnknown: true, trimNoLocal: false });

  function best(list) { return list.reduce((a, b) => (b.comps.length > a.comps.length ? b : a)); }
  function finish(s, flags) {
    return { ...s, ...flags, count: s.comps.length, limited: s.comps.length < RULES.targetComps };
  }
  function dedupe(list) { const seen = new Set(); return list.filter((c) => !seen.has(c.vin) && seen.add(c.vin)); }
}

/* Diminished value loss % (0-0.45). frameOverride lets us compute the "if the frame was repaired" figure. */
export function dvLossPct(p, cleanValue, frameOverride) {
  const frame = frameOverride === undefined ? p.structural === 'yes' : frameOverride;
  let loss;
  if (frame) loss = RULES.frameBase;
  else {
    const ratio = p.repairCost / cleanValue;
    loss = RULES.dvTiers.find(([max]) => ratio < max)[1];
  }
  if (p.airbags) loss += RULES.airbags;
  const make = String(p.vehicle.make || '').toLowerCase();
  if (EXOTIC.includes(make)) loss += RULES.exotic;
  else if (LUXURY.includes(make)) loss += RULES.luxury;
  if (!frame) { // age/mileage discount does not apply to frame damage
    const age = Math.max(0, new Date().getFullYear() - Number(p.vehicle.year));
    if (age > 8 || p.mileage > 120000) loss *= 0.5;
    else if (age >= 5 && cleanValue < RULES.midAgeValueLimit) loss *= 0.75;
  }
  loss *= RULES.prior[p.priorDamage] || 1;
  return Math.min(loss, RULES.cap);
}

/* Turns comps + answers into the free-estimate result. */
export function computeEstimate(p, sel) {
  if (sel.count < RULES.minComps) return { status: 'insufficient', comps: sel.count, radius: RULES.radius };
  const values = sortNum(sel.comps.map((c) => c.adj));
  const base = { status: 'ok', type: p.type, comps: sel.count, radius: RULES.radius, limited: sel.limited,
    trimUnknown: sel.trimUnknown, trimNoLocal: sel.trimNoLocal, basis: sel.basis };
  if (p.type === 'dv') {
    const clean = quantile(values, 0.5);
    const loss = dvLossPct(p, clean);
    const point = clean * loss;
    const w = sel.limited || sel.trimUnknown || sel.trimNoLocal ? RULES.rangeWide : RULES.rangeNormal;
    const out = { ...base, cleanValue: round100(clean), low: round100(point * (1 - w)), high: round100(point * (1 + w)) };
    if (p.structural === 'unsure') out.ifFrameRepaired = round100(clean * dvLossPct(p, clean, true));
    return out;
  }
  const f = RULES.condition[p.condition] || 1;
  const lo = round100(quantile(values, 0.25) * f), hi = round100(quantile(values, 0.75) * f);
  const out = { ...base, marketLow: lo, marketHigh: hi, offer: p.insurerOffer };
  if (p.insurerOffer < lo) Object.assign(out, { position: 'below', gapLow: lo - p.insurerOffer, gapHigh: hi - p.insurerOffer });
  else out.position = p.insurerOffer <= hi ? 'within' : 'above';
  return out;
}

// ---------- request validation ----------
export function validatePayload(b) {
  const v = b && b.vehicle;
  const num = (x) => typeof x === 'number' && isFinite(x);
  if (!b || (b.type !== 'dv' && b.type !== 'tl') || !v) return null;
  const year = Number(v.year);
  if (!(year >= 1990 && year <= new Date().getFullYear() + 1) || !v.make || !v.model) return null;
  if (!num(b.mileage) || b.mileage < 0 || b.mileage > 1000000 || !/^\d{5}$/.test(String(b.zip))) return null;
  const p = {
    type: b.type, mileage: b.mileage, zip: String(b.zip),
    vehicle: { year, make: String(v.make).slice(0, 40), model: String(v.model).slice(0, 60), trim: v.trim ? String(v.trim).slice(0, 60) : null },
    priorDamage: ['yes', 'no', 'unsure'].includes(b.priorDamage) ? b.priorDamage : 'unsure',
  };
  const vin = String(v.vin || '').toUpperCase();
  if (/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) p.vehicle.vin = vin;
  if (b.type === 'dv') {
    if (!num(b.repairCost) || b.repairCost <= 0) return null;
    Object.assign(p, { repairCost: b.repairCost, structural: ['yes', 'no', 'unsure'].includes(b.structural) ? b.structural : 'unsure', airbags: !!b.airbags,
      atFault: !!b.atFault, leased: !!b.leased });
  } else {
    if (!num(b.insurerOffer) || b.insurerOffer <= 0) return null;
    Object.assign(p, { insurerOffer: b.insurerOffer, condition: RULES.condition[b.condition] ? b.condition : 'good',
      notes: b.notes ? String(b.notes).slice(0, 500) : '' });
  }
  return p;
}

// ---------- usage limits (strict, fail closed) ----------
/* Every MarketCheck call is gated by: Turnstile (bot check), a per-visitor daily limit, and hard
   daily/monthly ceilings on actual MarketCheck calls. Counts live in the USAGE KV namespace.
   If USAGE or the Turnstile secret is missing, or counting fails, we refuse rather than spend.
   MarketCheck free plan: 500 calls/month. Ceiling 450 leaves headroom for counter lag; 100 of those
   are held back for paid reports, so free lookups stop at 350/month. The daily cap (15) spreads the
   free budget across the month and does not apply to paid reports.
   Defaults can be overridden with env vars of the same names. */
export const LIMIT_DEFAULTS = {
  ESTIMATES_PER_IP_PER_DAY: 3,
  TRIMS_PER_IP_PER_DAY: 10,
  MC_CALLS_PER_DAY: 15,
  MC_CALLS_PER_MONTH: 450,
  MC_RESERVED_FOR_REPORTS: 100,
};
export const CACHE_TTL = 3 * 86400; // reuse identical MarketCheck lookups for 3 days
function limit(env, name) {
  const n = Number(env[name]);
  return Number.isFinite(n) && n >= 0 ? n : LIMIT_DEFAULTS[name];
}
const today = () => new Date().toISOString().slice(0, 10);
const thisMonth = () => new Date().toISOString().slice(0, 7);
async function visitorId(request) {
  const ip = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown';
  const bytes = new TextEncoder().encode('autovaluate:' + ip);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash)).slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function readCount(kv, key) { return Number(await kv.get(key)) || 0; }

export class LimitError extends Error {
  constructor(status, http) { super(status); this.status = status; this.http = http; }
}

/* Gate one request: Turnstile + per-visitor daily cap. kind = 'estimate' | 'trims'. */
export async function guardRequest(context, kind, token) {
  const env = context.env;
  if (!env.MARKETCHECK_API_KEY || !env.USAGE || !env.TURNSTILE_SECRET_KEY) throw new LimitError('unavailable', 503);
  if (!token) throw new LimitError('verify_failed', 403);
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET_KEY);
  form.append('response', String(token).slice(0, 2048));
  const ip = context.request.headers.get('CF-Connecting-IP');
  if (ip) form.append('remoteip', ip);
  let verified = false;
  try {
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
    verified = (await r.json()).success === true;
  } catch (e) { verified = false; }
  if (!verified) throw new LimitError('verify_failed', 403);

  const cap = limit(env, kind === 'estimate' ? 'ESTIMATES_PER_IP_PER_DAY' : 'TRIMS_PER_IP_PER_DAY');
  const key = 'ip:' + kind + ':' + today() + ':' + (await visitorId(context.request));
  try {
    const n = await readCount(env.USAGE, key);
    if (n >= cap) throw new LimitError('rate_limited', 429);
    await env.USAGE.put(key, String(n + 1), { expirationTtl: 2 * 86400 });
  } catch (e) {
    if (e instanceof LimitError) throw e;
    throw new LimitError('unavailable', 503); // counting failed: fail closed
  }
}

/* Reserve one real MarketCheck call. purpose 'free' (estimates, trims) or 'report' (paid reports).
   Free calls: daily cap, and the monthly ceiling minus the paid-report reserve.
   Report calls: only the full monthly ceiling. */
export function overLimit(env, purpose, dayCount, monthCount) {
  const month = limit(env, 'MC_CALLS_PER_MONTH');
  if (purpose === 'report') return monthCount >= month;
  const freeMonth = Math.max(0, month - limit(env, 'MC_RESERVED_FOR_REPORTS'));
  return dayCount >= limit(env, 'MC_CALLS_PER_DAY') || monthCount >= freeMonth;
}
async function reserveMarketCheckCall(context, purpose) {
  const env = context.env;
  const dayKey = 'mc:day:' + today(), monthKey = 'mc:month:' + thisMonth();
  try {
    const [d, m] = await Promise.all([readCount(env.USAGE, dayKey), readCount(env.USAGE, monthKey)]);
    if (overLimit(env, purpose, d, m)) throw new LimitError('capacity', 503);
    await Promise.all([
      env.USAGE.put(dayKey, String(d + 1), { expirationTtl: 3 * 86400 }),
      env.USAGE.put(monthKey, String(m + 1), { expirationTtl: 40 * 86400 }),
    ]);
  } catch (e) {
    if (e instanceof LimitError) throw e;
    throw new LimitError('unavailable', 503);
  }
}

// ---------- MarketCheck (server-side only) ----------
export function mcHost(key) {
  return key.startsWith('mc_test_') ? 'https://api.sandbox.marketcheck.com' : 'https://api.marketcheck.com';
}
export async function mcGet(context, path, params, ttlSeconds, purpose) {
  const key = context.env.MARKETCHECK_API_KEY;
  const qs = new URLSearchParams(params);
  const cacheKey = new Request(new URL(context.request.url).origin + '/__mc' + path + '?' + qs.toString());
  let cache = null;
  try { cache = caches.default; const hit = await cache.match(cacheKey); if (hit) return hit.json(); } catch (e) { cache = null; }
  await reserveMarketCheckCall(context, purpose === 'report' ? 'report' : 'free');
  qs.set('api_key', key);
  const r = await fetch(mcHost(key) + path + '?' + qs.toString(), { headers: { Accept: 'application/json' } });
  if (!r.ok) { const err = new Error('MarketCheck ' + r.status); err.status = r.status; throw err; }
  const text = await r.text();
  if (cache) {
    const put = cache.put(cacheKey, new Response(text, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + ttlSeconds } }));
    if (context.waitUntil) context.waitUntil(put.catch(() => {}));
  }
  return JSON.parse(text);
}

/* A report can be bought only when the estimate shows meaningful value. */
export function purchasable(est) {
  if (!est || est.status !== 'ok') return false;
  if (est.type === 'dv') return est.low >= BUY_MINIMUM;
  return est.position === 'below' && est.gapLow >= BUY_MINIMUM;
}
export const OFFER_MAX_AGE = 7 * 86400; // a signed estimate can be bought from for 7 days

const json = (obj, status) => new Response(JSON.stringify(obj), { status: status || 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export async function onRequestPost(context) {
  if (!context.env.MARKETCHECK_API_KEY) return json({ status: 'unavailable' }, 503);
  let body;
  try { body = await context.request.json(); } catch (e) { return json({ status: 'invalid' }, 400); }
  const p = validatePayload(body);
  if (!p) return json({ status: 'invalid' }, 400);
  try { await guardRequest(context, 'estimate', body.turnstileToken); }
  catch (e) { return json({ status: e.status || 'unavailable' }, e.http || 503); }

  const v = p.vehicle, m = p.mileage;
  const search = (extra) => mcGet(context, '/v2/search/car/active', Object.assign({
    car_type: 'used', year: String(v.year), make: v.make, model: v.model,
    zip: p.zip, radius: String(RULES.radius),
    miles_range: Math.max(0, m - RULES.milesWide) + '-' + (m + RULES.milesWide),
    price_range: '1000-2000000', rows: '50', start: '0',
  }, extra), CACHE_TTL, 'free');

  try {
    // 1 call when the exact trim has enough local comps; a 2nd (all trims, any mileage) only when it doesn't
    let sel;
    if (v.trim) {
      const exactPool = toComps((await search({ trim: v.trim })).listings, m);
      sel = selectComps(v.trim, m, exactPool, []);
      if (sel.count < RULES.targetComps) sel = selectComps(v.trim, m, exactPool, toComps((await search({ miles_range: '0-1000000' })).listings, m, true));
    } else {
      sel = selectComps(null, m, [], toComps((await search({})).listings, m));
    }
    const est = computeEstimate(p, sel);
    // Buying is offered once Stripe is connected; before that, only to the signed-in admin for test orders.
    const env = context.env, admin = await isAdmin(context);
    const testMode = !env.STRIPE_SECRET_KEY && env.PAYMENTS_BYPASS === 'on' && admin;
    if (purchasable(est) && env.ORDER_SIGNING_KEY && (env.STRIPE_SECRET_KEY || testMode)) {
      const iat = Math.floor(Date.now() / 1000);
      est.purchase = { price: PRICE_CENTS(context.env) / 100, token: await signBlob(context.env.ORDER_SIGNING_KEY, { v: 1, iat, p, est }) };
    }
    if (admin) { // why Buy was or wasn't offered — shown only to the signed-in admin
      est.admin = { offered: !!est.purchase, eligible: purchasable(est), stripe: !!env.STRIPE_SECRET_KEY,
        bypass: env.PAYMENTS_BYPASS === 'on', signingKey: !!env.ORDER_SIGNING_KEY };
    }
    return json(est);
  } catch (e) {
    if (e instanceof LimitError) return json({ status: e.status }, e.http);
    return json({ status: 'unavailable' }, 502);
  }
}
