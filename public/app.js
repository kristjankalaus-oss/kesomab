const OWNERSHIP_FILTERS = [
  { id: 'all', label: 'Kõik tooted' },
  { id: 'estonian', label: '🇪🇪 Eesti omanik' },
  { id: 'foreign_corp', label: '🌍 Väliskontsern' },
  { id: 'asset_managers', label: '🏦 Börsifirma / varahaldusfondid' },
];

const OWNERSHIP_LABELS = {
  estonian: '🇪🇪 Eesti omanik',
  foreign_corp: '🌍 Väliskontsern',
  asset_managers: '🏦 Korporatsioon / varahaldusfondid',
};

const state = {
  products: [],
  categories: [],
  search: '',
  category: 'all',
  ownership: 'all',
  activeProduct: null,
  hasServerGeminiKey: false,
  userGeminiKey: localStorage.getItem('kesomab_gemini_key') || '',
};

const gridEl = document.getElementById('products-grid');
const resultsCount = document.getElementById('results-count');
const statsStrip = document.getElementById('stats-strip');
const searchInput = document.getElementById('search-input');
const categoryFilter = document.getElementById('category-filter');
const ownershipChips = document.getElementById('ownership-chips');
const aiStatusPill = document.getElementById('ai-status-pill');
const toastEl = document.getElementById('toast');

const detailDialog = document.getElementById('product-detail-dialog');
const addDialog = document.getElementById('add-dialog');
const scannerDialog = document.getElementById('scanner-dialog');
const reportDialog = document.getElementById('report-dialog');
const settingsDialog = document.getElementById('settings-dialog');

