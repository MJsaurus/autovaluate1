/* Report math (same methodology as the free estimate) + HTML rendering (same design as /sample-report/). */
import { RULES, selectComps, dvLossPct } from '../api/estimate.js';
import { esc, money, num } from './util.js';

export const REPORT_MAX_COMPS = 12;
export const METHOD_VERSION = '2026.12';
/* "About the appraiser" (wording approved by the appraiser, 2026-12-21). */
export const appraiserBio = (name) => name + ' has spent 16 years as a professional automotive appraiser and valuation expert, and is an Automotive Industry Expert Council Member with Gerson Lehrman Group (GLG).';
const LUXURY = ['acura', 'alfa romeo', 'audi', 'bmw', 'cadillac', 'genesis', 'infiniti', 'jaguar', 'land rover', 'lexus', 'lincoln', 'lucid', 'mercedes-benz', 'polestar', 'rivian', 'volvo'];
const EXOTIC = ['aston martin', 'bentley', 'ferrari', 'lamborghini', 'maserati', 'mclaren', 'porsche', 'rolls-royce'];
const round100 = (n) => Math.round(n / 100) * 100;
const quant = (s, q) => { const pos = (s.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos); return s[lo] + (s[hi] - s[lo]) * (pos - lo); };
const sorted = (a) => a.slice().sort((x, y) => x - y);

/* MarketCheck listings → comps that keep the details a report shows. */
export function reportComps(listings, custMiles, anyMileage) {
  const seen = new Set();
  return (listings || []).filter((l) => {
    if (!(l && l.price > 0 && l.miles >= 0 && l.vin) || seen.has(l.vin)) return false;
    seen.add(l.vin);
    return anyMileage || Math.abs(l.miles - custMiles) <= RULES.milesWide;
  }).map((l) => {
    const d = l.dealer || {}, b = l.build || {};
    return {
      vin: l.vin, price: l.price, ask: l.price, miles: l.miles, trim: b.trim || '',
      year: b.year, make: b.make, model: b.model,
      dealer: d.name || '', city: d.city || '', state: d.state || '', dist: l.dist,
      dom: l.dom_active != null ? l.dom_active : l.dom, seller: l.seller_type || d.dealer_type || '',
      listingId: l.id || '', firstSeen: l.first_seen_at_date || '', url: l.vdp_url || '',
    };
  });
}

function pickComps(sel, custMiles) {
  const chosen = sel.comps.slice().sort((a, b) => Math.abs(a.miles - custMiles) - Math.abs(b.miles - custMiles) || (a.dist || 0) - (b.dist || 0)).slice(0, REPORT_MAX_COMPS);
  const withRate = chosen.find((c) => c.miles !== custMiles);
  const rate = withRate ? (withRate.adj - withRate.price) / (withRate.miles - custMiles) : 0; // $ per mile
  const comps = chosen.sort((a, b) => (a.dist || 0) - (b.dist || 0)).map((c, i) => ({
    ...c, label: String.fromCharCode(65 + i), trimAdj: Math.round(c.price - c.ask), milesAdj: Math.round(c.adj - c.price), adj: Math.round(c.adj),
  }));
  const vals = sorted(comps.map((c) => c.adj));
  return { comps, vals, median: quant(vals, 0.5), ratePer1000: Math.round(rate * 1000) };
}

function segmentOf(make) {
  const m = String(make || '').toLowerCase();
  return EXOTIC.includes(m) ? 'exotic' : LUXURY.includes(m) ? 'luxury' : 'mainstream';
}

function seventeenC(clean, structural, ratio, miles) {
  const dmg = structural ? 0.75 : ratio >= 0.2 ? 0.5 : 0.25;
  const dmgLabel = structural ? '0.75 “major damage” factor' : ratio >= 0.2 ? '0.50 “moderate damage” factor' : '0.25 “minor damage” factor';
  const bands = [[20000, 1, '0–19,999'], [40000, 0.8, '20,000–39,999'], [60000, 0.6, '40,000–59,999'], [80000, 0.4, '60,000–79,999'], [100000, 0.2, '80,000–99,999'], [Infinity, 0, '100,000+']];
  const band = bands.find(([max]) => miles < max);
  return { value: Math.round(clean * 0.1 * dmg * band[1]), dmgLabel, milesFactor: band[1], milesLabel: band[2] };
}

