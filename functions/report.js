/* GET /report?id=…&t=… — the customer's finished report (only after the appraiser approves it). */
import { getOrderForCustomer } from './lib/orders.js';
import { renderReport } from './lib/report.js';
import { esc } from './lib/util.js';

const page = (title, msg) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} | AutoValuate</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700&family=Manrope:wght@700&display=swap"><link rel="stylesheet" href="/assets/css/site.css"></head><body><main class="wrap" style="padding:80px 24px;max-width:720px"><h1 style="font-size:36px">${esc(title)}</h1><p class="lead">${msg}</p><p><a class="button btn-dark" href="/">AutoValuate home</a></p></main></body></html>`,
  { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store' } });

export async function onRequestGet(context) {
  const u = new URL(context.request.url);
  let o;
  try { o = await getOrderForCustomer(context.env, u.searchParams.get('id'), u.searchParams.get('t')); }
  catch (e) { return page('Report not found', 'Check that you opened the full link from your order page.'); }
  if (o.status !== 'approved' || !o.report) {
    const back = '/order/?id=' + encodeURIComponent(o.id) + '&t=' + encodeURIComponent(u.searchParams.get('t'));
    return page('Your report is in final review', 'Your appraiser is reviewing your report. Check your <a href="' + esc(back) + '">order page</a> for its status.');
  }
  const html = renderReport(o.report, { appraiser: context.env.APPRAISER_NAME || 'AutoValuate Appraiser', approval: o.approved_at });
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' } });
}
