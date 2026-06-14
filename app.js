/* ============================================================
   SplitSnap — bill splitting that runs entirely in the browser.
   No backend, no account, no data leaves the device.
   ============================================================ */
(function () {
  'use strict';

  // ---------- constants ----------
  const STORE_KEY = 'splitsnap:v1';
  const PALETTE = ['#0E8F6F', '#E08A2B', '#5B6BD6', '#C0492F', '#1E9E8A',
                   '#A24FB0', '#3C7DD9', '#D2604A', '#6B8E23', '#B0476E'];
  const CURRENCIES = [
    { code: 'INR', sym: '₹' }, { code: 'USD', sym: '$' }, { code: 'EUR', sym: '€' },
    { code: 'GBP', sym: '£' }, { code: 'AED', sym: 'د.إ' }, { code: 'SGD', sym: 'S$' },
    { code: 'AUD', sym: 'A$' }, { code: 'CAD', sym: 'C$' }, { code: 'JPY', sym: '¥' }
  ];
  // Tesseract.js is fetched on demand the first time you scan a bill.
  const OCR_SRC = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
  const OCR_SKIP = /(sub ?total|total|balance|amount due|tax|gst|cgst|sgst|vat|service|tip|gratuity|cash|change|card|visa|master|paid|round|discount|qty|invoice|bill no|table|order|thank)/i;
  const PRICE_RE = /(\d{1,3}(?:[,\s]\d{3})*(?:\.\d{1,2})?|\d+\.\d{1,2})\s*$/;

  // ---------- state ----------
  let state = null;
  let history = [];

  function uid() { return Math.random().toString(36).slice(2, 9); }
  function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }

  function blankSplit() {
    return {
      id: uid(),
      createdAt: Date.now(),
      title: '',
      currency: 'INR',
      people: [],
      items: [],
      charges: { tax: { mode: 'percent', value: '' }, tip: { mode: 'amount', value: '' },
                 discount: { mode: 'amount', value: '' }, distribute: 'proportional' },
      splitMode: 'item',
      payerId: null,
      payerUpi: '',
      payerRevolut: ''
    };
  }

  // ---------- persistence (degrades gracefully if storage blocked) ----------
  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) history = JSON.parse(raw).history || [];
    } catch (e) { history = []; }
  }
  function persist() {
    if (!state) return;
    const i = history.findIndex(h => h.id === state.id);
    const hasContent = state.items.length || state.people.length || state.title;
    if (hasContent) {
      if (i >= 0) history[i] = state; else history.unshift(state);
      history = history.slice(0, 30);
    }
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ history })); } catch (e) { /* private mode */ }
  }

  // ---------- helpers ----------
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  function sym() { return (CURRENCIES.find(c => c.code === state.currency) || CURRENCIES[0]).sym; }
  function money(n) {
    const s = sym();
    const v = (Math.round((n + Number.EPSILON) * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return s + v;
  }
  function colorFor(i) { return PALETTE[i % PALETTE.length]; }
  function nameOf(id) { const p = state.people.find(x => x.id === id); return p ? p.name : '?'; }
  function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

  let toastTimer;
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  // ---------- core split calculation ----------
  function computeSplit() {
    const ids = state.people.map(p => p.id);
    const base = Object.fromEntries(ids.map(id => [id, 0]));
    let subtotal = 0;

    for (const it of state.items) {
      const price = Number(it.price) || 0;
      subtotal += price;
      const assignees = (it.assignedTo && it.assignedTo.length) ? it.assignedTo : ids;
      const valid = assignees.filter(id => ids.includes(id));
      const share = valid.length ? price / valid.length : 0;
      for (const id of valid) base[id] += share;
    }
    if (state.splitMode === 'even' && ids.length) {
      const each = subtotal / ids.length;
      for (const id of ids) base[id] = each;
    }
    const personSubtotal = { ...base };

    const amt = c => (!c || c.value === '' || c.value == null) ? 0
      : (c.mode === 'percent' ? subtotal * (Number(c.value) || 0) / 100 : (Number(c.value) || 0));
    const tax = amt(state.charges.tax), tip = amt(state.charges.tip), discount = amt(state.charges.discount);
    const extra = tax + tip - discount;

    for (const id of ids) {
      if (state.charges.distribute === 'even') base[id] += extra / (ids.length || 1);
      else {
        const frac = subtotal > 0 ? personSubtotal[id] / subtotal : 1 / (ids.length || 1);
        base[id] += extra * frac;
      }
    }

    const grand = round2(subtotal + extra);
    const rounded = {}; let sum = 0;
    for (const id of ids) { rounded[id] = round2(base[id]); sum += rounded[id]; }
    const order = [...ids].sort((a, b) => rounded[b] - rounded[a]);
    const step = (grand - sum) >= 0 ? 0.01 : -0.01;
    let cents = Math.round(Math.abs(grand - sum) * 100), i = 0;
    while (cents > 0 && order.length) { const k = order[i % order.length]; rounded[k] = round2(rounded[k] + step); i++; cents--; }

    return { perPerson: rounded, personSubtotal, subtotal: round2(subtotal), tax: round2(tax),
             tip: round2(tip), discount: round2(discount), grand };
  }

  // ---------- view switching ----------
  function show(view) {
    $$('.view').forEach(v => { v.hidden = v.id !== 'view-' + view; });
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  // ---------- HOME ----------
  function renderHome() {
    const list = $('#recentsList'), wrap = $('#recents');
    if (!history.length) { wrap.hidden = true; return; }
    wrap.hidden = false;
    list.innerHTML = '';
    history.forEach(h => {
      const tmpState = state; state = h; const total = computeSplit().grand; const cs = sym(); state = tmpState;
      const li = document.createElement('li');
      const d = new Date(h.createdAt);
      li.innerHTML = `<button class="recent-item" data-open="${h.id}">
          <span><span class="ri-title">${escapeHtml(h.title || 'Untitled split')}</span><br>
          <span class="ri-meta">${h.people.length} people · ${d.toLocaleDateString()}</span></span>
          <span style="display:flex;align-items:center;gap:10px">
            <span class="ri-amt">${cs}${total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
          </span>
        </button>
        <button class="ri-del" data-del="${h.id}" aria-label="Delete split" title="Delete">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>
        </button>`;
      li.style.display = 'flex'; li.style.gap = '6px'; li.style.alignItems = 'stretch';
      li.querySelector('.recent-item').style.flex = '1';
      list.appendChild(li);
    });
  }

  // ---------- EDITOR ----------
  function newSplit() { state = blankSplit(); openEditor(); }
  function openEditor() {
    $('#splitTitle').value = state.title;
    const sel = $('#currencySel');
    sel.innerHTML = CURRENCIES.map(c => `<option value="${c.code}">${c.code} ${c.sym}</option>`).join('');
    sel.value = state.currency;
    $$('.mode-opt').forEach(b => b.classList.toggle('is-on', b.dataset.mode === state.splitMode));
    $('#modeHint').textContent = state.splitMode === 'even'
      ? 'The whole bill is divided equally — item assignments are ignored.'
      : 'Assign each line to the people who shared it. Tap names to toggle.';
    $$('.seg-opt[data-dist]').forEach(b => b.classList.toggle('is-on', b.dataset.dist === state.charges.distribute));
    $('#scanStatus').hidden = true;
    renderPeople(); renderItems(); renderCharges(); renderReceipt();
    show('editor');
  }

  function renderPeople() {
    const row = $('#peopleRow');
    row.innerHTML = state.people.map((p, i) => `
      <span class="person-chip">
        <span class="dot" style="background:${colorFor(i)}"></span>${escapeHtml(p.name)}
        <button class="x" data-rmp="${p.id}" aria-label="Remove ${escapeHtml(p.name)}">×</button>
      </span>`).join('');
  }

  function renderItems() {
    const ul = $('#itemsList');
    ul.innerHTML = '';
    state.items.forEach(it => {
      const li = document.createElement('li');
      li.className = 'item'; li.dataset.id = it.id;
      const assignHtml = state.splitMode === 'even'
        ? `<span class="assign-all">Split evenly across everyone</span>`
        : (state.people.length
            ? state.people.map((p, i) => {
                const on = (it.assignedTo || []).includes(p.id);
                return `<button class="assign-chip ${on ? 'is-on' : ''}" data-assign="${p.id}">
                  <span class="dot" style="background:${colorFor(i)}"></span>${escapeHtml(p.name)}</button>`;
              }).join('') + `<span class="assign-all">${(it.assignedTo || []).length ? '' : 'shared by all'}</span>`
            : `<span class="assign-all">Add people to assign this item</span>`);
      li.innerHTML = `
        <div class="item-top">
          <input type="text" class="i-name" value="${escapeHtml(it.name)}" placeholder="Item" aria-label="Item name" />
          <span class="item-cur">${sym()}</span>
          <input type="number" class="i-price" value="${it.price === '' ? '' : it.price}" step="0.01" min="0" inputmode="decimal" placeholder="0.00" aria-label="Price" />
          <button class="item-del" data-del="${it.id}" aria-label="Delete item">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>
          </button>
        </div>
        <div class="item-assign">${assignHtml}</div>`;
      ul.appendChild(li);
    });
  }

  function renderCharges() {
    const c = state.charges;
    const rows = [['tax', 'Tax'], ['tip', 'Tip'], ['discount', 'Discount']];
    $('#charges').innerHTML = rows.map(([key, label]) => {
      const ch = c[key];
      return `<div class="charge-row" data-charge="${key}">
        <span>${label}</span>
        <input type="number" class="ch-val" value="${ch.value}" step="0.01" min="0" inputmode="decimal" placeholder="0" aria-label="${label} value" />
        <div class="seg">
          <button class="seg-opt ${ch.mode === 'amount' ? 'is-on' : ''}" data-mode="amount">${sym()}</button>
          <button class="seg-opt ${ch.mode === 'percent' ? 'is-on' : ''}" data-mode="percent">%</button>
        </div>
      </div>`;
    }).join('');
  }

  function renderReceipt() {
    const body = $('#receiptBody');
    if (!state.people.length && !state.items.length) {
      body.innerHTML = `<div class="r-title">SplitSnap</div><div class="r-empty">Add people and items to see<br>the live breakdown here.</div>`;
      return;
    }
    const r = computeSplit();
    const lines = [];
    lines.push(`<div class="r-title">${escapeHtml(state.title || 'Untitled split')}</div>`);
    lines.push(`<div class="r-sub">`);
    lines.push(`<div class="r-line"><span class="r-name">Subtotal</span><span class="r-amt">${money(r.subtotal)}</span></div>`);
    if (r.tax) lines.push(`<div class="r-line"><span class="r-name">Tax</span><span class="r-amt">${money(r.tax)}</span></div>`);
    if (r.tip) lines.push(`<div class="r-line"><span class="r-name">Tip</span><span class="r-amt">${money(r.tip)}</span></div>`);
    if (r.discount) lines.push(`<div class="r-line"><span class="r-name">Discount</span><span class="r-amt">−${money(r.discount)}</span></div>`);
    lines.push(`</div>`);
    if (state.people.length) {
      lines.push(`<div class="r-people">`);
      state.people.forEach((p, i) => {
        lines.push(`<div class="r-line"><span class="r-name"><span class="dot" style="background:${colorFor(i)}"></span>${escapeHtml(p.name)}</span><span class="r-amt">${money(r.perPerson[p.id] || 0)}</span></div>`);
      });
      lines.push(`</div>`);
    }
    lines.push(`<div class="r-total"><span>Total</span><span>${money(r.grand)}</span></div>`);
    body.innerHTML = lines.join('');
  }

  function refreshAfterStructuralChange() { renderPeople(); renderItems(); renderReceipt(); persist(); }

  // ---------- OCR ----------
  let ocrLoading = null;
  function loadOCR() {
    if (window.Tesseract) return Promise.resolve(window.Tesseract);
    if (ocrLoading) return ocrLoading;
    ocrLoading = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = OCR_SRC;
      s.onload = () => res(window.Tesseract);
      s.onerror = () => rej(new Error('Could not load the scanner. Check your connection and try again, or add items by hand.'));
      document.head.appendChild(s);
    });
    return ocrLoading;
  }

  function parseReceiptText(text) {
    const items = []; const charges = {};
    text.split(/\r?\n/).forEach(raw => {
      const line = raw.trim();
      if (line.length < 3) return;
      const m = line.match(PRICE_RE);
      if (!m) return;
      const price = parseFloat(m[1].replace(/[,\s]/g, ''));
      if (!isFinite(price) || price <= 0) return;
      let name = line.slice(0, m.index).replace(/[.\-–—:]+$/, '').replace(/\s{2,}/g, ' ').trim();
      const lower = line.toLowerCase();
      if (/sub ?total/.test(lower)) { charges.subtotal = price; return; }
      if (/\b(total|amount due|balance)\b/.test(lower)) { charges.total = price; return; }
      if (/\b(tax|gst|cgst|sgst|vat)\b/.test(lower)) { charges.tax = (charges.tax || 0) + price; return; }
      if (/\b(tip|gratuity|service)\b/.test(lower)) { charges.tip = (charges.tip || 0) + price; return; }
      if (OCR_SKIP.test(name) || !name) return;
      if (name.replace(/[^a-z0-9]/gi, '').length < 2) return;
      items.push({ name: name.slice(0, 60), price });
    });
    return { items, charges };
  }

  // Preprocess for OCR: upscale small/blurry shots, grayscale, contrast-boost.
  // Tesseract reads receipts much better around 1200–1800px tall with clean contrast.
  async function preprocessForOCR(file) {
    const bitmap = await (window.createImageBitmap
      ? createImageBitmap(file)
      : new Promise((res, rej) => {
          const img = new Image();
          img.onload = () => res(img);
          img.onerror = rej;
          img.src = URL.createObjectURL(file);
        }));
    const w0 = bitmap.width, h0 = bitmap.height;
    const target = 1600; // px on the long edge
    const scale = Math.min(2.5, Math.max(1, target / Math.max(w0, h0)));
    const w = Math.round(w0 * scale), h = Math.round(h0 * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, w, h);

    const img = ctx.getImageData(0, 0, w, h);
    const d = img.data;
    // grayscale + contrast/brightness stretch around the page tone
    const contrast = 1.35;          // > 1 = punchier
    const brightness = 8;           // small lift
    for (let i = 0; i < d.length; i += 4) {
      const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      let v = (g - 128) * contrast + 128 + brightness;
      v = v < 0 ? 0 : v > 255 ? 255 : v;
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    ctx.putImageData(img, 0, 0);
    return new Promise(res => canvas.toBlob(res, 'image/png'));
  }

  async function handleReceipt(file) {
    const status = $('#scanStatus');
    status.hidden = false; status.className = 'scan-status';
    status.textContent = 'Loading the scanner…';
    let T;
    try { T = await loadOCR(); }
    catch (e) { status.className = 'scan-status err'; status.textContent = e.message; return; }

    status.textContent = 'Preparing image…';
    let input = file;
    try { input = (await preprocessForOCR(file)) || file; }
    catch { /* fall back to the raw file if preprocessing fails */ }

    status.textContent = 'Reading the bill… 0%';
    try {
      const { data } = await T.recognize(input, 'eng', {
        logger: m => { if (m.status === 'recognizing text') status.textContent = `Reading the bill… ${Math.round(m.progress * 100)}%`; },
        // Receipts are a single column of text — PSM 6 ("uniform block of text") beats the default.
        tessedit_pageseg_mode: '6',
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
        tessedit_char_whitelist: "0123456789.,$₹€£¥ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz #&'()-/:%",
      });
      const { items, charges } = parseReceiptText(data.text || '');
      if (!items.length) {
        status.className = 'scan-status err';
        status.textContent = "Couldn't pick out line items from that photo. Try a sharper, straighter shot — or add items by hand below.";
        return;
      }
      items.forEach(it => state.items.push({ id: uid(), name: it.name, price: round2(it.price), assignedTo: [] }));
      if (charges.tax) state.charges.tax = { mode: 'amount', value: round2(charges.tax) };
      if (charges.tip) state.charges.tip = { mode: 'amount', value: round2(charges.tip) };
      renderCharges();
      refreshAfterStructuralChange();
      status.className = 'scan-status';
      status.textContent = `Added ${items.length} item${items.length > 1 ? 's' : ''}. Check the names and prices, then assign people. OCR isn't perfect — edit anything that's off.`;
    } catch (e) {
      status.className = 'scan-status err';
      status.textContent = 'Something went wrong reading that image. You can still add items by hand below.';
    }
  }

  // ---------- SETTLE ----------
  // Revolut.me link. Revolut's app only routes the bare "/tag" path to a
  // recipient's pay screen — appending "/amountCCY" makes the universal
  // link match fail and the app opens at its home tab. We send users to
  // the payer's page and show the amount on the button so they can type it.
  function revolutLink(tag) {
    const clean = String(tag || '').trim().replace(/^@+/, '');
    if (!clean) return '';
    return `https://revolut.me/${encodeURIComponent(clean)}`;
  }

  function openSettle() {
    if (!state.people.length) { toast('Add at least one person first.'); return; }
    renderPayerRow();
    $('#payerUpi').value = state.payerUpi || '';
    $('#payerRevolut').value = state.payerRevolut || '';
    renderOwes();
    show('settle');
  }

  function renderPayerRow() {
    const row = $('#payerRow');
    row.innerHTML = state.people.map((p, i) => `
      <button class="person-chip selectable ${state.payerId === p.id ? 'is-on' : ''}" data-payer="${p.id}">
        <span class="dot" style="background:${colorFor(i)}"></span>${escapeHtml(p.name)}
      </button>`).join('');
  }

  function renderOwes() {
    const r = computeSplit();
    const ul = $('#owesList');
    const payer = state.payerId;
    const upi = (state.payerUpi || '').trim();
    const revolut = (state.payerRevolut || '').trim();
    const payerName = payer ? nameOf(payer) : '';
    ul.innerHTML = state.people.map((p, i) => {
      const amt = r.perPerson[p.id] || 0;
      const isPayer = p.id === payer;
      const buttons = [];
      if (!isPayer && payer && amt > 0) {
        // UPI is INR-only (the upi:// scheme is fixed to INR by spec).
        if (upi && state.currency === 'INR') {
          const url = `upi://pay?pa=${encodeURIComponent(upi)}&pn=${encodeURIComponent(payerName)}&am=${amt.toFixed(2)}&cu=INR&tn=${encodeURIComponent((state.title || 'SplitSnap').slice(0, 40))}`;
          buttons.push(`<a class="pay-link" href="${url}">Pay via UPI</a>`);
        }
        // Revolut.me: bare /tag is the only path the app routes reliably,
        // so we show the amount in the label for the payer to type in.
        if (revolut) {
          buttons.push(`<a class="pay-link" href="${revolutLink(revolut)}" target="_blank" rel="noopener">Pay ${money(amt)} via Revolut</a>`);
        }
      }
      return `<li class="owes-row ${isPayer ? 'is-payer' : ''}">
        <span class="dot" style="background:${colorFor(i)}"></span>
        <span class="ow-name">${escapeHtml(p.name)}${isPayer ? '<span class="ow-tag">paid the bill</span>' : ''}</span>
        <span class="ow-amt">${money(amt)}</span>${buttons.join('')}
      </li>`;
    }).join('');

    const foot = $('#settleFoot');
    if (!payer) {
      foot.textContent = 'Pick who paid the bill to generate pay-back amounts.';
    } else if (!upi && !revolut) {
      foot.textContent = 'Add a UPI ID or Revolut tag above to turn on one-tap pay buttons for everyone else.';
    } else {
      const rails = [];
      if (upi && state.currency === 'INR') rails.push('UPI');
      if (revolut) rails.push('Revolut');
      if (rails.length === 1 && rails[0] === 'UPI') {
        foot.textContent = 'Tap “Pay via UPI” to open the UPI app with the exact amount pre-filled.';
      } else if (rails.length === 1 && rails[0] === 'Revolut') {
        foot.textContent = 'Tap “Pay via Revolut” to open the payer’s Revolut page — type in the amount shown on the button.';
      } else if (rails.length === 2) {
        foot.textContent = 'UPI buttons pre-fill the amount; Revolut opens the payer’s page so guests type in the amount shown.';
      } else {
        foot.textContent = 'UPI only works for INR splits — switch the currency or add a Revolut tag to enable pay buttons.';
      }
    }
  }

  function summaryText() {
    const r = computeSplit();
    const lines = [`${state.title || 'Split'} — ${money(r.grand)} total`, ''];
    state.people.forEach(p => {
      const tag = p.id === state.payerId ? ' (paid)' : '';
      lines.push(`${p.name}: ${money(r.perPerson[p.id] || 0)}${tag}`);
    });
    lines.push('', 'Split with SplitSnap');
    return lines.join('\n');
  }

  // shareable guest link encodes a compact read-only copy in the URL hash
  function guestLink() {
    const r = computeSplit();
    const payload = {
      t: state.title || 'Split', c: state.currency,
      p: state.people.map((p, i) => [p.name, colorFor(i), round2(r.perPerson[p.id] || 0)]),
      g: r.grand, payer: state.payerId ? nameOf(state.payerId) : '',
      upi: state.payerUpi || '',
      rv: state.payerRevolut || ''
    };
    const enc = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
    return location.origin + location.pathname + '#s=' + enc;
  }

  // ---------- GUEST VIEW ----------
  function tryGuest() {
    const m = location.hash.match(/#s=(.+)$/);
    if (!m) return false;
    let data;
    try { data = JSON.parse(decodeURIComponent(escape(atob(m[1])))); } catch (e) { return false; }
    const cs = (CURRENCIES.find(c => c.code === data.c) || CURRENCIES[0]).sym;
    const fmt = n => cs + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    $('#guestTitle').textContent = data.t;
    const rows = (data.p || []).map(([name, color, amt]) => {
      const isPayer = name === data.payer;
      const buttons = [];
      if (!isPayer && data.payer && Number(amt) > 0) {
        if (data.upi && data.c === 'INR') {
          const url = `upi://pay?pa=${encodeURIComponent(data.upi)}&pn=${encodeURIComponent(data.payer)}&am=${Number(amt).toFixed(2)}&cu=INR&tn=${encodeURIComponent(data.t.slice(0, 40))}`;
          buttons.push(`<a class="pay-link" href="${url}">Pay via UPI</a>`);
        }
        if (data.rv) {
          buttons.push(`<a class="pay-link" href="${revolutLink(data.rv)}" target="_blank" rel="noopener">Pay ${fmt(amt)} via Revolut</a>`);
        }
      }
      return `<li class="owes-row ${isPayer ? 'is-payer' : ''}">
        <span class="dot" style="background:${color}"></span>
        <span class="ow-name">${escapeHtml(name)}${isPayer ? '<span class="ow-tag">paid the bill</span>' : ''}</span>
        <span class="ow-amt">${fmt(amt)}</span>${buttons.join('')}</li>`;
    }).join('');
    $('#guestBody').innerHTML = `<ul class="owes-list">${rows}</ul>
      <div class="r-total" style="border-top:2px solid var(--ink);padding-top:10px;margin-top:6px">
        <span>Total</span><span>${fmt(data.g)}</span></div>`;
    show('guest');
    return true;
  }

  // ---------- events ----------
  function wire() {
    // currency dropdown
    $('#currencySel').innerHTML = CURRENCIES.map(c => `<option value="${c.code}">${c.code} ${c.sym}</option>`).join('');

    // nav
    $('#homeBtn').addEventListener('click', () => { renderHome(); show('home'); });
    $('#newSplitTop').addEventListener('click', newSplit);
    $('#startBtn').addEventListener('click', newSplit);
    $('#guestNew') && $('#guestNew').addEventListener('click', () => { location.hash = ''; newSplit(); });

    // recents (delegated)
    $('#recentsList').addEventListener('click', e => {
      const open = e.target.closest('[data-open]'), del = e.target.closest('[data-del]');
      if (open) { const h = history.find(x => x.id === open.dataset.open); if (h) { state = h; openEditor(); } }
      else if (del) { history = history.filter(x => x.id !== del.dataset.del); persist(); renderHome(); }
    });

    // title + currency
    $('#splitTitle').addEventListener('input', e => { state.title = e.target.value; renderReceipt(); persist(); });
    $('#currencySel').addEventListener('change', e => { state.currency = e.target.value; renderItems(); renderCharges(); renderReceipt(); renderOwes(); persist(); });

    // people
    $('#addPersonForm').addEventListener('submit', e => {
      e.preventDefault();
      const inp = $('#personName'); const name = inp.value.trim();
      if (!name) return;
      state.people.push({ id: uid(), name }); inp.value = '';
      refreshAfterStructuralChange();
    });
    $('#peopleRow').addEventListener('click', e => {
      const b = e.target.closest('[data-rmp]'); if (!b) return;
      const id = b.dataset.rmp;
      state.people = state.people.filter(p => p.id !== id);
      state.items.forEach(it => { it.assignedTo = (it.assignedTo || []).filter(x => x !== id); });
      if (state.payerId === id) state.payerId = null;
      refreshAfterStructuralChange();
    });

    // split mode
    $$('.mode-opt').forEach(b => b.addEventListener('click', () => {
      state.splitMode = b.dataset.mode;
      $$('.mode-opt').forEach(x => x.classList.toggle('is-on', x === b));
      $('#modeHint').textContent = state.splitMode === 'even'
        ? 'The whole bill is divided equally — item assignments are ignored.'
        : 'Assign each line to the people who shared it. Tap names to toggle.';
      renderItems(); renderReceipt(); persist();
    }));

    // items: add
    $('#addItemForm').addEventListener('submit', e => {
      e.preventDefault();
      const n = $('#itemName').value.trim();
      const p = parseFloat($('#itemPrice').value);
      if (!n && !isFinite(p)) return;
      state.items.push({ id: uid(), name: n || 'Item', price: isFinite(p) ? round2(p) : '', assignedTo: [] });
      $('#itemName').value = ''; $('#itemPrice').value = '';
      refreshAfterStructuralChange();
      $('#itemName').focus();
    });

    // items: edit / delete / assign (delegated)
    const ul = $('#itemsList');
    ul.addEventListener('input', e => {
      const li = e.target.closest('.item'); if (!li) return;
      const it = state.items.find(x => x.id === li.dataset.id); if (!it) return;
      if (e.target.classList.contains('i-name')) it.name = e.target.value;
      if (e.target.classList.contains('i-price')) { const v = parseFloat(e.target.value); it.price = isFinite(v) ? v : ''; renderReceipt(); }
      persist();
    });
    ul.addEventListener('click', e => {
      const del = e.target.closest('[data-del]');
      if (del) { state.items = state.items.filter(x => x.id !== del.dataset.del); refreshAfterStructuralChange(); return; }
      const as = e.target.closest('[data-assign]');
      if (as) {
        const li = as.closest('.item'); const it = state.items.find(x => x.id === li.dataset.id); if (!it) return;
        const pid = as.dataset.assign; it.assignedTo = it.assignedTo || [];
        const k = it.assignedTo.indexOf(pid);
        if (k >= 0) it.assignedTo.splice(k, 1); else it.assignedTo.push(pid);
        renderItems(); renderReceipt(); persist();
      }
    });

    // charges (delegated)
    const ch = $('#charges');
    ch.addEventListener('input', e => {
      if (!e.target.classList.contains('ch-val')) return;
      const key = e.target.closest('[data-charge]').dataset.charge;
      const v = e.target.value;
      state.charges[key].value = v === '' ? '' : (parseFloat(v) || 0);
      renderReceipt(); persist();
    });
    ch.addEventListener('click', e => {
      const seg = e.target.closest('.seg-opt'); if (!seg) return;
      const key = e.target.closest('[data-charge]').dataset.charge;
      state.charges[key].mode = seg.dataset.mode;
      renderCharges(); renderReceipt(); persist();
    });

    // distribute
    $$('.seg-opt[data-dist]').forEach(b => b.addEventListener('click', () => {
      state.charges.distribute = b.dataset.dist;
      $$('.seg-opt[data-dist]').forEach(x => x.classList.toggle('is-on', x === b));
      renderReceipt(); persist();
    }));

    // scan — camera + file upload share the same handler
    ['#cameraInput', '#uploadInput'].forEach(sel => {
      $(sel).addEventListener('change', e => {
        const f = e.target.files && e.target.files[0];
        if (f) handleReceipt(f);
        e.target.value = '';
      });
    });

    // to settle / back
    $('#toSettle').addEventListener('click', openSettle);
    $('#backToEditor').addEventListener('click', () => openEditor());

    // payer + upi
    $('#payerRow').addEventListener('click', e => {
      const b = e.target.closest('[data-payer]'); if (!b) return;
      state.payerId = state.payerId === b.dataset.payer ? null : b.dataset.payer;
      renderPayerRow(); renderOwes(); persist();
    });
    $('#payerUpi').addEventListener('input', e => { state.payerUpi = e.target.value; renderOwes(); persist(); });
    $('#payerRevolut').addEventListener('input', e => { state.payerRevolut = e.target.value; renderOwes(); persist(); });

    // share / copy / link
    $('#shareBtn').addEventListener('click', async () => {
      const text = summaryText();
      if (navigator.share) { try { await navigator.share({ title: state.title || 'Split', text, url: guestLink() }); return; } catch (e) { /* cancelled */ } }
      await copy(text + '\n\n' + guestLink(), 'Summary copied to clipboard.');
    });
    $('#copyBtn').addEventListener('click', () => copy(summaryText(), 'Summary copied as text.'));
    $('#linkBtn').addEventListener('click', () => copy(guestLink(), 'Guest link copied — anyone can open it, no app needed.'));
  }

  async function copy(text, msg) {
    try { await navigator.clipboard.writeText(text); toast(msg); }
    catch (e) {
      const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta);
      ta.select(); try { document.execCommand('copy'); toast(msg); } catch (_) { toast('Copy failed — select the text manually.'); }
      document.body.removeChild(ta);
    }
  }

  // ---------- boot ----------
  load();
  wire();
  if (!tryGuest()) { renderHome(); show('home'); }
  window.addEventListener('hashchange', () => { if (!tryGuest()) { renderHome(); show('home'); } });
})();