/* Everything the report needs, computed from the order, the comps and the AI review. */
export function computeReport(order, sel, ai, observedAt) {
  const p = order.estimate.p, it = order.intake || {}, v = p.vehicle;
  const flags = [];
  const flag = (severity, area, summary, detail) => flags.push({ severity, area, summary, detail: detail || '' });
  if (sel.count < RULES.minComps) return { status: 'insufficient', comps: sel.count, flags: [{ severity: 'high', area: 'Market data', summary: 'Not enough comparables to produce a report', detail: 'Only ' + sel.count + ' comparable listings within ' + RULES.radius + ' miles.' }] };
  const pick = pickComps(sel, p.mileage);
  if (pick.comps.length < RULES.targetComps) flag('medium', 'Market data', 'Only ' + pick.comps.length + ' comparables', 'Fewer than ' + RULES.targetComps + ' local comparables were found, so the value rests on limited data.');
  if (sel.trimUnknown) flag('medium', 'Market data', 'Trim unknown — all trims used', 'No trim was selected, so comparables of every trim were used without a trim adjustment.');
  if (sel.trimNoLocal) flag('medium', 'Market data', 'Trim too rare locally — all trims used', 'Too few local listings of this trim to measure its price, so all trims were used without adjustment.');

  const base = {
    status: 'ok', type: order.type, reportId: order.id, observedAt,
    client: it.name || '', dateOfLoss: it.dateOfLoss || '', insurer: it.insurer || '', claimNumber: it.claimNumber || '',
    vehicle: { year: v.year, make: v.make, model: v.model, trim: v.trim || '', vin: it.vin || v.vin || '', mileage: p.mileage, zip: p.zip },
    comps: pick.comps, ratePer1000: pick.ratePer1000, basis: sel.basis, step: sel.step, radius: RULES.radius,
    milesWindow: sel.step === 1 ? RULES.milesNarrow : RULES.milesWide,
    trimUnknown: !!sel.trimUnknown, trimNoLocal: !!sel.trimNoLocal,
    medianAdj: Math.round(pick.median),
  };

  // shared document checks
  const docs = [ai.estimate, ai.letter].filter(Boolean);
  docs.forEach((d) => {
    const dv = d.vehicle || {};
    if (dv.vin && base.vehicle.vin && dv.vin.toUpperCase() !== base.vehicle.vin) flag('high', 'Documents', 'VIN on ' + (d === ai.estimate ? 'estimate' : 'insurer letter') + ' doesn’t match', 'Document VIN ' + dv.vin + ' vs order VIN ' + base.vehicle.vin + '.');
    if (dv.year && Number(dv.year) !== Number(v.year)) flag('high', 'Documents', 'Model year on documents doesn’t match', 'Documents say ' + dv.year + '; the order says ' + v.year + '.');
    (d.concerns || []).forEach((c) => aiFlag(flag, 'Documents', c));
  });
  const ph = ai.photos;
  const visualInspection = !!(ph && ph.damage_photo_count >= 3);
  if (ph) {
    if (ph.damage_photo_count < 3) flag('medium', 'Photos', 'Only ' + ph.damage_photo_count + ' photos show damage', 'Fewer than 3 photos clearly show the damage, so the report says no inspection was performed.');
    if (ph.same_vehicle_as_reported === 'no') flag('high', 'Photos', 'Photos may not be this vehicle', 'The AI could not match the photos to the reported vehicle.');
    if (ph.consistent_with_estimate === 'no') flag('medium', 'Photos', 'Photo damage doesn’t match the estimate', 'The damage shown in the photos does not line up with the areas on the repair estimate.');
    (ph.concerns || []).forEach((c) => aiFlag(flag, 'Photos', c));
  }
  base.visualInspection = visualInspection;
  base.photoSummary = ph ? ph.summary : '';

  if (order.type === 'dv') {
    const est = ai.estimate && ai.estimate.is_repair_estimate ? ai.estimate : null;
    if (ai.estimate && !ai.estimate.is_repair_estimate) flag('high', 'Documents', 'Estimate upload isn’t a repair estimate', 'The AI did not recognize the uploaded file as a collision repair estimate.');
    const repairCost = est && est.repair_total > 0 ? est.repair_total : p.repairCost;
    if (!(est && est.repair_total > 0)) flag('high', 'Documents', 'Repair total not found on estimate', 'Using the customer-entered $' + num(p.repairCost) + ' instead.');
    else if (Math.abs(est.repair_total - p.repairCost) / p.repairCost > 0.25) flag('low', 'Documents', 'Repair total differs from customer’s number', 'Estimate says $' + num(est.repair_total) + '; customer entered $' + num(p.repairCost) + '. The estimate total is used.');
    const structural = !!((est && est.structural.repaired) || p.structural === 'yes');
    if (est && est.structural.repaired && p.structural === 'no') flag('high', 'Documents', 'Estimate shows structural repair', 'The customer answered no frame or structural repair; the estimate is used (structural base applied).');
    if (est && !est.structural.repaired && p.structural === 'yes') flag('high', 'Documents', 'Customer says structural, estimate doesn’t', 'Structural base applied because the customer answered yes; confirm it against the estimate.');
    const airbags = !!((est && est.airbag_deployment.deployed) || p.airbags || (ph && ph.airbag_deployment_visible));
    if (p.atFault) flag('low', 'Customer', 'Customer was at fault', 'They acknowledged at checkout that diminished value is generally not recoverable when at fault.');
    if (p.leased) flag('low', 'Customer', 'Leased vehicle', '');

    const clean = round100(pick.median);
    const pe = { ...p, repairCost, structural: structural ? 'yes' : 'no', airbags };
    const loss = dvLossPct(pe, clean);
    const dv = Math.round(clean * loss);
    if (dv < 1000) flag('high', 'Value', 'Final value under $1,000', 'Diminished value came out at $' + num(dv) + '; the customer bought on an estimate of $' + num(order.estimate.est.low) + '–$' + num(order.estimate.est.high) + '.');

    const ratio = repairCost / clean;
    const seg = segmentOf(v.make);
    const age = Math.max(0, new Date().getFullYear() - Number(v.year));
    const tier = RULES.dvTiers.find(([max]) => ratio < max);
    const tierIdx = RULES.dvTiers.indexOf(tier);
    const tierLabel = ['Under 5%', '5–10%', '10–20%', '20–35%', '35% and over'][tierIdx];
    const steps = [];
    steps.push(structural
      ? ['Repair severity', 'Structural / frame repair documented', pct(RULES.frameBase)]
      : ['Repair severity', 'Repair is ' + pct(ratio) + ' of pre-loss value (' + tierLabel + ' tier)', pct(tier[1])]);
    steps.push(['Structural / frame repair', structural ? docEvidence(est && est.structural.evidence, 'Documented') : 'None documented', structural ? 'Used as base (step 1)' : '—']);
    steps.push(['Airbag deployment', airbags ? docEvidence(est && est.airbag_deployment.evidence, 'Deployed') : 'None', airbags ? '+' + pct(RULES.airbags) : '—']);
    steps.push(['Market segment', seg === 'exotic' ? v.make + ': high-performance / exotic segment' : seg === 'luxury' ? v.make + ': luxury segment' : v.make + ': mainstream segment',
      seg === 'exotic' ? '+' + pct(RULES.exotic) : seg === 'luxury' ? '+' + pct(RULES.luxury) : '—']);
    let ageText, ageEffect;
    if (structural) { ageText = 'Not applied to structural damage'; ageEffect = 'No reduction'; }
    else if (age > 8 || p.mileage > 120000) { ageText = age + ' model years, ' + num(p.mileage) + ' mi'; ageEffect = '× 0.50'; }
    else if (age >= 5 && clean < RULES.midAgeValueLimit) { ageText = age + ' model years, value under $30,000'; ageEffect = '× 0.75'; }
    else { ageText = age + ' model year' + (age === 1 ? '' : 's') + ', ' + num(p.mileage) + ' mi' + (age >= 5 ? ', value over $30,000' : ''); ageEffect = 'No reduction'; }
    steps.push(['Age and mileage', ageText, ageEffect]);
    const pf = RULES.prior[p.priorDamage] || 1;
    steps.push(['Prior damage', p.priorDamage === 'yes' ? 'Prior damage reported' : p.priorDamage === 'unsure' ? 'Unknown' : 'None reported', '× ' + pf.toFixed(2)]);

    return {
      ...base, flags,
      repair: {
        total: repairCost, source: est && est.repair_total > 0 ? 'estimate' : 'customer',
        facility: est ? est.repair_facility : null, date: est ? est.estimate_date : null,
        lines: est ? est.line_items.filter((l) => l.amount).sort((a, b) => b.amount - a.amount) : [],
        lineCount: est ? est.line_items.length : 0,
        areas: (est && est.damage_areas) || [], summary: est ? est.summary : '',
      },
      structural, airbags, priorDamage: p.priorDamage, ratio, segment: seg,
      cleanValue: clean, lossPct: loss, dv, postValue: clean - dv, steps, capped: loss >= RULES.cap,
      seventeenC: seventeenC(clean, structural, ratio, p.mileage),
    };
  }

  // total loss
  const letter = ai.letter && ai.letter.is_valuation_document ? ai.letter : null;
  if (ai.letter && !ai.letter.is_valuation_document) flag('high', 'Documents', 'Insurer upload isn’t a valuation', 'The AI did not recognize the uploaded file as an insurer valuation.');
  const insurerValue = letter && (letter.insurer_vehicle_value || letter.base_value) ? (letter.insurer_vehicle_value || letter.base_value) : p.insurerOffer;
  if (!(letter && (letter.insurer_vehicle_value || letter.base_value))) flag('high', 'Documents', 'Insurer value not found in letter', 'Using the customer-entered $' + num(p.insurerOffer) + ' instead.');
  const f = RULES.condition[p.condition] || 1;
  const marketValue = round100(pick.median * f);
  const lo = round100(quant(pick.vals, 0.25) * f), hi = round100(quant(pick.vals, 0.75) * f);
  const gap = marketValue - insurerValue;
  if (gap < 1000) flag('high', 'Value', 'Gap to insurer value under $1,000', 'Market value is $' + num(gap) + ' above the insurer value; the customer bought on an estimated gap of $' + num(order.estimate.est.gapLow) + '+.');
  return {
    ...base, flags,
    condition: p.condition, conditionFactor: f, notes: p.notes || '',
    marketValue, marketLow: lo, marketHigh: hi, insurerValue, gap,
    insurer: {
      source: letter ? 'letter' : 'customer', provider: letter && letter.provider, name: (letter && letter.insurer) || it.insurer || '',
      claim: (letter && letter.claim_number) || it.claimNumber || '', date: letter && letter.valuation_date,
      base: letter && letter.base_value, conditionAdj: letter && letter.condition_adjustment, otherAdj: letter && letter.other_adjustments,
      value: insurerValue, taxes: letter && letter.taxes_and_fees, deductible: letter && letter.deductible, settlement: letter && letter.settlement_amount,
      rating: letter && letter.condition_rating, comps: (letter && letter.comparables) || [],
    },
  };
}
function aiFlag(flag, area, c) {
  if (c && typeof c === 'object') flag(['high', 'medium', 'low'].includes(c.severity) ? c.severity : 'medium', area, c.summary || 'AI note', c.detail || '');
  else if (c) flag('medium', area, String(c).slice(0, 80) + (String(c).length > 80 ? '…' : ''), String(c));
}
const pct = (x) => (Math.round(x * 1000) / 10).toFixed(1) + '%';
function docEvidence(ev, fallback) { return ev && ev.length ? 'Estimate: ' + ev.slice(0, 2).join('; ').slice(0, 140) : fallback; }

