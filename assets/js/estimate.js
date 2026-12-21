/* AutoValuate estimator.
   Vehicle data: NHTSA vPIC (free, no key, CORS open).
   Trims + pricing: our Cloudflare functions /api/trims and /api/estimate, which call MarketCheck
   server-side. If they're unreachable (local preview, no key), the form still works and says so. */
(function () {
  'use strict';

  var NHTSA = 'https://vpic.nhtsa.dot.gov/api/vehicles';
  var VEHICLE_TYPES = ['car', 'multipurpose passenger vehicle (mpv)', 'truck'];
  var MAKES = ['Acura', 'Alfa Romeo', 'Aston Martin', 'Audi', 'Bentley', 'BMW', 'Buick', 'Cadillac', 'Chevrolet',
    'Chrysler', 'Dodge', 'Ferrari', 'Fiat', 'Ford', 'Genesis', 'GMC', 'Honda', 'Hummer', 'Hyundai', 'Infiniti',
    'Jaguar', 'Jeep', 'Kia', 'Lamborghini', 'Land Rover', 'Lexus', 'Lincoln', 'Lucid', 'Maserati', 'Mazda',
    'McLaren', 'Mercedes-Benz', 'Mercury', 'MINI', 'Mitsubishi', 'Nissan', 'Polestar', 'Pontiac', 'Porsche', 'Ram',
    'Rivian', 'Rolls-Royce', 'Saab', 'Saturn', 'Scion', 'Subaru', 'Suzuki', 'Tesla', 'Toyota', 'Volkswagen', 'Volvo'];

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  var state = { type: 'dv', entry: 'vin', vehicle: null, answers: {} };

  /* ---------- bot check (Cloudflare Turnstile) ----------
     Every request that can cost a MarketCheck call carries a fresh, single-use token.
     Usually invisible; a checkbox appears only if Cloudflare wants an interaction. */
  var ts = { id: null, ready: null, chain: Promise.resolve() };
  ts.ready = fetch('/api/config').then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; })
    .then(function (cfg) {
      if (!cfg || !cfg.turnstileSiteKey) return false;
      return new Promise(function (resolve) {
        var tries = 0;
        (function wait() {
          if (window.turnstile) {
            ts.id = window.turnstile.render('#ts-box', {
              sitekey: cfg.turnstileSiteKey, execution: 'execute', appearance: 'interaction-only',
              callback: function (t) { if (ts.pending) { ts.pending(t); ts.pending = null; } },
              'error-callback': function () { if (ts.pending) { ts.pending(null); ts.pending = null; } }
            });
            return resolve(true);
          }
          if (++tries > 100) return resolve(false);
          setTimeout(wait, 100);
        })();
      });
    });
  function getToken() {
    var next = ts.chain.then(function () {
      return ts.ready.then(function (ok) {
        if (!ok || ts.id === null) return null;
        return new Promise(function (resolve) {
          ts.pending = resolve;
          window.turnstile.reset(ts.id);
          window.turnstile.execute(ts.id);
          setTimeout(function () { if (ts.pending === resolve) { ts.pending = null; resolve(null); } }, 45000);
        });
      });
    });
    ts.chain = next.catch(function () {});
    return next;
  }

  /* ---------- helpers ---------- */
  function displayMake(raw) {
    if (!raw) return '';
    var hit = MAKES.filter(function (m) { return m.toLowerCase() === raw.toLowerCase(); })[0];
    if (hit) return hit;
    return raw.toLowerCase().replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); });
  }
  function digits(v) { return String(v || '').replace(/\D/g, ''); }
  function withCommas(n) { return n ? Number(n).toLocaleString('en-US') : ''; }
  function fillSelect(sel, items, placeholder) {
    sel.innerHTML = '';
    if (placeholder !== null) {
      var p = document.createElement('option'); p.value = ''; p.textContent = placeholder; sel.appendChild(p);
    }
    items.forEach(function (it) {
      var o = document.createElement('option');
      o.value = typeof it === 'string' ? it : it.value;
      o.textContent = typeof it === 'string' ? it : it.label;
      sel.appendChild(o);
    });
  }
  function getJSON(url) {
    return fetch(url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  }

  /* ---------- report type ---------- */
  function setType(t) {
    state.type = t === 'tl' ? 'tl' : 'dv';
    $$('.est-tab').forEach(function (b) {
      var on = b.dataset.type === state.type;
      b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('#incident-dv').hidden = state.type !== 'dv';
    $('#incident-tl').hidden = state.type !== 'tl';
    try {
      var u = new URL(location.href); u.searchParams.set('type', state.type);
      history.replaceState(null, '', u.toString());
    } catch (e) { /* file:// preview */ }
    hideResult();
  }

  /* ---------- segmented controls ---------- */
  function initSegs() {
    $$('.seg').forEach(function (seg) {
      var name = seg.dataset.name;
      seg.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return;
        Array.prototype.forEach.call(seg.children, function (c) { c.classList.toggle('on', c === b); });
        onSeg(name, b.dataset.value);
      });
    });
  }
  function onSeg(name, value) {
    if (name === 'entry') return setEntry(value);
    state.answers[name] = value;
    clearError(name);
    if (name === 'fault') $('#fault-notice').hidden = value !== 'yes';
    if (name === 'leased') $('#leased-notice').hidden = value !== 'yes';
  }

  /* ---------- vehicle entry ---------- */
  function setEntry(mode) {
    state.entry = mode;
    $('#entry-vin').hidden = mode !== 'vin';
    $('#entry-manual').hidden = mode !== 'manual';
    state.vehicle = null;
    resetTrim();
    if (mode === 'manual') updateManualVehicle();
    else if (state.vinDecoded) setVehicle(state.vinDecoded);
  }

  function resetTrim(msg) {
    var t = $('#trim');
    fillSelect(t, [], msg || 'Select your vehicle first');
    t.disabled = true;
  }
  function setVehicle(v) {
    state.vehicle = v;
    var t = $('#trim');
    var items = [];
    if (v.trim) items.push(v.trim);
    items.push({ value: 'unsure', label: 'Not sure' });
    fillSelect(t, items, null);
    t.disabled = false;
    clearError('vehicle');
    loadTrims(v);
  }

  /* Trims that actually exist in MarketCheck listings (server-side lookup). Falls back silently. */
  var normTrim = function (s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, ''); };
  function loadTrims(v) {
    var qs = 'year=' + encodeURIComponent(v.year) + '&make=' + encodeURIComponent(v.make) + '&model=' + encodeURIComponent(v.model);
    $('#trim-hint').textContent = 'Loading trims…';
    getToken().then(function (token) {
      if (!token) return null;
      return fetch('/api/trims?' + qs, { headers: { 'X-Turnstile-Token': token } })
        .then(function (r) { return r.ok ? r.json() : null; });
    }).catch(function () { return null; }).then(function (d) {
      if (state.vehicle !== v) return;
      $('#trim-hint').textContent = 'We’ll confirm your exact trim in your report.';
      if (!d || d.status !== 'ok' || !d.trims || !d.trims.length) return;
      var t = $('#trim');
      fillSelect(t, d.trims.concat([{ value: 'unsure', label: 'Not sure' }]), null);
      var match = d.trims.filter(function (x) { return v.trim && normTrim(x) === normTrim(v.trim); })[0];
      t.value = match || 'unsure';
      $('#trim-hint').textContent = 'Your trim affects value. Pick the closest match.';
    });
  }

  /* VIN */
  var VIN_RE = /^[A-HJ-NPR-Z0-9]{17}$/;
  function initVin() {
    var input = $('#vin');
    input.addEventListener('input', function () {
      var clean = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[IOQ]/g, '').slice(0, 17);
      if (clean !== input.value) input.value = clean;
      clearError('vin');
      if (clean.length === 17) decodeVin(clean);
    });
    $('#vin-clear').addEventListener('click', function () {
      state.vinDecoded = null; state.vehicle = null;
      $('#vin-decoded').hidden = true; input.hidden = false; input.value = ''; input.focus();
      resetTrim();
    });
  }
  function decodeVin(vin) {
    if (!VIN_RE.test(vin)) return showError('vin', 'That doesn’t look like a valid VIN.');
    showHint('vin', 'Decoding your VIN…');
    getJSON(NHTSA + '/DecodeVinValues/' + encodeURIComponent(vin) + '?format=json').then(function (d) {
      var r = d && d.Results && d.Results[0];
      if (!r || !r.Make || !r.Model || !r.ModelYear) throw new Error('no match');
      var v = { source: 'vin', vin: vin, year: r.ModelYear, make: displayMake(r.Make), model: r.Model, trim: (r.Trim || '').trim() };
      state.vinDecoded = v;
      $('#vin-label').textContent = v.year + ' ' + v.make + ' ' + v.model;
      $('#vin-decoded').hidden = false;
      $('#vin').hidden = true;
      showHint('vin', '');
      setVehicle(v);
    }).catch(function () {
      showHint('vin', '');
      showError('vin', 'We couldn’t decode that VIN. Double-check it, or choose “I don’t have my VIN” to pick your vehicle instead.');
    });
  }

  /* Manual: year → make → model (NHTSA, filtered to cars, SUVs/vans, and trucks) */
  var modelCache = {};
  function initManual() {
    var now = new Date().getFullYear() + 1, years = [];
    for (var y = now; y >= 1990; y--) years.push(String(y));
    fillSelect($('#year'), years, 'Select year');
    fillSelect($('#make'), MAKES, 'Select make');
    $('#year').addEventListener('change', loadModels);
    $('#make').addEventListener('change', loadModels);
    $('#model').addEventListener('change', updateManualVehicle);
  }
  function loadModels() {
    var year = $('#year').value, make = $('#make').value, sel = $('#model');
    clearError('vehicle'); state.vehicle = null; resetTrim();
    if (!year || !make) { fillSelect(sel, [], 'Select year and make first'); sel.disabled = true; return; }
    var key = year + '|' + make;
    fillSelect(sel, [], 'Loading models…'); sel.disabled = true;
    var p = modelCache[key] || Promise.all(VEHICLE_TYPES.map(function (t) {
      return getJSON(NHTSA + '/GetModelsForMakeYear/make/' + encodeURIComponent(make) + '/modelyear/' + year +
        '/vehicletype/' + encodeURIComponent(t) + '?format=json')
        .then(function (d) { return (d.Results || []).map(function (r) { return r.Model_Name; }); })
        .catch(function () { return null; });
    })).then(function (lists) {
      if (lists.every(function (l) { return l === null; })) throw new Error('lookup failed');
      var seen = {}, out = [];
      lists.forEach(function (l) { (l || []).forEach(function (m) { var k = m.toLowerCase(); if (!seen[k]) { seen[k] = 1; out.push(m); } }); });
      return out.sort(function (a, b) { return a.localeCompare(b); });
    });
    modelCache[key] = p;
    p.then(function (models) {
      if ($('#year').value !== year || $('#make').value !== make) return;
      if (!models.length) { fillSelect(sel, [], 'No models found for that year'); return; }
      fillSelect(sel, models, 'Select model'); sel.disabled = false;
    }).catch(function () {
      delete modelCache[key];
      fillSelect(sel, [], 'Couldn’t load models. Try again.');
      showError('vehicle', 'We couldn’t load the model list. Check your connection and reselect the year or make.');
    });
  }
  function updateManualVehicle() {
    var year = $('#year').value, make = $('#make').value, model = $('#model').value;
    if (year && make && model) setVehicle({ source: 'manual', year: year, make: make, model: model, trim: '' });
    else { state.vehicle = null; resetTrim(); }
  }

  /* ---------- formatting ---------- */
  function initFormatting() {
    $('#mileage').addEventListener('input', function (e) { e.target.value = withCommas(digits(e.target.value).slice(0, 7)); clearError('mileage'); });
    $('#zip').addEventListener('input', function (e) { e.target.value = digits(e.target.value).slice(0, 5); clearError('zip'); });
    $$('.money').forEach(function (inp) {
      inp.addEventListener('input', function () {
        var d = digits(inp.value).slice(0, 7);
        inp.value = d ? '$' + withCommas(d) : '';
        clearError(inp.id);
      });
    });
    $('#condition').addEventListener('change', function () { clearError('condition'); });
  }

  /* ---------- validation ---------- */
  function fieldFor(name) {
    if (name === 'vehicle') return state.entry === 'vin' ? $('#f-vin') : $('#f-model');
    return $('#f-' + name);
  }
  function showError(name, msg) {
    var f = fieldFor(name); if (!f) return;
    f.classList.add('invalid');
    var el = f.querySelector('.error');
    if (!el) { el = document.createElement('div'); el.className = 'error'; f.appendChild(el); }
    el.textContent = msg;
  }
  function clearError(name) {
    var f = fieldFor(name); if (!f) return;
    f.classList.remove('invalid');
    var el = f.querySelector('.error'); if (el) el.remove();
  }
  function showHint(name, msg) {
    var f = fieldFor(name), h = f && f.querySelector('.status-hint');
    if (!h && msg) { h = document.createElement('div'); h.className = 'hint status-hint'; f.appendChild(h); }
    if (h) { h.textContent = msg; h.hidden = !msg; }
  }

  function validate() {
    var errs = [];
    function need(ok, name, msg) { if (!ok) { showError(name, msg); errs.push(name); } else clearError(name); }

    if (state.entry === 'vin') need(!!state.vehicle, 'vin', 'Enter your 17-character VIN, or pick your vehicle instead.');
    else need(!!state.vehicle, 'vehicle', 'Select your vehicle’s year, make, and model.');
    var miles = Number(digits($('#mileage').value));
    need(miles > 0, 'mileage', 'Enter the mileage at the time of the loss.');
    need(/^\d{5}$/.test($('#zip').value), 'zip', 'Enter a 5-digit ZIP code.');

    if (state.type === 'dv') {
      need(!!state.answers.fault, 'fault', 'Choose one.');
      need(!!state.answers.leased, 'leased', 'Choose one.');
      need(!!state.answers.priorDv, 'priorDv', 'Choose one.');
      need(Number(digits($('#repairCost').value)) > 0, 'repairCost', 'Enter the approximate repair cost.');
      need(!!state.answers.frame, 'frame', 'Choose one.');
      need(!!state.answers.airbags, 'airbags', 'Choose one.');
    } else {
      need(Number(digits($('#offer').value)) > 0, 'offer', 'Enter the insurer’s settlement offer.');
      need(!!$('#condition').value, 'condition', 'Select the vehicle’s condition.');
      need(!!state.answers.priorTl, 'priorTl', 'Choose one.');
    }
    if (errs.length) {
      var first = fieldFor(errs[0]);
      if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return !errs.length;
  }

  /* ---------- submit / result ---------- */
  function payload() {
    var v = state.vehicle, trimSel = $('#trim').value;
    var p = {
      type: state.type,
      vehicle: { vin: v.vin || null, year: v.year, make: v.make, model: v.model, trim: trimSel && trimSel !== 'unsure' ? trimSel : null },
      mileage: Number(digits($('#mileage').value)),
      zip: $('#zip').value
    };
    if (state.type === 'dv') {
      p.atFault = state.answers.fault === 'yes';
      p.leased = state.answers.leased === 'yes';
      p.priorDamage = state.answers.priorDv;
      p.repairCost = Number(digits($('#repairCost').value));
      p.structural = state.answers.frame;
      p.airbags = state.answers.airbags === 'yes';
    } else {
      p.insurerOffer = Number(digits($('#offer').value));
      p.condition = $('#condition').value;
      p.notes = $('#options').value.trim();
      p.priorDamage = state.answers.priorTl;
    }
    return p;
  }

  /* Preliminary estimate from our server function (which calls MarketCheck). null = unavailable. */
  function getEstimate(p) {
    return getToken().then(function (token) {
      if (!token) return { status: 'verify_failed' };
      var body = Object.assign({}, p, { turnstileToken: token });
      return fetch('/api/estimate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        .then(function (r) {
          var ct = r.headers.get('content-type') || '';
          return ct.indexOf('application/json') !== -1 ? r.json() : null;
        });
    }).catch(function () { return null; });
  }

  function hideResult() { $('#est-result').hidden = true; }

  var money = function (n) { return '$' + withCommas(n); };
  function statusHtml(p, est) {
    if (!est || est.status === 'unavailable') {
      return '<h4>Live market pricing is being connected.</h4>' +
        '<p>Your vehicle details are complete. Preliminary estimates will appear here as soon as live market data is connected.</p>';
    }
    if (est.status === 'rate_limited') {
      return '<h4>You’ve reached today’s limit for free estimates.</h4>' +
        '<p>To keep this service free, each visitor can run a few estimates per day. Please try again tomorrow.</p>';
    }
    if (est.status === 'capacity') {
      return '<h4>Free estimates are paused for now.</h4>' +
        '<p>We’ve reached our limit for live market lookups. Please try again later.</p>';
    }
    if (est.status === 'verify_failed') {
      return '<h4>We couldn’t verify your request.</h4>' +
        '<p>Please refresh the page and try again. If it keeps happening, try a different browser.</p>';
    }
    if (est.status === 'invalid') {
      return '<h4>Something didn’t go through.</h4><p>Please check your details and try again.</p>';
    }
    if (est.status === 'insufficient') {
      return '<h4>Not enough local market data yet.</h4>' +
        '<p>We found ' + est.comps + ' comparable listing' + (est.comps === 1 ? '' : 's') + ' within ' + est.radius +
        ' miles, fewer than we need for a reliable estimate. We’d rather tell you than guess.</p>';
    }
    var basis = 'Based on ' + est.comps + ' comparable listings within ' + est.radius + ' miles.';
    var notes = '';
    if (est.limited) notes += '<p style="margin-top:8px">Limited local data, so the range is wider.</p>';
    if (est.trimUnknown) notes += '<p style="margin-top:8px">Selecting your exact trim will make this more precise.</p>';
    if (est.trimNoLocal) notes += '<p style="margin-top:8px">There are very few local listings of your trim, so the range is wider.</p>';
    var foot = '<p style="margin-top:12px">This is a preliminary estimate. Your full report documents the exact figure with comparable market evidence.</p>';

    if (est.type === 'dv') {
      var frame = est.ifFrameRepaired ?
        '<div class="notice">If the frame or structure was repaired, the loss could be as high as ' + money(est.ifFrameRepaired) + '. Check your repair estimate.</div>' : '';
      return '<div class="eyebrow" style="margin-bottom:6px">Estimated diminished value</div>' +
        '<div class="price-tag" style="font-size:clamp(36px,6vw,52px)">' + money(est.low) + ' – ' + money(est.high) + '</div>' +
        '<p style="margin-top:10px">' + basis + ' Typical clean-history market value: ' + money(est.cleanValue) + '.</p>' + notes + frame + foot;
    }
    var range = money(est.marketLow) + ' – ' + money(est.marketHigh);
    if (est.position === 'below') {
      return '<div class="eyebrow" style="margin-bottom:6px">Your offer vs. the local market</div>' +
        '<div class="price-tag" style="font-size:clamp(36px,6vw,52px)">' + money(est.gapLow) + ' – ' + money(est.gapHigh) + '</div>' +
        '<p style="margin-top:10px">That’s how far your insurer’s offer of ' + money(est.offer) + ' sits below the local market range of ' + range + '. ' + basis + '</p>' + notes + foot;
    }
    var where = est.position === 'within' ? 'falls within' : 'is at or above';
    return '<div class="eyebrow" style="margin-bottom:6px">Local market range</div>' +
      '<div class="price-tag" style="font-size:clamp(36px,6vw,52px)">' + range + '</div>' +
      '<p style="margin-top:10px">Your insurer’s offer of ' + money(est.offer) + ' ' + where + ' the typical local market range. ' + basis + '</p>' + notes;
  }
  function renderResult(p, est) {
    var v = p.vehicle;
    $('#r-type').textContent = p.type === 'dv' ? 'Diminished value estimate' : 'Total loss valuation estimate';
    $('#r-vehicle').textContent = [v.year, v.make, v.model, v.trim].filter(Boolean).join(' ');
    var meta = [withCommas(p.mileage) + ' mi', 'ZIP ' + p.zip];
    if (p.type === 'tl') meta.push('Insurer offer $' + withCommas(p.insurerOffer));
    $('#r-meta').textContent = meta.join(' · ');
    $('#r-fault').hidden = !(p.type === 'dv' && p.atFault);
    $('#r-status').innerHTML = statusHtml(p, est);
    renderBuy(p, est);
    $('#est-result').hidden = false;
    $('#est-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ---------- buy a full report (only offered when the estimate shows meaningful value) ---------- */
  function adminNote(est) {
    var a = est && est.admin; if (!a) return '';
    var why = a.offered ? (a.stripe ? 'Buy offered (Stripe).' : 'Buy offered in test mode (no charge).')
      : !a.eligible ? 'No Buy: estimate is under the $1,000 minimum or not a full result.'
      : !a.signingKey ? 'No Buy: ORDER_SIGNING_KEY is missing.'
      : !a.stripe && !a.bypass ? 'No Buy: Stripe not connected and PAYMENTS_BYPASS is not "on".' : 'No Buy: unknown reason.';
    return '<p class="est-note" style="text-align:left;margin-top:10px">Admin: ' + why + '</p>';
  }
  function renderBuy(p, est) {
    var box = $('#r-buy');
    $('#r-status').insertAdjacentHTML('beforeend', adminNote(est));
    if (!est || !est.purchase || !est.purchase.token) { box.hidden = true; box.innerHTML = ''; return; }
    var dv = p.type === 'dv';
    box.innerHTML =
      '<h4>Get your full report — $' + est.purchase.price + '</h4>' +
      '<ul class="buy-list"><li>Every comparable vehicle, with mileage adjustments</li><li>Step-by-step ' + (dv ? 'diminished value' : 'market value') + ' calculation</li>' +
      '<li>Reviewed and signed by a professional vehicle appraiser</li><li>Formatted to share with your insurance company</li></ul>' +
      '<label class="check"><input type="checkbox" id="buy-terms"> <span>I agree to the <a href="/terms/" target="_blank" rel="noopener">Terms of Service</a> and understand reports are non-refundable except as described in the <a href="/refund-policy/" target="_blank" rel="noopener">Refund Policy</a>.</span></label>' +
      (dv && p.atFault ? '<label class="check"><input type="checkbox" id="buy-fault"> <span>I understand diminished value is generally only recoverable when another driver was at fault.</span></label>' : '') +
      '<button type="button" class="button btn-dark buy-go" id="buy-go">Continue to secure payment</button>' +
      '<div class="error" id="buy-err" hidden></div>' +
      '<p class="est-note">After payment you’ll upload your ' + (dv ? 'repair estimate and photos of the damage' : 'insurer’s valuation') + '.</p>';
    box.hidden = false;
    $('#buy-go').addEventListener('click', function () { startCheckout(p, est); });
  }
  function startCheckout(p, est) {
    var err = $('#buy-err'), btn = $('#buy-go');
    err.hidden = true;
    if (!$('#buy-terms').checked) { err.textContent = 'Please agree to the Terms of Service to continue.'; err.hidden = false; return; }
    var fault = $('#buy-fault');
    if (fault && !fault.checked) { err.textContent = 'Please confirm the at-fault acknowledgment to continue.'; err.hidden = false; return; }
    btn.disabled = true; btn.textContent = 'Starting checkout…';
    fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: est.purchase.token, terms: true, atFaultAck: fault ? fault.checked : false }) })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (d) {
        if (d && d.status === 'ok' && d.url) {
          try { localStorage.setItem('av_last_order', JSON.stringify({ id: d.id, t: d.token, at: Date.now() })); } catch (e) { /* ignore */ }
          location.href = d.url; return;
        }
        var msg = { expired: 'This estimate has expired. Please run it again.', payments_unavailable: 'Checkout isn’t open yet. Please check back soon.' }[d && d.status];
        err.textContent = msg || 'Something went wrong starting checkout. Please try again.'; err.hidden = false;
        btn.disabled = false; btn.textContent = 'Continue to secure payment';
      })
      .catch(function () { err.textContent = 'Couldn’t reach checkout. Check your connection and try again.'; err.hidden = false; btn.disabled = false; btn.textContent = 'Continue to secure payment'; });
  }

  function initSubmit() {
    $('#est-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!validate()) return;
      var p = payload();
      try { sessionStorage.setItem('av_estimate_request', JSON.stringify(p)); } catch (err) { /* ignore */ }
      var btn = $('.est-submit'), label = btn.textContent;
      btn.disabled = true; btn.textContent = 'Checking the market…';
      getEstimate(p).then(function (est) {
        btn.disabled = false; btn.textContent = label;
        try { sessionStorage.setItem('av_estimate_result', JSON.stringify(est)); } catch (err) { /* ignore */ }
        renderResult(p, est);
      });
    });
    $('#r-edit').addEventListener('click', function () {
      hideResult();
      $('#est-form').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  /* ---------- init ---------- */
  $$('.est-tab').forEach(function (b) { b.addEventListener('click', function () { setType(b.dataset.type); }); });
  initSegs(); initVin(); initManual(); initFormatting(); initSubmit();
  var t = null;
  try { t = new URL(location.href).searchParams.get('type'); } catch (e) { /* ignore */ }
  setType(t);
  // Back from a canceled checkout: show the same estimate again.
  try {
    if (new URL(location.href).searchParams.get('canceled')) {
      var rp = JSON.parse(sessionStorage.getItem('av_estimate_request') || 'null'), re = JSON.parse(sessionStorage.getItem('av_estimate_result') || 'null');
      if (rp && re && rp.type === state.type) renderResult(rp, re);
    }
  } catch (e) { /* ignore */ }
})();
