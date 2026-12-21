/* AI document review with Claude: reads the repair estimate, the insurer's valuation letter and the
   damage photos, and returns structured facts the valuation uses. Every result is reviewed by the
   appraiser before a report is released. Needs ANTHROPIC_API_KEY. */
import Anthropic from '@anthropic-ai/sdk';
import { bytesToBase64, fail } from './util.js';

const MODEL = 'claude-opus-5-5';
const MAX_DOC_BYTES = 22 * 1024 * 1024; // stays under the 32 MB request limit after base64

const nul = (t) => ({ type: [t, 'null'] });
const strList = { type: 'array', items: { type: 'string' } };
const concernList = { type: 'array', items: { type: 'object', properties: {
  severity: { type: 'string', enum: ['high', 'medium', 'low'] }, summary: { type: 'string' }, detail: { type: 'string' },
}, required: ['severity', 'summary', 'detail'], additionalProperties: false } };
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const vehicleSchema = obj({ year: nul('integer'), make: nul('string'), model: nul('string'), trim: nul('string'), vin: nul('string'), mileage: nul('integer') });

const ESTIMATE_SCHEMA = obj({
  is_repair_estimate: { type: 'boolean' },
  document_type: { type: 'string' },
  vehicle: vehicleSchema,
  repair_facility: nul('string'),
  estimate_date: nul('string'),
  stage: { type: 'string', enum: ['original', 'supplement', 'final_invoice', 'unknown'] },
  repair_total: nul('number'),
  totals: obj({ parts: nul('number'), labor: nul('number'), paint_materials: nul('number'), sublet: nul('number'), tax: nul('number') }),
  line_items: { type: 'array', items: obj({ description: { type: 'string' }, operation: { type: 'string' }, category: { type: 'string', enum: ['body', 'structural', 'mechanical', 'electrical', 'refinish', 'glass', 'restraints', 'other'] }, amount: nul('number') }) },
  structural: obj({ repaired: { type: 'boolean' }, evidence: strList }),
  welded_panels_replaced: obj({ replaced: { type: 'boolean' }, evidence: strList }),
  airbag_deployment: obj({ deployed: { type: 'boolean' }, evidence: strList }),
  damage_areas: strList,
  summary: { type: 'string' },
  concerns: concernList,
});

const LETTER_SCHEMA = obj({
  is_valuation_document: { type: 'boolean' },
  document_type: { type: 'string' },
  provider: nul('string'),
  insurer: nul('string'),
  claim_number: nul('string'),
  vehicle: vehicleSchema,
  valuation_date: nul('string'),
  base_value: nul('number'),
  condition_adjustment: nul('number'),
  other_adjustments: nul('number'),
  insurer_vehicle_value: nul('number'),
  taxes_and_fees: nul('number'),
  deductible: nul('number'),
  settlement_amount: nul('number'),
  diminished_value_offer: nul('number'),
  condition_rating: nul('string'),
  comparables: { type: 'array', items: obj({ description: { type: 'string' }, mileage: nul('integer'), price: nul('number'), adjusted_price: nul('number'), location: nul('string') }) },
  summary: { type: 'string' },
  concerns: concernList,
});

const PHOTOS_SCHEMA = obj({
  photos: { type: 'array', items: obj({ index: { type: 'integer' }, shows_vehicle: { type: 'boolean' }, shows_damage: { type: 'boolean' }, area: { type: 'string' }, description: { type: 'string' } }) },
  damage_photo_count: { type: 'integer' },
  damage_areas: strList,
  consistent_with_estimate: { type: 'string', enum: ['yes', 'partly', 'no', 'unclear', 'no_estimate'] },
  airbag_deployment_visible: { type: 'boolean' },
  structural_indicators: strList,
  same_vehicle_as_reported: { type: 'string', enum: ['yes', 'no', 'unclear'] },
  summary: { type: 'string' },
  concerns: concernList,
});

const SYSTEM = `You review documents for AutoValuate, an independent vehicle valuation service. A professional appraiser uses your findings to prepare diminished value and total loss valuation reports, and reviews every report before it is released, so accuracy matters more than completeness: report what the documents actually show, use null when a value is not present, and put anything ambiguous, illegible, inconsistent or suspicious under "concerns" rather than guessing.

The appraiser reads "concerns" at a glance, so keep them few and useful: at most 5, most important first, and leave out trivia. For each one:
- severity "high": could change the value or make the report wrong or hard to defend (for example the wrong vehicle, a document that isn't what it should be, missing pages, an unclear repair total, uncertainty about structural repair or airbags).
- severity "medium": worth verifying but unlikely to change the value.
- severity "low": minor gaps.
- summary: a plain headline of 10 words or fewer.
- detail: one or two sentences explaining it.`;

