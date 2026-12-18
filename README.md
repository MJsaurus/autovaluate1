# AutoValuate

Website for AutoValuate: independent **diminished value** and **total loss** vehicle valuation reports, backed by real comparable vehicles and current market data.

## Structure

- `index.html`: homepage (matches the approved homepage mockup)
- `estimate/index.html`: free-estimate intake form
- `assets/css/site.css`: shared design system (colors, type, spacing, components). New pages should use it.
- `assets/js/estimate.js`: estimator logic
- `assets/img/`: site photography (WebP)

Static site, no build step.

## Estimator data

- **Vehicle data:** NHTSA vPIC (free, no API key). VIN decode, plus model lists filtered to cars, SUVs/vans, and trucks.
- **Pricing:** not connected yet. `getEstimate()` in `assets/js/estimate.js` is the hook for MarketCheck. It should return `{ low, high }`. Until then, the results panel says live pricing is being connected.

## Local preview

```
python -m http.server 8787
```

Then open http://localhost:8787. Use a server rather than opening the file directly, because the site uses root-relative paths (`/assets/...`).

## Deploy

Hosted on Cloudflare Pages. Pushing to `main` triggers an automatic deploy.

## Roadmap

- MarketCheck: trims, comparable listings, preliminary estimate range
- Report design and generation
- Checkout and payment
