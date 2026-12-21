/* Orders live in Cloudflare D1 (binding DB). Uploaded files and rendered reports live in R2 (binding FILES).
   The table is created on first use, so there is no manual schema step.
   Status flow: pending_payment → paid → processing → review → approved
                                              ↘ failed (retry from admin)      ↘ needs_info */
import { fail, randomToken, sha256hex, timingSafeEqual } from './util.js';

let schemaReady = false;
export async function db(env) {
  if (!env.DB) fail(503, 'unavailable');
  if (!schemaReady) {
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      status TEXT NOT NULL,
      type TEXT NOT NULL,
      token_hash TEXT NOT NULL,
      email TEXT,
      name TEXT,
      estimate_json TEXT NOT NULL,
      intake_json TEXT,
      files_json TEXT NOT NULL DEFAULT '[]',
      ai_json TEXT NOT NULL DEFAULT '{}',
      report_json TEXT,
      flags_json TEXT NOT NULL DEFAULT '[]',
      error TEXT,
      stripe_session TEXT,
      paid_at TEXT,
      submitted_at TEXT,
      approved_at TEXT,
      runs INTEGER NOT NULL DEFAULT 0
    )`).run();
    await env.DB.prepare('CREATE INDEX IF NOT EXISTS orders_status ON orders(status, updated_at)').run();
    schemaReady = true;
  }
  return env.DB;
}

const JSON_COLS = { estimate_json: 'estimate', intake_json: 'intake', files_json: 'files', ai_json: 'ai', report_json: 'report', flags_json: 'flags' };
function hydrate(row) {
  if (!row) return null;
  const o = { ...row };
  for (const [col, key] of Object.entries(JSON_COLS)) {
    try { o[key] = row[col] ? JSON.parse(row[col]) : null; } catch (e) { o[key] = null; }
    delete o[col];
  }
  o.files = o.files || []; o.ai = o.ai || {}; o.flags = o.flags || [];
  return o;
}

export function newOrderId() {
  const d = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  return 'AV' + d + '-' + randomToken(5).replace(/[-_]/g, 'x').toUpperCase();
}

export async function createOrder(env, { type, estimate }) {
  const D = await db(env);
  const id = newOrderId(), token = randomToken(24), now = new Date().toISOString();
  await D.prepare(`INSERT INTO orders (id, created_at, updated_at, status, type, token_hash, estimate_json)
    VALUES (?, ?, ?, 'pending_payment', ?, ?, ?)`).bind(id, now, now, type, await sha256hex(token), JSON.stringify(estimate)).run();
  return { id, token };
}

export async function getOrder(env, id) {
  if (!/^AV\d{6}-[A-Z0-9X]{5,10}$/.test(String(id || ''))) return null;
  const D = await db(env);
  return hydrate(await D.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first());
}

/* Customer access: order id + secret token from their private link. */
export async function getOrderForCustomer(env, id, token) {
  const o = await getOrder(env, id);
  if (!o || !token || !timingSafeEqual(o.token_hash, await sha256hex(String(token)))) fail(404, 'not_found');
  return o;
}

export async function updateOrder(env, id, fields) {
  const D = await db(env);
  const sets = [], vals = [];
  for (const [k, v] of Object.entries(fields)) {
    const col = Object.keys(JSON_COLS).find((c) => JSON_COLS[c] === k) || k;
    if (!/^[a-z_]+$/.test(col)) continue;
    sets.push(col + ' = ?');
    vals.push(col in JSON_COLS ? JSON.stringify(v) : v);
  }
  sets.push('updated_at = ?'); vals.push(new Date().toISOString());
  vals.push(id);
  await D.prepare('UPDATE orders SET ' + sets.join(', ') + ' WHERE id = ?').bind(...vals).run();
}

/* Move pending_payment → paid exactly once (webhook and success-page check can race). */
export async function markPaid(env, id, { email, session }) {
  const D = await db(env), now = new Date().toISOString();
  const r = await D.prepare(`UPDATE orders SET status = 'paid', paid_at = ?, updated_at = ?, stripe_session = ?,
      email = COALESCE(email, ?) WHERE id = ? AND status = 'pending_payment'`)
    .bind(now, now, session || null, email || null, id).run();
  return r.meta && r.meta.changes > 0;
}

export async function listOrders(env, statuses, limit) {
  const D = await db(env);
  const q = statuses && statuses.length
    ? D.prepare('SELECT * FROM orders WHERE status IN (' + statuses.map(() => '?').join(',') + ') ORDER BY updated_at DESC LIMIT ?').bind(...statuses, limit || 100)
    : D.prepare('SELECT * FROM orders ORDER BY updated_at DESC LIMIT ?').bind(limit || 100);
  return ((await q.all()).results || []).map(hydrate);
}

/* What the customer still has to provide before the report can be produced. */
export const PHOTO_MIN = 3;
export function intakeMissing(o) {
  const miss = [];
  const it = o.intake || {};
  if (!it.name) miss.push('name');
  if (!it.email) miss.push('email');
  if (!it.dateOfLoss) miss.push('dateOfLoss');
  if (!it.vin) miss.push('vin');
  const count = (k) => o.files.filter((f) => f.kind === k).length;
  if (o.type === 'dv') {
    if (!count('estimate')) miss.push('estimate');
    if (count('photo') < PHOTO_MIN) miss.push('photos');
  } else if (!count('letter')) miss.push('letter');
  return miss;
}

/* Customer-safe view of an order. */
export function publicOrder(o) {
  return {
    id: o.id, status: o.status, type: o.type,
    vehicle: o.estimate && o.estimate.p && o.estimate.p.vehicle,
    intake: o.intake || {},
    files: o.files.map((f) => ({ key: f.key, kind: f.kind, name: f.name, size: f.size })),
    missing: intakeMissing(o),
    submitted: !!o.submitted_at,
    approved: o.status === 'approved',
  };
}