function vehicleLine(order) {
  const v = (order.estimate && order.estimate.p && order.estimate.p.vehicle) || {};
  const it = order.intake || {};
  return [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ') + (it.vin ? ', VIN ' + it.vin : '') +
    (order.estimate && order.estimate.p ? ', about ' + Number(order.estimate.p.mileage).toLocaleString('en-US') + ' miles' : '');
}

async function fileBlocks(env, files) {
  const blocks = []; let total = 0;
  for (const f of files) {
    const obj = await env.FILES.get(f.key);
    if (!obj) continue;
    const buf = await obj.arrayBuffer();
    total += buf.byteLength;
    if (total > MAX_DOC_BYTES) fail(413, 'documents_too_large');
    const data = bytesToBase64(buf);
    blocks.push(f.type === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
      : { type: 'image', source: { type: 'base64', media_type: f.type, data } });
  }
  return blocks;
}

async function ask(env, content, schema) {
  if (!env.ANTHROPIC_API_KEY) fail(503, 'ai_unavailable');
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const response = await client.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'high', format: { type: 'json_schema', schema } },
    system: SYSTEM,
    messages: [{ role: 'user', content }],
  });
  if (response.stop_reason === 'refusal') fail(502, 'ai_refused');
  if (response.stop_reason === 'max_tokens') fail(502, 'ai_truncated');
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  try { return JSON.parse(text); } catch (e) { fail(502, 'ai_bad_output'); }
}

export async function reviewRepairEstimate(env, order) {
  const files = order.files.filter((f) => f.kind === 'estimate');
  if (!files.length) return null;
  const content = await fileBlocks(env, files);
  content.push({ type: 'text', text: `These ${files.length} file(s) were uploaded by the owner of a ${vehicleLine(order)} as the collision repair estimate (they may include supplements or a final invoice, as PDFs or photos of paper pages).

Extract the facts below.

- repair_total: the total cost of the collision repair before any deductible is subtracted, including tax. If there are supplements that restate a cumulative total, use the latest cumulative total; if the files are separate bills for different work, add them up. Explain which you did in "summary".
- line_items: the repair lines as written, with the amount for each when shown (use null when a line has no dollar amount). Include every line that has a description.
- structural.repaired: true only when the estimate shows repair of the vehicle's structure: frame or unibody straightening (a frame pull, frame machine or bench setup and anchoring), or replacing or sectioning structural members such as frame rails, aprons or strut towers, rocker panels or sills, pillars, floor pans, or rear body/frame rails. Pre- and post-repair scans, and measuring alone, are not structural repair. Quote the lines that support your answer in "evidence".
- welded_panels_replaced: true when panels that are welded on (quarter panels, roof, rear body panel) are replaced. Quote the lines.
- airbag_deployment.deployed: true when airbags deployed: airbag modules, seat belt pretensioners, or the restraint control module are replaced because of the collision. Quote the lines.
- vehicle: as printed on the estimate (VIN, year, make, model, mileage).
- concerns: anything an appraiser should double-check, such as a VIN or vehicle that doesn't match the one above, missing pages, totals that don't add up, or a document that isn't a repair estimate.` });
  return ask(env, content, ESTIMATE_SCHEMA);
}

export async function reviewInsurerLetter(env, order) {
  const files = order.files.filter((f) => f.kind === 'letter');
  if (!files.length) return null;
  const content = await fileBlocks(env, files);
  content.push({ type: 'text', text: `These ${files.length} file(s) were uploaded by the owner of a ${vehicleLine(order)} as their insurer's valuation or offer (for example a CCC, Mitchell or Audatex total loss valuation report, or an offer letter).

Extract the facts below.

- insurer_vehicle_value: the insurer's value of the vehicle itself after their condition and other adjustments, but before taxes, fees and the deductible. This is the figure to compare against market value.
- settlement_amount: the net amount the insurer offers to pay, when stated.
- diminished_value_offer: if this is a diminished value offer rather than a total loss valuation, the amount offered.
- comparables: the comparable vehicles the insurer used, with mileage, price and adjusted price when shown.
- base_value, condition_adjustment, other_adjustments, taxes_and_fees, deductible, condition_rating: as shown.
- concerns: anything an appraiser should double-check, such as a vehicle or VIN that doesn't match the one above, comparables that are far away or a different trim, unusually large condition deductions, or a document that isn't a valuation.` });
  return ask(env, content, LETTER_SCHEMA);
}

export async function reviewPhotos(env, order, estimateReview) {
  const files = order.files.filter((f) => f.kind === 'photo');
  if (!files.length) return null;
  const content = [];
  const blocks = await fileBlocks(env, files);
  blocks.forEach((b, i) => { content.push({ type: 'text', text: 'Photo ' + (i + 1) + ':' }); content.push(b); });
  const areas = estimateReview && estimateReview.damage_areas && estimateReview.damage_areas.length ? estimateReview.damage_areas.join(', ') : null;
  content.push({ type: 'text', text: `These ${files.length} photos were uploaded by the owner of a ${vehicleLine(order)} to show the collision damage (before or after repair).
${areas ? 'The repair estimate lists damage to: ' + areas + '.' : 'No repair estimate damage areas are available.'}

For each photo (numbered from 1), say whether it shows the vehicle and visible damage or repair work, and which area. Then:
- damage_photo_count: how many photos clearly show the vehicle's damage or repair.
- consistent_with_estimate: whether the damage shown matches the estimate's damage areas ("no_estimate" if none were given).
- airbag_deployment_visible and structural_indicators (for example a buckled rail, kinked pillar, or misaligned gaps), only when visible.
- same_vehicle_as_reported: whether the photos plausibly show the vehicle described above (body style, make, color consistency across photos).
- concerns: anything an appraiser should double-check, such as photos that look like stock or internet images, different vehicles across photos, or photos too dark or blurry to use.` });
  return ask(env, content, PHOTOS_SCHEMA);
}
