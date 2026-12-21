# AutoValuate

Website for AutoValuate: independent **diminished value** and **total loss** vehicle valuation reports, backed by real comparable vehicles and current market data.

## Structure

- `index.html`: homepage
- `estimate/`: free-estimate form (`assets/js/estimate.js`)
- `sample-report/`: sample report (`assets/css/report.css`)
- `order/`: post-purchase intake, uploads and progress (`assets/js/order.js`)
- `admin/`: appraiser review queue (`assets/js/admin.js`), behind Cloudflare Access
- `assets/css/site.css`: shared design system
- `functions/`: Cloudflare Pages Functions (server code)
  - `api/estimate.js`, `api/trims.js`: MarketCheck-backed estimate and trims, with strict usage limits
  - `api/checkout.js`, `api/stripe-webhook.js`: purchase from a signed estimate; Stripe Checkout
  - `api/order/`: order status, intake, uploads, report production steps
  - `api/admin/`: review queue, approve, re-run steps, view files and draft reports
  - `report.js`: the customer's finished report (`/report?id=…&t=…`)
  - `lib/`: shared modules (orders in D1, AI document review, report math and rendering, Access check)

## Order flow

Free estimate → Buy (only when the estimate is at least $1,000) → payment → intake (details, repair estimate, photos or insurer valuation) → production (comps, AI document and photo review, calculation) → appraiser review and approval → customer views and saves the report.

## Configuration (Cloudflare Pages → Settings, per environment)

Bindings: `USAGE` (KV), `DB` (D1), `FILES` (R2).
Variables: `MARKETCHECK_API_KEY`, `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `ORDER_SIGNING_KEY`, `ANTHROPIC_API_KEY`, `APPRAISER_NAME`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `ADMIN_EMAILS`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, and `PAYMENTS_BYPASS=on` (test purchases without Stripe, only for the signed-in admin; the Buy button is hidden from the public until `STRIPE_SECRET_KEY` is set).

## Local preview

```
python -m http.server 8787
```

Then open http://localhost:8787. Server functions don't run locally.

## Deploy

Hosted on Cloudflare Pages. Pushing to `main` deploys production; other branches deploy previews.
