/* Shared helpers for server functions. Modules in functions/lib export no request handlers,
   so Pages does not route them. */

export const json = (obj, status, extra) => new Response(JSON.stringify(obj), {
  status: status || 200,
  headers: Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, extra || {}),
});

export class HttpError extends Error {
  constructor(http, code) { super(code); this.http = http; this.code = code; }
}
export const fail = (http, code) => { throw new HttpError(http, code); };
export function errorResponse(e) {
  if (e instanceof HttpError) return json({ status: e.code }, e.http);
  console.error(e && e.stack ? e.stack : e);
  return json({ status: 'error' }, 500);
}

const enc = new TextEncoder();
export const toHex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
export async function sha256hex(s) { return toHex(await crypto.subtle.digest('SHA-256', enc.encode(s))); }
export function randomToken(bytes) {
  const a = new Uint8Array(bytes || 24); crypto.getRandomValues(a);
  return b64url(a);
}
export function b64url(bytes) {
  let s = ''; const a = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64urlDecode(s) {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(pad); const a = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
  return a;
}
export function bytesToBase64(buf) {
  const a = new Uint8Array(buf); let s = '';
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode.apply(null, a.subarray(i, i + 0x8000));
  return btoa(s);
}
export function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}
export async function hmacHex(secret, data) { return toHex(await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(data))); }

/* Signed, tamper-proof blobs (used for estimate results a customer may buy a report from). */
export async function signBlob(secret, obj) {
  const body = b64url(enc.encode(JSON.stringify(obj)));
  return body + '.' + (await hmacHex(secret, body));
}
export async function verifyBlob(secret, token, maxAgeSec) {
  if (!secret || typeof token !== 'string' || token.length > 20000) return null;
  const i = token.lastIndexOf('.'); if (i < 1) return null;
  const body = token.slice(0, i), sig = token.slice(i + 1);
  if (!timingSafeEqual(sig, await hmacHex(secret, body))) return null;
  let obj; try { obj = JSON.parse(new TextDecoder().decode(b64urlDecode(body))); } catch (e) { return null; }
  if (maxAgeSec && (!obj.iat || Date.now() / 1000 - obj.iat > maxAgeSec)) return null;
  return obj;
}

export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (n, cents) => (n == null || !isFinite(n) ? '—' : (n < 0 ? '−' : '') + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: cents ? 2 : 0, maximumFractionDigits: cents ? 2 : 0 }));
export const num = (n) => (n == null || !isFinite(n) ? '—' : Number(n).toLocaleString('en-US'));
export const PRICE_CENTS = (env) => { const n = Number(env.PRICE_CENTS); return Number.isInteger(n) && n > 0 ? n : 29900; };
export const BUY_MINIMUM = 1000;

/* Test-payment bypass: only when explicitly enabled AND on a branch-preview or local host. */
export function bypassAllowed(env, request) {
  if (env.PAYMENTS_BYPASS !== 'on') return false;
  const host = new URL(request.url).hostname;
  return host.endsWith('.autovaluate1.pages.dev') || host === 'localhost' || host === '127.0.0.1';
}
