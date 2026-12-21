/* AutoValuate order page: after payment the customer adds details and documents, then we build the report.
   The page drives report production one step at a time (/api/order/process) while it is open. */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var u = new URL(location.href);
  var ID = u.searchParams.get('id'), T = u.searchParams.get('t');
  var order = null, uploading = 0, driving = false;
  var link = location.origin + '/order/?id=' + encodeURIComponent(ID || '') + '&t=' + encodeURIComponent(T || '');
  if (u.searchParams.get('paid')) history.replaceState(null, '', link);

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function api(path, opts) {
    var sep = path.indexOf('?') === -1 ? '?' : '&';
    return fetch(path + sep + 'id=' + encodeURIComponent(ID) + '&t=' + encodeURIComponent(T), opts)
      .then(function (r) { return r.json().catch(function () { return { status: 'error' }; }).then(function (d) { d._http = r.status; return d; }); });
  }
  function head(eyebrow, title, lead) { $('#o-eyebrow').textContent = eyebrow; $('#o-title').textContent = title; $('#o-lead').textContent = lead || ''; }
  function body(html) { $('#o-body').innerHTML = html; }
  function vehicleName() { var v = (order && order.vehicle) || {}; return [v.year, v.make, v.model, v.trim].filter(Boolean).join(' '); }
  function linkBox() {
    return '<div class="notice"><strong>Save this link.</strong>It’s your private link to this order and your finished report.' +
      '<div class="linkbox"><input readonly value="' + esc(link) + '" aria-label="Your private order link"><button type="button" id="copy-link">Copy</button></div></div>';
  }
  function wireCopy() {
    var b = $('#copy-link'); if (!b) return;
    b.addEventListener('click', function () {
      var i = b.previousElementSibling; i.select();
      (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).catch(function () { document.execCommand('copy'); });
      b.textContent = 'Copied';
    });
  }

  function load() {
    if (!ID || !T) { head('Your order', 'Order not found', 'Open the full link from your confirmation.'); body(''); return; }
    return api('/api/order').then(function (d) {
      if (d.status !== 'ok') { head('Your order', 'Order not found', 'Open the full link from your confirmation.'); body(''); return; }
      order = d.order; render();
    }).catch(function () { head('Your order', 'Couldn’t load your order', 'Check your connection and refresh the page.'); });
  }

  var pollPay = 0;
  function render() {
    var s = order.status, dv = order.type === 'dv';
    var kind = dv ? 'Diminished value report' : 'Total loss valuation report';
    if (s === 'pending_payment') {
      head(kind, 'Confirming your payment…', vehicleName());
      body('<p>This usually takes a few seconds.</p>');
      if (pollPay++ < 20) setTimeout(load, 3000);
      else body('<p>We haven’t received confirmation of your payment yet. If you completed checkout, refresh this page in a minute.</p>' + linkBox());
      wireCopy(); return;
    }
    if (s === 'paid' || s === 'needs_info') return renderIntake();
    if (s === 'processing') { head(kind, 'Building your report', vehicleName()); renderProgress(); drive(); return; }
    if (s === 'review') {
      head(kind, 'Your report is in final review', vehicleName());
      body('<p>Your report has been prepared and is now with the appraiser for review and signature. Come back to this page to view it once it’s approved.</p>' + linkBox());
      wireCopy(); return;
    }
    if (s === 'approved') {
      head(kind, 'Your report is ready', vehicleName());
      body('<p>Your report has been reviewed and signed by the appraiser.</p><a class="button btn-dark" href="/report?id=' + encodeURIComponent(ID) + '&t=' + encodeURIComponent(T) + '">View your report</a>' +
        '<p class="est-note">Open it, then use “Save as PDF” to download a copy.</p>' + linkBox());
      wireCopy(); return;
    }
    head(kind, 'We’re finishing your report', vehicleName());
    body('<p>Your report needs a closer look from the appraiser before it can be completed. We’ll follow up at the email on your order.</p>' + linkBox());
    wireCopy();
  }

  /* ---------- intake ---------- */
  var ZONES = {
    dv: [
      { kind: 'estimate', title: 'Repair estimate', hint: 'The body shop or insurer estimate, including supplements. PDF, or a photo of each page.', min: 1 },
      { kind: 'photo', title: 'Photos of the damage', hint: 'At least 3 clear photos showing the damage, before or after repair.', min: 3 },
      { kind: 'letter', title: 'Insurer’s offer or valuation', hint: 'Optional. Any diminished value offer or valuation from the insurer.', min: 0 },
    ],
    tl: [
      { kind: 'letter', title: 'Insurer’s valuation report', hint: 'The total loss valuation from your insurer (for example CCC, Mitchell or Audatex). PDF, or a photo of each page.', min: 1 },
      { kind: 'photo', title: 'Photos of the vehicle', hint: 'Optional. Photos showing the vehicle’s condition.', min: 0 },
    ],
  };
  function renderIntake() {
    var dv = order.type === 'dv', it = order.intake || {};
    head(dv ? 'Diminished value report' : 'Total loss valuation report', 'Payment received. Let’s finish your report.', vehicleName());
    var vin = it.vin || (order.vehicle && order.vehicle.vin) || '';
    var today = new Date().toISOString().slice(0, 10);
    var msg = order.status === 'needs_info' && it.adminMessage
      ? '<div class="notice" style="margin-top:0"><strong>Your appraiser needs a little more information.</strong>' + esc(it.adminMessage) + '</div>' : '';
    body(msg + linkBox() +
      '<form id="intake" novalidate><div class="ord-section"><h2>Your details</h2><p>These appear on your report.</p><div class="grid2">' +
      field('name', 'Full name', '<input id="name" autocomplete="name" value="' + esc(it.name) + '">') +
      field('email', 'Email', '<input id="email" type="email" autocomplete="email" value="' + esc(it.email) + '">') +
      field('dateOfLoss', 'Date of loss', '<input id="dateOfLoss" type="date" max="' + today + '" value="' + esc(it.dateOfLoss) + '">') +
      field('vin', 'VIN', '<input id="vin" maxlength="17" autocapitalize="characters" spellcheck="false" value="' + esc(vin) + '">') +
      field('insurer', 'Insurance company <span class="opt">(optional)</span>', '<input id="insurer" value="' + esc(it.insurer) + '">') +
      field('claimNumber', 'Claim number <span class="opt">(optional)</span>', '<input id="claimNumber" value="' + esc(it.claimNumber) + '">') +
      '</div></div><div class="ord-section"><h2>Your documents</h2><p>Upload what you have. Everything stays private and is used only for your report.</p>' +
      ZONES[order.type].map(zone).join('') +
      '</div><div class="ord-section"><div class="error" id="intake-err" hidden></div><button type="submit" class="button btn-dark est-submit" id="intake-go">Submit and build my report</button>' +
      '<div class="est-note">You can’t change your documents after submitting.</div></div></form>');
    wireCopy();
    ZONES[order.type].forEach(function (z) {
      $('#file-' + z.kind).addEventListener('change', function (e) { addFiles(z.kind, Array.prototype.slice.call(e.target.files)); e.target.value = ''; });
    });
    $('#vin').addEventListener('input', function (e) { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/[IOQ]/g, '').slice(0, 17); });
    $('#intake').addEventListener('submit', function (e) { e.preventDefault(); submit(); });
    refreshFiles();
  }
  function field(id, label, input) { return '<div class="field" id="f-' + id + '"><label for="' + id + '">' + label + '</label>' + input + '</div>'; }
  function zone(z) {
    return '<div class="drop" id="z-' + z.kind + '"><div class="drop-head"><div><b>' + esc(z.title) + '</b><small>' + esc(z.hint) + '</small></div>' +
      '<label class="pick" for="file-' + z.kind + '">Add files</label><input type="file" id="file-' + z.kind + '" multiple accept="' + (z.kind === 'photo' ? 'image/*' : 'application/pdf,image/*') + '"></div><ul class="files" id="list-' + z.kind + '"></ul></div>';
  }
  function refreshFiles() {
    ZONES[order.type].forEach(function (z) {
      var list = $('#list-' + z.kind); if (!list) return;
      var files = order.files.filter(function (f) { return f.kind === z.kind; });
      list.innerHTML = files.map(function (f) {
        return '<li><span>' + esc(f.name) + ' · ' + Math.max(1, Math.round(f.size / 1024)) + ' KB</span><button type="button" data-key="' + esc(f.key) + '">Remove</button></li>';
      }).join('') + (pending[z.kind] ? '<li class="up"><span>Uploading ' + pending[z.kind] + ' file' + (pending[z.kind] > 1 ? 's' : '') + '…</span></li>' : '');
      Array.prototype.forEach.call(list.querySelectorAll('button[data-key]'), function (b) { b.addEventListener('click', function () { removeFile(b.dataset.key); }); });
      $('#z-' + z.kind).classList.toggle('need', files.length < z.min && submitTried);
    });
  }

  var pending = {}, submitTried = false;
  function resizeImage(file, maxDim, quality) {
    return createImageBitmap(file).then(function (bmp) {
      var scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
      var c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise(function (res, rej) { c.toBlob(function (b) { b ? res(b) : rej(new Error('encode')); }, 'image/jpeg', quality); });
    });
  }
  function prepare(kind, file) {
    if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
      if (kind === 'photo') return Promise.reject(new Error('Photos must be images.'));
      if (file.size > 20 * 1024 * 1024) return Promise.reject(new Error(file.name + ' is over 20 MB.'));
      return Promise.resolve({ blob: file, type: 'application/pdf', name: file.name });
    }
    return resizeImage(file, kind === 'photo' ? 2000 : 2400, kind === 'photo' ? 0.85 : 0.9)
      .then(function (b) { return { blob: b, type: 'image/jpeg', name: file.name.replace(/\.[^.]+$/, '') + '.jpg' }; })
      .catch(function () { throw new Error('We couldn’t read ' + file.name + '. Please upload a JPG, PNG or PDF.'); });
  }
  function addFiles(kind, files) {
    var err = $('#intake-err'); err.hidden = true;
    files.reduce(function (chain, file) {
      pending[kind] = (pending[kind] || 0) + 1; uploading++; refreshFiles();
      return chain.then(function () {
        return prepare(kind, file).then(function (f) {
          return api('/api/order/upload?kind=' + kind, { method: 'POST', headers: { 'Content-Type': f.type, 'X-File-Name': f.name }, body: f.blob });
        }).then(function (d) {
          if (d.status === 'ok') order = d.order;
          else throw new Error({ too_many: 'That’s the maximum number of files for this section.', too_large: file.name + ' is too large.', unsupported: file.name + ' isn’t a supported file type.' }[d.status] || 'Upload failed. Please try again.');
        }).catch(function (e) { err.textContent = e.message; err.hidden = false; })
          .then(function () { pending[kind]--; uploading--; refreshFiles(); });
      });
    }, Promise.resolve());
  }
  function removeFile(key) {
    api('/api/order/upload?key=' + encodeURIComponent(key), { method: 'DELETE' }).then(function (d) { if (d.status === 'ok') { order = d.order; refreshFiles(); } });
  }
  function setErr(id, msg) {
    var f = $('#f-' + id); if (!f) return;
    f.classList.toggle('invalid', !!msg);
    var e = f.querySelector('.error'); if (e) e.remove();
    if (msg) { e = document.createElement('div'); e.className = 'error'; e.textContent = msg; f.appendChild(e); }
  }
  function submit() {
    submitTried = true;
    var err = $('#intake-err'), btn = $('#intake-go'); err.hidden = true;
    if (uploading) { err.textContent = 'Please wait for your uploads to finish.'; err.hidden = false; return; }
    var data = { action: 'save' };
    ['name', 'email', 'dateOfLoss', 'vin', 'insurer', 'claimNumber'].forEach(function (k) { data[k] = $('#' + k).value.trim(); });
    var msgs = { name: 'Enter your full name.', email: 'Enter a valid email.', dateOfLoss: 'Enter the date of the loss.', vin: 'Enter your 17-character VIN.' };
    var bad = [];
    if (!data.name) bad.push('name');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.email)) bad.push('email');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.dateOfLoss)) bad.push('dateOfLoss');
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(data.vin)) bad.push('vin');
    ['name', 'email', 'dateOfLoss', 'vin'].forEach(function (k) { setErr(k, bad.indexOf(k) !== -1 ? msgs[k] : ''); });
    refreshFiles();
    var short = ZONES[order.type].filter(function (z) { return order.files.filter(function (f) { return f.kind === z.kind; }).length < z.min; });
    if (bad.length || short.length) {
      err.textContent = short.length ? 'Still needed: ' + short.map(function (z) { return z.min > 1 ? z.min + ' ' + z.title.toLowerCase() : z.title.toLowerCase(); }).join(', ') + '.' : 'Please fix the highlighted fields.';
      err.hidden = false; return;
    }
    btn.disabled = true; btn.textContent = 'Submitting…';
    api('/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }).then(function (d) {
      if (d.status === 'invalid' && d.errors) { Object.keys(d.errors).forEach(function (k) { setErr(k, msgs[k] || 'Check this field.'); }); throw new Error('Please fix the highlighted fields.'); }
      if (d.status !== 'ok') throw new Error('Couldn’t save your details. Please try again.');
      return api('/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'submit' }) });
    }).then(function (d) {
      if (d.status !== 'ok') throw new Error('Couldn’t submit yet. Please check that everything is uploaded.');
      order.status = 'processing'; render();
    }).catch(function (e) { err.textContent = e.message; err.hidden = false; btn.disabled = false; btn.textContent = 'Submit and build my report'; });
  }

  /* ---------- production ---------- */
  var STEP_LABELS;
  function renderProgress(current, finished) {
    var dv = order.type === 'dv';
    STEP_LABELS = [['comps', 'Pulling comparable vehicles near you'], ['documents', dv ? 'Reading your repair estimate' : 'Reading your insurer’s valuation'], ['photos', 'Reviewing your photos'], ['report', 'Calculating your report']];
    var idx = STEP_LABELS.map(function (s) { return s[0]; }).indexOf(current);
    body('<p>This usually takes a few minutes. You can leave this page open, or come back later with your link.</p><ul class="progress">' +
      STEP_LABELS.map(function (s, i) { var cls = finished || i < idx ? 'done' : i === idx ? 'on' : ''; return '<li class="' + cls + '"><i></i>' + esc(s[1]) + '</li>'; }).join('') + '</ul>' + linkBox());
    wireCopy();
  }
  function drive(current) {
    if (driving) return; driving = true;
    var names = ['comps', 'documents', 'photos', 'report'];
    var cur = current || 'comps';
    renderProgress(cur);
    (function step() {
      api('/api/order/process', { method: 'POST' }).then(function (d) {
        if (d.status === 'processing' && d.step) { cur = names[Math.min(names.indexOf(d.step) + 1, 3)]; renderProgress(cur); return step(); }
        if (d.status === 'busy') { setTimeout(step, 5000); return; }
        driving = false;
        if (d.done) { renderProgress(null, true); setTimeout(load, 800); return; }
        head(order.type === 'dv' ? 'Diminished value report' : 'Total loss valuation report', 'We’re finishing your report', vehicleName());
        body('<p>Something slowed us down while preparing your report. The appraiser has been notified and will finish it. Come back to this page later to check on it.</p>' + linkBox());
        wireCopy();
      }).catch(function () { driving = false; setTimeout(function () { drive(cur); }, 8000); });
    })();
  }

  load();
})();
