/* Report production, one step per request so no single request runs too long:
   comps (MarketCheck) → documents (AI reads estimate / insurer letter) → photos (AI) → report (math).
   Each step stores its result; finished steps are skipped. A short lock stops two tabs running a step twice. */
import { RULES, selectComps, mcGet, CACHE_TTL, LimitError } from '../api/estimate.js';
import { reviewRepairEstimate, reviewInsurerLetter, reviewPhotos } from './ai.js';
import { reportComps, computeReport } from './report.js';
import { db, getOrder, updateOrder } from './orders.js';
import { HttpError } from './util.js';

export const STEPS = ['comps', 'documents', 'photos', 'report'];
const MAX_RUNS = 30;

function nextStep(o) {
  const ai = o.ai || {};
  if (!ai.compsDone) return 'comps';
  if (!ai.documentsDone) return 'documents';
  if (!ai.photosDone) return 'photos';
  if (!o.report) return 'report';
  return null;
}

async function lock(env, id) {
  const D = await db(env), now = new Date(), until = new Date(now.getTime() + 4 * 60 * 1000).toISOString();
  const r = await D.prepare(`UPDATE orders SET error = NULL, runs = runs + 1, updated_at = ?
      WHERE id = ? AND status = 'processing' AND runs < ? AND
      (json_extract(ai_json, '$.lockUntil') IS NULL OR json_extract(ai_json, '$.lockUntil') < ?)`)
    .bind(now.toISOString(), id, MAX_RUNS, now.toISOString()).run();
  if (!(r.meta && r.meta.changes > 0)) return false;
  await D.prepare(`UPDATE orders SET ai_json = json_set(ai_json, '$.lockUntil', ?) WHERE id = ?`).bind(until, id).run();
  return true;
}
async function unlock(env, id) {
  const D = await db(env);
  await D.prepare(`UPDATE orders SET ai_json = json_remove(ai_json, '$.lockUntil') WHERE id = ?`).bind(id).run();
}

async function fetchComps(context, o) {
  const p = o.estimate.p, v = p.vehicle, m = p.mileage;
  const search = (extra) => mcGet(context, '/v2/search/car/active', Object.assign({
    car_type: 'used', year: String(v.year), make: v.make, model: v.model,
    zip: p.zip, radius: String(RULES.radius),
    miles_range: Math.max(0, m - RULES.milesWide) + '-' + (m + RULES.milesWide),
    price_range: '1000-2000000', rows: '50', start: '0',
  }, extra), CACHE_TTL, 'report');
  let sel;
  if (v.trim) {
    const exactPool = reportComps((await search({ trim: v.trim })).listings, m);
    sel = selectComps(v.trim, m, exactPool, []);
    if (sel.count < RULES.targetComps) sel = selectComps(v.trim, m, exactPool, reportComps((await search({ miles_range: '0-1000000' })).listings, m, true));
  } else {
    sel = selectComps(null, m, [], reportComps((await search({})).listings, m));
  }
  return sel;
}

/* Runs the next pending step. Returns { done, step, status }. */
export async function runNextStep(context, orderId, opts) {
  const env = context.env;
  let o = await getOrder(env, orderId);
  if (!o) return { status: 'not_found' };
  if (o.status !== 'processing') return { status: o.status, done: true };
  const step = nextStep(o);
  if (!step) { await updateOrder(env, o.id, { status: 'review' }); return { status: 'review', done: true }; }
  if (!(await lock(env, o.id))) return { status: 'busy', step };
  try {
    const ai = { ...(o.ai || {}) }; delete ai.lockUntil;
    if (step === 'comps') {
      ai.sel = await fetchComps(context, o);
      ai.observedAt = new Date().toISOString();
      ai.compsDone = true;
    } else if (step === 'documents') {
      if (o.files.some((f) => f.kind === 'estimate')) ai.estimate = await reviewRepairEstimate(env, o);
      if (o.files.some((f) => f.kind === 'letter')) ai.letter = await reviewInsurerLetter(env, o);
      ai.documentsDone = true;
    } else if (step === 'photos') {
      if (o.files.some((f) => f.kind === 'photo')) ai.photos = await reviewPhotos(env, o, ai.estimate);
      ai.photosDone = true;
    }
    if (step === 'report') {
      const report = computeReport(o, ai.sel, ai, ai.observedAt);
      if (report.status !== 'ok') {
        await updateOrder(env, o.id, { ai, flags: report.flags, status: 'failed', error: 'insufficient_comps' });
        return { status: 'failed', done: true };
      }
      await updateOrder(env, o.id, { ai, report, flags: report.flags, status: 'review' });
      return { status: 'review', done: true, step };
    }
    await updateOrder(env, o.id, { ai });
    return { status: 'processing', done: false, step };
  } catch (e) {
    const code = e instanceof LimitError ? e.status : e instanceof HttpError ? e.code : 'error';
    console.error('pipeline', orderId, step, e && e.stack ? e.stack : e);
    await updateOrder(env, o.id, { error: step + ': ' + code + (e && e.message && code === 'error' ? ' ' + String(e.message).slice(0, 200) : '') });
    return { status: 'error', step, code };
  } finally {
    await unlock(env, orderId);
  }
}

/* Clears results so the pipeline re-runs from a given step (admin "re-run"). */
export async function resetFrom(env, o, step) {
  const ai = { ...(o.ai || {}) };
  const i = STEPS.indexOf(step);
  if (i <= 0) { delete ai.compsDone; delete ai.sel; }
  if (i <= 1) { delete ai.documentsDone; delete ai.estimate; delete ai.letter; }
  if (i <= 2) { delete ai.photosDone; delete ai.photos; }
  delete ai.lockUntil;
  await updateOrder(env, o.id, { ai, report: null, status: 'processing', error: null, runs: 0 });
}
