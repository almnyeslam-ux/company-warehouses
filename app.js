/* ============================================================
   مخازن الشركة - Progressive Web App Logic
   Live Google Sheets Sync (RFC-4180 CSV Export) + Offline Cache
   ============================================================ */

(function () {
  'use strict';

  const STORAGE_KEY_CACHE = 'wh_pwa_cache_v1';
  const STORAGE_KEY_SETTINGS = 'wh_pwa_settings_v1';
  const STORAGE_KEY_INSTALL_DISMISSED = 'wh_pwa_install_dismissed';
  const DEFAULT_SHEET_ID = '1FnZ60vvD7PAodBwAJ6aQX8va_fmfJIrU';
  const PAGE_CHUNK_SIZE = 60;
  const AUTO_SYNC_INTERVAL_MS = 5 * 60 * 1000;

  const DEFAULT_WAREHOUSES_META = [
    { id: 'gates',     sheetName: 'البوابات الرئيسيه', name: 'البوابات الرئيسية', shortName: 'البوابات', gid: '1152582859' },
    { id: 'authority', sheetName: 'مبني الهيئه',       name: 'مبنى الهيئة',       shortName: 'الهيئة',   gid: '1030447628' },
    { id: 'control',   sheetName: 'مبني الرقابه',      name: 'مبنى الرقابة',      shortName: 'الرقابة',  gid: '633010849'  },
    { id: 'customs',   sheetName: 'مبني الجمارك3',     name: 'مبنى الجمارك 3',    shortName: 'الجمارك 3', gid: '193190193'  }
  ];

  const UNIT_LABELS = {
    PC: 'قطعة',
    M: 'متر',
    KG: 'كجم',
    M2: 'م²',
    M3: 'م³',
    L: 'لتر',
    CRT: 'كرتونة'
  };

  // Icons SVG
  const ICONS = {
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5"/><path d="M9 21v-6h6v6"/></svg>',
    gates: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21V8l8-4 8 4v13"/><path d="M9 21v-7h6v7"/><path d="M9 10h6"/></svg>',
    authority: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2M10 21v-3h4v3"/></svg>',
    control: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>',
    customs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
    search: '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>',
    arrowLeft: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
    copy: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    share: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>'
  };

  // App State
  const state = {
    route: 'home', // 'home' | 'gates' | 'authority' | 'control' | 'customs'
    warehouses: [],
    codeIndex: new Map(), // code -> Array<{ whId, whName, item }>
    settings: loadSettings(),
    lastSyncAt: null,
    syncSource: 'snapshot', // 'live' | 'cache' | 'snapshot'
    syncStatus: 'idle', // 'idle' | 'syncing' | 'live' | 'offline'
    syncError: null,
    deferredInstallPrompt: null,
    toastTimer: null,
    // Per-page search/filter states (each warehouse has its own search bar state!)
    filters: {
      home:      { query: '', limit: PAGE_CHUNK_SIZE },
      gates:     { query: '', unit: 'ALL', lowOnly: false, sort: 'default', limit: PAGE_CHUNK_SIZE },
      authority: { query: '', unit: 'ALL', lowOnly: false, sort: 'default', limit: PAGE_CHUNK_SIZE },
      control:   { query: '', unit: 'ALL', lowOnly: false, sort: 'default', limit: PAGE_CHUNK_SIZE },
      customs:   { query: '', unit: 'ALL', lowOnly: false, sort: 'default', limit: PAGE_CHUNK_SIZE }
    }
  };

  // ============================================================
  // Helpers: Formatting, Arabic Normalization, Escaping
  // ============================================================
  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_SETTINGS);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          sheetId: parsed.sheetId || DEFAULT_SHEET_ID,
          lowThreshold: Number.isFinite(Number(parsed.lowThreshold)) ? Number(parsed.lowThreshold) : 5
        };
      }
    } catch (_) {}
    return { sheetId: DEFAULT_SHEET_ID, lowThreshold: 5 };
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY_SETTINGS, JSON.stringify(state.settings));
    } catch (_) {}
  }

  function extractSheetId(input) {
    const trimmed = String(input || '').trim();
    const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
    if (match) return match[1];
    return trimmed;
  }

  function normalizeArabicDigits(str) {
    return str.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  }

  function normalizeForSearch(str) {
    if (!str) return '';
    return normalizeArabicDigits(String(str))
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // strip tashkeel & tatweel
      .replace(/[أإآٱ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function cleanNumber(val) {
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) return 0;
      const r = Math.round(val * 1000) / 1000;
      return Object.is(r, -0) ? 0 : r;
    }
    const normalized = normalizeArabicDigits(String(val ?? ''))
      .replace(/[\u066C,\s\u00A0]/g, '') // strip Arabic & Latin thousands separators + spaces
      .replace(/\u066B/g, '.')           // Arabic decimal separator ٫ -> .
      .trim();
    if (!normalized) return 0;
    const num = Number(normalized);
    if (!Number.isFinite(num)) return 0;
    const rounded = Math.round(num * 1000) / 1000;
    return Object.is(rounded, -0) ? 0 : rounded;
  }

  function formatQty(val) {
    const n = cleanNumber(val);
    if (Number.isInteger(n)) return n.toLocaleString('en-US');
    return n.toLocaleString('en-US', { maximumFractionDigits: 3 });
  }

  function formatRelativeTime(iso) {
    if (!iso) return 'غير محدد';
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return 'غير محدد';
    const diffSec = Math.floor((Date.now() - dt.getTime()) / 1000);
    if (diffSec < 45) return 'الآن';
    if (diffSec < 3600) return `منذ ${Math.floor(diffSec / 60)} دقيقة`;
    if (diffSec < 86400) {
      return `اليوم ${dt.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}`;
    }
    return dt.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function getUnitLabel(unit) {
    const u = String(unit || '').trim().toUpperCase();
    return UNIT_LABELS[u] || u || 'وحدة';
  }

  function isValidCode(code) {
    const c = String(code || '').trim();
    return c !== '' && c !== '0';
  }

  function highlightMatch(text, queryTokens) {
    const safe = escapeHtml(text);
    if (!queryTokens.length) return safe;
    // Build forgiving pattern matching Arabic variant letters
    let out = safe;
    queryTokens.forEach((tok) => {
      if (!tok || tok.length < 1) return;
      const pattern = tok
        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        .replace(/ا/g, '[اأإآٱ]')
        .replace(/ه/g, '[هة]')
        .replace(/ي/g, '[يى]')
        .replace(/[0-9]/g, (d) => `[${d}${'٠١٢٣٤٥٦٧٨٩'[Number(d)]}]`);
      try {
        const re = new RegExp(`(${pattern})`, 'gi');
        out = out.replace(re, (match, p1, offset, full) => {
          // Avoid matching inside HTML tags or entities
          const before = full.slice(0, offset);
          if (before.lastIndexOf('<') > before.lastIndexOf('>')) return match;
          if (/&[a-z0-9#]*$/i.test(before)) return match;
          return `<mark class="hl">${p1}</mark>`;
        });
      } catch (_) {}
    });
    return out;
  }

  // ============================================================
  // RFC-4180 CSV Parser (handles multi-line quoted headers)
  // ============================================================
  function parseCSV(text) {
    const rows = [];
    let currentRow = [];
    let currentField = '';
    let inQuotes = false;

    const clean = text.replace(/^\uFEFF/, '');
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      const next = clean[i + 1];

      if (inQuotes) {
        if (ch === '"' && next === '"') {
          currentField += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          currentField += ch;
        }
      } else {
        if (ch === '"') {
          inQuotes = true;
        } else if (ch === ',') {
          currentRow.push(currentField);
          currentField = '';
        } else if (ch === '\r' && next === '\n') {
          currentRow.push(currentField);
          rows.push(currentRow);
          currentRow = [];
          currentField = '';
          i++;
        } else if (ch === '\n' || ch === '\r') {
          currentRow.push(currentField);
          rows.push(currentRow);
          currentRow = [];
          currentField = '';
        } else {
          currentField += ch;
        }
      }
    }
    if (currentField.length > 0 || currentRow.length > 0) {
      currentRow.push(currentField);
      rows.push(currentRow);
    }
    return rows;
  }

  // ============================================================
  // Data Hydration, Indexing & Live Sync
  // ============================================================
  function hydrateWarehouses(rawWarehouses) {
    const metaById = new Map(DEFAULT_WAREHOUSES_META.map((m) => [m.id, m]));
    state.warehouses = rawWarehouses.map((w) => {
      const meta = metaById.get(w.id) || w;
      const items = (w.items || []).map((row, idx) => {
        const code = String(Array.isArray(row) ? row[0] : row.code ?? '').trim();
        const name = String(Array.isArray(row) ? row[1] : row.name ?? '').replace(/\s+/g, ' ').trim();
        const unit = String(Array.isArray(row) ? row[2] : row.unit ?? '').trim().toUpperCase();
        const rawQty = Array.isArray(row) ? row[3] : row.qty;
        const qty = cleanNumber(String(rawQty ?? '0').replace(/,/g, ''));
        return {
          idx,
          whId: w.id,
          whName: meta.name || w.name,
          code,
          name,
          unit,
          qty,
          searchText: normalizeForSearch(`${code} ${name} ${unit} ${UNIT_LABELS[unit] || ''}`)
        };
      }).filter((it) => it.name || it.code);

      return {
        id: w.id,
        sheetName: meta.sheetName || w.sheetName,
        name: meta.name || w.name,
        shortName: meta.shortName || w.name,
        gid: meta.gid || w.gid,
        items
      };
    });

    // Build cross-warehouse code index
    const index = new Map();
    for (const wh of state.warehouses) {
      for (const item of wh.items) {
        if (!isValidCode(item.code)) continue;
        const key = item.code.toUpperCase();
        if (!index.has(key)) index.set(key, []);
        index.get(key).push({ whId: wh.id, whName: wh.name, item });
      }
    }
    state.codeIndex = index;
  }

  function loadInitialData() {
    // 1) Try localStorage live cache first
    try {
      const raw = localStorage.getItem(STORAGE_KEY_CACHE);
      if (raw) {
        const cached = JSON.parse(raw);
        if (cached && cached.sheetId === state.settings.sheetId && Array.isArray(cached.warehouses) && cached.warehouses.length) {
          hydrateWarehouses(cached.warehouses);
          state.lastSyncAt = cached.updatedAt || null;
          state.syncSource = 'cache';
          return;
        }
      }
    } catch (_) {}

    // 2) Fallback to bundled snapshot for instant 0ms first load
    if (window.WAREHOUSE_SNAPSHOT && Array.isArray(window.WAREHOUSE_SNAPSHOT.warehouses)) {
      hydrateWarehouses(window.WAREHOUSE_SNAPSHOT.warehouses);
      state.lastSyncAt = window.WAREHOUSE_SNAPSHOT.updatedAt || null;
      state.syncSource = 'snapshot';
    }
  }

  function persistCache(warehousesPayload, updatedAt) {
    try {
      localStorage.setItem(
        STORAGE_KEY_CACHE,
        JSON.stringify({
          sheetId: state.settings.sheetId,
          updatedAt,
          warehouses: warehousesPayload
        })
      );
    } catch (_) {}
  }

  async function syncFromGoogleSheets({ silent = false } = {}) {
    if (state.syncStatus === 'syncing') return;
    state.syncStatus = 'syncing';
    state.syncError = null;
    updateSyncUI();

    const ts = Date.now();
    const sheetId = state.settings.sheetId;

    try {
      const fetched = await Promise.all(
        DEFAULT_WAREHOUSES_META.map(async (meta) => {
          const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/export?format=csv&gid=${encodeURIComponent(meta.gid)}&_t=${ts}`;
          const res = await fetch(url, { cache: 'no-store' });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const text = await res.text();
          if (text.trim().startsWith('<!DOCTYPE') || text.trim().startsWith('<html')) {
            throw new Error('الشيت غير متاح للعرض العام');
          }
          const rows = parseCSV(text);
          if (rows.length < 2) throw new Error(`بيانات فارغة في ${meta.name}`);

          const items = [];
          for (let i = 1; i < rows.length; i++) {
            const r = rows[i];
            if (!r || r.length === 0) continue;
            const code = String(r[0] ?? '').trim();
            const name = String(r[1] ?? '').replace(/\s+/g, ' ').trim();
            const unit = String(r[2] ?? '').trim().toUpperCase();
            const qtyRaw = String(r[3] ?? '0').replace(/,/g, '').trim();
            if (!name && !code) continue;
            const qty = cleanNumber(qtyRaw);
            items.push([code, name, unit, qty]);
          }
          return {
            id: meta.id,
            sheetName: meta.sheetName,
            name: meta.name,
            gid: meta.gid,
            items
          };
        })
      );

      const nowIso = new Date().toISOString();
      hydrateWarehouses(fetched);
      persistCache(fetched, nowIso);
      state.lastSyncAt = nowIso;
      state.syncSource = 'live';
      state.syncStatus = 'live';
      render();
      if (!silent) showToast('تم تحديث الأرصدة من Google Sheets');
    } catch (err) {
      state.syncStatus = 'offline';
      state.syncError = err && err.message ? err.message : 'تعذر الاتصال';
      if (!silent) showToast('تعذر الاتصال الآن — عرض آخر نسخة محفوظة');
    } finally {
      updateSyncUI();
    }
  }

  function updateSyncUI() {
    const btn = document.getElementById('btn-sync');
    const dot = document.getElementById('status-dot');
    const txt = document.getElementById('status-text');
    if (!btn || !dot || !txt) return;

    btn.classList.toggle('syncing', state.syncStatus === 'syncing');
    dot.className = 'status-dot';

    if (state.syncStatus === 'syncing') {
      dot.classList.add('syncing');
      txt.textContent = 'جاري مزامنة الأرصدة من Google Sheets...';
    } else if (state.syncStatus === 'live') {
      dot.classList.add('live');
      txt.textContent = `متصل ومحدّث لحظياً • آخر تحديث: ${formatRelativeTime(state.lastSyncAt)}`;
    } else if (state.syncStatus === 'offline') {
      dot.classList.add('offline');
      const label = state.syncSource === 'cache' ? 'نسخة محفوظة على الجهاز' : 'آخر نسخة مسجّلة';
      txt.textContent = `وضع أوفلاين (${label}) • ${formatRelativeTime(state.lastSyncAt)}`;
    } else {
      dot.classList.add('live');
      txt.textContent = `آخر تحديث: ${formatRelativeTime(state.lastSyncAt)}`;
    }
  }

  // ============================================================
  // Toast
  // ============================================================
  function showToast(msg) {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
  }

  // ============================================================
  // Navigation & Header
  // ============================================================
  function navigate(route) {
    if (route !== 'home' && !DEFAULT_WAREHOUSES_META.some((m) => m.id === route)) {
      route = 'home';
    }
    state.route = route;
    if (location.hash.replace('#', '') !== route) {
      history.replaceState(null, '', '#' + route);
    }
    render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function renderNav() {
    const desktopNav = document.getElementById('desktop-nav');
    const bottomNav = document.getElementById('bottom-nav');

    const tabs = [
      { id: 'home', label: 'الرئيسية', short: 'الرئيسية', icon: ICONS.home },
      ...DEFAULT_WAREHOUSES_META.map((m) => ({
        id: m.id,
        label: m.name,
        short: m.shortName,
        icon: ICONS[m.id]
      }))
    ];

    desktopNav.innerHTML = tabs
      .map(
        (t) => `<button type="button" class="desktop-nav-btn ${state.route === t.id ? 'active' : ''}" data-nav="${t.id}">${escapeHtml(t.label)}</button>`
      )
      .join('');

    bottomNav.innerHTML = tabs
      .map(
        (t) => `<button type="button" class="bnav-btn ${state.route === t.id ? 'active' : ''}" data-nav="${t.id}" aria-label="${escapeHtml(t.label)}">${t.icon}<span>${escapeHtml(t.short)}</span></button>`
      )
      .join('');

    desktopNav.querySelectorAll('[data-nav]').forEach((el) => {
      el.addEventListener('click', () => navigate(el.dataset.nav));
    });
    bottomNav.querySelectorAll('[data-nav]').forEach((el) => {
      el.addEventListener('click', () => navigate(el.dataset.nav));
    });
  }

  function renderHeader() {
    const titleEl = document.getElementById('page-title');
    const subEl = document.getElementById('page-subtitle');
    const totalAll = state.warehouses.reduce((s, w) => s + w.items.length, 0);

    if (state.route === 'home') {
      titleEl.textContent = 'مخازن الشركة';
      subEl.textContent = `4 مخازن • ${totalAll.toLocaleString('en-US')} صنف`;
    } else {
      const wh = state.warehouses.find((w) => w.id === state.route);
      if (wh) {
        titleEl.textContent = wh.name;
        const lowCount = wh.items.filter((i) => i.qty <= state.settings.lowThreshold).length;
        subEl.textContent = `${wh.items.length.toLocaleString('en-US')} صنف • ${lowCount.toLocaleString('en-US')} رصيد منخفض`;
      }
    }
  }

  // ============================================================
  // Home Overview View
  // ============================================================
  function isStandaloneMode() {
    return (
      window.matchMedia('(display-mode: standalone)').matches ||
      window.navigator.standalone === true
    );
  }

  function renderHome(container) {
    const f = state.filters.home;
    const totalItems = state.warehouses.reduce((sum, w) => sum + w.items.length, 0);
    const totalLow = state.warehouses.reduce(
      (sum, w) => sum + w.items.filter((i) => i.qty <= state.settings.lowThreshold).length,
      0
    );
    const sharedCodesCount = Array.from(state.codeIndex.values()).filter(
      (entries) => new Set(entries.map((e) => e.whId)).size > 1
    ).length;

    const showInstallBanner =
      !isStandaloneMode() && !localStorage.getItem(STORAGE_KEY_INSTALL_DISMISSED);

    const html = `
      <section class="search-section">
        <div class="search-box">
          <span class="search-icon">${ICONS.search}</span>
          <input
            type="search"
            id="global-search-input"
            class="search-input"
            placeholder="بحث شامل في كل المخازن بالاسم أو الكود..."
            value="${escapeHtml(f.query)}"
            autocomplete="off"
            enterkeyhint="search"
          />
          <button type="button" class="search-clear" id="global-search-clear" aria-label="مسح البحث" ${f.query ? '' : 'hidden'}>×</button>
        </div>
      </section>

      <div id="home-body"></div>

      ${
        showInstallBanner
          ? `
        <div class="install-banner" id="install-banner">
          <img src="./icons/icon-192.png" alt="" class="install-banner-icon" />
          <div class="install-banner-text">
            <strong>ثبّت التطبيق على شاشة هاتفك</strong>
            <span>وصول فوري من آيفون وأندرويد مثل التطبيق الأصلي</span>
          </div>
          <button type="button" class="install-banner-btn" id="btn-open-install">تثبيت</button>
          <button type="button" class="install-banner-dismiss" id="btn-dismiss-install" aria-label="إخفاء">×</button>
        </div>`
          : ''
      }
    `;
    container.innerHTML = html;

    const input = document.getElementById('global-search-input');
    const clearBtn = document.getElementById('global-search-clear');

    const updateHomeBody = () => {
      const bodyEl = document.getElementById('home-body');
      const normQ = normalizeForSearch(f.query);
      const tokens = normQ ? normQ.split(' ').filter(Boolean) : [];
      clearBtn.hidden = !f.query;

      if (tokens.length > 0) {
        const matches = [];
        for (const wh of state.warehouses) {
          for (const item of wh.items) {
            if (tokens.every((t) => item.searchText.includes(t))) {
              matches.push(item);
            }
          }
        }
        const visible = matches.slice(0, f.limit);
        bodyEl.innerHTML = `
          <div class="results-meta">
            <span>نتائج البحث الشامل: <strong>${matches.length.toLocaleString('en-US')}</strong> صنف في كل المخازن</span>
            <button type="button" class="chip" id="home-clear-link">عرض المخازن</button>
          </div>
          ${
            matches.length === 0
              ? `<div class="empty-state">
                  <div class="empty-state-icon">${ICONS.search}</div>
                  <h3>لا توجد أصناف مطابقة</h3>
                  <p>جرّب البحث بجزء من اسم الصنف أو كود الصنف.</p>
                  <button type="button" class="btn-reset" id="btn-empty-home-reset">مسح البحث</button>
                </div>`
              : `<div class="items-list">
                  ${visible.map((it) => renderItemRow(it, tokens, true)).join('')}
                </div>
                ${
                  matches.length > visible.length
                    ? `<div class="load-more-wrap">
                        <button type="button" class="load-more-btn" id="btn-load-more-home">عرض المزيد (${(matches.length - visible.length).toLocaleString('en-US')} متبقي)</button>
                      </div>`
                    : ''
                }`
          }
        `;
        bodyEl.querySelector('#home-clear-link')?.addEventListener('click', () => {
          f.query = '';
          f.limit = PAGE_CHUNK_SIZE;
          input.value = '';
          updateHomeBody();
        });
        bodyEl.querySelector('#btn-empty-home-reset')?.addEventListener('click', () => {
          f.query = '';
          f.limit = PAGE_CHUNK_SIZE;
          input.value = '';
          updateHomeBody();
          input.focus();
        });
        bodyEl.querySelector('#btn-load-more-home')?.addEventListener('click', () => {
          f.limit += PAGE_CHUNK_SIZE;
          updateHomeBody();
        });
        bindItemRowClicks(bodyEl);
      } else {
        bodyEl.innerHTML = `
          <div class="summary-strip">
            <div class="summary-tile">
              <span class="summary-val">${totalItems.toLocaleString('en-US')}</span>
              <span class="summary-lbl">إجمالي الأصناف</span>
            </div>
            <div class="summary-tile">
              <span class="summary-val amber">${totalLow.toLocaleString('en-US')}</span>
              <span class="summary-lbl">منخفض (≤${state.settings.lowThreshold})</span>
            </div>
            <div class="summary-tile">
              <span class="summary-val">${sharedCodesCount.toLocaleString('en-US')}</span>
              <span class="summary-lbl">أصناف مشتركة</span>
            </div>
          </div>

          <h2 class="section-heading">المخازن الأربعة <span>اختر مخزناً للاستعراض والبحث</span></h2>
          <div class="warehouse-grid">
            ${state.warehouses
              .map((wh) => {
                const low = wh.items.filter((i) => i.qty <= state.settings.lowThreshold).length;
                const unitsCount = new Set(wh.items.map((i) => i.unit).filter(Boolean)).size;
                return `
                  <button type="button" class="wh-card" data-wh="${wh.id}">
                    <div class="wh-card-top">
                      <div class="wh-icon-wrap">${ICONS[wh.id] || ICONS.customs}</div>
                      <div class="wh-title-block">
                        <h3 class="wh-name">${escapeHtml(wh.name)}</h3>
                        <p class="wh-sub">افتح صفحة المخزن والبحث</p>
                      </div>
                      <span class="wh-arrow">${ICONS.arrowLeft}</span>
                    </div>
                    <div class="wh-stats">
                      <div>
                        <span class="wh-stat-num">${wh.items.length.toLocaleString('en-US')}</span>
                        <span class="wh-stat-lbl">عدد الأصناف</span>
                      </div>
                      <div>
                        <span class="wh-stat-num warn">${low.toLocaleString('en-US')}</span>
                        <span class="wh-stat-lbl">رصيد منخفض</span>
                      </div>
                      <div>
                        <span class="wh-stat-num">${unitsCount}</span>
                        <span class="wh-stat-lbl">أنواع الوحدات</span>
                      </div>
                    </div>
                  </button>
                `;
              })
              .join('')}
          </div>
        `;
        bodyEl.querySelectorAll('.wh-card').forEach((card) => {
          card.addEventListener('click', () => navigate(card.dataset.wh));
        });
      }
    };

    input.addEventListener('input', () => {
      f.query = input.value;
      f.limit = PAGE_CHUNK_SIZE;
      updateHomeBody();
    });

    clearBtn.addEventListener('click', () => {
      f.query = '';
      f.limit = PAGE_CHUNK_SIZE;
      input.value = '';
      updateHomeBody();
      input.focus();
    });

    document.getElementById('btn-open-install')?.addEventListener('click', openInstallSheet);
    document.getElementById('btn-dismiss-install')?.addEventListener('click', () => {
      localStorage.setItem(STORAGE_KEY_INSTALL_DISMISSED, '1');
      document.getElementById('install-banner')?.remove();
    });

    updateHomeBody();
  }

  // ============================================================
  // Warehouse Detail Page (with dedicated Search Bar & Filters)
  // ============================================================
  function renderWarehousePage(container, whId) {
    const wh = state.warehouses.find((w) => w.id === whId);
    if (!wh) {
      container.innerHTML = `<div class="empty-state"><h3>المخزن غير موجود</h3></div>`;
      return;
    }

    const f = state.filters[whId];

    // Count units dynamically for this warehouse
    const unitCounts = new Map();
    let lowCount = 0;
    for (const it of wh.items) {
      if (it.unit) unitCounts.set(it.unit, (unitCounts.get(it.unit) || 0) + 1);
      if (it.qty <= state.settings.lowThreshold) lowCount++;
    }
    const sortedUnits = Array.from(unitCounts.entries()).sort((a, b) => b[1] - a[1]);

    container.innerHTML = `
      <section class="search-section">
        <div class="search-box">
          <span class="search-icon">${ICONS.search}</span>
          <input
            type="search"
            id="wh-search-input"
            class="search-input"
            placeholder="ابحث في ${escapeHtml(wh.name)} بالاسم أو الكود..."
            value="${escapeHtml(f.query)}"
            autocomplete="off"
            enterkeyhint="search"
          />
          <button type="button" class="search-clear" id="wh-search-clear" aria-label="مسح البحث" ${f.query ? '' : 'hidden'}>×</button>
        </div>

        <div class="filter-bar">
          <div class="filter-chips" id="wh-filter-chips">
            <button type="button" class="chip ${f.unit === 'ALL' && !f.lowOnly ? 'active' : ''}" data-unit="ALL">
              الكل <span class="chip-count">${wh.items.length}</span>
            </button>
            <button type="button" class="chip ${f.lowOnly ? 'active-amber' : ''}" data-low="1">
              منخفض (${state.settings.lowThreshold} فأقل) <span class="chip-count">${lowCount}</span>
            </button>
            ${sortedUnits
              .map(
                ([u, cnt]) => `
                <button type="button" class="chip ${f.unit === u ? 'active' : ''}" data-unit="${escapeHtml(u)}">
                  ${escapeHtml(getUnitLabel(u))} <span class="chip-count">${cnt}</span>
                </button>`
              )
              .join('')}
          </div>

          <select id="wh-sort-select" class="sort-select" aria-label="ترتيب الأصناف">
            <option value="default" ${f.sort === 'default' ? 'selected' : ''}>الترتيب الأصلي</option>
            <option value="qty_desc" ${f.sort === 'qty_desc' ? 'selected' : ''}>أعلى رصيد</option>
            <option value="qty_asc" ${f.sort === 'qty_asc' ? 'selected' : ''}>أقل رصيد</option>
            <option value="alpha" ${f.sort === 'alpha' ? 'selected' : ''}>أبجدياً</option>
          </select>
        </div>
      </section>

      <div id="wh-results-area"></div>
    `;

    const input = document.getElementById('wh-search-input');
    const clearBtn = document.getElementById('wh-search-clear');
    const chipsWrap = document.getElementById('wh-filter-chips');
    const sortSelect = document.getElementById('wh-sort-select');

    const syncChipStates = () => {
      chipsWrap.querySelectorAll('.chip').forEach((chip) => {
        if (chip.dataset.low) {
          chip.classList.toggle('active-amber', f.lowOnly);
          chip.classList.remove('active');
        } else if (chip.dataset.unit === 'ALL') {
          chip.classList.toggle('active', f.unit === 'ALL' && !f.lowOnly);
        } else if (chip.dataset.unit) {
          chip.classList.toggle('active', f.unit === chip.dataset.unit);
        }
      });
    };

    const renderList = () => {
      const resultsEl = document.getElementById('wh-results-area');
      const normQ = normalizeForSearch(f.query);
      const tokens = normQ ? normQ.split(' ').filter(Boolean) : [];
      clearBtn.hidden = !f.query;

      let filtered = wh.items.filter((it) => {
        if (f.unit !== 'ALL' && it.unit !== f.unit) return false;
        if (f.lowOnly && it.qty > state.settings.lowThreshold) return false;
        if (tokens.length && !tokens.every((t) => it.searchText.includes(t))) return false;
        return true;
      });

      if (f.sort === 'qty_desc') {
        filtered = filtered.slice().sort((a, b) => b.qty - a.qty);
      } else if (f.sort === 'qty_asc') {
        filtered = filtered.slice().sort((a, b) => a.qty - b.qty);
      } else if (f.sort === 'alpha') {
        filtered = filtered.slice().sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      }

      const visible = filtered.slice(0, f.limit);
      const hasActiveFilter = tokens.length > 0 || f.unit !== 'ALL' || f.lowOnly;

      resultsEl.innerHTML = `
        <div class="results-meta">
          <span>
            عرض <strong>${visible.length.toLocaleString('en-US')}</strong>
            ${filtered.length > visible.length ? ` من <strong>${filtered.length.toLocaleString('en-US')}</strong>` : ''}
            صنف ${filtered.length !== wh.items.length ? `(من أصل ${wh.items.length.toLocaleString('en-US')})` : ''}
          </span>
          ${hasActiveFilter ? `<button type="button" class="chip" id="wh-reset-filters">إعادة ضبط</button>` : ''}
        </div>

        ${
          filtered.length === 0
            ? `<div class="empty-state">
                <div class="empty-state-icon">${ICONS.search}</div>
                <h3>لا توجد نتائج مطابقة</h3>
                <p>جرّب تعديل كلمة البحث أو إزالة الفلاتر المفعّلة.</p>
                <button type="button" class="btn-reset" id="btn-empty-wh-reset">مسح البحث والفلاتر</button>
              </div>`
            : `<div class="items-list">
                ${visible.map((it) => renderItemRow(it, tokens, false)).join('')}
              </div>
              ${
                filtered.length > visible.length
                  ? `<div class="load-more-wrap">
                      <button type="button" class="load-more-btn" id="btn-load-more-wh">
                        عرض المزيد (${(filtered.length - visible.length).toLocaleString('en-US')} صنف متبقي)
                      </button>
                    </div>`
                  : ''
              }`
        }
      `;

      const resetAll = () => {
        f.query = '';
        f.unit = 'ALL';
        f.lowOnly = false;
        f.limit = PAGE_CHUNK_SIZE;
        input.value = '';
        syncChipStates();
        renderList();
      };

      resultsEl.querySelector('#wh-reset-filters')?.addEventListener('click', resetAll);
      resultsEl.querySelector('#btn-empty-wh-reset')?.addEventListener('click', resetAll);
      resultsEl.querySelector('#btn-load-more-wh')?.addEventListener('click', () => {
        f.limit += PAGE_CHUNK_SIZE;
        renderList();
      });

      bindItemRowClicks(resultsEl);
    };

    input.addEventListener('input', () => {
      f.query = input.value;
      f.limit = PAGE_CHUNK_SIZE;
      renderList();
    });

    clearBtn.addEventListener('click', () => {
      f.query = '';
      f.limit = PAGE_CHUNK_SIZE;
      input.value = '';
      renderList();
      input.focus();
    });

    chipsWrap.querySelectorAll('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        if (chip.dataset.low) {
          f.lowOnly = !f.lowOnly;
        } else if (chip.dataset.unit === 'ALL') {
          f.unit = 'ALL';
          f.lowOnly = false;
        } else if (chip.dataset.unit) {
          f.unit = f.unit === chip.dataset.unit ? 'ALL' : chip.dataset.unit;
        }
        f.limit = PAGE_CHUNK_SIZE;
        syncChipStates();
        renderList();
      });
    });

    sortSelect.addEventListener('change', () => {
      f.sort = sortSelect.value;
      f.limit = PAGE_CHUNK_SIZE;
      renderList();
    });

    renderList();
  }

  function renderItemRow(item, queryTokens, showWarehouseTag) {
    const qtyClass = item.qty <= 0 ? 'zero' : item.qty <= state.settings.lowThreshold ? 'low' : '';
    const hasCode = isValidCode(item.code);
    const otherWhCount = hasCode
      ? new Set((state.codeIndex.get(item.code.toUpperCase()) || []).map((e) => e.whId)).size - 1
      : 0;

    return `
      <button type="button" class="item-row" data-wh-id="${escapeHtml(item.whId)}" data-item-idx="${item.idx}">
        <div class="item-main">
          <div class="item-name">${highlightMatch(item.name || 'صنف بدون اسم', queryTokens)}</div>
          <div class="item-meta">
            <span class="code-badge ${hasCode ? '' : 'empty'}">${
              hasCode ? highlightMatch(item.code, queryTokens) : 'بدون كود'
            }</span>
            ${showWarehouseTag ? `<span class="wh-tag">${escapeHtml(item.whName)}</span>` : ''}
            ${
              !showWarehouseTag && otherWhCount > 0
                ? `<span class="shared-tag">${otherWhCount === 1 ? 'في مخزنين' : `في ${otherWhCount + 1} مخازن`}</span>`
                : ''
            }
          </div>
        </div>
        <div class="item-qty-box ${qtyClass}">
          <span class="item-qty-num">${formatQty(item.qty)}</span>
          <span class="item-qty-unit">${escapeHtml(getUnitLabel(item.unit))}</span>
        </div>
      </button>
    `;
  }

  function bindItemRowClicks(root) {
    root.querySelectorAll('.item-row').forEach((row) => {
      row.addEventListener('click', () => {
        const wh = state.warehouses.find((w) => w.id === row.dataset.whId);
        const idx = Number(row.dataset.itemIdx);
        const item = wh?.items.find((i) => i.idx === idx);
        if (item) openItemSheet(item);
      });
    });
  }

  // ============================================================
  // Item Detail Sheet (with Cross-Warehouse Balance Lookup!)
  // ============================================================
  function openItemSheet(item) {
    const backdrop = document.getElementById('item-sheet-backdrop');
    const whChip = document.getElementById('sheet-warehouse-chip');
    const nameEl = document.getElementById('sheet-item-name');
    const bodyEl = document.getElementById('sheet-item-body');

    whChip.textContent = item.whName;
    nameEl.textContent = item.name;

    const hasCode = isValidCode(item.code);
    const crossMatches = hasCode ? state.codeIndex.get(item.code.toUpperCase()) || [] : [];
    const lowClass = item.qty <= state.settings.lowThreshold ? 'low' : '';

    const shareLines = [
      `📦 ${item.name}`,
      hasCode ? `الكود: ${item.code}` : '',
      `المخزن: ${item.whName}`,
      `الرصيد الحالي: ${formatQty(item.qty)} ${getUnitLabel(item.unit)}`
    ];
    if (crossMatches.length > 1) {
      shareLines.push('', 'الأرصدة في كل المخازن:');
      crossMatches.forEach((m) => {
        shareLines.push(`• ${m.whName}: ${formatQty(m.item.qty)} ${getUnitLabel(m.item.unit)}`);
      });
    }
    const shareText = shareLines.filter((l, i) => l !== '' || i === 4).join('\n');

    bodyEl.innerHTML = `
      <div class="detail-grid">
        <div class="detail-box highlight ${lowClass}">
          <div class="detail-label">رصيد آخر المدة</div>
          <div class="detail-value">${formatQty(item.qty)} ${escapeHtml(getUnitLabel(item.unit))}</div>
        </div>
        <div class="detail-box">
          <div class="detail-label">كود الصنف</div>
          <div class="detail-value mono">${hasCode ? escapeHtml(item.code) : 'غير مسجّل'}</div>
        </div>
      </div>

      ${
        crossMatches.length > 1
          ? `
        <div class="cross-wh-list">
          <h3 class="cross-wh-title">توزيع نفس الكود عبر المخازن (${crossMatches.length} سجل)</h3>
          ${crossMatches
            .map((m) => {
              const isCurrent = m.whId === item.whId && m.item.idx === item.idx;
              return `
                <button type="button" class="cross-wh-row ${isCurrent ? 'current' : ''}" data-jump-wh="${m.whId}">
                  <div style="text-align:right">
                    <strong>${escapeHtml(m.whName)}${isCurrent ? ' (الحالي)' : ''}</strong>
                    <small>${escapeHtml(m.item.name)}</small>
                  </div>
                  <span class="cross-wh-qty">${formatQty(m.item.qty)} ${escapeHtml(getUnitLabel(m.item.unit))}</span>
                </button>
              `;
            })
            .join('')}
        </div>`
          : hasCode
          ? `<div class="info-card">هذا الكود متوفر حالياً في مخزن <strong>${escapeHtml(item.whName)}</strong> فقط.</div>`
          : ''
      }

      <div class="sheet-actions">
        <button type="button" class="btn-primary" id="btn-share-item">${ICONS.share}<span>مشاركة الرصيد</span></button>
        <button type="button" class="btn-secondary" id="btn-copy-item">${ICONS.copy}<span>${hasCode ? 'نسخ الكود' : 'نسخ التفاصيل'}</span></button>
      </div>
    `;

    bodyEl.querySelector('#btn-copy-item').addEventListener('click', () => {
      copyText(hasCode ? item.code : shareText, hasCode ? 'تم نسخ كود الصنف' : 'تم نسخ التفاصيل');
    });

    bodyEl.querySelector('#btn-share-item').addEventListener('click', async () => {
      if (navigator.share) {
        try {
          await navigator.share({ title: item.name, text: shareText });
          return;
        } catch (_) {}
      }
      copyText(shareText, 'تم نسخ تفاصيل الصنف للمشاركة');
    });

    bodyEl.querySelectorAll('[data-jump-wh]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetWh = btn.dataset.jumpWh;
        closeSheet('item-sheet-backdrop');
        if (targetWh !== state.route) {
          state.filters[targetWh].query = item.code;
          state.filters[targetWh].unit = 'ALL';
          state.filters[targetWh].lowOnly = false;
          navigate(targetWh);
        }
      });
    });

    backdrop.hidden = false;
  }

  // ============================================================
  // Settings Sheet
  // ============================================================
  function openSettingsSheet() {
    const backdrop = document.getElementById('settings-sheet-backdrop');
    const bodyEl = document.getElementById('settings-body');
    const sheetUrl = `https://docs.google.com/spreadsheets/d/${state.settings.sheetId}/edit`;

    bodyEl.innerHTML = `
      <div class="info-card">
        <strong>مصدر البيانات الحي:</strong> Google Sheets متصل مباشرة — أي تعديل تعمله في الشيت يظهر في التطبيق فور الضغط على زر التحديث ↻ (كما يتحدث تلقائياً عند فتح التطبيق).
        <div style="margin-top:8px">
          <a href="${escapeHtml(sheetUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--amber-600);font-weight:700;text-decoration:underline;">
            فتح Google Sheet الأصلي ↗
          </a>
        </div>
      </div>

      <div class="field-group">
        <label class="field-label" for="input-sheet-id">رابط أو معرّف Google Sheet</label>
        <input id="input-sheet-id" class="field-input" type="text" value="${escapeHtml(state.settings.sheetId)}" />
        <span class="field-hint">يجب أن يكون الشيت مضبوطاً على «أي شخص لديه الرابط يمكنه العرض».</span>
      </div>

      <div class="field-group">
        <label class="field-label" for="input-low-threshold">حد تنبيه الرصيد المنخفض</label>
        <input id="input-low-threshold" class="field-input" type="number" min="0" max="1000" value="${escapeHtml(state.settings.lowThreshold)}" />
        <span class="field-hint">الأصناف التي رصيدها يساوي أو أقل من هذا الرقم تظهر باللون البرتقالي.</span>
      </div>

      <div class="sheet-actions">
        <button type="button" class="btn-primary amber" id="btn-save-settings">حفظ ومزامنة</button>
        <button type="button" class="btn-secondary" id="btn-settings-install">طريقة التثبيت</button>
      </div>
    `;

    bodyEl.querySelector('#btn-save-settings').addEventListener('click', () => {
      const nextId = extractSheetId(bodyEl.querySelector('#input-sheet-id').value);
      const nextLow = Number(bodyEl.querySelector('#input-low-threshold').value);
      if (nextId) state.settings.sheetId = nextId;
      if (Number.isFinite(nextLow) && nextLow >= 0) state.settings.lowThreshold = nextLow;
      saveSettings();
      closeSheet('settings-sheet-backdrop');
      render();
      syncFromGoogleSheets();
    });

    bodyEl.querySelector('#btn-settings-install').addEventListener('click', () => {
      closeSheet('settings-sheet-backdrop');
      openInstallSheet();
    });

    backdrop.hidden = false;
  }

  // ============================================================
  // Install Guide Sheet (iPhone & Android)
  // ============================================================
  function openInstallSheet() {
    const backdrop = document.getElementById('install-sheet-backdrop');
    const bodyEl = document.getElementById('install-body');
    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);

    bodyEl.innerHTML = `
      ${
        state.deferredInstallPrompt
          ? `<button type="button" class="btn-primary amber" id="btn-native-install" style="width:100%">تثبيت التطبيق الآن بضغطة واحدة</button>`
          : ''
      }

      <div class="info-card" style="${isIOS ? 'border-color:var(--amber-400);background:var(--amber-50);' : ''}">
        <strong>على آيفون (iPhone - Safari):</strong>
        <ol>
          <li>افتح رابط التطبيق باستخدام متصفح <strong>Safari</strong>.</li>
          <li>اضغط على أيقونة <strong>المشاركة (Share)</strong> أسفل الشاشة.</li>
          <li>اختر <strong>«إضافة إلى الشاشة الرئيسية» (Add to Home Screen)</strong> ثم اضغط <strong>إضافة</strong>.</li>
        </ol>
      </div>

      <div class="info-card" style="${!isIOS ? 'border-color:var(--amber-400);background:var(--amber-50);' : ''}">
        <strong>على أندرويد (Android - Chrome):</strong>
        <ol>
          <li>افتح رابط التطبيق باستخدام متصفح <strong>Google Chrome</strong>.</li>
          <li>اضغط على القائمة <strong>⋮</strong> أعلى الشاشة.</li>
          <li>اختر <strong>«تثبيت التطبيق» (Install app)</strong> أو <strong>«إضافة إلى الشاشة الرئيسية»</strong>.</li>
        </ol>
      </div>
    `;

    bodyEl.querySelector('#btn-native-install')?.addEventListener('click', async () => {
      if (!state.deferredInstallPrompt) return;
      state.deferredInstallPrompt.prompt();
      await state.deferredInstallPrompt.userChoice;
      state.deferredInstallPrompt = null;
      closeSheet('install-sheet-backdrop');
    });

    backdrop.hidden = false;
  }

  function closeSheet(id) {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }

  async function copyText(text, successMsg) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(successMsg);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(successMsg);
    }
  }

  // ============================================================
  // Export Current Warehouse (or All) as CSV
  // ============================================================
  function exportCurrentCSV() {
    const targetWarehouses =
      state.route === 'home'
        ? state.warehouses
        : state.warehouses.filter((w) => w.id === state.route);

    const lines = ['\uFEFFالمخزن,كود الصنف,اسم الصنف,الوحدة,رصيد آخر المدة'];
    const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

    targetWarehouses.forEach((wh) => {
      wh.items.forEach((it) => {
        lines.push([wh.name, it.code, it.name, it.unit, it.qty].map(csvCell).join(','));
      });
    });

    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const label = state.route === 'home' ? 'all-warehouses' : state.route;
    a.download = `${label}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('تم تصدير ملف CSV بنجاح');
  }

  // ============================================================
  // Render Root
  // ============================================================
  function render() {
    renderHeader();
    renderNav();
    const main = document.getElementById('main-content');
    if (state.route === 'home') {
      renderHome(main);
    } else {
      renderWarehousePage(main, state.route);
    }
    updateSyncUI();
  }

  // ============================================================
  // Bootstrap
  // ============================================================
  function init() {
    // Keep sticky search bar offset matched to actual header height
    const header = document.getElementById('app-header');
    const syncHeaderHeight = () => {
      if (header) {
        document.documentElement.style.setProperty('--header-height', `${header.offsetHeight}px`);
      }
    };
    syncHeaderHeight();
    if (window.ResizeObserver && header) {
      new ResizeObserver(syncHeaderHeight).observe(header);
    } else {
      window.addEventListener('resize', syncHeaderHeight);
    }

    // Load cached or bundled snapshot immediately (0ms paint!)
    loadInitialData();

    // Restore route from URL hash
    const initialHash = location.hash.replace('#', '');
    if (DEFAULT_WAREHOUSES_META.some((m) => m.id === initialHash)) {
      state.route = initialHash;
    }

    render();

    // Header actions
    document.getElementById('header-brand').addEventListener('click', () => navigate('home'));
    document.getElementById('btn-sync').addEventListener('click', () => syncFromGoogleSheets());
    document.getElementById('btn-export').addEventListener('click', exportCurrentCSV);
    document.getElementById('btn-settings').addEventListener('click', openSettingsSheet);

    // Sheet close handlers
    [
      ['item-sheet-backdrop', 'btn-close-item-sheet'],
      ['settings-sheet-backdrop', 'btn-close-settings-sheet'],
      ['install-sheet-backdrop', 'btn-close-install-sheet']
    ].forEach(([backdropId, closeId]) => {
      const backdrop = document.getElementById(backdropId);
      document.getElementById(closeId).addEventListener('click', () => closeSheet(backdropId));
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) closeSheet(backdropId);
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeSheet('item-sheet-backdrop');
        closeSheet('settings-sheet-backdrop');
        closeSheet('install-sheet-backdrop');
      }
    });

    window.addEventListener('hashchange', () => {
      const h = location.hash.replace('#', '') || 'home';
      if (h !== state.route) {
        state.route = h === 'home' || DEFAULT_WAREHOUSES_META.some((m) => m.id === h) ? h : 'home';
        render();
      }
    });

    // Android Chrome native install prompt
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstallPrompt = e;
    });

    // Online listener auto-sync
    window.addEventListener('online', () => syncFromGoogleSheets({ silent: true }));

    // Register Service Worker for offline installable PWA
    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }

    // Pull fresh live data from Google Sheets immediately + every 5 minutes
    syncFromGoogleSheets({ silent: true });
    setInterval(() => {
      if (document.visibilityState === 'visible') {
        syncFromGoogleSheets({ silent: true });
      }
    }, AUTO_SYNC_INTERVAL_MS);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
