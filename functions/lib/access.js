/* Admin protection: Cloudflare Access sits in front of /admin and /api/admin and signs every request
   with a JWT (Cf-Access-Jwt-Assertion). We verify that JWT ourselves too, so the admin API stays closed
   even if the Access policy is misconfigured. Needs ACCESS_TEAM_DOMAIN (e.g. yourteam.cloudflareaccess.com),
   ACCESS_AUD (the application's audience tag) and ADMIN_EMAILS (comma-separated). Fails closed. */
import { b64urlDecode, fail } from './util.js';

let certCache = { at: 0, keys: null, team: null };

async function keysFor(team) {
  if (certCache.keys && certCache.team === team && Date.now() - certCache.at < 3600e3) return certCache.keys;
  const r = await fetch('https://' + team + '/cdn-cgi/access/certs');
  if (!r.ok) fail(503, 'auth_unavailable');
  const { keys } = await r.json();
  certCache = { at: Date.now(), keys: keys || [], team };
  return certCache.keys;
}

/* true only for a signed-in admin; never throws */
export async function isAdmin(context) {
  try { await requireAdmin(context); return true; } catch (e) { return false; }
}

/* Test purchases without Stripe: PAYMENTS_BYPASS=on AND the buyer is the signed-in admin. */
export async function testPurchaseAllowed(context) {
  return context.env.PAYMENTS_BYPASS === 'on' && (await isAdmin(context));
}

export async function requireAdmin(context) {
  const env = context.env;
  const team = String(env.ACCESS_TEAM_DOMAIN || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const aud = env.ACCESS_AUD, allowed = String(env.ADMIN_EMAILS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  if (!team || !aud || !allowed.length) fail(503, 'admin_not_configured');
  const req = context.request;
  let token = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) { const m = /(?:^|;\s*)CF_Authorization=([^;]+)/.exec(req.headers.get('Cookie') || ''); token = m && m[1]; }
  if (!token) fail(401, 'unauthorized');
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) fail(401, 'unauthorized');
  let header, payload;
  try { header = JSON.parse(new TextDecoder().decode(b64urlDecode(h))); payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p))); } catch (e) { fail(401, 'unauthorized'); }
  if (header.alg !== 'RS256') fail(401, 'unauthorized');
  const jwk = (await keysFor(team)).find((k) => k.kid === header.kid);
  if (!jwk) fail(401, 'unauthorized');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlDecode(s), new TextEncoder().encode(h + '.' + p));
  if (!ok) fail(401, 'unauthorized');
  const now = Date.now() / 1000;
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud) || !(payload.exp > now) || (payload.nbf && payload.nbf > now + 60)) fail(401, 'unauthorized');
  if (payload.iss && payload.iss !== 'https://' + team) fail(401, 'unauthorized');
  const email = String(payload.email || '').toLowerCase();
  if (!allowed.includes(email)) fail(403, 'forbidden');
  return { email };
}
