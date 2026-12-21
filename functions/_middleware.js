// Sends visitors on the old pages.dev address (and www) to the main domain.
// Only GET/HEAD page loads are redirected; API posts and the Stripe webhook are left alone.
const MAIN_HOST = 'autovaluatehq.com';
const OLD_HOSTS = new Set(['autovaluate1.pages.dev', 'www.autovaluatehq.com']);

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const method = context.request.method;
  if (OLD_HOSTS.has(url.hostname) && (method === 'GET' || method === 'HEAD') && !url.pathname.startsWith('/api/')) {
    url.hostname = MAIN_HOST;
    url.protocol = 'https:';
    url.port = '';
    return Response.redirect(url.toString(), 301);
  }
  return context.next();
}
