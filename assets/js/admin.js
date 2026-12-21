/* Appraiser review queue. Password sign-in; every admin API call re-checks the session cookie. */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var status = 'review', current = null;
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function money(n) { return n == null ? '—' : '$' + Math.round(n).toLocaleString('en-US'); }
  function api(path, opts) {
    return fetch(path, Object.assign({ credentials: 'same-origin' }, opts)).then(function (r) {
      return r.json().catch(function () { return { status: 'error' }; }).then(function (d) { d._http = r.status; return d; });
    });
  }
  function authMsg(d) {
    if (d._http === 401) { showLogin(); return 'Signed out.'; }
    if (d.status === 'admin_not_configured') return 'Admin sign-in isn’t configured yet (ADMIN_PASSWORD).';
    return 'Couldn’t load (' + esc(d.status) + ').';
  }
  function showLogin() { $('#app').hidden = true; $('#signout').hidden = true; $('#login').hidden = false; $('#pw').focus(); }
  function showApp() { $('#login').hidden = true; $('#app').hidden = false; $('#signout').hidden = false; loadList(); }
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

  function loadList() {
    $('#list').innerHTML = '<li>Loading…</li>';
    api('/api/admin/orders' + (status ? '?status=' + status : '')).then(function (d) {
      if (d.status !== 'ok') { $('#list').innerHTML = '<li>' + authMsg(d) + '</li>'; return; }
      if (!d.orders.length) { $('#list').innerHTML = '<li class="muted">Nothing here.</li>'; return; }
      $('#list').innerHTML = d.orders.map(function (o) {
        return '<li data-id="' + esc(o.id) + '"' + (current === o.id ? ' class="on"' : '') + '><b>' + esc(o.vehicle) + '</b><small>' + esc(o.id) + ' · ' + (o.type === 'dv' ? 'DV' : 'Total loss') +
          ' · ' + esc(o.status) + (o.value != null ? ' · ' + money(o.value) : '') + '</small>' + (o.flags ? '<span class="pill warn">' + o.flags + ' flag' + (o.flags > 1 ? 's' : '') + '</span>' : '') +
          (o.error ? '<span class="pill warn">error</span>' : '') + '<br><small>' + esc(o.name || o.email || '') + ' · ' + new Date(o.updated_at).toLocaleString() + '</small></li>';
      }).join('');
      Array.prototype.forEach.call(document.querySelectorAll('#list li[data-id]'), function (li) { li.addEventListener('click', function () { open(li.dataset.id); }); });
    });
  }

  function open(id) {
    current = id;
    Array.prototype.forEach.call(document.querySelectorAll('#list li'), function (li) { li.classList.toggle('on', li.dataset.id === id); });
    $('#detail').innerHTML = 'Loading…';
    api('/api/admin/order?id=' + encodeURIComponent(id)).then(function (d) {
      if (d.status !== 'ok') { $('#detail').innerHTML = authMsg(d); return; }
      renderDetail(d.order);
    });
  }

  function renderDetail(o) {
    var p = (o.estimate && o.estimate.p) || {}, v = p.vehicle || {}, it = o.intake || {}, R = o.report || null, ai = o.ai || {};
    var html = '<h2 style="font-family:Manrope,Inter,sans-serif;margin:0 0 4px">' + esc([v.year, v.make, v.model, v.trim].filter(Boolean).join(' ')) + '</h2>' +
      '<p class="muted" style="margin:0 0 12px">' + esc(o.id) + ' · ' + (o.type === 'dv' ? 'Diminished value' : 'Total loss') + ' · <b>' + esc(o.status) + '</b>' + (o.error ? ' · <span style="color:#a2483b">' + esc(o.error) + '</span>' : '') + '</p>';
    if (o.flags && o.flags.length) html += '<div class="flags"><b>Check before approving</b><ul>' + o.flags.map(function (f) { return '<li>' + esc(f) + '</li>'; }).join('') + '</ul></div>';
    if (R && R.status === 'ok') {
      html += o.type === 'dv'
        ? '<div class="big3"><div>Pre-loss value<b>' + money(R.cleanValue) + '</b></div><div>Loss %<b>' + (R.lossPct * 100).toFixed(1) + '%</b></div><div>Diminished value<b>' + money(R.dv) + '</b></div></div>'
        : '<div class="big3"><div>Market value<b>' + money(R.marketValue) + '</b></div><div>Insurer value<b>' + money(R.insurerValue) + '</b></div><div>Difference<b>' + money(R.gap) + '</b></div></div>';
    }
    html += '<div class="actions">' +
      (R && R.status === 'ok' ? '<a class="button btn-blue" target="_blank" rel="noopener" href="/api/admin/report?id=' + encodeURIComponent(o.id) + '">Preview report</a>' : '') +
      (o.status === 'review' ? '<button class="button btn-dark" id="a-approve">Approve and sign</button>' : '') +
      (['review', 'failed', 'processing'].indexOf(o.status) !== -1 ? '<button class="button" style="border:1px solid #d3dfe4" id="a-info">Request info from customer</button>' : '') +
      (['processing', 'failed'].indexOf(o.status) !== -1 ? '<button class="button" style="border:1px solid #d3dfe4" id="a-continue">Continue processing</button>' : '') +
      (['review', 'failed', 'processing'].indexOf(o.status) !== -1 ? '<select id="a-from" style="height:42px;border:1px solid #d3dfe4;border-radius:5px;padding:0 8px"><option value="report">Recalculate</option><option value="photos">Re-read photos</option><option value="documents">Re-read documents</option><option value="comps">Re-pull comps</option></select><button class="button" style="border:1px solid #d3dfe4" id="a-rerun">Re-run</button>' : '') +
      '</div><div class="msg" id="a-msg"></div>';
    html += '<h3>Customer</h3><dl class="kv"><dt>Name</dt><dd>' + esc(it.name || o.name || '—') + '</dd><dt>Email</dt><dd>' + esc(it.email || o.email || '—') + '</dd>' +
      '<dt>Date of loss</dt><dd>' + esc(it.dateOfLoss || '—') + '</dd><dt>VIN</dt><dd>' + esc(it.vin || v.vin || '—') + '</dd><dt>Insurer / claim</dt><dd>' + esc([it.insurer, it.claimNumber].filter(Boolean).join(' · ') || '—') + '</dd>' +
      '<dt>Estimate answers</dt><dd>' + esc(o.type === 'dv'
        ? 'Repair $' + (p.repairCost || 0).toLocaleString() + ' · frame: ' + p.structural + ' · airbags: ' + (p.airbags ? 'yes' : 'no') + ' · prior: ' + p.priorDamage + (p.atFault ? ' · AT FAULT' : '') + (p.leased ? ' · leased' : '')
        : 'Offer $' + (p.insurerOffer || 0).toLocaleString() + ' · condition: ' + p.condition + ' · prior: ' + p.priorDamage + (p.notes ? ' · ' + p.notes : '')) + '</dd>' +
      '<dt>Paid</dt><dd>' + esc(o.paid_at ? new Date(o.paid_at).toLocaleString() : '—') + (o.stripe_session === 'test-bypass' ? ' (test)' : '') + '</dd></dl>';
    var files = o.files || [];
    var photos = files.filter(function (f) { return f.kind === 'photo'; }), docs = files.filter(function (f) { return f.kind !== 'photo'; });
    var fileUrl = function (f) { return '/api/admin/file?key=' + encodeURIComponent(f.key); };
    html += '<h3>Documents</h3><div class="doclist">' + (docs.length ? docs.map(function (f) { return '<a target="_blank" rel="noopener" href="' + fileUrl(f) + '">' + esc(f.kind) + ': ' + esc(f.name) + '</a>'; }).join('') : '<span class="muted">None</span>') + '</div>';
    html += '<h3>Photos (' + photos.length + ')</h3><div class="thumbs">' + photos.map(function (f) { return '<a target="_blank" rel="noopener" href="' + fileUrl(f) + '"><img loading="lazy" src="' + fileUrl(f) + '" alt=""></a>'; }).join('') + '</div>';
    if (ai.estimate) html += '<h3>AI: repair estimate</h3><pre>' + esc(['Total: ' + money(ai.estimate.repair_total), 'Structural: ' + (ai.estimate.structural.repaired ? 'YES — ' + ai.estimate.structural.evidence.join('; ') : 'no'),
      'Airbags: ' + (ai.estimate.airbag_deployment.deployed ? 'YES — ' + ai.estimate.airbag_deployment.evidence.join('; ') : 'no'),
      'Welded panels: ' + (ai.estimate.welded_panels_replaced.replaced ? 'yes — ' + ai.estimate.welded_panels_replaced.evidence.join('; ') : 'no'),
      'Areas: ' + ai.estimate.damage_areas.join(', '), '', ai.estimate.summary].join('\n')) + '</pre>';
    if (ai.letter) html += '<h3>AI: insurer document</h3><pre>' + esc(['Provider: ' + (ai.letter.provider || '—'), 'Vehicle value: ' + money(ai.letter.insurer_vehicle_value), 'Settlement: ' + money(ai.letter.settlement_amount),
      'DV offer: ' + money(ai.letter.diminished_value_offer), 'Comparables: ' + ai.letter.comparables.length, '', ai.letter.summary].join('\n')) + '</pre>';
    if (ai.photos) html += '<h3>AI: photos</h3><pre>' + esc(['Damage photos: ' + ai.photos.damage_photo_count + ' of ' + ai.photos.photos.length, 'Matches estimate: ' + ai.photos.consistent_with_estimate,
      'Same vehicle: ' + ai.photos.same_vehicle_as_reported, 'Airbags visible: ' + (ai.photos.airbag_deployment_visible ? 'yes' : 'no'), 'Structural indicators: ' + (ai.photos.structural_indicators.join('; ') || 'none'), '', ai.photos.summary].join('\n')) + '</pre>';
    $('#detail').innerHTML = html;

    var msg = $('#a-msg');
    var act = function (body, confirmText) {
      if (confirmText && !confirm(confirmText)) return;
      msg.textContent = 'Working…';
      api('/api/admin/order?id=' + encodeURIComponent(o.id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(function (d) {
        if (d.status === 'ok' && body.action === 'rerun') { runAll(); return; }
        if (d.status === 'ok') { msg.textContent = 'Done.'; loadList(); open(o.id); }
        else msg.textContent = 'Result: ' + d.status + (d.code ? ' (' + d.code + ')' : '');
      });
    };
    if ($('#a-approve')) $('#a-approve').addEventListener('click', function () { act({ action: 'approve' }, 'Approve and sign this report? The customer will be able to view it immediately.'); });
    if ($('#a-info')) $('#a-info').addEventListener('click', function () {
      var m = prompt('What should the customer provide? They’ll see this on their order page.'); if (m) act({ action: 'needs_info', message: m });
    });
    var runAll = function () {
      msg.textContent = 'Processing… (this can take a few minutes)';
      (function next() {
        api('/api/admin/order?id=' + encodeURIComponent(o.id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'continue' }) }).then(function (d) {
          if (d.status === 'processing' && !d.done) { msg.textContent = 'Finished step: ' + d.step + '…'; return next(); }
          if (d.status === 'busy') { msg.textContent = 'Another tab is running a step; retrying…'; return setTimeout(next, 5000); }
          msg.textContent = d.done ? 'Done: ' + d.status : 'Stopped: ' + d.status + (d.code ? ' (' + d.code + ')' : '');
          loadList(); open(o.id);
        });
      })();
    };
    if ($('#a-continue')) $('#a-continue').addEventListener('click', runAll);
    if ($('#a-rerun')) $('#a-rerun').addEventListener('click', function () {
      var from = $('#a-from').value;
      act({ action: 'rerun', from: from }, from === 'report' ? null : 'Re-running this step uses AI or market-data credits. Continue?');
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (b) {
    b.addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('#tabs button'), function (x) { x.classList.toggle('on', x === b); });
      status = b.dataset.s; loadList();
    });
  });
  api('/api/admin/login').then(function (d) { if (d.signedIn) showApp(); else showLogin(); });
})();
