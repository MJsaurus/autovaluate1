/* Admin protection: password login → signed session cookie (HttpOnly, Secure, SameSite=Strict, 12 hours).
   Needs ADMIN_PASSWORD (Secret, at least 12 characters) and ORDER_SIGNING_KEY. Fails closed.
   Login attempts are rate-limited per visitor in the USAGE KV namespace. */
import { fail, signBlob, verifyBlob, timingSafeEqual, sha256hex } from './util.js';

const COOKIE = 'av_admin';
const SESSION_SECONDS = 12 * 3600;
const sessionSecret = (env) => (env.ORDER_SIGNING_KEY ? env.ORDER_SIGNING_KEY + '|admin-session' : null);
const configured = (env) => !!(env.ADMIN_PASSWORD && String(env.ADMIN_PASSWORD).length >= 12 && env.ORDER_SIGNING_KEY);

export async function requireAdmin(context) {
  const env = context.env;
  if (!configured(env)) fail(503, 'admin_not_configured');
  const m = new RegExp('(?:^|;\\s*)' + COOKIE + '=([^;]+)').exec(context.request.headers.get('Cookie') || '');
  if (!m) fail(401, 'unauthorized');
  const s = await verifyBlob(sessionSecret(env), decodeURIComponent(m[1]), SESSION_SECONDS);
  if (!s || s.kind !== 'admin') fail(401, 'unauthorized');
  return { email: 'admin' };
}

/* true only for a signed-in admin; never throws */
export async function isAdmin(context) {
  try { await requireAdmin(context); return true; } catch (e) { return false; }
}

/* Test purchases without Stripe: PAYMENTS_BYPASS=on AND the buyer is the signed-in admin. */
export async function testPurchaseAllowed(context) {
  return context.env.PAYMENTS_BYPASS === 'on' && (await isAdmin(context));
}

const MAX_ATTEMPTS_PER_HOUR = 10;
async function attemptKey(request) {
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  return 'adminlogin:' + new Date().toISOString().slice(0, 13) + ':' + (await sha256hex('autovaluate:' + ip)).slice(0, 24);
}

/* Returns the Set-Cookie value for a successful login. */
export async function login(context, password) {
  const env = context.env;
  if (!configured(env) || !env.USAGE) fail(503, 'admin_not_configured');
  const key = await attemptKey(context.request);
  const n = Number(await env.USAGE.get(key)) || 0;
  if (n >= MAX_ATTEMPTS_PER_HOUR) fail(429, 'too_many_attempts');
  await env.USAGE.put(key, String(n + 1), { expirationTtl: 2 * 3600 });
  // compare fixed-length digests so the check takes the same time for any input
  const ok = timingSafeEqual(await sha256hex(String(password || '')), await sha256hex(String(env.ADMIN_PASSWORD)));
  if (!ok) fail(401, 'wrong_password');
  const token = await signBlob(sessionSecret(env), { kind: 'admin', iat: Math.floor(Date.now() / 1000) });
  return COOKIE + '=' + encodeURIComponent(token) + '; Path=/; Max-Age=' + SESSION_SECONDS + '; HttpOnly; Secure; SameSite=Strict';
}
export const logoutCookie = () => COOKIE + '=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict';