const scannerState = {
  stream: null,
  rafId: null,
  zxingControls: null,
  active: false,
  lookingUp: false,
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function getInitials(brand) {
  const words = String(brand || '?')
    .replace(/[^a-zA-ZõäöüÕÄÖÜ0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return (words[0] || '?').slice(0, 2).toUpperCase();
}

function buildBrandAvatar(product, size = '') {
  const box = el(
    'div',
    `brand-avatar brand-avatar--${product.ownershipType}${size ? ` brand-avatar--${size}` : ''}`
  );
  const fallbackText = getInitials(product.brand || product.name);
  if (product.website) {
    const img = document.createElement('img');
    img.src = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(product.website)}&sz=128`;
    img.alt = `${product.brand} logo`;
    img.loading = 'lazy';
    img.addEventListener('error', () => {
      box.replaceChildren(document.createTextNode(fallbackText));
    });
    box.appendChild(img);
  } else {
    box.textContent = fallbackText;
  }
  return box;
}

let toastTimer;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 3500);
}

function isAiActive() {
  return Boolean(state.userGeminiKey || state.hasServerGeminiKey);
}

function updateAiUI() {
  const live = isAiActive();
  aiStatusPill.textContent = live ? 'Gemini AI aktiivne' : 'Kohalik andmebaas';
  aiStatusPill.className = `status-pill ${live ? 'status-pill--live' : ''}`;
  document.getElementById('server-key-notice').hidden = !state.hasServerGeminiKey;
  document.getElementById('ai-search-notice').textContent = live
    ? 'Gemini AI on aktiivne — kui toodet pole andmebaasis, otsib AI omandiahela ja lisab selle kohe lehele.'
    : 'Lisa Seadetes (⚙) Gemini API võti, et otsida automaatselt andmebaasis puuduvaid brände ja triipkoode.';
}

function initTheme() {
  const saved = localStorage.getItem('kesomab_theme');
  if (saved) document.documentElement.dataset.theme = saved;
  document.getElementById('theme-toggle-btn').addEventListener('click', () => {
    const curr = document.documentElement.dataset.theme;
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const next = (curr ? curr === 'dark' : prefersDark) ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('kesomab_theme', next);
  });
}

function renderOwnershipChips() {
  ownershipChips.replaceChildren();
  for (const f of OWNERSHIP_FILTERS) {
    const active = state.ownership === f.id;
    const btn = el('button', `chip${active ? ' is-active' : ''}`, f.label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', String(active));
    btn.addEventListener('click', () => {
      state.ownership = f.id;
      renderOwnershipChips();
      renderProducts();
    });
    ownershipChips.appendChild(btn);
  }
}

function renderStats() {
  const total = state.products.length;
  const ee = state.products.filter((p) => p.ownershipType === 'estonian').length;
  const corp = state.products.filter((p) => p.ownershipType === 'foreign_corp').length;
  const funds = state.products.filter((p) => p.ownershipType === 'asset_managers').length;

  statsStrip.replaceChildren();
  const items = [
    { val: total, label: 'Toodet / brändi andmebaasis' },
    { val: ee, label: '🇪🇪 Eesti omanikega' },
    { val: corp, label: '🌍 Väliskontsernid' },
    { val: funds, label: '🏦 Globaalsed varahaldusfondid' },
  ];
  for (const item of items) {
    const box = el('div', 'stat-box');
    box.appendChild(el('span', '', item.label));
    box.appendChild(el('strong', '', String(item.val)));
    statsStrip.appendChild(box);
  }
}

function getLocalAlternatives(product) {
  return state.products.filter(
    (p) =>
      p.id !== product.id &&
      p.ownershipType === 'estonian' &&
      p.category === product.category
  );
}

function getFilteredProducts() {
  const q = state.search.trim().toLowerCase();
  return state.products.filter((p) => {
    if (state.category !== 'all' && p.category !== state.category) return false;
    if (state.ownership !== 'all' && p.ownershipType !== state.ownership) return false;
    if (q) {
      const hay = [
        p.name,
        p.brand,
        p.category,
        p.parentCompany,
        p.ownerCountry,
        p.summary,
        ...(p.ownershipChain || []).map((c) => c.name),
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderProducts() {
  const filtered = getFilteredProducts();
  gridEl.replaceChildren();

  resultsCount.textContent =
    filtered.length === state.products.length
      ? `Kuvatakse ${state.products.length} toodet ja brändi`
      : `Leitud ${filtered.length} / ${state.products.length} toodet`;

  if (filtered.length === 0) {
    const empty = el('div', 'empty-state');
    empty.appendChild(
      el(
        'p',
        '',
        state.search.trim()
          ? `Toodet „${state.search.trim()}“ ei leitud veel andmebaasist.`
          : 'Ühtegi filtritele vastavat toodet ei leitud.'
      )
    );
    const btnRow = el('div', 'chips');
    btnRow.style.justifyContent = 'center';
    if (state.search.trim()) {
      const aiBtn = el('button', 'btn btn--primary', `Kontrolli „${state.search.trim()}“ AI abil`);
      aiBtn.type = 'button';
      aiBtn.addEventListener('click', () => {
        document.getElementById('ai-query-input').value = state.search.trim();
        openAddModal('ai');
      });
      btnRow.appendChild(aiBtn);
    }
    const resetBtn = el('button', 'btn btn--ghost', 'Näita kõiki tooteid');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      state.search = '';
      state.category = 'all';
      state.ownership = 'all';
      searchInput.value = '';
      categoryFilter.value = 'all';
      renderOwnershipChips();
      renderProducts();
    });
    btnRow.appendChild(resetBtn);
    empty.appendChild(btnRow);
    gridEl.appendChild(empty);
    return;
  }

  for (const p of filtered) {
    const card = el('article', `product-card product-card--${p.ownershipType}`);
    card.tabIndex = 0;
    card.setAttribute('role', 'button');

    const badges = el('div', 'card-badges');
    badges.appendChild(el('span', `badge badge--${p.ownershipType}`, OWNERSHIP_LABELS[p.ownershipType]));
    badges.appendChild(el('span', 'badge', p.producedInEstonia ? 'Toodetud Eestis' : 'Toodetud välismaal'));
    badges.appendChild(el('span', 'badge', p.category));
    card.appendChild(badges);

    const titleRow = el('div', 'card-title-row');
    titleRow.appendChild(buildBrandAvatar(p));
    titleRow.appendChild(el('h3', '', p.name));
    card.appendChild(titleRow);

    const ownerLine = el('p', 'product-owner-line');
    ownerLine.append('Omanik: ');
    ownerLine.appendChild(el('strong', '', `${p.parentCompany} (${p.ownerCountry})`));
    card.appendChild(ownerLine);

    const alts = getLocalAlternatives(p);
    const footer = el('div', 'card-footer');
    footer.appendChild(
      el(
        'span',
        '',
        p.ownershipType === 'estonian'
          ? `${alts.length} sarnast kohalikku toodet`
          : `${alts.length} Eesti alternatiivi`
      )
    );
    footer.appendChild(el('span', 'card-cta', 'Vaata ahelat →'));
    card.appendChild(footer);

    const open = () => openProductDetail(p);
    card.addEventListener('click', open);
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        open();
      }
    });

    gridEl.appendChild(card);
  }
}

function openProductDetail(p) {
  state.activeProduct = p;

  const logoSlot = document.getElementById('detail-logo-slot');
  logoSlot.replaceChildren(buildBrandAvatar(p, 'lg'));

  const badges = document.getElementById('detail-badges');
  badges.replaceChildren();
  badges.appendChild(el('span', `badge badge--${p.ownershipType}`, OWNERSHIP_LABELS[p.ownershipType]));
  badges.appendChild(el('span', 'badge', p.producedInEstonia ? 'Toodetud Eestis' : 'Toodetud välismaal'));
  badges.appendChild(el('span', 'badge', p.category));

  document.getElementById('detail-title').textContent = p.name;
  document.getElementById('detail-meta').textContent = `Omaniku riik: ${p.ownerCountry} · Emaettevõte: ${p.parentCompany}`;

  const body = document.getElementById('detail-body');
  body.replaceChildren();

  if (p.summary) {
    body.appendChild(el('div', 'notice-box', p.summary));
  }

  // Ownership Chain
  if (p.ownershipChain?.length) {
    const sec = el('section', 'detail-section');
    sec.appendChild(el('h3', '', 'Omandiahel (kuhu raha liigub)'));
    const chain = el('div', 'chain-list');
    p.ownershipChain.forEach((step, idx) => {
      const row = el('div', 'chain-step');
      const left = el('div', 'chain-step-left');
      left.appendChild(el('small', '', step.level));
      left.appendChild(el('strong', '', step.name));
      row.appendChild(left);
      row.appendChild(el('span', 'badge', step.country || ''));
      chain.appendChild(row);
      if (idx < p.ownershipChain.length - 1) {
        chain.appendChild(el('div', 'chain-arrow', '↓'));
      }
    });
    sec.appendChild(chain);
    body.appendChild(sec);
  }

  if (p.productionNote) {
    const sec = el('section', 'detail-section');
    sec.appendChild(el('h3', '', 'Tootmiskoht'));
    sec.appendChild(el('p', '', p.productionNote));
    body.appendChild(sec);
  }

  // Local Alternatives / Similar Local Products
  const alts = getLocalAlternatives(p);
  const altBox = el('section', 'alternatives-box');
  altBox.appendChild(
    el(
      'h3',
      '',
      p.ownershipType === 'estonian'
        ? `🇪🇪 Sarnased kohalikud Eesti tooted (${p.category})`
        : `🇪🇪 Kohalikud Eesti alternatiivid (${p.category})`
    )
  );

  if (alts.length === 0) {
    altBox.appendChild(
      el('p', 'detail-meta', 'Selles kategoorias pole veel teisi Eesti alternatiive lisatud. Saad need lisada nupust „+ Lisa / otsi toodet“.')
    );
  } else {
    const altGrid = el('div', 'alt-grid');
    for (const alt of alts) {
      const btn = el('button', 'alt-card');
      btn.type = 'button';
      const row = el('div', 'alt-card-row');
      row.appendChild(buildBrandAvatar(alt, 'sm'));
      const txt = el('div');
      txt.appendChild(el('strong', '', alt.name));
      txt.appendChild(el('small', '', `${alt.parentCompany} · 100% Eesti`));
      row.appendChild(txt);
      btn.appendChild(row);
      btn.addEventListener('click', () => openProductDetail(alt));
      altGrid.appendChild(btn);
    }
    altBox.appendChild(altGrid);
  }
  body.appendChild(altBox);

  document.getElementById('detail-footer-left').textContent = `Allikas: ${p.source || 'Avalikud andmed'} · Kontrollitud: ${p.checkedAt || ''}`;

  const nextUrl = new URL(window.location.href);
  nextUrl.searchParams.set('toode', p.id);
  window.history.replaceState({}, '', nextUrl);

  if (!detailDialog.open) detailDialog.showModal();
}

function openAddModal(tab = 'ai') {
  document.getElementById('ai-search-error').hidden = true;
  document.getElementById('bulk-error').hidden = true;
  document.getElementById('manual-error').hidden = true;
  setAddTab(tab);
  updateAiUI();
  addDialog.showModal();
}

function setAddTab(tab) {
  addDialog.querySelectorAll('.tab').forEach((t) => {
    t.classList.toggle('is-active', t.dataset.tab === tab);
  });
  document.getElementById('ai-search-form').hidden = tab !== 'ai';
  document.getElementById('bulk-gen-form').hidden = tab !== 'bulk';
  document.getElementById('manual-add-form').hidden = tab !== 'manual';
}

// ========================
// CAMERA BARCODE SCANNER
// ========================

function stopScanner() {
  scannerState.active = false;
  if (scannerState.rafId) {
    cancelAnimationFrame(scannerState.rafId);
    scannerState.rafId = null;
  }
  if (scannerState.zxingControls) {
    try {
      scannerState.zxingControls.stop();
    } catch {}
    scannerState.zxingControls = null;
  }
  if (scannerState.stream) {
    scannerState.stream.getTracks().forEach((t) => t.stop());
    scannerState.stream = null;
  }
  const video = document.getElementById('scanner-video');
  if (video) video.srcObject = null;
}

async function handleDetectedBarcode(code) {
  if (scannerState.lookingUp) return;
  const clean = String(code || '').replace(/\D/g, '');
  if (clean.length < 8) return;

  scannerState.lookingUp = true;
  stopScanner();

  const statusEl = document.getElementById('scanner-status');
  const errBox = document.getElementById('scanner-error');
  errBox.hidden = true;
  statusEl.textContent = `Triipkood ${clean} loetud! Kontrollin omanikku ja otsin alternatiive...`;

  try {
    const res = await fetch('/api/lookup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: clean,
        apiKey: state.userGeminiKey || undefined,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Triipkoodi kontrollimine ebaõnnestus.');

    if (data.source === 'gemini') {
      state.products.unshift(data.product);
      renderStats();
      renderProducts();
    }

    scannerDialog.close();
    openProductDetail(data.product);
    showToast(
      data.scannedName
        ? `Tuvastatud: ${data.scannedName}`
        : `Triipkood ${clean} kontrollitud!`
    );
  } catch (err) {
    errBox.textContent = err.message;
    errBox.hidden = false;
    statusEl.textContent = 'Proovi uuesti või sisesta triipkood allpool käsitsi.';
  } finally {
    scannerState.lookingUp = false;
  }
}

function loadZxingScript() {
  if (window.ZXingBrowser) return Promise.resolve(window.ZXingBrowser);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/@zxing/browser@0.1.5/umd/zxing-browser.min.js';
    s.onload = () => resolve(window.ZXingBrowser);
    s.onerror = () => reject(new Error('Triipkoodi teegi laadimine ebaõnnestus.'));
    document.head.appendChild(s);
  });
}

async function startScanner() {
  const statusEl = document.getElementById('scanner-status');
  const errBox = document.getElementById('scanner-error');
  const video = document.getElementById('scanner-video');
  errBox.hidden = true;
  document.getElementById('manual-barcode-input').value = '';
  scannerDialog.showModal();

  if (!navigator.mediaDevices?.getUserMedia) {
    statusEl.textContent = 'Sellel seadmel/brauseril puudub kaamera tugi. Sisesta triipkood allpool käsitsi.';
    return;
  }

  statusEl.textContent = 'Käivitan kaamerat...';
  scannerState.active = true;

  try {
    // 1. Prefer native BarcodeDetector API (Chrome / Edge / Android)
    if ('BarcodeDetector' in window) {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      if (!scannerState.active) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      scannerState.stream = stream;
      video.srcObject = stream;
      await video.play();

      const detector = new window.BarcodeDetector({
        formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'],
      });
      statusEl.textContent = 'Suuna kaamera triipkoodile...';

      const tick = async () => {
        if (!scannerState.active || scannerState.lookingUp) return;
        try {
          const codes = await detector.detect(video);
          if (codes.length > 0 && codes[0].rawValue) {
            await handleDetectedBarcode(codes[0].rawValue);
            return;
          }
        } catch {}
        scannerState.rafId = requestAnimationFrame(tick);
      };
      scannerState.rafId = requestAnimationFrame(tick);
      return;
    }

    // 2. Fallback to ZXing for Safari / Firefox
    statusEl.textContent = 'Laadin skannerit...';
    const ZXing = await loadZxingScript();
    if (!scannerState.active) return;

    const reader = new ZXing.BrowserMultiFormatReader();
    statusEl.textContent = 'Suuna kaamera triipkoodile...';
    scannerState.zxingControls = await reader.decodeFromConstraints(
      { video: { facingMode: { ideal: 'environment' } } },
      video,
      (result) => {
        if (result && scannerState.active && !scannerState.lookingUp) {
          handleDetectedBarcode(result.getText());
        }
      }
    );
  } catch (err) {
    stopScanner();
    errBox.textContent =
      err.name === 'NotAllowedError'
        ? 'Kaamera luba keelati. Luba brauseris kaamera või sisesta triipkood käsitsi allpool.'
        : `Kaamera käivitamine ebaõnnestus (${err.message}). Saad triipkoodi sisestada käsitsi allpool.`;
    errBox.hidden = false;
    statusEl.textContent = 'Kaamera pole saadaval.';
  }
}

function setupDialogClose(dialog) {
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  dialog.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => dialog.close());
  });
}

async function loadData() {
  const [healthRes, prodRes] = await Promise.all([fetch('/api/health'), fetch('/api/products')]);
  const health = await healthRes.json();
  const data = await prodRes.json();

  state.hasServerGeminiKey = Boolean(health.hasServerGeminiKey);
  state.products = data.products || [];
  state.categories = data.categories || [];

  // Populate category selects
  categoryFilter.replaceChildren(el('option', '', 'Kõik kategooriad'));
  categoryFilter.firstChild.value = 'all';
  const bulkCat = document.getElementById('bulk-category');
  bulkCat.replaceChildren(el('option', '', 'Kõik kategooriad (sega)'));
  bulkCat.firstChild.value = 'all';
  const mCat = document.getElementById('m-category');
  mCat.replaceChildren();
  for (const cat of state.categories) {
    const o1 = el('option', '', cat);
    o1.value = cat;
    categoryFilter.appendChild(o1);
    const o2 = el('option', '', cat);
    o2.value = cat;
    mCat.appendChild(o2);
    const o3 = el('option', '', cat);
    o3.value = cat;
    bulkCat.appendChild(o3);
  }

  updateAiUI();
  renderStats();
  renderProducts();

  const reqId = new URLSearchParams(window.location.search).get('toode');
  if (reqId) {
    const found = state.products.find((p) => p.id === reqId);
    if (found) openProductDetail(found);
  }
}

function bindEvents() {
  searchInput.addEventListener('input', (e) => {
    state.search = e.target.value;
    renderProducts();
  });

  categoryFilter.addEventListener('change', (e) => {
    state.category = e.target.value;
    renderProducts();
  });

  document.getElementById('quick-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const filtered = getFilteredProducts();
    if (filtered.length === 1) {
      openProductDetail(filtered[0]);
    } else if (filtered.length === 0 && state.search.trim()) {
      document.getElementById('ai-query-input').value = state.search.trim();
      openAddModal('ai');
    }
  });

  document.getElementById('open-scanner-btn').addEventListener('click', () => startScanner());

  scannerDialog.addEventListener('close', () => stopScanner());

  document.getElementById('manual-barcode-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const val = document.getElementById('manual-barcode-input').value.trim();
    if (val) handleDetectedBarcode(val);
  });

  document.getElementById('open-add-btn').addEventListener('click', () => openAddModal('ai'));
  document.getElementById('open-settings-btn').addEventListener('click', () => {
    document.getElementById('gemini-key-input').value = state.userGeminiKey;
    updateAiUI();
    settingsDialog.showModal();
  });

  addDialog.querySelectorAll('.tab').forEach((t) => {
    t.addEventListener('click', () => setAddTab(t.dataset.tab));
  });

  document.getElementById('ai-search-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('ai-search-error');
    const btn = document.getElementById('ai-search-submit');
    errBox.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Kontrollin...';

    try {
      const res = await fetch('/api/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: document.getElementById('ai-query-input').value.trim(),
          apiKey: state.userGeminiKey || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Otsing ebaõnnestus.');

      if (data.source === 'gemini') {
        state.products.unshift(data.product);
        renderStats();
        renderProducts();
      }
      addDialog.close();
      openProductDetail(data.product);
      showToast(data.source === 'gemini' ? 'Toode leitud ja lisatud AI abil!' : 'Toode leitud andmebaasist!');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Kontrolli ja lisa lehele';
    }
  });

  document.getElementById('bulk-gen-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('bulk-error');
    const btn = document.getElementById('bulk-submit');
    errBox.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Gemini lisab tooteid...';

    try {
      const res = await fetch('/api/bulk-generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          category: document.getElementById('bulk-category').value,
          count: Number(document.getElementById('bulk-count').value),
          topic: document.getElementById('bulk-topic').value.trim(),
          apiKey: state.userGeminiKey || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Hulgi lisamine ebaõnnestus.');

      state.products = [...data.added, ...state.products];
      document.getElementById('bulk-topic').value = '';
      addDialog.close();
      renderStats();
      renderProducts();
      showToast(`Lisati ${data.count} uut toodet koos logode ja omandiahelatega!`);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Genereeri ja lisa andmebaasi';
    }
  });

  document.getElementById('bulk-all-categories-btn').addEventListener('click', async () => {
    const errBox = document.getElementById('bulk-error');
    const allBtn = document.getElementById('bulk-all-categories-btn');
    const subBtn = document.getElementById('bulk-submit');
    errBox.hidden = true;
    allBtn.disabled = true;
    subBtn.disabled = true;

    const cats = state.categories.filter((c) => c !== 'Muu');
    let totalAdded = 0;

    try {
      for (let i = 0; i < cats.length; i++) {
        const cat = cats[i];
        allBtn.textContent = `Täidan ${i + 1}/${cats.length}: ${cat}...`;
        const res = await fetch('/api/bulk-generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            category: cat,
            count: 6,
            topic: `Tuntud Eestis müüdavad ${cat.toLowerCase()} (nii kohalikud kui välismaised)`,
            apiKey: state.userGeminiKey || undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `Viga kategoorias ${cat}`);
        state.products = [...data.added, ...state.products];
        totalAdded += data.count;
        renderStats();
        renderProducts();
      }
      addDialog.close();
      showToast(`Valmis! Lisati kokku ${totalAdded} uut toodet kõigisse kategooriatesse.`);
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    } finally {
      allBtn.disabled = false;
      subBtn.disabled = false;
      allBtn.textContent = 'Täida kõik 9 kategooriat korraga';
    }
  });

  document.getElementById('manual-add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('manual-error');
    errBox.hidden = true;
    try {
      const res = await fetch('/api/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: document.getElementById('m-name').value.trim(),
          brand: document.getElementById('m-brand').value.trim(),
          category: document.getElementById('m-category').value,
          ownershipType: document.getElementById('m-type').value,
          parentCompany: document.getElementById('m-parent').value.trim(),
          ownerCountry: document.getElementById('m-country').value.trim(),
          producedInEstonia: document.getElementById('m-produced-ee').checked,
          summary: document.getElementById('m-summary').value.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Salvestamine ebaõnnestus.');
      state.products.unshift(data.product);
      document.getElementById('manual-add-form').reset();
      addDialog.close();
      renderStats();
      renderProducts();
      openProductDetail(data.product);
      showToast('Uus toode lisatud!');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
  });

  document.getElementById('copy-link-btn').addEventListener('click', async () => {
    if (!state.activeProduct) return;
    const u = new URL(window.location.href);
    u.searchParams.set('toode', state.activeProduct.id);
    try {
      await navigator.clipboard.writeText(u.href);
      showToast('Otselink tootele kopeeritud!');
    } catch {
      showToast(u.href);
    }
  });

  detailDialog.addEventListener('close', () => {
    const u = new URL(window.location.href);
    if (u.searchParams.has('toode')) {
      u.searchParams.delete('toode');
      window.history.replaceState({}, '', u);
    }
  });

  document.getElementById('report-error-btn').addEventListener('click', () => {
    if (!state.activeProduct) return;
    document.getElementById('report-product-label').textContent = state.activeProduct.name;
    document.getElementById('report-message').value = '';
    document.getElementById('report-source').value = '';
    document.getElementById('report-error').hidden = true;
    reportDialog.showModal();
  });

  document.getElementById('report-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = document.getElementById('report-error');
    errBox.hidden = true;
    try {
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: state.activeProduct?.id || '',
          productName: state.activeProduct?.name || '',
          message: document.getElementById('report-message').value.trim(),
          sourceUrl: document.getElementById('report-source').value.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Saatmine ebaõnnestus.');
      reportDialog.close();
      showToast('Aitäh! Parandusettepanek on salvestatud.');
    } catch (err) {
      errBox.textContent = err.message;
      errBox.hidden = false;
    }
  });

  document.getElementById('settings-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const key = document.getElementById('gemini-key-input').value.trim();
    state.userGeminiKey = key;
    if (key) localStorage.setItem('kesomab_gemini_key', key);
    else localStorage.removeItem('kesomab_gemini_key');
    updateAiUI();
    settingsDialog.close();
    showToast(key ? 'Gemini API võti salvestatud.' : 'API võti eemaldatud.');
  });

  document.getElementById('clear-key-btn').addEventListener('click', () => {
    state.userGeminiKey = '';
    localStorage.removeItem('kesomab_gemini_key');
    document.getElementById('gemini-key-input').value = '';
    updateAiUI();
    settingsDialog.close();
    showToast('API võti eemaldatud.');
  });

  setupDialogClose(detailDialog);
  setupDialogClose(addDialog);
  setupDialogClose(scannerDialog);
  setupDialogClose(reportDialog);
  setupDialogClose(settingsDialog);
}

initTheme();
renderOwnershipChips();
bindEvents();
loadData();
