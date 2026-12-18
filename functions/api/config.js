/* GET /api/config: public, non-secret settings the browser needs (the Turnstile site key). */
export async function onRequestGet(context) {
  const siteKey = context.env.TURNSTILE_SITE_KEY || null;
  return new Response(JSON.stringify({ turnstileSiteKey: siteKey }), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300' },
  });
}
