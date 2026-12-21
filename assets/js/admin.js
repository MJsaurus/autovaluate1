/* Appraiser review queue. Password sign-in; every admin API call re-checks the session cookie.
   Built for a quick glance: tabs with counts, short flag headlines, details one click away. */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  var orders = [], tab = 'review', current = null;

  var TABS = [
    { key: 'review', label: 'Needs review', match: function (o) { return o.status === 'review'; } },
    { key: 'progress', label: 'In progress', match: function (o) { return o.status === 'processing' && !o.error; } },
    { key: 'problems', label: 'Problems', match: function (o) { return o.status === 'failed' || (o.status === 'processing' && o.error); } },
    { key: 'customer', label: 'Waiting on customer', match: function (o) { return o.status === 'paid' || o.status === 'needs_info' || o.status === 'pending_payment'; } },
    { key: 'approved', label: 'Approved', match: function (o) { return o.status === 'approved'; } },
    { key: 'all', label: 'All', match: function () { return true; } },
  ];
  var STATUS = { pending_payment: 'Awaiting payment', paid: 'Awaiting customer upload', processing: 'Building', review: 'Needs review',
    approved: 'Approved', needs_info: 'Waiting on customer', failed: 'Problem' };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return n == null ? '—' : '$' + Math.round(n).toLocaleString('en-US'); }
  function when(s) { var d = new Date(s); return isNaN(d) ? '' : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }
  function api(path, opts) {
    return fetch(path, Object.assign({ credentials: 'same-origin' }, opts)).then(function (r) {
      return r.json().catch(function () { return { status: 'error' }; }).then(function (d) { d._http = r.status; return d; });
    });
  }
  function post(id, body) { return api('/api/admin/order?id=' + encodeURIComponent(id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }

  /* ---------- sign-in ---------- */
  function showLogin() { $('#tabs').innerHTML = ''; $('#app').hidden = true; $('#signout').hidden = true; $('#refresh').hidden = true; $('#login').hidden = false; $('#pw').focus(); }
  function showApp() { $('#login').hidden = true; $('#app').hidden = false; $('#signout').hidden = false; $('#refresh').hidden = false; loadOrders(); }
  $('#login').addEventListener('submit', function (e) {
    e.preventDefault();
    var err = $('#login-err'); err.hidden = true;
    api('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: $('#pw').value }) }).then(function (d) {
      if (d.status === 'ok') { $('#pw').value = ''; showApp(); return; }
      err.textContent = { wrong_password: 'Wrong password.', too_many_attempts: 'Too many attempts. Try again in an hour.', admin_not_configured: 'Admin sign-in isn’t configured yet (ADMIN_PASSWORD).' }[d.status] || 'Couldn’t sign in.';
      err.hidden = false;
    });
  });
  $('#signout').addEventListener('click', function () { api('/api/admin/login', { method: 'DELETE' }).then(showLogin); });
  $('#refresh').addEventListener('click', function () { loadOrders(); });

  /* ---------- queue ---------- */
  function loadOrders() {
    $('#list').innerHTML = '<li class="empty" style="cursor:default;border:0">Loading…</li>';
    api('/api/admin/orders').then(function (d) {
      if (d._http === 401) return showLogin();
      if (d.status !== 'ok') { $('#list').innerHTML = '<li class="empty" style="border:0">Couldn’t load orders (' + esc(d.status) + ').</li>'; return; }
      orders = d.orders; renderTabs(); renderList();
      if (current && !orders.some(function (o) { return o.id === current; })) current = null;
      if (!current) renderEmptyDetail();
    });
  }
  function renderTabs() {
    $('#tabs').innerHTML = TABS.map(function (t) {
      var n = orders.filter(t.match).length;
      return '<button type="button" data-k="' + t.key + '"' + (t.key === tab ? ' class="on"' : '') + '>' + t.label + '<span class="n">' + n + '</span></button>';
    }).join('');
    $$('#tabs button').forEach(function (b) {
      b.addEventListener('click', function () { tab = b.dataset.k; current = null; renderTabs(); renderList(); renderEmptyDetail(); });
    });
  }
  function flagBadges(f, o) {
    if (!f) return '';
    var out = '';
    if (f.high) out += '<span class="b high">' + f.high + ' need action</span>';
    if (f.medium) out += '<span class="b medium">' + f.medium + ' to check</span>';
    if (!f.high && !f.medium && o.status === 'review') out += '<span class="b ok">Nothing to check</span>';
    if (o.error) out += '<span class="b high">Error</span>';
    return out;
  }
  function renderList() {
    var t = TABS.filter(function (x) { return x.key === tab; })[0];
    var rows = orders.filter(t.match);
    if (!rows.length) { $('#list').innerHTML = '<li class="empty" style="cursor:default;border:0">Nothing here.</li>'; return; }
    $('#list').innerHTML = rows.map(function (o) {
      return '<li data-id="' + esc(o.id) + '"' + (o.id === current ? ' class="on"' : '') + '><div class="row1"><span>' + esc(o.vehicle) + '</span><span>' + (o.value != null ? money(o.value) : '') + '</span></div>' +
        '<div class="row2">' + (o.type === 'dv' ? 'Diminished value' : 'Total loss') + ' · ' + esc(o.name || o.email || 'No name yet') + ' · ' + when(o.updated_at) + '</div>' +
        '<div class="badges">' + (tab === 'all' ? '<span class="b low">' + esc(STATUS[o.status] || o.status) + '</span>' : '') + flagBadges(o.flags, o) + '</div></li>';
    }).join('');
    $$('#list li[data-id]').forEach(function (li) { li.addEventListener('click', function () { open(li.dataset.id); }); });
  }
  function renderEmptyDetail() { $('#detail').innerHTML = '<div class="empty"><b>Pick an order</b>Select one on the left to review it.</div>'; }

  /* ---------- one order ---------- */
  function open(id) {
    current = id;
    $$('#list li').forEach(function (li) { li.classList.toggle('on', li.dataset.id === id); });
    $('#detail').innerHTML = '<div class="empty">Loading…</div>';
    api('/api/admin/order?id=' + encodeURIComponent(id)).then(function (d) {
      if (d._http === 401) return showLogin();
      if (current !== id) return;
      if (d.status !== 'ok') { $('#detail').innerHTML = '<div class="empty">Couldn’t load this order.</div>'; return; }
      renderDetail(d.order);
    });
  }
  function normFlag(f) {
    if (f && typeof f === 'object') return { severity: f.severity || 'medium', area: f.area || '', summary: f.summary || '', detail: f.detail || '' };
    var s = String(f || ''), area = /^AI \(photos\)/.test(s) ? 'Photos' : /^AI/.test(s) ? 'Documents' : '';
    var text = s.replace(/^AI( \(photos\))?:\s*/, '');
    return { severity: 'medium', area: area, summary: text.length > 80 ? text.slice(0, 78) + '…' : text, detail: text.length > 80 ? text : '' };
  }
  function item(f) {
    return '<details class="it"><summary><span>' + esc(f.summary) + '</span><span class="area">' + esc(f.area) + '</span></summary>' + (f.detail ? '<p>' + esc(f.detail) + '</p>' : '<p>No further detail.</p>') + '</details>';
  }
  function attention(o) {
    var fl = (o.flags || []).map(normFlag);
    if (!fl.length) return '<div class="att"><div class="ok-line">' + (o.status === 'review' ? 'Nothing flagged. Skim the preview and approve.' : 'Nothing flagged.') + '</div></div>';
    var by = function (s) { return fl.filter(function (f) { return f.severity === s; }); };
    var hi = by('high'), md = by('medium'), lo = by('low');
    var h = '<div class="att"><div class="att-h">' + (o.status === 'approved' ? 'Review notes' : 'Check before approving') + (hi.length ? ' <span class="b high">' + hi.length + ' need action</span>' : '') + (md.length ? ' <span class="b medium">' + md.length + ' to check</span>' : '') + (lo.length ? ' <span class="b low">' + lo.length + ' minor</span>' : '') + '</div>';
    if (hi.length) h += '<div class="grp high"><h4>Needs action</h4>' + hi.map(item).join('') + '</div>';
    if (md.length) h += '<div class="grp medium"><h4>Worth checking</h4>' + md.map(item).join('') + '</div>';
    if (lo.length) h += '<details class="grp low"><summary>' + lo.length + ' minor note' + (lo.length > 1 ? 's' : '') + '</summary>' + lo.map(item).join('') + '</details>';
    return h + '</div>';
  }

  function renderDetail(o) {
    var p = (o.estimate && o.estimate.p) || {}, v = p.vehicle || {}, it = o.intake || {}, R = o.report || null, ai = o.ai || {};
    var h = '<div class="d-head"><div><div class="eyebrow">' + (o.type === 'dv' ? 'Diminished value report' : 'Total loss valuation') + '</div><h2>' + esc([v.year, v.make, v.model, v.trim].filter(Boolean).join(' ')) + '</h2>' +
      '<div class="d-sub">' + esc(it.name || o.name || 'No name yet') + ' · ' + esc(o.id) + ' · ' + when(o.created_at) + (o.stripe_session === 'test-bypass' ? ' · test order' : '') + '</div></div>' +
      '<span class="status ' + esc(o.status) + '">' + esc(STATUS[o.status] || o.status) + '</span></div>';
    if (o.error) h += '<div class="notice" style="border-left-color:#a2352a"><strong>Stopped with an error.</strong>' + esc(o.error) + '</div>';
    if (R && R.status === 'ok') {
      h += o.type === 'dv'
        ? '<div class="kpis"><div><small>Pre-loss value</small><b>' + money(R.cleanValue) + '</b></div><div><small>Loss</small><b>' + (R.lossPct * 100).toFixed(1) + '%</b></div><div class="hl"><small>Diminished value</small><b>' + money(R.dv) + '</b></div></div>'
        : '<div class="kpis"><div class="hl"><small>Market value</small><b>' + money(R.marketValue) + '</b></div><div><small>Insurer value</small><b>' + money(R.insurerValue) + '</b></div><div><small>Difference</small><b>' + money(R.gap) + '</b></div></div>';
    } else h += '<div style="height:14px"></div>';
    h += '<div class="acts">' +
      (R && R.status === 'ok' ? '<a class="button btn-blue" target="_blank" rel="noopener" href="/api/admin/report?id=' + encodeURIComponent(o.id) + '">Preview report</a>' : '') +
      (o.status === 'review' ? '<button class="button btn-dark" id="a-approve">Approve and sign</button>' : '') +
      (['review', 'failed', 'processing'].indexOf(o.status) !== -1 ? '<button class="button btn-line" id="a-info">Ask customer for info</button>' : '') +
      (['processing', 'failed'].indexOf(o.status) !== -1 ? '<button class="button btn-line" id="a-continue">Finish building</button>' : '') +
      '</div><div class="msg" id="a-msg"></div>';
    if (['review', 'failed', 'processing'].indexOf(o.status) !== -1) {
      h += '<details class="more"><summary>Re-run a step</summary><div class="row"><select id="a-from"><option value="report">Recalculate (free)</option><option value="photos">Re-read photos (AI)</option><option value="documents">Re-read documents (AI)</option><option value="comps">Re-pull comps (market data)</option></select><button class="button btn-line" style="width:auto;margin:0;min-height:40px;padding:8px 16px" id="a-rerun">Re-run</button></div></details>';
    }
    h += attention(o);

    h += '<details class="sec"><summary>Customer and claim</summary><dl class="kv">' +
      '<dt>Name</dt><dd>' + esc(it.name || o.name || '—') + '</dd><dt>Email</dt><dd>' + esc(it.email || o.email || '—') + '</dd>' +
      '<dt>Date of loss</dt><dd>' + esc(it.dateOfLoss || '—') + '</dd><dt>VIN</dt><dd>' + esc(it.vin || v.vin || '—') + '</dd>' +
      '<dt>Insurer / claim</dt><dd>' + esc([it.insurer, it.claimNumber].filter(Boolean).join(' · ') || '—') + '</dd>' +
      '<dt>Their answers</dt><dd>' + esc(o.type === 'dv'
        ? 'Repair $' + Number(p.repairCost || 0).toLocaleString() + ' · frame: ' + p.structural + ' · airbags: ' + (p.airbags ? 'yes' : 'no') + ' · prior damage: ' + p.priorDamage + (p.atFault ? ' · at fault' : '') + (p.leased ? ' · leased' : '')
        : 'Offer $' + Number(p.insurerOffer || 0).toLocaleString() + ' · condition: ' + p.condition + ' · prior damage: ' + p.priorDamage + (p.notes ? ' · ' + p.notes : '')) + '</dd>' +
      '<dt>Paid</dt><dd>' + esc(o.paid_at ? when(o.paid_at) : '—') + (o.stripe_session === 'test-bypass' ? ' (test, no charge)' : '') + '</dd></dl></details>';

    var files = o.files || [], fileUrl = function (f) { return '/api/admin/file?key=' + encodeURIComponent(f.key); };
    var photos = files.filter(function (f) { return f.kind === 'photo'; }), docs = files.filter(function (f) { return f.kind !== 'photo'; });
    var KIND = { estimate: 'Repair estimate', letter: 'Insurer document' };
    h += '<details class="sec"><summary>Documents and photos (' + docs.length + ' + ' + photos.length + ')</summary><div class="doclist">' +
      (docs.length ? docs.map(function (f) { return '<a target="_blank" rel="noopener" href="' + fileUrl(f) + '">' + esc(KIND[f.kind] || f.kind) + ': ' + esc(f.name) + '</a>'; }).join('') : '<span class="muted">No documents</span>') +
      '</div><div class="thumbs">' + photos.map(function (f) { return '<a target="_blank" rel="noopener" href="' + fileUrl(f) + '"><img loading="lazy" src="' + fileUrl(f) + '" alt=""></a>'; }).join('') + '</div></details>';

    var aiHtml = '';
    if (ai.estimate) {
      var e = ai.estimate;
      aiHtml += '<h4 style="margin:6px 0 2px">Repair estimate</h4><dl class="kv"><dt>Total</dt><dd>' + money(e.repair_total) + '</dd>' +
        '<dt>Structural repair</dt><dd>' + (e.structural.repaired ? 'Yes — ' + esc(e.structural.evidence.join('; ')) : 'No') + '</dd>' +
        '<dt>Airbags deployed</dt><dd>' + (e.airbag_deployment.deployed ? 'Yes — ' + esc(e.airbag_deployment.evidence.join('; ')) : 'No') + '</dd>' +
        '<dt>Welded panels</dt><dd>' + (e.welded_panels_replaced.replaced ? 'Yes — ' + esc(e.welded_panels_replaced.evidence.join('; ')) : 'No') + '</dd>' +
        '<dt>Damage areas</dt><dd>' + esc((e.damage_areas || []).join(', ') || '—') + '</dd></dl><p>' + esc(e.summary) + '</p>';
    }
    if (ai.letter) {
      var l = ai.letter;
      aiHtml += '<h4 style="margin:6px 0 2px">Insurer document</h4><dl class="kv"><dt>Type</dt><dd>' + esc(l.document_type || l.provider || '—') + '</dd><dt>Vehicle value</dt><dd>' + money(l.insurer_vehicle_value) + '</dd>' +
        '<dt>Settlement</dt><dd>' + money(l.settlement_amount) + '</dd><dt>DV offer</dt><dd>' + money(l.diminished_value_offer) + '</dd><dt>Their comparables</dt><dd>' + (l.comparables || []).length + '</dd></dl><p>' + esc(l.summary) + '</p>';
    }
    if (ai.photos) {
      var ph = ai.photos;
      aiHtml += '<h4 style="margin:6px 0 2px">Photos</h4><dl class="kv"><dt>Show damage</dt><dd>' + ph.damage_photo_count + ' of ' + (ph.photos || []).length + '</dd><dt>Match the estimate</dt><dd>' + esc(ph.consistent_with_estimate) + '</dd>' +
        '<dt>Same vehicle</dt><dd>' + esc(ph.same_vehicle_as_reported) + '</dd><dt>Structural signs</dt><dd>' + esc((ph.structural_indicators || []).join('; ') || 'None seen') + '</dd></dl><p>' + esc(ph.summary) + '</p>';
    }
    if (aiHtml) h += '<details class="sec ai"><summary>What the AI read</summary>' + aiHtml + '</details>';
    $('#detail').innerHTML = h;
    wire(o);
  }

  function wire(o) {
    var msg = $('#a-msg');
    var after = function () { loadOrders(); open(o.id); };
    var runAll = function () {
      msg.textContent = 'Building… this can take a few minutes.';
      (function next() {
        post(o.id, { action: 'continue' }).then(function (d) {
          if (d.status === 'processing' && !d.done) { msg.textContent = 'Building… finished ' + d.step + '.'; return next(); }
          if (d.status === 'busy') { msg.textContent = 'Another tab is working on it; retrying…'; return setTimeout(next, 5000); }
          msg.textContent = d.done ? 'Done.' : 'Stopped: ' + d.status + (d.code ? ' (' + d.code + ')' : '');
          after();
        });
      })();
    };
    var on = function (id, fn) { var el = $('#' + id); if (el) el.addEventListener('click', fn); };
    on('a-approve', function () {
      if (!confirm('Approve and sign this report? The customer can view it right away.')) return;
      msg.textContent = 'Approving…';
      post(o.id, { action: 'approve' }).then(function (d) { msg.textContent = d.status === 'ok' ? 'Approved.' : 'Couldn’t approve (' + d.status + ').'; after(); });
    });
    on('a-info', function () {
      var m = prompt('What should the customer send or fix? They’ll see this on their order page.');
      if (!m) return;
      post(o.id, { action: 'needs_info', message: m }).then(function (d) { msg.textContent = d.status === 'ok' ? 'Sent to the customer’s order page.' : 'Couldn’t send (' + d.status + ').'; after(); });
    });
    on('a-continue', runAll);
    on('a-rerun', function () {
      var from = $('#a-from').value;
      if (from !== 'report' && !confirm('This uses AI or market-data credits. Re-run?')) return;
      post(o.id, { action: 'rerun', from: from }).then(function (d) { if (d.status === 'ok') runAll(); else msg.textContent = 'Couldn’t re-run (' + d.status + ').'; });
    });
  }

  api('/api/admin/login').then(function (d) { if (d.signedIn) showApp(); else showLogin(); });
})();
