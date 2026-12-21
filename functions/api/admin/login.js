/* /api/admin/login
   POST   { password } → sets the admin session cookie
   GET    → { signedIn: true|false }
   DELETE → signs out */
import { json, errorResponse, fail } from '../../lib/util.js';
import { login, logoutCookie, isAdmin } from '../../lib/access.js';

export async function onRequestPost(context) {
  try {
    let body; try { body = await context.request.json(); } catch (e) { fail(400, 'invalid'); }
    const cookie = await login(context, body && body.password);
    return json({ status: 'ok' }, 200, { 'Set-Cookie': cookie });
  } catch (e) { return errorResponse(e); }
}

export async function onRequestGet(context) {
  return json({ status: 'ok', signedIn: await isAdmin(context) });
}

export async function onRequestDelete() {
  return json({ status: 'ok' }, 200, { 'Set-Cookie': logoutCookie() });
}