/* ---------------- rendering ---------------- */
const fmtDate = (s) => { const d = s ? new Date(s.length === 10 ? s + 'T12:00:00Z' : s) : null; return d && !isNaN(d) ? d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago' }) : '—'; };
const vehName = (v) => [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ');
const MARK = '<span class="mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';

function head(title, R) {
  return `<div class="ph"><div class="brand">${MARK}AutoValuate</div><span>${esc(title)} · ${esc(R.reportId)}</span></div>`;
}
function foot(title) { return `<div class="pf"><span>AutoValuate · ${esc(title)}</span><span class="pgno"></span></div>`; }
function page(title, R, label, inner) {
  return `<section class="page" aria-label="${esc(label)}">${head(title, R)}<div class="page-body">${inner}</div>${foot(title)}</section>`;
}

function compsTable(R, totalLabel, totalValue) {
  const anyTrim = R.comps.some((c) => c.trimAdj);
  const rows = R.comps.map((c) => `<tr><td>${c.label}</td><td>${esc([c.year, c.model, c.trim].filter(Boolean).join(' '))}</td><td>${esc([c.city, c.state].filter(Boolean).join(', '))}</td><td class="r">${c.dist != null ? Math.round(c.dist) + ' mi' : '—'}</td><td class="r">${num(c.miles)}</td><td class="r">${money(c.ask)}</td>${anyTrim ? `<td class="r ${c.trimAdj < 0 ? 'neg' : 'pos'}">${c.trimAdj ? (c.trimAdj > 0 ? '+' : '') + money(c.trimAdj) : '—'}</td>` : ''}<td class="r ${c.milesAdj < 0 ? 'neg' : 'pos'}">${c.milesAdj > 0 ? '+' : ''}${money(c.milesAdj)}</td><td class="r"><b>${money(c.adj)}</b></td></tr>`).join('');
  return `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>#</th><th>Comparable</th><th>Location</th><th class="r">Dist.</th><th class="r">Mileage</th><th class="r">Asking</th>${anyTrim ? '<th class="r">Trim adj.</th>' : ''}<th class="r">Mileage adj.</th><th class="r">Adjusted</th></tr></thead>
  <tbody class="num">${rows}<tr class="grand"><td colspan="${anyTrim ? 8 : 7}">${esc(totalLabel)}</td><td class="r">${money(totalValue)}</td></tr></tbody></table></div>`;
}

function niceStep(span) { return [500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000].find((s) => span / s <= 5) || 100000; }
function plot(R) {
  const all = R.comps.flatMap((c) => [c.ask, c.adj]);
  let lo = Math.min(...all), hi = Math.max(...all);
  const step = niceStep(Math.max(hi - lo, 1000));
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step; if (hi === lo) hi = lo + step;
  const pos = (x) => ((x - lo) / (hi - lo) * 100).toFixed(2) + '%';
  const rows = R.comps.map((c) => {
    const a = Math.min(c.ask, c.adj), w = Math.abs(c.ask - c.adj) / (hi - lo) * 100;
    return `<div class="plot-row"><span>${c.label}</span><div class="plot-lane"><i class="seg" style="left:${pos(a)};width:${w.toFixed(2)}%"></i><i class="ask" style="left:${pos(c.ask)}"></i><i class="adj" style="left:${pos(c.adj)}"></i></div></div>`;
  }).join('');
  const ticks = []; for (let x = lo; x <= hi + 1; x += step) ticks.push(`<span style="left:${pos(x)}">$${x >= 1000 ? Math.round(x / 100) / 10 + 'k' : x}</span>`);
  const medPct = (R.medianAdj - lo) / (hi - lo);
  return `<div class="plot" aria-label="Asking price and adjusted value for each comparable"><div class="plot-area"><div class="med" style="left:calc(22px + (100% - 22px) * ${medPct.toFixed(4)})"></div>${rows}</div>
  <div class="plot-axis"><span></span><div class="ticks">${ticks.join('')}</div></div>
  <div class="plot-key"><span><i style="border:1.5px solid #9fb3bd"></i>Asking price</span><span><i style="background:var(--deep)"></i>Adjusted to ${num(R.vehicle.mileage)} miles</span><span><i style="background:var(--ink);border-radius:0;width:2px"></i>Median ${money(R.medianAdj)}</span></div></div>`;
}

function methodBoxes(R) {
  const v = R.vehicle;
  const search = R.basis === 'exact'
    ? `Same model year, model and trim, offered for sale within ${R.radius} miles of ZIP ${esc(v.zip)} and within ${num(R.milesWindow)} miles of the vehicle’s odometer.`
    : R.basis === 'similar'
      ? `Same model year and model in the same or similarly priced trims (within 15% of this trim’s typical local price), within ${R.radius} miles of ZIP ${esc(v.zip)}; other trims adjusted to this trim.`
      : `Same model year and model, all trims${R.trimUnknown || R.trimNoLocal ? ' without trim adjustment' : ', adjusted to this trim'}, within ${R.radius} miles of ZIP ${esc(v.zip)}.`;
  return `<div class="method">
  <div><b>Search</b>${search}</div>
  <div><b>Mileage adjustment</b>${money(R.ratePer1000)} per 1,000 miles, measured from local listings (capped at 0.4% of the median price per 1,000 miles). Lower-mileage cars are adjusted down; higher-mileage cars up.</div>
  <div><b>Selection</b>Adjusted values more than 1.5× the interquartile range from the middle are excluded; the ${R.comps.length} remaining listings closest to the vehicle’s mileage are shown${R.comps.length >= REPORT_MAX_COMPS ? ' (up to ' + REPORT_MAX_COMPS + ')' : ''}.</div>
  <div><b>Value</b>The median adjusted value, ${money(R.medianAdj)}${R.type === 'tl' && R.conditionFactor !== 1 ? ', adjusted for condition' : ''}, rounded to the nearest $100. The median resists any single unusually priced listing.</div></div>`;
}

function appendix(R, title) {
  const rows = R.comps.map((c) => `<tr><td>${c.label}</td><td>${esc(c.vin)}</td><td>${esc(c.dealer || (c.seller === 'private' ? 'Private seller' : 'Dealer'))}</td><td>${esc([c.city, c.state].filter(Boolean).join(', '))}</td><td class="r">${c.dom != null ? num(c.dom) : '—'}</td><td>${esc(c.listingId).slice(0, 24)}</td></tr>`).join('');
  return page(title, R, 'Appendix: comparable vehicle detail', `<div class="eyebrow">Appendix</div><h2 class="sec">Comparable vehicle detail</h2>
  <p class="sec-lead">Enough detail for anyone reviewing this report to locate and verify each comparable.</p>
  <div class="tbl-wrap"><table class="tbl"><thead><tr><th>#</th><th>VIN</th><th>Seller</th><th>Location</th><th class="r">Days listed</th><th>Listing ID</th></tr></thead><tbody class="num">${rows}</tbody></table></div>
  <h3>Data sources</h3><table class="facts">
  <tr><th>Comparable vehicles</th><td>U.S. dealer inventory listings, observed ${fmtDate(R.observedAt)}</td></tr>
  <tr><th>Vehicle identification</th><td>VIN and client-provided documents</td></tr>
  <tr><th>${R.type === 'dv' ? 'Damage and repair' : 'Insurer valuation'}</th><td>${R.type === 'dv' ? 'Client-provided repair estimate' : 'Client-provided insurer valuation'}</td></tr>
  <tr><th>Methodology</th><td>AutoValuate ${R.type === 'dv' ? 'diminished value' : 'total loss valuation'} methodology, version ${METHOD_VERSION}</td></tr></table>`);
}

function certification(R, title, opts) {
  const signed = opts.approval;
  const sig = signed ? `<div class="sigline">${esc(opts.appraiser)}</div>` : `<div class="sigline" style="color:#9fb3bd">Pending approval</div>`;
  const reviewed = R.type === 'dv'
    ? 'the comparable vehicles, the repair documentation' + (R.visualInspection ? ', the visual inspection' : '') + ' and the calculation in this report'
    : 'the comparable vehicles, the insurer’s valuation documents and the calculation in this report';
  const inspection = R.visualInspection ? 'A visual inspection of the vehicle’s damage was performed.' : 'No inspection was performed.';
  const legal = R.type === 'dv'
    ? 'Whether diminished value is recoverable depends on state law and the facts of the claim. Consult an attorney about your rights.'
    : 'Your rights under your policy and state law are not addressed here. Consult an attorney about your rights.';
  return page(title, R, 'Certification and limiting conditions', `<div class="eyebrow">Certification</div><h2 class="sec">Appraiser’s certification</h2>
  <p class="sec-lead">I certify that, to the best of my knowledge and belief:</p><ul class="cert">
  <li>The statements of fact in this report are true and correct.</li>
  <li>The analyses, opinions and conclusions are my own impartial, unbiased professional opinions, limited only by the assumptions and limiting conditions below.</li>
  <li>I have no present or prospective interest in the vehicle, and no personal interest with respect to the parties involved.</li>
  <li>My compensation is not contingent on the value reported, on any settlement amount, or on the outcome of any claim.</li>
  <li>I personally reviewed ${reviewed}.</li></ul>
  <div class="sigblock"><div>${sig}<div style="margin-top:6px"><b>${esc(opts.appraiser)}</b><br><span class="muted small">Professional Vehicle Appraiser, AutoValuate${signed ? ' · Electronically signed ' + fmtDate(signed) : ''}</span></div></div>
  <div class="creds"><b>About the appraiser</b><p>${esc(appraiserBio(opts.appraiser))}</p></div></div>
  <h3 style="margin-top:26px">Assumptions and limiting conditions</h3><ul class="limits">
  <li><b>Inspection.</b> ${inspection} This report relies on the documents and vehicle information provided by the client, which are assumed accurate and complete.</li>
  <li><b>Market data.</b> Comparable vehicles were offered for sale as of ${fmtDate(R.observedAt)}. Asking prices can differ from final sale prices.</li>
  <li><b>Not legal advice.</b> ${legal}</li>
  <li><b>No guarantee.</b> AutoValuate does not represent, negotiate or adjust claims, and makes no promise about any settlement amount.</li>
  <li><b>Use.</b> Prepared for the named client in connection with the stated loss. Testimony, depositions, re-inspection or additional consultation are not included and are available by separate agreement.</li>
  <li><b>Method.</b> AutoValuate ${R.type === 'dv' ? 'diminished value' : 'total loss valuation'} methodology, version ${METHOD_VERSION}.</li></ul>`);
}

function cover(R, title, opts, bigLabel, big, sideHtml) {
  const v = R.vehicle;
  return `<section class="page cover" aria-label="Cover"><div class="cover-top"><div class="brand">${MARK}AutoValuate</div>
  <div class="cover-id">Report ${esc(R.reportId)}<br>${fmtDate(opts.approval || R.observedAt)}</div>
  <div class="eyebrow">Independent vehicle valuation</div><h1>${title.replace(' Report', '<br>Report')}</h1>
  <div class="cover-veh">${esc(vehName(v))}</div><div class="cover-vin">VIN ${esc(v.vin || '—')}</div></div>
  <div class="cover-main"><div class="cover-grid">
  <div>Prepared for<b>${esc(R.client || '—')}</b></div><div>Date of loss<b>${fmtDate(R.dateOfLoss)}</b></div><div>Mileage at loss<b class="num">${num(v.mileage)} mi</b></div>
  <div>Vehicle location<b>ZIP ${esc(v.zip)}</b></div><div>${R.type === 'dv' ? 'Repair total' : 'Insurer'}<b class="num">${R.type === 'dv' ? money(R.repair.total, true) : esc(R.insurer.name || '—')}</b></div><div>Comparable vehicles<b>${R.comps.length} within ${R.radius} miles</b></div></div>
  <div class="cover-result"><div><div class="lbl">${esc(bigLabel)}</div><div class="big num">${money(big)}</div></div><div class="side">${sideHtml}</div></div>
  <div class="cover-sign"><div>Prepared and signed by<b>${esc(opts.appraiser)}</b>Professional Vehicle Appraiser</div>${opts.approval ? '' : '<div class="sample-flag">Draft · pending approval</div>'}</div></div></section>`;
}

const WHY = `<div class="eyebrow">Background</div><h2 class="sec">Why accident history reduces value</h2>
<p class="sec-lead">A proper repair restores how a vehicle drives. It cannot remove the fact that the vehicle was in an accident, and the market prices that fact in.</p>
<h3>The history follows the vehicle</h3><p>Reported accidents appear on vehicle history reports that dealers, lenders and buyers routinely pull before a purchase. Dealers also ask about prior damage on trade-in paperwork. An owner who sells or trades this vehicle will have to disclose its history, or the next buyer will find it.</p>
<h3>Dealers price it in when they buy</h3><p>The loss is felt most at trade-in and wholesale. A dealer appraising a vehicle with a reported accident offers less, because it typically takes longer to resell, may not qualify for certified pre-owned programs, and must be disclosed to the next retail buyer. The owner absorbs that discount when the vehicle changes hands.</p>
<h3>Certified pre-owned eligibility</h3><p>Manufacturer certified pre-owned programs carry a price premium and commonly exclude vehicles with certain accident or structural-repair histories. Losing access to that market lowers what the vehicle can bring.</p>
<h3>A repair is not a factory build</h3><p>Factory paint, seam sealers, corrosion protection and bonded or welded joints are produced under controlled conditions that a collision repair, even an excellent one, cannot fully duplicate. Buyers know this, and many treat any reported accident as a risk.</p>
<h3>Higher-value vehicles feel it more</h3><p>Buyers of luxury and high-performance vehicles typically have more choices and are more selective about history. That is why this report adds to the loss percentage for those segments.</p>
<div class="callout"><h3>What this report does not include</h3>Repair-quality defects, loss of use, rental costs, towing, storage, or any other claim element. It values only the loss in market value attributable to the vehicle’s accident history.</div>`;

function renderDV(R, opts) {
  const T = 'Diminished Value Report', v = R.vehicle;
  const lossPct = pct(R.lossPct);
  const keep = Math.round((1 - R.lossPct) * 1000) / 10;
  const lines = R.repair.lines.slice(0, 10);
  const linesHtml = lines.length
    ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th>Operation</th><th>Category</th><th class="r">Amount</th></tr></thead><tbody>${lines.map((l) => `<tr><td>${esc(l.description)}</td><td>${esc(l.category)}</td><td class="r num">${money(l.amount, true)}</td></tr>`).join('')}<tr class="total"><td colspan="2">Repair total${R.repair.lineCount > lines.length ? ' (' + R.repair.lineCount + ' lines; largest shown)' : ''}</td><td class="r num">${money(R.repair.total, true)}</td></tr></tbody></table></div>`
    : `<table class="facts"><tr><th>Repair total</th><td class="num">${money(R.repair.total, true)}</td></tr></table>`;
  const sc = R.seventeenC;
  return [
    cover(R, T, opts, 'Diminished value', R.dv, `Pre-loss market value<b class="num">${money(R.cleanValue)}</b><br>Market value after repair<b class="num">${money(R.postValue)}</b>`),
    page(T, R, 'Summary of findings', `<div class="eyebrow">Section 1</div><h2 class="sec">Summary of findings</h2>
    <p class="sec-lead">The loss in market value of the vehicle below, attributable to its accident history after repair.</p>
    <div class="kpis"><div class="kpi"><div class="lbl">Pre-loss market value</div><div class="v num">${money(R.cleanValue)}</div><div class="s">Median of ${R.comps.length} local comparables</div></div>
    <div class="kpi"><div class="lbl">Value after repair</div><div class="v num">${money(R.postValue)}</div><div class="s">With disclosed accident history</div></div>
    <div class="kpi hl"><div class="lbl">Diminished value</div><div class="v num">${money(R.dv)}</div><div class="s">${lossPct} of pre-loss value</div></div></div>
    <div class="vbar"><div class="vbar-track"><div class="vbar-keep" style="width:${keep}%"></div><div class="vbar-loss" style="width:${100 - keep}%"></div></div>
    <div class="vbar-legend"><span><b>${money(R.postValue)}</b> value after repair</span><span><b>${money(R.dv)}</b> diminished value</span></div></div>
    <table class="facts"><tr><th>Vehicle</th><td>${esc(vehName(v))}</td></tr><tr><th>VIN</th><td>${esc(v.vin || '—')}</td></tr>
    <tr><th>Mileage at time of loss</th><td class="num">${num(v.mileage)} miles</td></tr><tr><th>Date of loss</th><td>${fmtDate(R.dateOfLoss)}</td></tr>
    ${R.repair.areas.length ? `<tr><th>Damage</th><td>${esc(R.repair.areas.join(', '))}, repaired</td></tr>` : ''}
    <tr><th>Repair total (${R.repair.source === 'estimate' ? 'repair estimate' : 'client reported'})</th><td class="num">${money(R.repair.total, true)} · ${pct(R.ratio)} of pre-loss value</td></tr>
    <tr><th>Structural / frame repair</th><td>${R.structural ? 'Yes' : 'None documented'}</td></tr><tr><th>Airbag deployment</th><td>${R.airbags ? 'Yes' : 'None'}</td></tr>
    <tr><th>Prior damage</th><td>${R.priorDamage === 'yes' ? 'Reported' : R.priorDamage === 'unsure' ? 'Unknown' : 'None reported'}</td></tr>
    <tr><th>Market evidence</th><td>${R.comps.length} comparable vehicles within ${R.radius} miles</td></tr></table>
    <div class="opinion"><div class="eyebrow">Opinion of value</div>Based on ${R.comps.length} comparable ${esc([v.year, v.make, v.model].join(' '))} vehicles offered for sale within ${R.radius} miles of the vehicle’s location, the vehicle’s pre-loss market value was <b>${money(R.cleanValue)}</b>. Considering the documented repair, the vehicle’s market segment, and the disclosure of its accident history to prospective buyers and dealers, it is my opinion that its market value after repair is <b>${money(R.postValue)}</b>, a diminution of value of <b>${money(R.dv)} (${lossPct})</b>.</div>`),
    page(T, R, 'Vehicle and damage', `<div class="eyebrow">Section 2</div><h2 class="sec">Vehicle and damage</h2><p class="sec-lead">What was valued, and what the repair documentation shows.</p>
    <h3>Vehicle identification</h3><table class="facts"><tr><th>Year / make / model</th><td>${esc([v.year, v.make, v.model].join(' '))}</td></tr><tr><th>Trim</th><td>${esc(v.trim || 'Not specified')}</td></tr>
    <tr><th>VIN</th><td>${esc(v.vin || '—')}</td></tr><tr><th>Odometer at loss</th><td class="num">${num(v.mileage)} miles (client reported)</td></tr></table>
    <h3>Repair estimate summary</h3>${linesHtml}
    <p class="small muted" style="margin-top:6px">${R.repair.source === 'estimate' ? 'Summarized from the client-provided repair estimate' + (R.repair.facility ? ' (' + esc(R.repair.facility) + (R.repair.date ? ', ' + esc(fmtDate(R.repair.date)) : '') + ')' : '') + '.' : 'Repair total as reported by the client.'}</p>
    <h3>Severity indicators</h3><div class="two"><table class="facts"><tr><th>Frame / structural</th><td>${R.structural ? 'Yes' : 'No'}</td></tr><tr><th>Airbag deployment</th><td>${R.airbags ? 'Yes' : 'No'}</td></tr><tr><th>Visual inspection</th><td>${R.visualInspection ? 'Performed' : 'Not performed'}</td></tr></table>
    <table class="facts"><tr><th>Repair, % of value</th><td class="num">${pct(R.ratio)}</td></tr><tr><th>Prior damage</th><td>${R.priorDamage === 'yes' ? 'Reported' : R.priorDamage === 'unsure' ? 'Unknown' : 'None reported'}</td></tr></table></div>
    <div class="callout"><h3>Repair quality is not part of this valuation</h3>This report does not grade repair quality; a defective repair should be corrected by the repair facility. It values only the loss that remains <i>after</i> a proper repair, because the vehicle now carries an accident history.</div>`),
    page(T, R, 'Pre-loss market value', `<div class="eyebrow">Section 3</div><h2 class="sec">Pre-loss market value</h2>
    <p class="sec-lead">What the vehicle was worth immediately before the loss, measured from comparable vehicles offered for sale near it.</p>
    ${compsTable(R, 'Pre-loss market value (median adjusted value, rounded)', R.cleanValue)}${plot(R)}${methodBoxes(R)}`),
    page(T, R, 'Diminished value calculation', `<div class="eyebrow">Section 4</div><h2 class="sec">Diminished value calculation</h2>
    <p class="sec-lead">Every factor that moves the loss percentage, and why. The same inputs always produce the same result.</p>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Step</th><th>Factor</th><th>This vehicle</th><th class="r">Effect</th></tr></thead><tbody>
    ${R.steps.map((s, i) => `<tr><td>${i + 1}</td><td>${esc(s[0])}</td><td>${esc(s[1])}</td><td class="r num">${esc(s[2])}</td></tr>`).join('')}
    <tr class="total"><td colspan="3">Loss percentage${R.capped ? ' (maximum)' : ''}</td><td class="r num">${lossPct}</td></tr>
    <tr><td colspan="3">× Pre-loss market value (Section 3)</td><td class="r num">${money(R.cleanValue)}</td></tr>
    <tr class="grand"><td colspan="3">Diminished value</td><td class="r num">${money(R.dv)}</td></tr></tbody></table></div>
    <div class="two" style="margin-top:10px"><div><h3 style="margin-top:0">Severity schedule</h3><table class="tbl num"><thead><tr><th>Repair cost as % of value</th><th class="r">Base loss</th></tr></thead><tbody>
    ${[['Under 5%', 0], ['5% to 10%', 1], ['10% to 20%', 2], ['20% to 35%', 3], ['35% and over', 4]].map(([l, i]) => { const on = !R.structural && RULES.dvTiers[i] === RULES.dvTiers.find(([m]) => R.ratio < m); return `<tr${on ? ' style="background:var(--soft)"' : ''}><td>${on ? '<b>' + l + '</b>' : l}</td><td class="r">${on ? '<b>' : ''}${Math.round(RULES.dvTiers[i][1] * 100)}%${on ? '</b>' : ''}</td></tr>`; }).join('')}
    <tr${R.structural ? ' style="background:var(--soft)"' : ''}><td>${R.structural ? '<b>Structural or frame repair</b>' : 'Structural or frame repair'}</td><td class="r">${Math.round(RULES.frameBase * 100)}%</td></tr></tbody></table></div>
    <div><h3 style="margin-top:0">Adjustments</h3><table class="tbl"><tbody><tr><td>Airbag deployment</td><td class="r num">+5 pts</td></tr><tr><td>Luxury brand</td><td class="r num">+2 pts</td></tr><tr><td>Exotic / high-performance brand</td><td class="r num">+5 pts</td></tr>
    <tr><td>Over 8 years or 120,000 mi (non-structural)</td><td class="r num">× 0.50</td></tr><tr><td>5–8 years, under $30,000 (non-structural)</td><td class="r num">× 0.75</td></tr>
    <tr><td>Prior damage reported</td><td class="r num">× 0.70</td></tr><tr><td>Prior damage unknown</td><td class="r num">× 0.85</td></tr><tr><td>Maximum loss</td><td class="r num">45%</td></tr></tbody></table></div></div>
    <div class="callout"><h3>Why this report does not use the “17c” formula</h3>Some insurers calculate diminished value with a formula that grew out of a Georgia class-action case, commonly called “17c.” It caps the loss at 10% of value, then multiplies that cap by a damage factor and a mileage factor. A car with no structural damage and no replaced panels, or with more than 100,000 miles, comes out at zero. The cap does not come from how dealers and buyers actually price accident history. Applied to this vehicle, 17c would produce roughly <b>${money(sc.value)}</b> (10% × ${money(R.cleanValue)} × ${sc.dmgLabel} × ${sc.milesFactor.toFixed(2)} factor for ${sc.milesLabel} miles).</div>`),
    page(T, R, 'Why accident history reduces value', `<div class="prose">${WHY}</div>`),
    certification(R, T, opts),
    appendix(R, T),
  ].join('\n');
}

function renderTL(R, opts) {
  const T = 'Total Loss Valuation Report', v = R.vehicle, I = R.insurer;
  const below = R.gap > 0;
  const iRow = (label, val, cents) => (val == null ? '' : `<tr><th>${label}</th><td class="num">${money(val, cents)}</td></tr>`);
  const insurerComps = I.comps.length
    ? `<h3>The insurer’s comparables</h3><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Vehicle</th><th>Location</th><th class="r">Mileage</th><th class="r">Price</th><th class="r">Adjusted</th></tr></thead><tbody class="num">${I.comps.slice(0, 10).map((c) => `<tr><td>${esc(c.description)}</td><td>${esc(c.location || '—')}</td><td class="r">${num(c.mileage)}</td><td class="r">${money(c.price)}</td><td class="r">${money(c.adjusted_price)}</td></tr>`).join('')}</tbody></table></div>`
    : '';
  return [
    cover(R, T, opts, 'Market value', R.marketValue, `Insurer’s vehicle value<b class="num">${money(R.insurerValue)}</b><br>${below ? 'Difference' : 'Market value vs. insurer'}<b class="num">${money(R.gap)}</b>`),
    page(T, R, 'Summary of findings', `<div class="eyebrow">Section 1</div><h2 class="sec">Summary of findings</h2>
    <p class="sec-lead">The actual cash value of the vehicle below immediately before the loss, compared with the insurer’s valuation.</p>
    <div class="kpis"><div class="kpi hl"><div class="lbl">Market value</div><div class="v num">${money(R.marketValue)}</div><div class="s">Typical range ${money(R.marketLow)}–${money(R.marketHigh)}</div></div>
    <div class="kpi"><div class="lbl">Insurer’s vehicle value</div><div class="v num">${money(R.insurerValue)}</div><div class="s">${I.source === 'letter' ? 'From the insurer’s valuation' : 'As reported by the client'}</div></div>
    <div class="kpi"><div class="lbl">Difference</div><div class="v num">${money(R.gap)}</div><div class="s">${below ? 'Insurer value is below market' : 'Insurer value is at or above market'}</div></div></div>
    <table class="facts"><tr><th>Vehicle</th><td>${esc(vehName(v))}</td></tr><tr><th>VIN</th><td>${esc(v.vin || '—')}</td></tr>
    <tr><th>Mileage at time of loss</th><td class="num">${num(v.mileage)} miles</td></tr><tr><th>Date of loss</th><td>${fmtDate(R.dateOfLoss)}</td></tr>
    <tr><th>Pre-loss condition (client reported)</th><td>${esc(R.condition[0].toUpperCase() + R.condition.slice(1))}</td></tr>
    ${I.name ? `<tr><th>Insurer</th><td>${esc(I.name)}${I.claim ? ' · Claim ' + esc(I.claim) : ''}</td></tr>` : ''}
    <tr><th>Market evidence</th><td>${R.comps.length} comparable vehicles within ${R.radius} miles</td></tr></table>
    <div class="opinion"><div class="eyebrow">Opinion of value</div>Based on ${R.comps.length} comparable ${esc([v.year, v.make, v.model].join(' '))} vehicles offered for sale within ${R.radius} miles of the vehicle’s location, adjusted for mileage${R.conditionFactor !== 1 ? ' and condition' : ''}, it is my opinion that the vehicle’s actual cash value immediately before the loss was <b>${money(R.marketValue)}</b>${below ? `, <b>${money(R.gap)}</b> more than the insurer’s valuation of ${money(R.insurerValue)}` : ''}.</div>`),
    page(T, R, 'Vehicle and insurer valuation', `<div class="eyebrow">Section 2</div><h2 class="sec">Vehicle and insurer valuation</h2><p class="sec-lead">What was valued, and how the insurer valued it.</p>
    <h3>Vehicle identification</h3><table class="facts"><tr><th>Year / make / model</th><td>${esc([v.year, v.make, v.model].join(' '))}</td></tr><tr><th>Trim</th><td>${esc(v.trim || 'Not specified')}</td></tr>
    <tr><th>VIN</th><td>${esc(v.vin || '—')}</td></tr><tr><th>Odometer at loss</th><td class="num">${num(v.mileage)} miles (client reported)</td></tr>
    <tr><th>Condition</th><td>${esc(R.condition[0].toUpperCase() + R.condition.slice(1))} (client reported)</td></tr>${R.notes ? `<tr><th>Options / recent work</th><td>${esc(R.notes)}</td></tr>` : ''}</table>
    <h3>Insurer’s valuation</h3><table class="facts">${I.provider ? `<tr><th>Prepared with</th><td>${esc(I.provider)}${I.date ? ', ' + esc(fmtDate(I.date)) : ''}</td></tr>` : ''}
    ${iRow('Base value', I.base)}${iRow('Condition adjustment', I.conditionAdj)}${iRow('Other adjustments', I.otherAdj)}
    <tr><th>Insurer’s vehicle value</th><td class="num"><b>${money(I.value)}</b></td></tr>${iRow('Taxes and fees', I.taxes)}${iRow('Deductible', I.deductible)}${iRow('Settlement amount', I.settlement)}</table>
    ${insurerComps}`),
    page(T, R, 'Market value', `<div class="eyebrow">Section 3</div><h2 class="sec">Market value</h2>
    <p class="sec-lead">What the vehicle was worth immediately before the loss, measured from comparable vehicles offered for sale near it.</p>
    ${compsTable(R, 'Market value (median adjusted value' + (R.conditionFactor !== 1 ? ' × condition ' + R.conditionFactor.toFixed(2) : '') + ', rounded)', R.marketValue)}${plot(R)}${methodBoxes(R)}`),
    certification(R, T, opts),
    appendix(R, T),
  ].join('\n');
}

export function renderReport(R, opts) {
  opts = Object.assign({ appraiser: 'AutoValuate Appraiser', approval: null, draft: false }, opts);
  const title = R.type === 'dv' ? 'Diminished Value Report' : 'Total Loss Valuation Report';
  const body = R.type === 'dv' ? renderDV(R, opts) : renderTL(R, opts);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} ${esc(R.reportId)} | AutoValuate</title><meta name="robots" content="noindex">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700&family=Manrope:wght@700&display=swap">
<link rel="stylesheet" href="/assets/css/report.css">
<style>
@media print{@page{size:letter;margin:.45in .55in .5in}
.page{height:auto!important;min-height:0!important;overflow:visible!important;padding:0!important;break-after:page}
.cover{min-height:10in!important}.cover-top,.cover-main{padding-left:0!important;padding-right:0!important}.cover-top{padding:.4in .3in!important}
.tbl tr,.plot-row,.method div,.callout,.kpi{break-inside:avoid}}
${opts.draft ? '.page::after{content:"DRAFT — PENDING APPROVAL";position:absolute;top:45%;left:50%;transform:translate(-50%,-50%) rotate(-28deg);font:700 54px Manrope,sans-serif;color:#c0392b22;white-space:nowrap;pointer-events:none}' : ''}
</style></head><body>
<div class="toolbar"><div class="tb-left"><a href="/" class="brand"><span class="mark" aria-hidden="true" style="color:var(--blue)"><i></i><i></i><i></i><i></i></span>AutoValuate</a><span class="tb-tag">${opts.draft ? 'Draft' : esc(R.reportId)}</span></div>
<div class="tb-actions"><button type="button" onclick="window.print()">Save as PDF</button></div></div>
<main class="doc">${body}</main></body></html>`;
}
