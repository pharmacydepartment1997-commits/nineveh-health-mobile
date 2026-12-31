/* Nineveh Health — Standalone Observer Monitoring PWA (v2.26.4) */
(function () {
  'use strict';

  const SB_CFG_KEY = 'nh_mobile_sb_cfg';
  const RUNTIME_CFG_KEY = 'nh_mobile_runtime_cfg_v1';
  const THEME_KEY = 'nh_mobile_theme';
  const SUMMARY_CACHE_KEY = 'nh_mobile_cached_summary_v1';
  const CLOUD2_CACHE_KEY = 'nh_mobile_cached_cloud2_v1';
  const INSTALL_DISMISS_KEY = 'nh_mobile_install_dismissed_v1';
  const OBS_SESSION_KEY = 'nh_obs_session_v1';
  const OBS_PENDING_REG_KEY = 'nh_obs_pending_reg_v1';
  const IDB_NAME = 'nh_mobile_idb_v1';
  const IDB_STORE = 'kv';
  let runtimeConfig = null;
  let deferredInstallPrompt = null;
  let catalogNotice = '';
  let observerSession = null;
  let observerProfile = null;
  let obsAuthTab = 'login'; // 'login' | 'register'
  let obsAuthLoading = false;
  let obsAuthError = '';

  function safeGetLS(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function safeSetLS(key, val) {
    try { localStorage.setItem(key, val); } catch (e) {}
  }
  function safeRemoveLS(key) {
    try { localStorage.removeItem(key); } catch (e) {}
  }

  function openMobileIdb() {
    return new Promise((resolve) => {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      try {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (db && !db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (e) {
        resolve(null);
      }
    });
  }

  async function idbPut(key, val) {
    const db = await openMobileIdb();
    if (!db) return false;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(val, key);
        tx.oncomplete = () => { try { db.close(); } catch (e) {} resolve(true); };
        tx.onerror = () => { try { db.close(); } catch (e) {} resolve(false); };
      } catch (e) {
        try { db.close(); } catch (err) {}
        resolve(false);
      }
    });
  }

  async function idbGet(key) {
    const db = await openMobileIdb();
    if (!db) return null;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => { try { db.close(); } catch (e) {} resolve(req.result || null); };
        req.onerror = () => { try { db.close(); } catch (e) {} resolve(null); };
      } catch (e) {
        try { db.close(); } catch (err) {}
        resolve(null);
      }
    });
  }
  const CAT_LABELS = {
    all: 'الكل',
    medicines: 'الأدوية',
    medical_supplies: 'المستلزمات الطبية',
    lab_materials: 'المختبرية'
  };
  const PURCHASE_LABELS = {
    kimadia: 'كيماديا',
    sub: 'مشتريات فرعية',
    central: 'مشتريات مركزية',
    booklet_direct: 'وارد جدول'
  };

  const state = {
    portal: 'cloud1', // 'hub' | 'cloud1' | 'cloud2'
    tab: 'home',
    source: '', // 'server' | 'supabase'
    offlineCache: false,
    cachedAt: 0,
    loading: false,
    error: '',
    summary: null,
    catalog: null,
    catalogLoaded: false,
    catalogLoading: false,
    year: '',
    category: 'all',

    // Cloud #2 (Read-only Rep Consumption Analytics View)
    cloud2Loading: false,
    cloud2Error: '',
    cloud2Offline: false,
    cloud2CachedAt: 0,
    cloud2Data: null,
    cloud2PublishedAt: '',
    cloud2Filter: 'all', // 'all' | 'urgent' | 'discrepancy' | 'institutions'
    cloud2Query: '',
    cloud2Year: 'all',
    cloud2Limit: 40,

    // Home Window 1: Last 30 days received materials (newest -> oldest)
    recent30Limit: 10,

    // Home Window 2: Coverage %, Received Qty, Remaining Qty (default highest -> lowest)
    homeCovQuery: '',
    homeCovSort: 'coverage_desc',
    homeCovItems: [],
    homeCovTotal: 0,
    homeCovOffset: 0,
    homeCovHasMore: false,
    homeCovLoading: false,

    // Institutions tab
    instList: [],
    instListLoading: false,
    instSearchQuery: '',
    selectedInst: '',
    instSummary: null,
    instMatQuery: '',
    instMatItems: [],
    instMatTotal: 0,
    instMatOffset: 0,
    instMatHasMore: false,
    instMatLoading: false,

    // Alerts tab
    alertFilter: 'missing', // 'missing' | 'shortage' | 'surplus' | 'all'
    alertItems: [],
    alertTotal: 0,
    alertOffset: 0,
    alertHasMore: false,
    alertLoading: false,

    // Expiry & Reserve tab
    expiryFilter: 'critical3m', // 'critical3m' | 'warning6m' | 'expired' | 'reserve'

    // Active material detail modal
    detailItem: null,
    detailLoading: false
  };

  // In-memory registry of items referenced by data-open-detail buttons (stable key -> object)
  const detailRegistry = new Map();
  let homeSearchTimer = null;
  let instMatSearchTimer = null;
  let toastTimer = null;

  function escapeHtml(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function fmtNum(n) {
    const num = Number(n) || 0;
    return num.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  function fmtPct(p) {
    const num = Number(p) || 0;
    return (Math.round(num * 10) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 }) + '%';
  }

  function fmtBaghdadTime(ts) {
    const ms = Number(ts) || 0;
    if (!ms) return '';
    try {
      const dt = new Date(ms);
      const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Baghdad',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }).formatToParts(dt);
      const map = {};
      parts.forEach((p) => { map[p.type] = p.value; });
      return `${map.day}/${map.month}/${map.year} ${map.hour}:${map.minute}`;
    } catch (e) {
      return new Date(ms).toLocaleString('en-GB');
    }
  }

  function fmtDateAr(ymd) {
    const s = String(ymd || '').trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    return s || '—';
  }

  function parseYmd(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
    m = s.match(/^(\d{4})-(\d{1,2})$/);
    if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-28`;
    m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (m) return `${m[3]}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
    return '';
  }

  function getTodayBaghdadYmd() {
    if (state.summary && state.summary.meta && state.summary.meta.baghdadYmd) {
      return String(state.summary.meta.baghdadYmd);
    }
    try {
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Baghdad',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(new Date());
      const map = {};
      parts.forEach((p) => { map[p.type] = p.value; });
      if (map.year && map.month && map.day) return `${map.year}-${map.month}-${map.day}`;
    } catch (e) {}
    return new Date().toISOString().slice(0, 10);
  }

  function subtractDaysYmd(ymd, days) {
    const ms = Date.parse(ymd + 'T00:00:00Z');
    if (!Number.isFinite(ms)) return '';
    return new Date(ms - days * 86400000).toISOString().slice(0, 10);
  }

  function statusMeta(status) {
    if (status === 'missing' || status === 'm') return { key: 'missing', label: 'مفقودة', cls: 'b-err', color: '#dc2626' };
    if (status === 'shortage' || status === 's') return { key: 'shortage', label: 'شحيحة', cls: 'b-warn', color: '#d97706' };
    if (status === 'surplus' || status === 'x') return { key: 'surplus', label: 'فائض', cls: 'b-info', color: '#2563eb' };
    return { key: 'ok', label: 'مغطاة', cls: 'b-ok', color: '#16a34a' };
  }

  function normalizeText(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670]/g, '')
      .replace(/[أإآ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normalizeCode(s) {
    return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  // Bug 6 Fix: Stable identity key instead of array index
  function getMaterialKey(m) {
    if (!m) return '';
    const idPart = normalizeCode(m.code) || normalizeCode(m.kimadiaCode) || normalizeText(m.name);
    return `${String(m.year || '')}|${String(m.category || '')}|${idPart}|${normalizeText(m.unit)}`;
  }

  function registerDetail(item) {
    if (!item) return '';
    const k = getMaterialKey(item) || `${String(item.year || '')}|${String(item.name || '')}|${String(item.voucherNo || '')}`;
    detailRegistry.set(k, item);
    return k;
  }

  function showToast(msg) {
    const el = document.getElementById('mob-toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  async function shareSummaryText(title, text) {
    try {
      if (navigator && typeof navigator.share === 'function') {
        await navigator.share({ title: String(title || ''), text: String(text || '') });
        return;
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
    }
    try {
      if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(String(text || ''));
        showToast('تم نسخ الملخص للمشاركة');
        return;
      }
    } catch (e) {}
    try {
      const ta = document.createElement('textarea');
      ta.value = String(text || '');
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast('تم نسخ الملخص للمشاركة');
    } catch (e) {
      showToast('تعذر النسخ تلقائياً');
    }
  }

  function buildMaterialShareText(m) {
    const st = statusMeta(m.status);
    const lines = [
      `دائرة صحة نينوى / قسم الصيدلة`,
      `المادة: ${m.name || m.code || '—'}`,
      m.code ? `الرمز الوطني: ${m.code}` : '',
      m.kimadiaCode ? `رمز كيماديا: ${m.kimadiaCode}` : '',
      m.year ? `سنة الاحتياج: ${m.year}` : '',
      `الحالة: ${st.label}`,
      `الاحتياج المعتمد: ${fmtNum(m.approvedNeed)}${m.unit ? ' ' + m.unit : ''}`,
      `الكمية المستلمة: ${fmtNum(m.receivedQty)}`,
      `الكمية المتبقية: ${fmtNum(m.remainingQty)}`,
      `نسبة التغطية: ${fmtPct(m.coveragePct)}`,
      Number(m.reserveQty) > 0 ? `الرصيد الاحتياطي: ${fmtNum(m.reserveQty)}` : ''
    ];
    const batches = Array.isArray(m.batches) ? m.batches : [];
    if (batches.length) {
      lines.push(`عدد الوجبات: ${batches.length}`);
      batches.slice(0, 3).forEach((b) => {
        lines.push(`- ${b.voucherNo || 'مستند'}${b.batchNo ? ' | وجبة ' + b.batchNo : ''}${b.expiryDate ? ' | نفاذ ' + fmtDateAr(b.expiryDate) : ''} | كمية ${fmtNum(b.qty)}`);
      });
    }
    const allocs = Array.isArray(m.allocationsByInst) ? m.allocationsByInst : [];
    if (allocs.length) {
      lines.push(`المؤسسات المحصص لها: ${allocs.length}`);
    }
    return lines.filter(Boolean).join('\n');
  }

  function buildInstitutionShareText(inst, items) {
    const lines = [
      `دائرة صحة نينوى / قسم الصيدلة`,
      `موقف المؤسسة: ${inst.name || inst.institution || '—'}`,
      state.year ? `سنة الاحتياج: ${state.year}` : '',
      `إجمالي الاحتياج: ${fmtNum(inst.totalNeed || inst.totalNeedUnits)}`,
      `إجمالي المحصص: ${fmtNum(inst.allocated || inst.totalAllocatedUnits)}`,
      `المسلّم: ${fmtNum(inst.delivered || inst.deliveredUnits)} | المعلق: ${fmtNum(inst.pending || inst.pendingUnits)}`,
      `نسبة التغطية: ${fmtPct(inst.coveragePct != null ? inst.coveragePct : inst.fulfillmentPct)}`
    ];
    if (Array.isArray(items) && items.length) {
      lines.push(`أبرز المواد (${Math.min(5, items.length)} من ${items.length}):`);
      items.slice(0, 5).forEach((it) => {
        lines.push(`- ${it.name || it.code}: محصص ${fmtNum(it.instAllocated)} / احتياج ${fmtNum(it.instNeed)} (${fmtPct(it.instCoveragePct)})`);
      });
    }
    return lines.filter(Boolean).join('\n');
  }

  function getStoredConfig() {
    try {
      const raw = safeGetLS(SB_CFG_KEY);
      if (!raw) return { mode: 'auto', url: '', anonKey: '' };
      const parsed = JSON.parse(raw);
      return {
        mode: (parsed && ['auto', 'server', 'supabase'].includes(parsed.mode)) ? parsed.mode : 'auto',
        url: String((parsed && parsed.url) || '').trim().replace(/\/+$/, ''),
        anonKey: String((parsed && parsed.anonKey) || '').trim()
      };
    } catch (e) {
      return { mode: 'auto', url: '', anonKey: '' };
    }
  }

  function saveStoredConfig(cfg) {
    const clean = {
      mode: ['auto', 'server', 'supabase'].includes(cfg.mode) ? cfg.mode : 'auto',
      url: String(cfg.url || '').trim().replace(/\/+$/, ''),
      anonKey: String(cfg.anonKey || '').trim()
    };
    safeSetLS(SB_CFG_KEY, JSON.stringify(clean));
    return clean;
  }

  function idbDel(key) {
    return openMobileIdb().then((db) => {
      if (!db) return false;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).delete(key);
          tx.oncomplete = () => { try { db.close(); } catch (e) {} resolve(true); };
          tx.onerror = () => { try { db.close(); } catch (e) {} resolve(false); };
        } catch (e) {
          try { db.close(); } catch (err) {}
          resolve(false);
        }
      });
    });
  }

  function normalizeRuntimeConfig(data) {
    if (!data || typeof data !== 'object') return null;
    const url = String(data.url || '').trim().replace(/\/+$/, '');
    const anonKey = String(data.anonKey || '').trim();
    const c2Url = String(data.cloud2Url || '').trim().replace(/\/+$/, '');
    const c2Anon = String(data.cloud2AnonKey || '').trim();
    const hasC1 = /^https:\/\//i.test(url) && anonKey.length > 20;
    const hasC2 = /^https:\/\//i.test(c2Url) && c2Anon.length > 20;
    if (!hasC1 && !hasC2) return null;
    const mode = ['auto', 'server', 'supabase'].includes(data.mode) ? data.mode : 'supabase';
    const out = {
      mode,
      url: hasC1 ? url : '',
      anonKey: hasC1 ? anonKey : '',
      standalone: Boolean(data.standalone),
      authRequired: Boolean(data.authRequired && hasC2)
    };
    if (hasC2) {
      out.cloud2Url = c2Url;
      out.cloud2AnonKey = c2Anon;
    }
    return out;
  }

  function requiresObserverAuth() {
    return Boolean(runtimeConfig && runtimeConfig.authRequired && runtimeConfig.cloud2Url && runtimeConfig.cloud2AnonKey);
  }

  function isObserverApproved() {
    return !requiresObserverAuth() || Boolean(observerSession && observerProfile && observerProfile.status === 'approved');
  }

  function getScopedKey(base) {
    if (requiresObserverAuth() && observerSession && observerSession.user && observerSession.user.id) {
      return `${base}_${observerSession.user.id}`;
    }
    return base;
  }

  function obsProfileCacheKey(uid) {
    return uid ? (`nh_obs_profile_cache_v1_${uid}`) : '';
  }

  function normalizeObsEmail(raw) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return '';
    if (s.includes('@')) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
    const clean = s.replace(/[^a-z0-9._-]/g, '');
    return clean.length >= 2 ? `${clean}@observers.nineveh.local` : '';
  }

  function translateObsAuthError(msg) {
    const s = String(msg || '');
    if (/invalid login credentials/i.test(s)) return 'اسم المستخدم أو كلمة المرور غير صحيحة.';
    if (/user already registered|already exists/i.test(s)) return 'هذا الحساب مسجل مسبقاً — انتقل إلى تبويب «تسجيل الدخول».';
    if (/password should be at least/i.test(s)) return 'كلمة المرور قصيرة جداً (يجب أن لا تقل عن 6 أحرف).';
    if (/unable to validate email|invalid email/i.test(s)) return 'صيغة اسم المستخدم أو البريد غير صالحة (استخدم حروفاً إنجليزية وأرقاماً فقط).';
    if (/failed to fetch|networkerror/i.test(s)) return 'تعذر الاتصال بالخادم — تحقق من اتصال الإنترنت.';
    if (/PGRST202|Could not find the function|nh_verify_observer_code|nh_get_observer_view|nh_observer_profiles/i.test(s)) {
      return 'نظام حسابات المراقبين قيد التفعيل من قسم الصيدلة — يرجى المحاولة بعد تحديث قاعدة البيانات.';
    }
    if (/rate limit|too many requests/i.test(s)) return 'طلبات كثيرة خلال وقت قصير — انتظر قليلاً ثم أعد المحاولة.';
    if (/suspended|تجميد/i.test(s)) return 'تم تجميد هذا الحساب من قبل مدير قسم الصيدلة.';
    return s;
  }

  function loadStoredObserverSession() {
    try {
      const p = JSON.parse(safeGetLS(OBS_SESSION_KEY) || 'null');
      return (p && p.access_token && p.user && p.user.id) ? p : null;
    } catch (e) { return null; }
  }

  function saveObserverSession(s) {
    observerSession = s;
    if (s) safeSetLS(OBS_SESSION_KEY, JSON.stringify(s));
    else safeRemoveLS(OBS_SESSION_KEY);
  }

  async function cloud2AuthFetch(path, opts = {}) {
    if (!runtimeConfig || !runtimeConfig.cloud2Url || !runtimeConfig.cloud2AnonKey) {
      throw new Error('إعدادات الاتصال غير مكتملة.');
    }
    const usedUserSession = Boolean(opts.authToken === undefined && observerSession && observerSession.access_token);
    const token = (opts.authToken !== undefined ? opts.authToken : (observerSession && observerSession.access_token)) || runtimeConfig.cloud2AnonKey;
    const headers = Object.assign({
      apikey: runtimeConfig.cloud2AnonKey,
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
      'Accept-Profile': 'public',
      'Content-Profile': 'public'
    }, opts.headers || {});
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    const resp = await fetch(`${runtimeConfig.cloud2Url}${path}`, {
      method: opts.method || 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store'
    });
    if (resp.status === 401 && usedUserSession && !opts._retried) {
      const ok = await refreshObserverSession();
      if (ok) return cloud2AuthFetch(path, Object.assign({}, opts, { _retried: true }));
    }
    const txt = await resp.text();
    let json = null;
    if (txt) { try { json = JSON.parse(txt); } catch (e) { json = txt; } }
    if (!resp.ok) {
      const msg = (json && (json.error_description || json.msg || json.message)) || (`HTTP ${resp.status}`);
      const err = new Error(msg);
      err.status = resp.status;
      throw err;
    }
    return json;
  }

  async function refreshObserverSession() {
    if (!observerSession || !observerSession.refresh_token) return false;
    try {
      const res = await cloud2AuthFetch('/auth/v1/token?grant_type=refresh_token', {
        method: 'POST',
        authToken: runtimeConfig.cloud2AnonKey,
        body: { refresh_token: observerSession.refresh_token }
      });
      if (res && res.access_token) {
        saveObserverSession(res);
        return true;
      }
    } catch (e) {}
    return false;
  }

  function clearObserverUserCaches(uid) {
    if (uid) {
      safeRemoveLS(`${SUMMARY_CACHE_KEY}_${uid}`);
      safeRemoveLS(`${CLOUD2_CACHE_KEY}_${uid}`);
      safeRemoveLS(obsProfileCacheKey(uid));
      idbDel(`mobile_catalog_${uid}`).catch(() => {});
    }
    state.summary = null;
    state.catalog = null;
    state.catalogLoaded = false;
    state.cloud2Data = null;
    state.cloud2PublishedAt = '';
    state.cloud2Error = '';
  }

  function observerSignOut() {
    const uid = observerSession && observerSession.user && observerSession.user.id;
    clearObserverUserCaches(uid);
    saveObserverSession(null);
    observerProfile = null;
    obsAuthTab = 'login';
    obsAuthError = '';
    render();
  }

  async function completePendingObserverRegistration() {
    const raw = safeGetLS(OBS_PENDING_REG_KEY);
    if (!raw || !observerSession) return;
    try {
      const p = JSON.parse(raw);
      if (p && p.full_name) {
        await cloud2AuthFetch('/rest/v1/rpc/nh_register_observer_profile', {
          method: 'POST',
          body: {
            p_join_code: '',
            p_full_name: p.full_name,
            p_department: p.department || '',
            p_job_title: p.job_title || '',
            p_phone: p.phone || '',
            p_email: p.email || ''
          }
        });
      }
      safeRemoveLS(OBS_PENDING_REG_KEY);
    } catch (e) {}
  }

  async function loadObserverProfileAndBoot() {
    if (!observerSession) { render(); return; }
    obsAuthLoading = true;
    obsAuthError = '';
    render();
    const uid = observerSession.user.id;
    try {
      let profs;
      try {
        profs = await cloud2AuthFetch(`/rest/v1/nh_observer_profiles?user_id=eq.${encodeURIComponent(uid)}&select=*`);
      } catch (e) {
        if (e.status === 401) {
          saveObserverSession(null);
          observerProfile = null;
          obsAuthLoading = false;
          render();
          return;
        }
        throw e;
      }
      observerProfile = (Array.isArray(profs) && profs[0]) ? profs[0] : null;
      if (!observerProfile) {
        await completePendingObserverRegistration();
        const profs2 = await cloud2AuthFetch(`/rest/v1/nh_observer_profiles?user_id=eq.${encodeURIComponent(uid)}&select=*`);
        observerProfile = (Array.isArray(profs2) && profs2[0]) ? profs2[0] : null;
      }
      if (observerProfile) {
        safeSetLS(obsProfileCacheKey(uid), JSON.stringify(observerProfile));
        if (observerProfile.status === 'suspended' || observerProfile.status === 'rejected') {
          clearObserverUserCaches(uid);
        }
      }
    } catch (netErr) {
      let restored = false;
      try {
        const cached = JSON.parse(safeGetLS(obsProfileCacheKey(uid)) || 'null');
        if (cached && cached.status === 'approved') {
          observerProfile = cached;
          restored = true;
        }
      } catch (e) {}
      if (!restored) obsAuthError = translateObsAuthError(netErr.message);
    } finally {
      obsAuthLoading = false;
    }
    if (isObserverApproved()) {
      state.portal = 'hub';
      render();
      loadSummary();
      loadCloud2Analytics();
    } else {
      render();
    }
  }

  function hasCloud2Config() {
    return Boolean(runtimeConfig && runtimeConfig.cloud2Url && runtimeConfig.cloud2AnonKey);
  }

  async function loadCloud2Analytics() {
    if (!hasCloud2Config() || state.cloud2Loading || !isObserverApproved()) return;
    const c2CacheKey = getScopedKey(CLOUD2_CACHE_KEY);
    if (!state.cloud2Data) {
      try {
        const cached = JSON.parse(safeGetLS(c2CacheKey) || 'null');
        if (cached && cached.payload && cached.payload.meta) {
          state.cloud2Data = cached.payload;
          state.cloud2PublishedAt = cached.publishedAt || '';
          state.cloud2CachedAt = Number(cached.savedAt) || 0;
        }
      } catch (e) {}
    }
    state.cloud2Loading = true;
    state.cloud2Error = '';
    state.cloud2Offline = false;
    if (state.portal === 'cloud2' || state.portal === 'hub') render();
    try {
      let rows;
      if (requiresObserverAuth()) {
        rows = await cloud2AuthFetch('/rest/v1/rpc/nh_get_observer_view', {
          method: 'POST',
          body: { p_view_id: 'consumption_summary' }
        });
      } else {
        const resp = await fetch(`${runtimeConfig.cloud2Url}/rest/v1/rpc/nh_get_public_analytics_view`, {
          method: 'POST',
          headers: {
            apikey: runtimeConfig.cloud2AnonKey,
            Authorization: 'Bearer ' + runtimeConfig.cloud2AnonKey,
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'Accept-Profile': 'public',
            'Content-Profile': 'public'
          },
          body: JSON.stringify({ p_view_id: 'consumption_summary' }),
          cache: 'no-store'
        });
        if (resp.status === 404) {
          state.cloud2Data = null;
          state.cloud2Error = 'بانتظار تفعيل وتحديث تقارير الصرف الفعلي من قسم الصيدلة.';
          return;
        }
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        rows = await resp.json();
      }
      const row = Array.isArray(rows) ? rows[0] : rows;
      if (!row || !row.payload || !row.payload.meta) {
        state.cloud2Data = null;
        state.cloud2Error = 'لم يُنشر أي موقف صرف فعلي بعد — يرجى المحاولة لاحقاً.';
        return;
      }
      let decodedC2 = row.payload;
      if (decodedC2 && decodedC2._encoding === 'gzip_base64_v1' && decodedC2.data) {
        decodedC2 = await decompressGzipBase64(decodedC2.data);
      }
      state.cloud2Data = decodedC2;
      state.cloud2PublishedAt = row.published_at || (decodedC2 && decodedC2.meta && decodedC2.meta.publishedAt) || '';
      safeSetLS(c2CacheKey, JSON.stringify({
        savedAt: Date.now(),
        publishedAt: state.cloud2PublishedAt,
        payload: decodedC2
      }));
    } catch (err) {
      try {
        const cached = JSON.parse(safeGetLS(c2CacheKey) || 'null');
        if (cached && cached.payload && cached.payload.meta) {
          state.cloud2Data = cached.payload;
          state.cloud2PublishedAt = cached.publishedAt || '';
          state.cloud2Offline = true;
          state.cloud2CachedAt = Number(cached.savedAt) || 0;
          state.cloud2Error = '';
        } else {
          state.cloud2Error = requiresObserverAuth()
            ? translateObsAuthError(err && err.message)
            : 'تعذر تحديث بيانات الصرف الفعلي حالياً — يرجى التحقق من اتصال الإنترنت.';
        }
      } catch (e) {
        state.cloud2Error = 'تعذر تحديث بيانات الصرف الفعلي حالياً.';
      }
    } finally {
      state.cloud2Loading = false;
      if (state.portal === 'cloud2' || state.portal === 'hub') render();
    }
  }

  async function loadRuntimeConfig() {
    const globalCfg = normalizeRuntimeConfig(window.NH_MOBILE_CONFIG);
    if (globalCfg) {
      runtimeConfig = globalCfg;
      safeSetLS(RUNTIME_CFG_KEY, JSON.stringify(runtimeConfig));
      return runtimeConfig;
    }

    try {
      const res = await fetch('./mobile-config.json', { cache: 'no-cache' });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (res.ok && ct.includes('json')) {
        const text = await res.text();
        const data = JSON.parse(text);
        const valid = normalizeRuntimeConfig(data);
        if (valid) {
          runtimeConfig = valid;
          safeSetLS(RUNTIME_CFG_KEY, JSON.stringify(runtimeConfig));
          return runtimeConfig;
        }
      }
    } catch (e) {
      if (!/^(localhost|127\.0\.0\.1)$/i.test(window.location.hostname || '')) {
        try {
          const cached = JSON.parse(safeGetLS(RUNTIME_CFG_KEY) || 'null');
          const valid = normalizeRuntimeConfig(cached);
          if (valid) {
            runtimeConfig = valid;
            return runtimeConfig;
          }
        } catch (err) {}
      }
    }
    return runtimeConfig;
  }

  function getEffectiveConfig() {
    const hasOverride = safeGetLS(SB_CFG_KEY) !== null;
    if (hasOverride) {
      const stored = getStoredConfig();
      return {
        mode: stored.mode,
        url: stored.url || (runtimeConfig ? runtimeConfig.url : ''),
        anonKey: stored.anonKey || (runtimeConfig ? runtimeConfig.anonKey : ''),
        fromPreset: false
      };
    }
    if (runtimeConfig) {
      return {
        mode: runtimeConfig.mode || 'supabase',
        url: runtimeConfig.url,
        anonKey: runtimeConfig.anonKey,
        fromPreset: true
      };
    }
    return { mode: 'auto', url: '', anonKey: '', fromPreset: false };
  }

  // Bug 8 Fix: Local summary offline cache (user-scoped when observer auth is enabled)
  function saveCachedSummary(payload, source) {
    safeSetLS(getScopedKey(SUMMARY_CACHE_KEY), JSON.stringify({
      savedAt: Date.now(),
      source: String(source || ''),
      payload
    }));
  }

  function readCachedSummary() {
    try {
      const raw = safeGetLS(getScopedKey(SUMMARY_CACHE_KEY));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.payload && parsed.payload.kpisByYear) return parsed;
    } catch (e) {}
    return null;
  }

  function base64ToUtf8(b64) {
    const binStr = atob(b64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
    if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
    let pctEncoded = '';
    for (let i = 0; i < bytes.length; i++) pctEncoded += '%' + bytes[i].toString(16).padStart(2, '0');
    return decodeURIComponent(pctEncoded);
  }

  function absorbHashConfig() {
    try {
      const h = String(window.location.hash || '');
      if (!h.startsWith('#sb=')) return false;
      const b64 = decodeURIComponent(h.slice(4));
      const incoming = JSON.parse(base64ToUtf8(b64));
      if (incoming && typeof incoming === 'object' && incoming.url) {
        const cur = getStoredConfig();
        saveStoredConfig({
          mode: 'supabase',
          url: String(incoming.url).trim().replace(/\/+$/, ''),
          anonKey: incoming.anonKey ? String(incoming.anonKey).trim() : cur.anonKey
        });
        if (window.history && window.history.replaceState) {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
        return !incoming.anonKey;
      }
    } catch (e) {}
    return false;
  }

  async function decompressGzipBase64(b64) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream unavailable');
    }
    const binStr = atob(b64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
    const ds = new DecompressionStream('gzip');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    const text = await new Response(stream).text();
    return JSON.parse(text);
  }

  // Bug 2 Fix: Always include Accept-Profile: public for PostgREST schema resolution
  async function supabaseReadView(cfg, viewId) {
    if (requiresObserverAuth()) {
      const rpcJson = await cloud2AuthFetch('/rest/v1/rpc/nh_get_observer_view', {
        method: 'POST',
        body: { p_view_id: viewId }
      });
      const row = Array.isArray(rpcJson) ? rpcJson[0] : rpcJson;
      if (row && row.payload) return row;
      throw new Error('لم تُنشر بيانات هذا التقرير بعد — اضغط «مزامنة ونشر شامل» من حاسوب المدير.');
    }
    if (!cfg || !cfg.url || !cfg.anonKey) throw new Error('إعدادات Supabase غير مكتملة');
    const headers = {
      apikey: cfg.anonKey,
      Authorization: 'Bearer ' + cfg.anonKey,
      Accept: 'application/json',
      'Accept-Profile': 'public'
    };

    try {
      const rpcRes = await fetch(`${cfg.url}/rest/v1/rpc/nh_get_mobile_view`, {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Profile': 'public' }, headers),
        body: JSON.stringify({ p_view_id: viewId }),
        cache: 'no-store'
      });
      if (rpcRes.ok) {
        const rpcJson = await rpcRes.json();
        if (Array.isArray(rpcJson) && rpcJson[0] && rpcJson[0].payload) return rpcJson[0];
        if (rpcJson && typeof rpcJson === 'object' && rpcJson.payload) return rpcJson;
      }
    } catch (e) {}

    for (const tbl of ['nh_mobile_public_read', 'nh_mobile_views']) {
      try {
        const res = await fetch(
          `${cfg.url}/rest/v1/${tbl}?id=eq.${encodeURIComponent(viewId)}&select=payload,last_synced_at`,
          { method: 'GET', headers, cache: 'no-store' }
        );
        if (res.ok) {
          const rows = await res.json();
          if (Array.isArray(rows) && rows[0] && rows[0].payload) return rows[0];
        }
      } catch (e) {}
    }

    throw new Error('تعذر قراءة بيانات المتابعة من Supabase (تأكد من الرابط والمفتاح وصلاحيات القراءة)');
  }

  // Bug 4 Fix: Preserve batches (bt) when expanding compact Supabase catalog items
  function expandCompactCatalogItem(row) {
    if (!row || typeof row !== 'object') return null;
    if (row.name !== undefined) return row;
    const instNeeds = (row.in && typeof row.in === 'object') ? row.in : {};
    const allocs = Array.isArray(row.al) ? row.al : [];
    const batches = Array.isArray(row.bt) ? row.bt : [];
    const approved = Number(row.app) || Number(row.need) || 0;
    const rec = Number(row.rec) || 0;
    return {
      year: String(row.y || ''),
      category: String(row.c || ''),
      code: String(row.k || ''),
      kimadiaCode: String(row.kc || ''),
      name: String(row.n || ''),
      unit: String(row.u || ''),
      priority: String(row.p || ''),
      totalNeed: Number(row.need) || 0,
      approvedNeed: approved,
      receivedQty: rec,
      remainingQty: row.rem !== undefined ? (Number(row.rem) || 0) : Math.max(0, approved - rec),
      reserveQty: Number(row.res) || 0,
      coveragePct: Number(row.pct) || 0,
      status: statusMeta(row.st).key,
      batchesCount: batches.length,
      batches,
      allocationsCount: allocs.length,
      allocationsByInst: allocs,
      instNeeds
    };
  }

  function getAvailableYears() {
    if (!state.summary) return [];
    const fromMeta = (state.summary.meta && Array.isArray(state.summary.meta.years)) ? state.summary.meta.years : [];
    const fromKpis = Object.keys(state.summary.kpisByYear || {});
    const set = new Set([...fromMeta, ...fromKpis].map((y) => String(y || '').trim()).filter(Boolean));
    return Array.from(set).sort();
  }

  // Bug 1 Fix: Select newest year that actually has items (not empty 2027)
  function pickDefaultYear() {
    if (!state.summary) return '';
    const kpis = state.summary.kpisByYear || {};
    const metaDef = state.summary.meta && state.summary.meta.defaultYear ? String(state.summary.meta.defaultYear) : '';
    if (metaDef && kpis[metaDef] && kpis[metaDef].all && Number(kpis[metaDef].all.totalItems) > 0) {
      return metaDef;
    }
    const yearsDesc = Object.keys(kpis).sort().reverse();
    for (const yr of yearsDesc) {
      if (kpis[yr] && kpis[yr].all && Number(kpis[yr].all.totalItems) > 0) return yr;
    }
    const allY = getAvailableYears();
    return metaDef || allY[allY.length - 1] || '';
  }

  function getActiveKpi() {
    if (!state.summary || !state.summary.kpisByYear) {
      return {
        totalItems: 0, receivedItems: 0, missingItems: 0, shortageItems: 0,
        surplusItems: 0, totalApprovedNeed: 0, totalReceived: 0, overallCoveragePct: 0
      };
    }
    const yr = state.year || pickDefaultYear();
    const yrBucket = state.summary.kpisByYear[yr] || {};
    return yrBucket[state.category] || yrBucket.all || {
      totalItems: 0, receivedItems: 0, missingItems: 0, shortageItems: 0,
      surplusItems: 0, totalApprovedNeed: 0, totalReceived: 0, overallCoveragePct: 0
    };
  }

  async function decodeCatalogPayload(pl) {
    if (!pl) return null;
    if (pl._encoding === 'gzip_base64_v1' && pl.data) {
      if (typeof DecompressionStream === 'undefined') {
        catalogNotice = 'المتصفح لا يدعم فك ضغط الفهرس الكامل (يُعرض الملخص فقط). يُنصح بتحديث النظام إلى iOS 16.4 أو أحدث.';
        return null;
      }
      const decoded = await decompressGzipBase64(pl.data);
      if (decoded && Array.isArray(decoded.items)) {
        return decoded.items.map(expandCompactCatalogItem).filter(Boolean);
      }
      return null;
    }
    if (Array.isArray(pl.items)) {
      return pl.items.map(expandCompactCatalogItem).filter(Boolean);
    }
    return null;
  }

  async function loadCachedCatalogFromIdb() {
    try {
      const saved = await idbGet(getScopedKey('mobile_catalog'));
      if (saved && saved.payload) {
        const items = await decodeCatalogPayload(saved.payload);
        if (items && items.length) {
          state.catalog = items;
          state.catalogLoaded = true;
          return true;
        }
      }
    } catch (e) {}
    return false;
  }

  function refreshActiveDetailFromCatalog() {
    const ov = document.getElementById('mob-detail-overlay');
    if (!ov || ov.classList.contains('hidden') || !state.detailItem) return;
    const src = getClientCatalogSource();
    if (!src.length) return;
    const targetKey = getMaterialKey(state.detailItem);
    const hit = src.find((c) => getMaterialKey(c) === targetKey);
    if (hit) {
      state.detailItem = Object.assign({}, state.detailItem, hit);
      renderDetailBody();
    }
  }

  async function ensureCatalogLoaded() {
    if (state.catalogLoaded || state.catalogLoading) return;
    if (state.source === 'server') return; // local server uses paginated endpoints directly
    const cfg = getEffectiveConfig();
    if (state.source !== 'supabase' || (!requiresObserverAuth() && (!cfg.url || !cfg.anonKey))) {
      const fromIdb = await loadCachedCatalogFromIdb();
      if (!fromIdb && state.summary && Array.isArray(state.summary.activeMaterials)) {
        state.catalog = state.summary.activeMaterials.slice();
        state.catalogLoaded = true;
      }
      return;
    }
    state.catalogLoading = true;
    catalogNotice = '';
    const curSyncedAt = Number((state.summary && state.summary.meta && state.summary.meta.lastSyncedAt) || 0);
    const idbKey = getScopedKey('mobile_catalog');
    try {
      // Smart IndexedDB skip: avoid re-downloading 363 KB catalog when lastSyncedAt is unchanged!
      if (curSyncedAt > 0) {
        const cachedRec = await idbGet(idbKey);
        if (cachedRec && cachedRec.payload && Number(cachedRec.syncedAt) === curSyncedAt) {
          const cachedItems = await decodeCatalogPayload(cachedRec.payload);
          if (cachedItems && cachedItems.length) {
            state.catalog = cachedItems;
            state.catalogLoaded = true;
            state.catalogLoading = false;
            refreshActiveDetailFromCatalog();
            if (state.tab === 'home') loadHomeCoverage(false, true);
            else if (state.tab === 'alerts') loadAlerts(false);
            else if (state.tab === 'institutions') {
              if (state.selectedInst) loadInstitutionDetail(state.selectedInst, false);
              else loadInstitutionsList();
            }
            return;
          }
        }
      }
      if (state.tab === 'home') renderHomeCoverageListOnly();
      const row = await supabaseReadView(cfg, 'mobile_catalog');
      const pl = row && row.payload;
      const items = await decodeCatalogPayload(pl);
      if (items && items.length) {
        state.catalog = items;
        state.catalogLoaded = true;
        idbPut(idbKey, { savedAt: Date.now(), syncedAt: curSyncedAt, payload: pl }).catch(() => {});
      } else {
        const fromIdb = await loadCachedCatalogFromIdb();
        if (!fromIdb && state.summary && Array.isArray(state.summary.activeMaterials)) {
          state.catalog = state.summary.activeMaterials.slice();
          state.catalogLoaded = true;
        }
      }
    } catch (e) {
      const fromIdb = await loadCachedCatalogFromIdb();
      if (!fromIdb && state.summary && Array.isArray(state.summary.activeMaterials)) {
        state.catalog = state.summary.activeMaterials.slice();
        state.catalogLoaded = true;
      }
    } finally {
      state.catalogLoading = false;
      refreshActiveDetailFromCatalog();
      if (state.tab === 'home') {
        loadHomeCoverage(false, true);
      } else if (state.tab === 'alerts') {
        loadAlerts(false);
      } else if (state.tab === 'institutions') {
        if (state.selectedInst) loadInstitutionDetail(state.selectedInst, false);
        else loadInstitutionsList();
      }
    }
  }

  async function loadSummary() {
    if (state.loading) return;
    if (requiresObserverAuth() && !isObserverApproved()) return;
    const cfg = getEffectiveConfig();
    // Stale-while-revalidate: paint cached summary instantly (<50ms) while refreshing silently
    if (!state.summary) {
      const instant = readCachedSummary();
      if (instant && instant.payload) {
        state.summary = instant.payload;
        state.source = instant.source || 'supabase';
        state.cachedAt = Number(instant.savedAt) || 0;
        const yrs = getAvailableYears();
        const kps = state.summary.kpisByYear || {};
        if (!state.year || !yrs.includes(state.year) || !kps[state.year] || !kps[state.year].all || Number(kps[state.year].all.totalItems) <= 0) {
          state.year = pickDefaultYear();
        }
      }
    }
    state.loading = true;
    state.error = '';
    state.offlineCache = false;
    updateHeader();
    render();

    const tryServer = async () => {
      const res = await fetch('/api/mobile/summary', { cache: 'no-store' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || ('HTTP ' + res.status));
      }
      const data = await res.json();
      if (!data || !data.kpisByYear) throw new Error('استجابة غير مكتملة من الخادم');
      state.source = 'server';
      state.summary = data;
      saveCachedSummary(data, 'server');
    };

    const trySupabase = async () => {
      const row = await supabaseReadView(cfg, 'mobile_summary');
      let payload = row.payload;
      if (payload && payload._encoding === 'gzip_base64_v1' && payload.data) {
        payload = await decompressGzipBase64(payload.data);
      }
      if (!payload || !payload.kpisByYear) throw new Error('بيانات الملخص غير متوفرة حالياً');
      if (row.last_synced_at && payload.meta && !payload.meta.lastSyncedAt) {
        payload.meta.lastSyncedAt = Number(row.last_synced_at) || 0;
      }
      state.source = 'supabase';
      state.summary = payload;
      saveCachedSummary(payload, 'supabase');
    };

    try {
      if (cfg.mode === 'supabase') {
        await trySupabase();
      } else if (cfg.mode === 'server') {
        await tryServer();
      } else {
        try {
          await tryServer();
        } catch (srvErr) {
          if (cfg.url && cfg.anonKey) await trySupabase();
          else throw srvErr;
        }
      }
    } catch (err) {
      const cached = readCachedSummary();
      if (cached) {
        state.summary = cached.payload;
        state.source = cached.source || 'cache';
        state.offlineCache = true;
        state.cachedAt = Number(cached.savedAt) || 0;
        state.error = '';
      } else {
        state.error = (err && err.message) ? err.message : 'تعذر تحميل البيانات';
      }
    } finally {
      state.loading = false;
    }

    if (state.summary) {
      const years = getAvailableYears();
      const kpis = state.summary.kpisByYear || {};
      const curHasItems = state.year && years.includes(state.year) && kpis[state.year] && kpis[state.year].all && Number(kpis[state.year].all.totalItems) > 0;
      if (!curHasItems) {
        state.year = pickDefaultYear();
      }
      if (!state.offlineCache) {
        state.catalog = null;
        state.catalogLoaded = false;
        if (state.source === 'supabase') {
          ensureCatalogLoaded();
        }
      } else if (!state.catalog || !state.catalog.length) {
        await loadCachedCatalogFromIdb();
      }
    }

    updateHeader();
    render();
    if (state.summary) {
      if (state.tab === 'home') loadHomeCoverage(false, true);
      else if (state.tab === 'alerts') loadAlerts(false);
      else if (state.tab === 'institutions') {
        if (state.selectedInst) loadInstitutionDetail(state.selectedInst, false);
        else loadInstitutionsList();
      }
    }
  }

  function filterAndSortCatalog(src, opts) {
    const q = String((opts && opts.q) || '').trim();
    const status = String((opts && opts.status) || '').trim().toLowerCase();
    const sort = String((opts && opts.sort) || 'coverage_desc').trim().toLowerCase();
    const tokens = normalizeText(q).split(' ').filter(Boolean);
    const qCode = normalizeCode(q);
    const matched = [];
    for (const m of (Array.isArray(src) ? src : [])) {
      if (state.year && String(m.year) !== state.year) continue;
      if (state.category !== 'all' && String(m.category) !== state.category) continue;
      const stKey = statusMeta(m.status).key;
      if (status) {
        if (status === 'received') {
          if ((Number(m.receivedQty) || 0) <= 0) continue;
        } else if (status === 'all_alerts') {
          if (stKey !== 'missing' && stKey !== 'shortage' && stKey !== 'surplus') continue;
        } else if (stKey !== status) {
          continue;
        }
      }
      if (tokens.length > 0) {
        const codeHit = Boolean(qCode && (normalizeCode(m.code).includes(qCode) || normalizeCode(m.kimadiaCode).includes(qCode)));
        if (!codeHit) {
          const hay = normalizeText(`${m.code} ${m.kimadiaCode} ${m.name} ${m.unit}`);
          if (!tokens.every((t) => hay.includes(t))) continue;
        }
      }
      matched.push(m);
    }
    if (sort === 'coverage_desc') {
      matched.sort((a, b) => (Number(b.coveragePct) - Number(a.coveragePct)) || (Number(b.receivedQty) - Number(a.receivedQty)) || (Number(b.approvedNeed) - Number(a.approvedNeed)));
    } else if (sort === 'coverage_asc') {
      matched.sort((a, b) => (Number(a.coveragePct) - Number(b.coveragePct)) || (Number(b.approvedNeed) - Number(a.approvedNeed)));
    } else if (sort === 'remaining_desc') {
      matched.sort((a, b) => (Number(b.remainingQty) - Number(a.remainingQty)) || (Number(b.approvedNeed) - Number(a.approvedNeed)));
    } else if (sort === 'need_desc') {
      matched.sort((a, b) => (Number(b.approvedNeed) - Number(a.approvedNeed)) || (Number(b.receivedQty) - Number(a.receivedQty)));
    } else {
      matched.sort((a, b) => (Number(b.receivedQty) - Number(a.receivedQty)) || (Number(b.coveragePct) - Number(a.coveragePct)) || (Number(b.approvedNeed) - Number(a.approvedNeed)));
    }
    return matched;
  }

  function getClientCatalogSource() {
    if (state.catalog && state.catalog.length) return state.catalog;
    return (state.summary && Array.isArray(state.summary.activeMaterials)) ? state.summary.activeMaterials : [];
  }

  async function loadHomeCoverage(append, onlyListDom) {
    if (!state.summary) return;
    const limit = 30;
    const offset = append ? state.homeCovOffset : 0;
    if (state.source === 'server' && !state.offlineCache) {
      state.homeCovLoading = true;
      if (onlyListDom) renderHomeCoverageListOnly();
      try {
        const qs = new URLSearchParams();
        if (state.homeCovQuery.trim()) qs.set('q', state.homeCovQuery.trim());
        if (state.year) qs.set('year', state.year);
        if (state.category && state.category !== 'all') qs.set('category', state.category);
        qs.set('sort', state.homeCovSort || 'coverage_desc');
        qs.set('offset', String(offset));
        qs.set('limit', String(limit));
        const res = await fetch('/api/mobile/material?' + qs.toString(), { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        const items = Array.isArray(data.items) ? data.items : [];
        state.homeCovItems = append ? state.homeCovItems.concat(items) : items;
        state.homeCovTotal = Number(data.totalMatched) || 0;
        state.homeCovOffset = offset + items.length;
        state.homeCovHasMore = Boolean(data.hasMore);
      } catch (e) {
        const allM = filterAndSortCatalog(getClientCatalogSource(), { q: state.homeCovQuery, sort: state.homeCovSort });
        state.homeCovTotal = allM.length;
        state.homeCovItems = allM.slice(0, offset + limit);
        state.homeCovOffset = state.homeCovItems.length;
        state.homeCovHasMore = state.homeCovOffset < allM.length;
      } finally {
        state.homeCovLoading = false;
        renderHomeCoverageListOnly();
      }
      return;
    }

    const allM = filterAndSortCatalog(getClientCatalogSource(), { q: state.homeCovQuery, sort: state.homeCovSort });
    state.homeCovTotal = allM.length;
    state.homeCovItems = allM.slice(0, offset + limit);
    state.homeCovOffset = state.homeCovItems.length;
    state.homeCovHasMore = state.homeCovOffset < allM.length;
    state.homeCovLoading = false;
    renderHomeCoverageListOnly();
  }

  async function loadAlerts(append) {
    if (!state.summary) return;
    const limit = 30;
    const offset = append ? state.alertOffset : 0;
    const statusParam = state.alertFilter === 'all' ? 'all_alerts' : state.alertFilter;

    if (state.source === 'server' && !state.offlineCache) {
      state.alertLoading = true;
      renderAlertsListOnly();
      try {
        const qs = new URLSearchParams();
        if (state.year) qs.set('year', state.year);
        if (state.category && state.category !== 'all') qs.set('category', state.category);
        qs.set('status', statusParam);
        qs.set('sort', 'coverage_asc');
        qs.set('offset', String(offset));
        qs.set('limit', String(limit));
        const res = await fetch('/api/mobile/material?' + qs.toString(), { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        const items = Array.isArray(data.items) ? data.items : [];
        state.alertItems = append ? state.alertItems.concat(items) : items;
        state.alertTotal = Number(data.totalMatched) || 0;
        state.alertOffset = offset + items.length;
        state.alertHasMore = Boolean(data.hasMore);
      } catch (e) {
        const allM = filterAndSortCatalog(getClientCatalogSource(), { status: statusParam, sort: 'coverage_asc' });
        state.alertTotal = allM.length;
        state.alertItems = allM.slice(0, offset + limit);
        state.alertOffset = state.alertItems.length;
        state.alertHasMore = state.alertOffset < allM.length;
      } finally {
        state.alertLoading = false;
        renderAlertsListOnly();
      }
      return;
    }

    const allM = filterAndSortCatalog(getClientCatalogSource(), { status: statusParam, sort: 'coverage_asc' });
    state.alertTotal = allM.length;
    state.alertItems = allM.slice(0, offset + limit);
    state.alertOffset = state.alertItems.length;
    state.alertHasMore = state.alertOffset < allM.length;
    state.alertLoading = false;
    renderAlertsListOnly();
  }

  function deriveInstitutionsClient(filterQ) {
    const src = getClientCatalogSource();
    const map = new Map();
    const ensure = (name) => {
      const k = String(name || '').trim();
      if (!k) return null;
      if (!map.has(k)) {
        map.set(k, { name: k, institution: k, totalNeed: 0, allocated: 0, delivered: 0, pending: 0, needItemsCount: 0, allocatedItemsCount: 0, coveragePct: 0 });
      }
      return map.get(k);
    };
    let sawNeeds = false;
    for (const m of src) {
      if (state.year && String(m.year) !== state.year) continue;
      if (state.category !== 'all' && String(m.category) !== state.category) continue;
      const needs = m.instNeeds && typeof m.instNeeds === 'object' ? m.instNeeds : {};
      for (const nKey of Object.keys(needs)) {
        const v = Number(needs[nKey]) || 0;
        if (v > 0) {
          sawNeeds = true;
          const r = ensure(nKey);
          if (r) { r.totalNeed += v; r.needItemsCount += 1; }
        }
      }
      for (const a of (Array.isArray(m.allocationsByInst) ? m.allocationsByInst : [])) {
        const r = ensure(a.inst);
        if (r) {
          r.allocated += Number(a.allocated) || 0;
          r.delivered += Number(a.delivered) || 0;
          r.pending += Number(a.pending) || 0;
          r.allocatedItemsCount += 1;
        }
      }
    }
    if (!sawNeeds && state.summary && Array.isArray(state.summary.institutionsSummary)) {
      for (const s of state.summary.institutionsSummary) {
        const nm = String(s.name || s.institution || '').trim();
        if (!nm) continue;
        const r = ensure(nm);
        if (r) {
          r.totalNeed = Math.max(r.totalNeed, Number(s.totalNeedUnits || s.totalNeed) || 0);
          r.allocated = Math.max(r.allocated, Number(s.totalAllocatedUnits || s.allocated) || 0);
          r.delivered = Math.max(r.delivered, Number(s.deliveredUnits || s.delivered) || 0);
          r.pending = Math.max(r.pending, Number(s.pendingUnits || s.pending) || 0);
          r.needItemsCount = Math.max(r.needItemsCount, Number(s.needItemsCount) || 0);
          r.allocatedItemsCount = Math.max(r.allocatedItemsCount, Number(s.allocatedItemsCount) || 0);
        }
      }
    }
    const tokens = normalizeText(filterQ).split(' ').filter(Boolean);
    return Array.from(map.values()).map((r) => {
      r.coveragePct = r.totalNeed > 0 ? Math.round((r.allocated / r.totalNeed) * 1000) / 10 : (r.allocated > 0 ? 100 : 0);
      return r;
    }).filter((r) => {
      if (!tokens.length) return true;
      const hay = normalizeText(r.name);
      return tokens.every((t) => hay.includes(t));
    }).sort((a, b) => (b.allocated - a.allocated) || (b.totalNeed - a.totalNeed) || String(a.name).localeCompare(String(b.name)));
  }

  async function loadInstitutionsList() {
    if (!state.summary) return;
    if (state.source === 'server' && !state.offlineCache) {
      state.instListLoading = true;
      renderInstListOnly();
      try {
        const qs = new URLSearchParams();
        if (state.year) qs.set('year', state.year);
        if (state.category && state.category !== 'all') qs.set('category', state.category);
        if (state.instSearchQuery.trim()) qs.set('q', state.instSearchQuery.trim());
        const res = await fetch('/api/mobile/institution?' + qs.toString(), { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        state.instList = Array.isArray(data.institutions) ? data.institutions : [];
      } catch (e) {
        state.instList = deriveInstitutionsClient(state.instSearchQuery);
      } finally {
        state.instListLoading = false;
        renderInstListOnly();
      }
      return;
    }
    state.instList = deriveInstitutionsClient(state.instSearchQuery);
    state.instListLoading = false;
    renderInstListOnly();
  }

  function deriveInstitutionDetailClient(instName, q) {
    const src = getClientCatalogSource();
    const totals = {
      name: instName, institution: instName,
      totalNeed: 0, allocated: 0, delivered: 0, pending: 0,
      coveragePct: 0, needItemsCount: 0, allocatedItemsCount: 0
    };
    const tokens = normalizeText(q).split(' ').filter(Boolean);
    const qCode = normalizeCode(q);
    const items = [];
    for (const m of src) {
      if (state.year && String(m.year) !== state.year) continue;
      if (state.category !== 'all' && String(m.category) !== state.category) continue;
      const iNeed = (m.instNeeds && typeof m.instNeeds === 'object') ? (Number(m.instNeeds[instName]) || 0) : 0;
      const alloc = (Array.isArray(m.allocationsByInst) ? m.allocationsByInst : []).find((a) => a.inst === instName) || null;
      if (iNeed <= 0 && !alloc) continue;
      const iAlloc = alloc ? (Number(alloc.allocated) || 0) : 0;
      const iDeliv = alloc ? (Number(alloc.delivered) || 0) : 0;
      const iPend = alloc ? (Number(alloc.pending) || 0) : 0;
      if (iNeed > 0) { totals.totalNeed += iNeed; totals.needItemsCount += 1; }
      if (iAlloc > 0) { totals.allocated += iAlloc; totals.delivered += iDeliv; totals.pending += iPend; totals.allocatedItemsCount += 1; }
      if (tokens.length > 0) {
        const codeHit = Boolean(qCode && (normalizeCode(m.code).includes(qCode) || normalizeCode(m.kimadiaCode).includes(qCode)));
        if (!codeHit) {
          const hay = normalizeText(`${m.code} ${m.kimadiaCode} ${m.name} ${m.unit}`);
          if (!tokens.every((t) => hay.includes(t))) continue;
        }
      }
      items.push(Object.assign({}, m, {
        instNeed: iNeed,
        instAllocated: iAlloc,
        instDelivered: iDeliv,
        instPending: iPend,
        instCoveragePct: iNeed > 0 ? Math.round((iAlloc / iNeed) * 1000) / 10 : (iAlloc > 0 ? 100 : 0)
      }));
    }
    totals.coveragePct = totals.totalNeed > 0 ? Math.round((totals.allocated / totals.totalNeed) * 1000) / 10 : (totals.allocated > 0 ? 100 : 0);
    items.sort((a, b) => (b.instAllocated - a.instAllocated) || (b.instCoveragePct - a.instCoveragePct) || (b.instNeed - a.instNeed));
    return { totals, items };
  }

  async function loadInstitutionDetail(instName, append) {
    if (!instName) return;
    const limit = 30;
    const offset = append ? state.instMatOffset : 0;
    if (state.source === 'server' && !state.offlineCache) {
      state.instMatLoading = true;
      renderInstDetailMaterialsOnly();
      try {
        const qs = new URLSearchParams();
        qs.set('name', instName);
        if (state.year) qs.set('year', state.year);
        if (state.category && state.category !== 'all') qs.set('category', state.category);
        if (state.instMatQuery.trim()) qs.set('q', state.instMatQuery.trim());
        qs.set('offset', String(offset));
        qs.set('limit', String(limit));
        const res = await fetch('/api/mobile/institution?' + qs.toString(), { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        state.instSummary = data.institution || null;
        const items = Array.isArray(data.items) ? data.items : [];
        state.instMatItems = append ? state.instMatItems.concat(items) : items;
        state.instMatTotal = Number(data.totalMatched) || 0;
        state.instMatOffset = offset + items.length;
        state.instMatHasMore = Boolean(data.hasMore);
      } catch (e) {
        const d = deriveInstitutionDetailClient(instName, state.instMatQuery);
        state.instSummary = d.totals;
        state.instMatTotal = d.items.length;
        state.instMatItems = d.items.slice(0, offset + limit);
        state.instMatOffset = state.instMatItems.length;
        state.instMatHasMore = state.instMatOffset < d.items.length;
      } finally {
        state.instMatLoading = false;
        renderInstDetailMaterialsOnly();
        updateInstHeaderKpi();
      }
      return;
    }

    const d = deriveInstitutionDetailClient(instName, state.instMatQuery);
    state.instSummary = d.totals;
    state.instMatTotal = d.items.length;
    state.instMatItems = d.items.slice(0, offset + limit);
    state.instMatOffset = state.instMatItems.length;
    state.instMatHasMore = state.instMatOffset < d.items.length;
    state.instMatLoading = false;
    renderInstDetailMaterialsOnly();
    updateInstHeaderKpi();
  }

  // Derive last 30 days received materials (prefers backend flat list, falls back to recentEntries)
  function getRecent30Materials() {
    const sum = state.summary || {};
    const todayYmd = getTodayBaghdadYmd();
    const cutoffYmd = (sum.meta && sum.meta.thirtyDaysAgoYmd) ? String(sum.meta.thirtyDaysAgoYmd) : subtractDaysYmd(todayYmd, 30);

    const extractFromEntries = (ignoreCutoff) => {
      const out = [];
      for (const e of (Array.isArray(sum.recentEntries) ? sum.recentEntries : [])) {
        const d = parseYmd(e && e.voucherDate);
        if (!ignoreCutoff && (!d || (cutoffYmd && d < cutoffYmd))) continue;
        for (const ln of (Array.isArray(e.items) ? e.items : [])) {
          if (!ln || (Number(ln.receivedQty) || 0) <= 0) continue;
          if (state.year && String(ln.year || '') !== state.year) continue;
          if (state.category !== 'all' && String(ln.category || '') !== state.category) continue;
          out.push(Object.assign({}, ln, {
            voucherNo: e.voucherNo || '',
            bookNo: e.bookNo || '',
            purchaseType: e.purchaseType || 'kimadia',
            voucherDate: d || String(e.voucherDate || ''),
            supplier: e.supplier || '',
            targetInstitution: e.targetInstitution || ''
          }));
        }
      }
      return out;
    };

    let list = [];
    let isFallbackRecent = false;
    if (Array.isArray(sum.recentReceivedMaterials30d)) {
      list = sum.recentReceivedMaterials30d.filter((m) => {
        if (!m) return false;
        if (state.year && String(m.year || '') !== state.year) return false;
        if (state.category !== 'all' && String(m.category || '') !== state.category) return false;
        const d = parseYmd(m.voucherDate);
        return Boolean(d && (!cutoffYmd || d >= cutoffYmd));
      });
    } else if (Array.isArray(sum.recentEntries)) {
      list = extractFromEntries(false);
    }
    if (!list.length && Array.isArray(sum.recentEntries) && sum.recentEntries.length > 0) {
      list = extractFromEntries(true);
      if (list.length) isFallbackRecent = true;
    }
    list.sort((a, b) => {
      const da = parseYmd(a.voucherDate);
      const db = parseYmd(b.voucherDate);
      if (db !== da) return db.localeCompare(da);
      return String(b.voucherNo || b.bookNo || '').localeCompare(String(a.voucherNo || a.bookNo || ''));
    });
    if (isFallbackRecent) list._isFallbackRecent = true;
    return list;
  }

  function updateHeader() {
    const dirEl = document.getElementById('mob-dir-name');
    const srcEl = document.getElementById('mob-source-badge');
    const stEl = document.getElementById('mob-sync-status');
    const lastEl = document.getElementById('mob-last-sync');

    if (dirEl && state.summary && state.summary.meta && state.summary.meta.directorateName) {
      dirEl.textContent = state.summary.meta.directorateName + ' / قسم الصيدلة';
    }
    if (srcEl) {
      if (requiresObserverAuth() && !isObserverApproved()) srcEl.textContent = 'بوابة محمية';
      else if (state.offlineCache) srcEl.textContent = 'نسخة محفوظة بدون اتصال';
      else if (state.source === 'supabase') srcEl.textContent = 'اتصال مباشر';
      else if (state.source === 'server') srcEl.textContent = 'خادم محلي';
      else srcEl.textContent = 'غير متصل';
    }
    if (stEl) {
      if (requiresObserverAuth() && !isObserverApproved()) {
        if (!observerSession) stEl.innerHTML = '<span class="dot warn"></span>يرجى تسجيل الدخول للمشاهدة';
        else if (observerProfile && observerProfile.status === 'pending') stEl.innerHTML = '<span class="dot warn"></span>جاري تفعيل الحساب من إدارة النظام';
        else stEl.innerHTML = '<span class="dot err"></span>الحساب غير مفعّل حالياً';
      } else if (state.loading) stEl.innerHTML = '<span class="dot warn"></span>جاري تحديث البيانات...';
      else if (state.offlineCache) stEl.innerHTML = '<span class="dot warn"></span>وضع بدون اتصال — آخر نسخة محفوظة';
      else if (state.error) stEl.innerHTML = '<span class="dot err"></span>تعذر الاتصال';
      else stEl.innerHTML = '<span class="dot"></span>متزامن — جاهز للمتابعة';
    }
    if (lastEl && state.summary && state.summary.meta) {
      const ts = Number(state.summary.meta.lastSyncedAt) || 0;
      const bStr = ts ? fmtBaghdadTime(ts) : (state.summary.meta.baghdadTime || '');
      const isStale = !state.offlineCache && !state.error && ts > 0 && (Date.now() - ts) > 24 * 3600 * 1000;
      lastEl.textContent = bStr
        ? (`آخر مزامنة: ${bStr}${isStale ? ' (متأخر عن 24 ساعة)' : ''}`)
        : '';
      lastEl.style.color = isStale ? '#fde68a' : '';
    }
  }

  function isStandaloneDisplay() {
    try {
      return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
        || window.navigator.standalone === true;
    } catch (e) {
      return false;
    }
  }

  function isIosBrowser() {
    const ua = String((navigator && navigator.userAgent) || '');
    return /iphone|ipad|ipod/i.test(ua);
  }

  function renderInstallBanner() {
    if (isStandaloneDisplay()) return '';
    if (safeGetLS(INSTALL_DISMISS_KEY) === '1') return '';
    if (deferredInstallPrompt) {
      return `
        <div class="offline-banner" id="mob-install-banner" style="background:var(--info-soft);color:var(--info);border-color:rgba(37,99,235,0.3);">
          <span>📲 ثبّت تطبيق المتابعة على الشاشة الرئيسية لفتح أسرع بدون متصفح.</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="detail-btn" id="mob-install-btn">تثبيت الآن</button>
            <button type="button" class="share-btn" id="mob-install-dismiss" aria-label="إخفاء">لاحقاً</button>
          </div>
        </div>
      `;
    }
    if (isIosBrowser()) {
      return `
        <div class="offline-banner" id="mob-install-banner" style="background:var(--info-soft);color:var(--info);border-color:rgba(37,99,235,0.3);">
          <span>📲 على iPhone/iPad: اضغط زر <b>مشاركة</b> ثم <b>إضافة إلى الشاشة الرئيسية</b> لتثبيته كتطبيق.</span>
          <button type="button" class="share-btn" id="mob-install-dismiss" aria-label="إخفاء">إغلاق</button>
        </div>
      `;
    }
    return '';
  }

  function renderFilterControls() {
    const years = getAvailableYears();
    const yrOpts = `<option value=""${!state.year ? ' selected' : ''}>كل السنوات</option>` +
      years.map((y) => `<option value="${escapeHtml(y)}"${y === state.year ? ' selected' : ''}>سنة ${escapeHtml(y)}</option>`).join('');
    const catChips = Object.keys(CAT_LABELS).map((c) => (
      `<button type="button" class="chip${state.category === c ? ' active' : ''}" data-cat="${c}">${CAT_LABELS[c]}</button>`
    )).join('');
    return `
      <div class="filters-bar">
        ${(years.length && state.tab !== 'home') ? `<select class="select-sm" id="mob-year-select" aria-label="اختر السنة">${yrOpts}</select>` : ''}
        <div class="chips" style="flex:1">${catChips}</div>
      </div>
    `;
  }

  function renderOfflineBanner() {
    if (!state.offlineCache) return '';
    const when = state.cachedAt ? fmtBaghdadTime(state.cachedAt) : '';
    return `
      <div class="offline-banner">
        <span>⚠ تعذر الاتصال بالخادم — يتم عرض آخر نسخة محفوظة محلياً${when ? ' (' + escapeHtml(when) + ')' : ''}.</span>
        <button type="button" class="detail-btn" id="mob-offline-retry">إعادة المحاولة</button>
      </div>
    `;
  }

  // User-specified Home screen: STRICTLY TWO PANELS ONLY
  function renderHome() {
    const recentAll = getRecent30Materials();
    const isFallbackRecent = Boolean(recentAll && recentAll._isFallbackRecent);
    const recentShown = recentAll.slice(0, state.recent30Limit);
    const recentHtml = recentShown.length ? recentShown.map((it) => {
      const st = statusMeta(it.status);
      const docLabel = it.bookNo ? ('كتاب ' + it.bookNo) : (it.voucherNo ? ('مستند ' + it.voucherNo) : '');
      const refObj = {
        year: it.year,
        category: it.category,
        code: it.code,
        kimadiaCode: it.kimadiaCode,
        name: it.name,
        unit: it.unit,
        approvedNeed: it.approvedNeed,
        receivedQty: it.cumulativeReceived !== undefined ? it.cumulativeReceived : it.receivedQty,
        remainingQty: it.remainingNeed !== undefined ? it.remainingNeed : 0,
        reserveQty: it.reserveQty || 0,
        coveragePct: it.coveragePct || 0,
        status: it.status || 'ok',
        batches: []
      };
      if (it.batchNo || it.voucherNo || it.receivedQty) {
        refObj.batches = [{
          voucherNo: it.bookNo || it.voucherNo || '',
          purchaseType: it.purchaseType || 'kimadia',
          date: it.voucherDate || '',
          supplier: it.supplier || '',
          batchNo: it.batchNo || '',
          expiryDate: it.expiryDate || '',
          qty: Number(it.receivedQty) || 0,
          reserveQty: Number(it.reserveQty) || 0
        }];
      }
      const dKey = registerDetail(refObj);
      const cumRec = Number(it.cumulativeReceived !== undefined ? it.cumulativeReceived : it.receivedQty) || 0;
      const appNeed = Number(it.approvedNeed) || 0;
      const rem100 = Math.max(0, appNeed - cumRec);
      return `
        <div class="recent-row">
          <div style="min-width:0;flex:1;">
            <div class="entry-title">${escapeHtml(it.name || it.code || 'مادة')}</div>
            <div class="entry-meta">
              ${it.code ? `<span class="mono">${escapeHtml(it.code)}</span>` : ''}
              ${it.year ? `<span class="badge b-muted">سنة ${escapeHtml(it.year)}</span>` : ''}
              <span><b>${fmtDateAr(it.voucherDate)}</b></span>
              <span>الوجبة: <b class="c-ok">${fmtNum(it.receivedQty)}</b> ${escapeHtml(it.unit || '')}</span>
              ${appNeed > 0 ? `<span>المتراكم: <b class="c-teal">${fmtNum(cumRec)}</b> / ${fmtNum(appNeed)}</span>` : ''}
              ${appNeed > 0 ? (rem100 > 0 ? `<span>المتبقي لـ 100%: <b class="c-err">${fmtNum(rem100)}</b></span>` : `<span class="badge b-ok">✓ مكتمل 100%</span>`) : ''}
              ${docLabel ? `<span>${escapeHtml(docLabel)}</span>` : ''}
              ${it.batchNo ? `<span>وجبة: ${escapeHtml(it.batchNo)}</span>` : ''}
              ${it.expiryDate ? `<span>نفاذ: ${fmtDateAr(it.expiryDate)}</span>` : ''}
              ${it.allocatedTotal !== undefined && Number(it.allocatedTotal) === 0 && Number(it.receivedQty) > 0 ? '<span class="badge b-warn">📦 بالمخزن — بانتظار التحصيص</span>' : ''}
              <span class="badge ${st.cls}">${fmtPct(it.coveragePct)}</span>
            </div>
          </div>
          <button type="button" class="detail-btn" data-open-detail="${escapeHtml(dKey)}">التفاصيل</button>
        </div>
      `;
    }).join('') : '<div class="empty-state">لا توجد مواد مستلمة خلال آخر 30 يوماً ضمن التصفية الحالية.</div>';

    const moreRecentBtn = recentAll.length > state.recent30Limit
      ? `<button type="button" class="btn btn-secondary btn-block" id="mob-recent30-more">عرض المزيد (${recentAll.length - state.recent30Limit} مادة إضافية)</button>`
      : '';

    const expAlerts = (state.summary && state.summary.expiryAlerts) || null;
    const fefoStripHtml = (expAlerts && Number(expAlerts.totalRisk) > 0)
      ? `<button type="button" id="mob-fefo-alert-strip" data-open-fefo="1" style="width:100%;margin-bottom:10px;padding:10px 12px;border-radius:14px;border:1.5px solid ${(expAlerts.expired > 0 || expAlerts.d30 > 0) ? '#f43f5e' : '#f59e0b'};background:${(expAlerts.expired > 0 || expAlerts.d30 > 0) ? '#fff1f2' : '#fffbeb'};color:${(expAlerts.expired > 0 || expAlerts.d30 > 0) ? '#9f1239' : '#92400e'};font-weight:800;font-size:12px;text-align:right;display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;">
          <span>⚠️ تنبيه FEFO: ${expAlerts.expired > 0 ? `منتهي (${fmtNum(expAlerts.expired)}) • ` : ''}${expAlerts.d30 > 0 ? `≤30 يوم (${fmtNum(expAlerts.d30)}) • ` : ''}${expAlerts.d60 > 0 ? `≤60 يوم (${fmtNum(expAlerts.d60)}) • ` : ''}${expAlerts.d90 > 0 ? `≤90 يوم (${fmtNum(expAlerts.d90)})` : ''}</span>
          <span style="font-size:11px;text-decoration:underline;white-space:nowrap;">عرض</span>
        </button>`
      : '';

    const qYears = getAvailableYears();
    const qYearOpts = `<option value=""${!state.year ? ' selected' : ''}>كل السنوات</option>` +
      qYears.map((y) => `<option value="${escapeHtml(y)}"${y === state.year ? ' selected' : ''}>احتياج سنة ${escapeHtml(y)}</option>`).join('');

    const watchItems = getWatchlistMatchedItems();
    const watchHtml = watchItems.length ? `
      <section class="card" style="padding:10px 12px;margin-bottom:10px;border:1.5px solid rgba(245,158,11,0.45);">
        <div style="font-size:12.5px;font-weight:900;color:#b45309;margin-bottom:6px;">⭐ المواد المراقَبة (${watchItems.length})</div>
        ${watchItems.map((it) => {
          const dk = registerDetail(it);
          const stw = statusMeta(it.status);
          return `<div class="recent-row" style="margin-bottom:6px;">
            <div style="min-width:0;flex:1;">
              <div class="entry-title" style="font-size:12.5px;">${escapeHtml(it.name || it.code)}</div>
              <div class="entry-meta"><span class="badge ${stw.cls}">${fmtPct(it.coveragePct)}</span><span>متراكم: <b>${fmtNum(it.receivedQty)}</b> / ${fmtNum(it.approvedNeed)}</span></div>
            </div>
            <button type="button" class="detail-btn" data-open-detail="${escapeHtml(dk)}">التفاصيل</button>
          </div>`;
        }).join('')}
      </section>
    ` : '';

    return `
      ${renderOfflineBanner()}
      ${renderInstallBanner()}
      ${renderFilterControls()}
      ${fefoStripHtml}
      ${watchHtml}

      <section class="card" id="mob-quick-search-card" style="padding:12px;margin-bottom:12px;border:1.5px solid rgba(13,148,136,0.35);">
        <div style="font-size:12.5px;font-weight:900;color:var(--teal-text);margin-bottom:8px;">🔎 البحث السريع في المواد — الاستلام المتراكم والمتبقي لإكمال 100%</div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <select class="select-sm" id="mob-quick-year-select" aria-label="اختر سنة الاحتياج" style="min-width:132px;">${qYearOpts}</select>
          <div class="search-wrap" style="flex:1;min-width:190px;margin:0;">
            <input type="search" id="mob-quick-search-input" class="search-input" style="margin:0;" placeholder="ابحث باسم المادة أو الرمز الوطني أو كيماديا..." value="${escapeHtml(state.homeCovQuery)}" autocomplete="off">
            <button type="button" class="search-clear-btn${state.homeCovQuery ? '' : ' hidden'}" id="mob-quick-search-clear" aria-label="مسح البحث">×</button>
          </div>
        </div>
        <div id="mob-quick-search-results" style="margin-top:8px;"></div>
      </section>

      <section class="home-panel" id="mob-panel-recent30" aria-label="آخر المواد المستلمة">
        <div class="home-panel-head">
          <div class="home-panel-title">
            <span>📦</span>
            <span>${isFallbackRecent ? 'أحدث المواد المُدخلة بالمخزن' : 'آخر المواد المستلمة (آخر 30 يوماً)'}</span>
          </div>
          <span class="badge b-teal">${fmtNum(recentAll.length)} مادة • الأحدث أولاً</span>
        </div>
        <div class="home-panel-body">
          ${isFallbackRecent ? '<div style="font-size:11.5px;color:var(--muted);margin-bottom:8px;padding:6px 9px;background:var(--surface-2);border-radius:10px;">لم ترد مستندات بتاريخ آخر 30 يوماً — يتم عرض أحدث المستندات المُدخلة.</div>' : ''}
          ${recentHtml}
          ${moreRecentBtn}
        </div>
      </section>

      <section class="home-panel" id="mob-panel-coverage" aria-label="نسب التغطية والكمية المستلمة والمتبقية">
        <div class="home-panel-head cov-head">
          <div class="home-panel-title">
            <span>📊</span>
            <span>نسب التغطية والكمية المستلمة والمتبقية</span>
          </div>
          <span class="badge b-info" id="mob-home-cov-count">${fmtNum(state.homeCovTotal)} مادة</span>
        </div>
        <div class="home-panel-body">
          <div class="panel-tools">
            <div class="search-wrap">
              <input type="search" id="mob-home-search-input" class="search-input" placeholder="ابحث باسم المادة أو الرمز الوطني أو كيماديا..." value="${escapeHtml(state.homeCovQuery)}" autocomplete="off">
              <button type="button" class="search-clear-btn${state.homeCovQuery ? '' : ' hidden'}" id="mob-home-search-clear" aria-label="مسح البحث">×</button>
            </div>
            <select class="select-sm" id="mob-home-sort-select" aria-label="ترتيب المواد">
              <option value="coverage_desc"${state.homeCovSort === 'coverage_desc' ? ' selected' : ''}>التغطية: الأعلى ← الأقل</option>
              <option value="received_desc"${state.homeCovSort === 'received_desc' ? ' selected' : ''}>المستلم: الأعلى ← الأقل</option>
              <option value="remaining_desc"${state.homeCovSort === 'remaining_desc' ? ' selected' : ''}>المتبقي: الأعلى ← الأقل</option>
              <option value="coverage_asc"${state.homeCovSort === 'coverage_asc' ? ' selected' : ''}>التغطية: الأقل ← الأعلى</option>
            </select>
          </div>
          <div id="mob-home-coverage-list"></div>
        </div>
      </section>
    `;
  }

  function renderCoverageRowHtml(m) {
    const st = statusMeta(m.status);
    const approved = Math.max(0, Number(m.approvedNeed) || 0);
    const received = Math.max(0, Number(m.receivedQty) || 0);
    const remTo100 = Math.max(0, approved - received);
    const surplusQty = (approved > 0 && received > approved) ? (received - approved) : 0;
    const rawPct = approved > 0 ? (received / approved) * 100 : (Number(m.coveragePct) || 0);
    const remPctTo100 = approved > 0 ? Math.max(0, 100 - rawPct) : 0;
    const pct = Math.max(0, Math.min(100, rawPct));
    const unitTxt = m.unit ? (' ' + escapeHtml(m.unit)) : '';
    const dKey = registerDetail(m);
    const completionLine = approved > 0
      ? (remTo100 > 0
          ? `<span class="c-err">متبقي لإكمال 100%: <b>${fmtNum(remTo100)}</b>${unitTxt} (${fmtPct(remPctTo100)})</span>`
          : (surplusQty > 0
              ? `<span class="c-info">✓ اكتملت الحصة 100% (فائض +${fmtNum(surplusQty)}${unitTxt})</span>`
              : `<span class="c-ok">✓ اكتملت الحصة 100% بالكامل</span>`))
      : `<span style="color:var(--muted);">بدون احتياج معتمد مسجل</span>`;
    return `
      <div class="cov-row">
        <div class="entry-head">
          <div style="min-width:0;flex:1;">
            <div class="entry-title">${escapeHtml(m.name || m.code || 'مادة')}</div>
            <div class="entry-meta">
              ${m.code ? `<span class="mono">${escapeHtml(m.code)}</span>` : ''}
              ${m.kimadiaCode ? `<span class="badge b-muted mono">K: ${escapeHtml(m.kimadiaCode)}</span>` : ''}
              ${m.year ? `<span class="badge b-muted">سنة ${escapeHtml(m.year)}</span>` : ''}
              <span>${escapeHtml(CAT_LABELS[m.category] || m.category || '')}</span>
              ${m.unit ? `<span>${escapeHtml(m.unit)}</span>` : ''}
              <span class="badge ${st.cls}">${st.label}</span>
            </div>
          </div>
          <button type="button" class="detail-btn" data-open-detail="${escapeHtml(dKey)}">التفاصيل</button>
        </div>
        <div class="stat-grid">
          <div class="stat-box"><div class="k">الاحتياج المعتمد</div><div class="v">${fmtNum(approved)}</div></div>
          <div class="stat-box"><div class="k">الاستلام المتراكم</div><div class="v c-ok">${fmtNum(received)}</div></div>
          <div class="stat-box"><div class="k">المتبقي لـ 100%</div><div class="v ${remTo100 > 0 ? 'c-err' : 'c-ok'}">${fmtNum(remTo100)}</div></div>
          <div class="stat-box"><div class="k">نسبة التغطية</div><div class="v c-teal">${fmtPct(rawPct)}</div></div>
        </div>
        <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${st.color};"></div></div>
        <div class="entry-meta" style="margin-top:5px;justify-content:space-between;">
          ${completionLine}
          ${Number(m.reserveQty) > 0 ? `<span class="c-teal">احتياطي: ${fmtNum(m.reserveQty)}</span>` : ''}
        </div>
      </div>
    `;
  }

  function renderQuickSearchResultsOnly() {
    const host = document.getElementById('mob-quick-search-results');
    if (!host) return;
    const q = String(state.homeCovQuery || '').trim();
    if (!q) {
      host.innerHTML = '';
      return;
    }
    if (state.catalogLoading && !state.catalogLoaded) {
      host.innerHTML = '<div class="sub-item" style="text-align:center;color:var(--muted);">جاري تحميل الفهرس الكامل...</div>';
      return;
    }
    const items = Array.isArray(state.homeCovItems) ? state.homeCovItems : [];
    const total = Number(state.homeCovTotal) || items.length;
    if (!items.length) {
      host.innerHTML = `<div class="sub-item" style="text-align:center;color:var(--muted);">لا توجد مواد مطابقة لـ «${escapeHtml(q)}» ضمن ${state.year ? 'احتياج سنة ' + escapeHtml(state.year) : 'كل السنوات'}.</div>`;
      return;
    }
    const shown = items.slice(0, 20);
    host.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;font-size:11.5px;font-weight:800;color:var(--muted);">
        <span>نتائج البحث (${fmtNum(total)} مادة • ${state.year ? 'احتياج سنة ' + escapeHtml(state.year) : 'كل السنوات'})</span>
      </div>
      ${shown.map(renderCoverageRowHtml).join('')}
      ${total > shown.length ? `<div style="text-align:center;font-size:11px;color:var(--muted);margin-top:4px;">تظهر أول ${shown.length} نتيجة — راجع القائمة الكاملة بالأسفل أو خصّص البحث أكثر.</div>` : ''}
    `;
    bindDetailButtons(host);
  }

  function renderHomeCoverageListOnly() {
    const listEl = document.getElementById('mob-home-coverage-list');
    const countEl = document.getElementById('mob-home-cov-count');
    if (countEl) countEl.textContent = state.catalogLoading ? `جاري تحميل الفهرس...` : `${fmtNum(state.homeCovTotal)} مادة`;
    renderQuickSearchResultsOnly();
    if (!listEl) return;

    const hintBanner = state.catalogLoading
      ? '<div class="sub-item" style="text-align:center;color:var(--muted);margin-bottom:8px;">جاري تحميل الفهرس الكامل...</div>'
      : (catalogNotice ? `<div class="sub-item" style="color:var(--warn);margin-bottom:8px;">⚠ ${escapeHtml(catalogNotice)}</div>` : '');

    if (state.homeCovLoading && !state.homeCovItems.length) {
      listEl.innerHTML = hintBanner + '<div class="empty-state">جاري تحميل نسب التغطية...</div>';
      return;
    }
    if (!state.homeCovItems.length) {
      listEl.innerHTML = hintBanner + '<div class="empty-state">لا توجد مواد مطابقة للبحث أو التصفية.</div>';
      return;
    }
    listEl.innerHTML = hintBanner + state.homeCovItems.map(renderCoverageRowHtml).join('') + (
      state.homeCovHasMore
        ? `<button type="button" class="btn btn-secondary btn-block" id="mob-home-load-more">${state.homeCovLoading ? 'جاري التحميل...' : `عرض المزيد (${fmtNum(state.homeCovTotal - state.homeCovItems.length)} متبقية)`}</button>`
        : ''
    );
    bindDetailButtons(listEl);
    const moreBtn = document.getElementById('mob-home-load-more');
    if (moreBtn) moreBtn.onclick = () => loadHomeCoverage(true, true);
  }

  // Institutions tab
  function renderInstitutions() {
    if (state.selectedInst) {
      const s = state.instSummary || { name: state.selectedInst, totalNeed: 0, allocated: 0, delivered: 0, pending: 0, coveragePct: 0 };
      const pct = Math.max(0, Math.min(100, Number(s.coveragePct) || 0));
      const fillColor = pct >= 80 ? '#16a34a' : (pct >= 50 ? '#d97706' : '#dc2626');
      return `
        ${renderOfflineBanner()}
        ${renderFilterControls()}
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary" id="mob-inst-back-btn">→ كل المؤسسات</button>
          <button type="button" class="share-btn" id="mob-inst-share-btn">مشاركة ملخص المؤسسة</button>
        </div>
        <div class="card" id="mob-inst-kpi-card">
          <div class="entry-title" style="font-size:15px;">🏥 ${escapeHtml(s.name || state.selectedInst)}</div>
          <div class="stat-grid" style="margin-top:10px;">
            <div class="stat-box"><div class="k">الاحتياج</div><div class="v">${fmtNum(s.totalNeed)}</div></div>
            <div class="stat-box"><div class="k">المحصص</div><div class="v c-teal">${fmtNum(s.allocated)}</div></div>
            <div class="stat-box"><div class="k">المسلّم</div><div class="v c-ok">${fmtNum(s.delivered)}</div></div>
            <div class="stat-box"><div class="k">المعلق</div><div class="v c-warn">${fmtNum(s.pending)}</div></div>
          </div>
          <div class="entry-meta" style="margin-top:6px;justify-content:space-between;">
            <span>نسبة تغطية المؤسسة: <b class="c-teal">${fmtPct(s.coveragePct)}</b></span>
            <span>مواد محصص لها: ${fmtNum(s.allocatedItemsCount || 0)}</span>
          </div>
          <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${fillColor};"></div></div>
        </div>
        <input type="search" id="mob-inst-mat-search" class="search-input" placeholder="ابحث ضمن مواد هذه المؤسسة..." value="${escapeHtml(state.instMatQuery)}" autocomplete="off">
        <div id="mob-inst-mat-list"></div>
      `;
    }

    return `
      ${renderOfflineBanner()}
      ${renderInstallBanner()}
      ${renderFilterControls()}
      <input type="search" id="mob-inst-search" class="search-input" placeholder="ابحث باسم المؤسسة أو المستشفى..." value="${escapeHtml(state.instSearchQuery)}" autocomplete="off">
      <div id="mob-inst-list-wrap"></div>
    `;
  }

  function updateInstHeaderKpi() {
    const card = document.getElementById('mob-inst-kpi-card');
    if (!card || !state.instSummary) return;
    const s = state.instSummary;
    const pct = Math.max(0, Math.min(100, Number(s.coveragePct) || 0));
    const fillColor = pct >= 80 ? '#16a34a' : (pct >= 50 ? '#d97706' : '#dc2626');
    card.innerHTML = `
      <div class="entry-title" style="font-size:15px;">🏥 ${escapeHtml(s.name || state.selectedInst)}</div>
      <div class="stat-grid" style="margin-top:10px;">
        <div class="stat-box"><div class="k">الاحتياج</div><div class="v">${fmtNum(s.totalNeed)}</div></div>
        <div class="stat-box"><div class="k">المحصص</div><div class="v c-teal">${fmtNum(s.allocated)}</div></div>
        <div class="stat-box"><div class="k">المسلّم</div><div class="v c-ok">${fmtNum(s.delivered)}</div></div>
        <div class="stat-box"><div class="k">المعلق</div><div class="v c-warn">${fmtNum(s.pending)}</div></div>
      </div>
      <div class="entry-meta" style="margin-top:6px;justify-content:space-between;">
        <span>نسبة تغطية المؤسسة: <b class="c-teal">${fmtPct(s.coveragePct)}</b></span>
        <span>مواد محصص لها: ${fmtNum(s.allocatedItemsCount || 0)}</span>
      </div>
      <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${fillColor};"></div></div>
    `;
  }

  function renderInstListOnly() {
    const wrap = document.getElementById('mob-inst-list-wrap');
    if (!wrap) return;
    if (state.instListLoading && !state.instList.length) {
      wrap.innerHTML = '<div class="card empty-state">جاري تحميل المؤسسات...</div>';
      return;
    }
    if (!state.instList.length) {
      wrap.innerHTML = '<div class="card empty-state">لا توجد مؤسسات مطابقة حالياً.</div>';
      return;
    }
    wrap.innerHTML = `<div class="section-title"><span>المؤسسات الصحية (${fmtNum(state.instList.length)})</span></div>` +
      state.instList.map((inst) => {
        const nm = String(inst.name || inst.institution || '');
        const pct = Math.max(0, Math.min(100, Number(inst.coveragePct != null ? inst.coveragePct : inst.fulfillmentPct) || 0));
        const fillColor = pct >= 80 ? '#16a34a' : (pct >= 50 ? '#d97706' : '#dc2626');
        return `
          <div class="card inst-select-card" data-select-inst="${escapeHtml(nm)}">
            <div class="entry-head">
              <div class="entry-title">🏥 ${escapeHtml(nm)}</div>
              <span class="badge b-teal">${fmtPct(pct)}</span>
            </div>
            <div class="stat-grid">
              <div class="stat-box"><div class="k">الاحتياج</div><div class="v">${fmtNum(inst.totalNeed != null ? inst.totalNeed : inst.totalNeedUnits)}</div></div>
              <div class="stat-box"><div class="k">المحصص</div><div class="v c-teal">${fmtNum(inst.allocated != null ? inst.allocated : inst.totalAllocatedUnits)}</div></div>
              <div class="stat-box"><div class="k">المسلّم</div><div class="v c-ok">${fmtNum(inst.delivered != null ? inst.delivered : inst.deliveredUnits)}</div></div>
              <div class="stat-box"><div class="k">المعلق</div><div class="v c-warn">${fmtNum(inst.pending != null ? inst.pending : inst.pendingUnits)}</div></div>
            </div>
            <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${fillColor};"></div></div>
          </div>
        `;
      }).join('');
    wrap.querySelectorAll('[data-select-inst]').forEach((el) => {
      el.onclick = () => {
        state.selectedInst = el.dataset.selectInst;
        state.instMatQuery = '';
        state.instMatItems = [];
        state.instMatOffset = 0;
        try {
          if (window.history && window.history.pushState) {
            window.history.pushState({ mobInst: state.selectedInst }, '');
          }
        } catch (e) {}
        render();
        loadInstitutionDetail(state.selectedInst, false);
      };
    });
  }

  function renderInstDetailMaterialsOnly() {
    const wrap = document.getElementById('mob-inst-mat-list');
    if (!wrap) return;
    if (state.instMatLoading && !state.instMatItems.length) {
      wrap.innerHTML = '<div class="card empty-state">جاري تحميل مواد المؤسسة...</div>';
      return;
    }
    if (!state.instMatItems.length) {
      wrap.innerHTML = '<div class="card empty-state">لا توجد مواد مطابقة لهذه المؤسسة.</div>';
      return;
    }
    wrap.innerHTML = `<div class="section-title"><span>مواد المؤسسة (${fmtNum(state.instMatTotal)})</span></div>` +
      state.instMatItems.map((it) => {
        const dKey = registerDetail(it);
        const pct = Math.max(0, Math.min(100, Number(it.instCoveragePct) || 0));
        const bCls = pct >= 80 ? 'b-ok' : (pct >= 50 ? 'b-warn' : 'b-err');
        return `
          <div class="card">
            <div class="entry-head">
              <div style="min-width:0;flex:1;">
                <div class="entry-title">${escapeHtml(it.name || it.code || 'مادة')}</div>
                <div class="entry-meta">
                  ${it.code ? `<span class="mono">${escapeHtml(it.code)}</span>` : ''}
                  ${it.unit ? `<span>${escapeHtml(it.unit)}</span>` : ''}
                  <span class="badge ${bCls}">${fmtPct(it.instCoveragePct)}</span>
                </div>
              </div>
              <button type="button" class="detail-btn" data-open-detail="${escapeHtml(dKey)}">التفاصيل</button>
            </div>
            <div class="stat-grid">
              <div class="stat-box"><div class="k">الاحتياج</div><div class="v">${fmtNum(it.instNeed)}</div></div>
              <div class="stat-box"><div class="k">المحصص</div><div class="v c-teal">${fmtNum(it.instAllocated)}</div></div>
              <div class="stat-box"><div class="k">المسلّم</div><div class="v c-ok">${fmtNum(it.instDelivered)}</div></div>
              <div class="stat-box"><div class="k">المعلق</div><div class="v c-warn">${fmtNum(it.instPending)}</div></div>
            </div>
          </div>
        `;
      }).join('') + (
        state.instMatHasMore
          ? `<button type="button" class="btn btn-secondary btn-block" id="mob-inst-load-more">${state.instMatLoading ? 'جاري التحميل...' : `عرض المزيد (${fmtNum(state.instMatTotal - state.instMatItems.length)} متبقية)`}</button>`
          : ''
      );
    bindDetailButtons(wrap);
    const moreBtn = document.getElementById('mob-inst-load-more');
    if (moreBtn) moreBtn.onclick = () => loadInstitutionDetail(state.selectedInst, true);
  }

  // Alerts tab (with year KPIs moved here so Home stays strictly 2 panels)
  function renderAlerts() {
    const kpi = getActiveKpi();
    const pct = Math.max(0, Math.min(100, Number(kpi.overallCoveragePct) || 0));
    const fillColor = pct >= 80 ? '#16a34a' : (pct >= 50 ? '#d97706' : '#dc2626');
    const subChips = [
      { id: 'missing', label: `مفقودة (${fmtNum(kpi.missingItems)})` },
      { id: 'shortage', label: `شحيحة (${fmtNum(kpi.shortageItems)})` },
      { id: 'surplus', label: `فائض (${fmtNum(kpi.surplusItems)})` },
      { id: 'all', label: 'الكل' }
    ].map((x) => `<button type="button" class="chip${state.alertFilter === x.id ? ' active' : ''}" data-alert="${x.id}">${x.label}</button>`).join('');

    return `
      ${renderOfflineBanner()}
      ${renderInstallBanner()}
      ${renderFilterControls()}
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">إجمالي المواد</div><div class="kpi-val">${fmtNum(kpi.totalItems)}</div><div class="kpi-sub">المعتمد: ${fmtNum(kpi.totalApprovedNeed)}</div></div>
        <div class="kpi-card"><div class="kpi-label">المستلمة</div><div class="kpi-val c-ok">${fmtNum(kpi.receivedItems)}</div><div class="kpi-sub">كمية: ${fmtNum(kpi.totalReceived)}</div></div>
        <div class="kpi-card"><div class="kpi-label">التغطية الكلية</div><div class="kpi-val c-teal">${fmtPct(kpi.overallCoveragePct)}</div><div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${fillColor};"></div></div></div>
        <div class="kpi-card"><div class="kpi-label">مفقودة (0%)</div><div class="kpi-val c-err">${fmtNum(kpi.missingItems)}</div></div>
        <div class="kpi-card"><div class="kpi-label">شحيحة (&lt;50%)</div><div class="kpi-val c-warn">${fmtNum(kpi.shortageItems)}</div></div>
        <div class="kpi-card"><div class="kpi-label">فائض (&gt;100%)</div><div class="kpi-val c-info">${fmtNum(kpi.surplusItems)}</div></div>
      </div>
      <div class="chips" style="margin-bottom:10px;">${subChips}</div>
      ${state.catalogLoading ? '<div class="card empty-state">جاري تحميل الفهرس الكامل...</div>' : ''}
      <div id="mob-alerts-list-wrap"></div>
    `;
  }

  function renderAlertsListOnly() {
    const wrap = document.getElementById('mob-alerts-list-wrap');
    if (!wrap) return;
    if (state.alertLoading && !state.alertItems.length) {
      wrap.innerHTML = '<div class="card empty-state">جاري تحميل قائمة المؤشرات...</div>';
      return;
    }
    if (!state.alertItems.length) {
      wrap.innerHTML = '<div class="card empty-state">لا توجد مواد ضمن هذا المؤشر حالياً.</div>';
      return;
    }
    wrap.innerHTML = `<div class="section-title"><span>المواد المطابقة (${fmtNum(state.alertTotal)})</span></div>` +
      state.alertItems.map((m) => `<div class="card" style="padding:10px 12px;">${renderCoverageRowHtml(m).replace(/class="cov-row"/g, 'style="padding:0;background:transparent;border:none;margin:0;"')}</div>`).join('') + (
        state.alertHasMore
          ? `<button type="button" class="btn btn-secondary btn-block" id="mob-alerts-load-more">${state.alertLoading ? 'جاري التحميل...' : `عرض المزيد (${fmtNum(state.alertTotal - state.alertItems.length)} متبقية)`}</button>`
          : ''
      );
    bindDetailButtons(wrap);
    const moreBtn = document.getElementById('mob-alerts-load-more');
    if (moreBtn) moreBtn.onclick = () => loadAlerts(true);
  }

  // Bug 5 Fix: Recompute expirySummary KPIs dynamically from filtered lists & fix warning6m overlap (>90 && <=180)
  function renderExpiryAndReserve() {
    const sum = state.summary || {};
    const filter = state.expiryFilter || 'critical3m';
    const matchFilter = (lot) => {
      if (!lot) return false;
      if (state.year && String(lot.year || '') !== String(state.year)) return false;
      if (state.category !== 'all' && String(lot.category || '') !== String(state.category)) return false;
      return true;
    };

    const allExp = (Array.isArray(sum.expiringLots) ? sum.expiringLots : []).filter(matchFilter);
    const allRes = (Array.isArray(sum.reserveLots) ? sum.reserveLots : []).filter(matchFilter);

    const expiredLots = allExp.filter((l) => Number(l.daysLeft) < 0);
    const critical3mLots = allExp.filter((l) => Number(l.daysLeft) >= 0 && Number(l.daysLeft) <= 90);
    const warning6mLots = allExp.filter((l) => Number(l.daysLeft) > 90 && Number(l.daysLeft) <= 180);
    const totalReserveUnits = Math.round(allRes.reduce((acc, l) => acc + (Number(l.availableReserveUnits) || 0), 0) * 1000) / 1000;

    let list = [];
    if (filter === 'expired') list = expiredLots;
    else if (filter === 'critical3m') list = critical3mLots;
    else if (filter === 'warning6m') list = warning6mLots;
    else list = allRes;

    const listHtml = list.length ? list.map((lot) => {
      const days = lot.daysLeft === null || lot.daysLeft === undefined ? null : Number(lot.daysLeft);
      let badgeCls = 'b-muted';
      let badgeTxt = 'بدون نفاذ';
      if (filter === 'reserve') {
        badgeCls = 'b-teal';
        badgeTxt = `احتياطي: ${fmtNum(lot.availableReserveUnits)}`;
      } else if (days !== null && Number.isFinite(days)) {
        if (days < 0) { badgeCls = 'b-err'; badgeTxt = `منتهي (${Math.abs(days)} يوم)`; }
        else if (days <= 90) { badgeCls = 'b-err'; badgeTxt = `متبقي ${days} يوم`; }
        else if (days <= 180) { badgeCls = 'b-warn'; badgeTxt = `متبقي ${days} يوم`; }
        else { badgeCls = 'b-ok'; badgeTxt = `متبقي ${days} يوم`; }
      }
      const dKey = registerDetail({
        year: lot.year,
        category: lot.category,
        code: lot.code,
        kimadiaCode: lot.kimadiaCode,
        name: lot.name,
        unit: lot.unit,
        receivedQty: lot.receivedQty,
        reserveQty: lot.availableReserveUnits || 0,
        status: days !== null && days < 0 ? 'shortage' : 'ok',
        batches: [{
          voucherNo: lot.voucherNo || '',
          date: lot.voucherDate || '',
          batchNo: lot.batchNo || '',
          expiryDate: lot.expiryDate || '',
          qty: Number(lot.receivedQty) || 0,
          reserveQty: Number(lot.availableReserveUnits) || 0
        }]
      });
      return `
        <div class="card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">
            <div style="min-width:0;flex:1;">
              <div class="entry-title">${escapeHtml(lot.name || lot.code || 'مادة')}</div>
              <div class="entry-meta">
                ${lot.code ? `<span class="mono">${escapeHtml(lot.code)}</span>` : ''}
                ${lot.voucherNo ? `<span>مستند: ${escapeHtml(lot.voucherNo)}</span>` : ''}
                ${lot.batchNo ? `<span>وجبة: ${escapeHtml(lot.batchNo)}</span>` : ''}
                ${lot.expiryDate ? `<span>نفاذ: ${fmtDateAr(lot.expiryDate)}</span>` : ''}
              </div>
              <div class="entry-meta" style="margin-top:4px;">
                <span>الوارد: <b>${fmtNum(lot.receivedQty)}</b> ${escapeHtml(lot.unit || '')}</span>
                <span>الاحتياطي المتاح: <b class="c-teal">${fmtNum(lot.availableReserveUnits || 0)}</b></span>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;gap:5px;align-items:flex-end;">
              <span class="badge ${badgeCls}">${badgeTxt}</span>
              <button type="button" class="detail-btn" data-open-detail="${escapeHtml(dKey)}">التفاصيل</button>
            </div>
          </div>
        </div>
      `;
    }).join('') : '<div class="card empty-state">لا توجد وجبات مطابقة ضمن هذا التصنيف حالياً.</div>';

    return `
      ${renderOfflineBanner()}
      ${renderInstallBanner()}
      ${renderFilterControls()}
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">منتهية الصلاحية</div><div class="kpi-val c-err">${fmtNum(expiredLots.length)}</div></div>
        <div class="kpi-card"><div class="kpi-label">حرج ≤ 90 يوماً</div><div class="kpi-val c-warn">${fmtNum(critical3mLots.length)}</div></div>
        <div class="kpi-card"><div class="kpi-label">قريب (91–180 يوماً)</div><div class="kpi-val c-info">${fmtNum(warning6mLots.length)}</div></div>
        <div class="kpi-card" style="grid-column: span 2;">
          <div class="kpi-label">إجمالي الرصيد الاحتياطي المتاح (${fmtNum(allRes.length)} وجبة)</div>
          <div class="kpi-val c-teal">${fmtNum(totalReserveUnits)}</div>
        </div>
      </div>

      <div class="chips" style="margin-bottom:10px;">
        <button type="button" class="chip ${filter === 'critical3m' ? 'active' : ''}" data-expiry-filter="critical3m">حرج ≤90 يوم (${critical3mLots.length})</button>
        <button type="button" class="chip ${filter === 'warning6m' ? 'active' : ''}" data-expiry-filter="warning6m">قريب 91–180 (${warning6mLots.length})</button>
        <button type="button" class="chip ${filter === 'expired' ? 'active' : ''}" data-expiry-filter="expired">منتهي (${expiredLots.length})</button>
        <button type="button" class="chip ${filter === 'reserve' ? 'active' : ''}" data-expiry-filter="reserve">الرصيد الاحتياطي (${allRes.length})</button>
      </div>

      <div class="section-title">
        <span>${filter === 'reserve' ? 'وجبات الرصيد الاحتياطي (مرتبة FEFO)' : 'مراقبة الصلاحية حسب الأقرب نفاذاً'} (${list.length})</span>
      </div>
      ${listHtml}
    `;
  }

  function renderDetailBody() {
    const body = document.getElementById('mob-detail-body');
    const titleEl = document.getElementById('mob-detail-title');
    if (!body) return;
    const m = state.detailItem;
    if (!m) {
      body.innerHTML = '<div class="empty-state">لا توجد تفاصيل متاحة.</div>';
      return;
    }
    if (titleEl) titleEl.textContent = m.name || m.code || 'تفاصيل المادة';
    const st = statusMeta(m.status);
    const pct = Math.max(0, Math.min(100, Number(m.coveragePct) || 0));
    const batches = Array.isArray(m.batches) ? m.batches : [];
    const allocs = Array.isArray(m.allocationsByInst) ? m.allocationsByInst : [];
    const mKeyWatch = getMaterialKey(m);
    const isWatched = isInWatchlist(mKeyWatch);

    body.innerHTML = `
      <div class="entry-meta" style="margin-bottom:8px;justify-content:space-between;">
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          ${m.code ? `<span class="badge b-muted mono">${escapeHtml(m.code)}</span>` : ''}
          ${m.kimadiaCode ? `<span class="badge b-muted mono">K: ${escapeHtml(m.kimadiaCode)}</span>` : ''}
          ${m.category ? `<span>${escapeHtml(CAT_LABELS[m.category] || m.category)}</span>` : ''}
          ${m.unit ? `<span>${escapeHtml(m.unit)}</span>` : ''}
          ${m.year ? `<span>سنة ${escapeHtml(m.year)}</span>` : ''}
          <span class="badge ${st.cls}">${st.label}</span>
        </div>
        ${!m._isCloud2 && mKeyWatch ? `<button type="button" class="share-btn" id="mob-watch-toggle" style="border-color:${isWatched ? '#f59e0b' : 'var(--border)'};color:${isWatched ? '#b45309' : 'var(--text)'};">${isWatched ? '★ مراقَبة' : '☆ مراقبة'}</button>` : ''}
      </div>
      <div class="stat-grid">
        <div class="stat-box"><div class="k">الاحتياج المعتمد</div><div class="v">${fmtNum(m.approvedNeed)}</div></div>
        <div class="stat-box"><div class="k">الاستلام المتراكم</div><div class="v c-ok">${fmtNum(m.receivedQty)}</div></div>
        <div class="stat-box"><div class="k">المتبقي لـ 100%</div><div class="v ${Math.max(0, (Number(m.approvedNeed) || 0) - (Number(m.receivedQty) || 0)) > 0 ? 'c-err' : 'c-ok'}">${fmtNum(Math.max(0, (Number(m.approvedNeed) || 0) - (Number(m.receivedQty) || 0)))}</div></div>
        <div class="stat-box"><div class="k">التغطية</div><div class="v c-teal">${fmtPct(m.coveragePct)}</div></div>
      </div>
      <div class="prog-track"><div class="prog-fill" style="width:${pct}%;background:${st.color};"></div></div>
      <div class="entry-meta" style="margin-top:6px;">
        <span>الرصيد الاحتياطي: <b class="c-teal">${fmtNum(m.reserveQty || 0)}</b></span>
        <span>عدد الوجبات: <b>${fmtNum(batches.length)}</b></span>
        <span>المؤسسات المحصص لها: <b>${fmtNum(allocs.length)}</b></span>
      </div>
      ${state.detailLoading ? '<div class="sub-item" style="text-align:center;color:var(--muted);">جاري تحديث كافة الوجبات والتخصيصات...</div>' : ''}
      <div class="section-title"><span>الوجبات المستلمة (${batches.length})</span></div>
      ${batches.length ? batches.map((b) => `
        <div class="sub-item" style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
          <div style="min-width:0;">
            <div style="font-weight:800;">${escapeHtml(b.voucherNo || 'مستند')}${b.batchNo ? ' — وجبة ' + escapeHtml(b.batchNo) : ''}</div>
            <div class="entry-meta">
              ${b.date ? `<span>${fmtDateAr(b.date)}</span>` : ''}
              ${b.expiryDate ? `<span>نفاذ: ${fmtDateAr(b.expiryDate)}</span>` : ''}
              ${b.companyName ? `<span>${escapeHtml(b.companyName)}</span>` : ''}
              ${b.supplier ? `<span>${escapeHtml(PURCHASE_LABELS[b.purchaseType] || b.supplier)}</span>` : ''}
            </div>
          </div>
          <div style="text-align:left;white-space:nowrap;">
            <div style="font-weight:900;color:var(--teal-text);">${fmtNum(b.qty)}</div>
            ${Number(b.reserveQty) > 0 ? `<div style="font-size:10px;color:var(--muted);">احتياطي: ${fmtNum(b.reserveQty)}</div>` : ''}
          </div>
        </div>
      `).join('') : '<div class="sub-item" style="color:var(--muted);">لا توجد وجبات مستلمة مسجلة لهذه المادة.</div>'}

      <div class="section-title"><span>توزيع الحصص على المؤسسات (${allocs.length})</span></div>
      ${allocs.length ? `
        <div style="overflow-x:auto;">
          <table class="mini-table">
            <thead>
              <tr>
                <th>المؤسسة</th>
                <th>الاحتياج</th>
                <th>المحصص</th>
                <th>مسلّم / معلق</th>
                <th>التغطية</th>
              </tr>
            </thead>
            <tbody>
              ${allocs.map((a) => {
                const aPct = Number(a.instCoveragePct != null ? a.instCoveragePct : (Number(a.need) > 0 ? (Number(a.allocated) / Number(a.need)) * 100 : (Number(a.allocated) > 0 ? 100 : 0))) || 0;
                const aCls = aPct >= 80 ? 'b-ok' : (aPct >= 50 ? 'b-warn' : 'b-err');
                return `
                  <tr>
                    <td>${escapeHtml(a.inst)}</td>
                    <td>${fmtNum(a.need)}</td>
                    <td style="font-weight:800;">${fmtNum(a.allocated)}</td>
                    <td>${fmtNum(a.delivered || 0)} / ${fmtNum(a.pending || 0)}</td>
                    <td><span class="badge ${aCls}">${fmtPct(aPct)}</span></td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      ` : (Number(m.receivedQty || 0) > 0
        ? `<div class="sub-item" style="color:var(--warn);font-weight:700;">📦 المادة مُدخلة في مخزن القسم (${fmtNum(m.receivedQty)} ${escapeHtml(m.unit || '')}) وبانتظار التحصيص على المؤسسات.</div>`
        : '<div class="sub-item" style="color:var(--muted);">لا توجد تحصيصات مسجلة لهذه المادة.</div>')}
    `;
    const wtBtn = body.querySelector('#mob-watch-toggle');
    if (wtBtn) {
      wtBtn.onclick = () => {
        toggleWatchlist(mKeyWatch);
        renderDetailBody();
        if (state.tab === 'home') render();
      };
    }
  }

  async function openMaterialDetail(refKey) {
    const baseItem = detailRegistry.get(refKey);
    if (!baseItem) return;
    const ov = document.getElementById('mob-detail-overlay');
    const wasHidden = ov && ov.classList.contains('hidden');
    state.detailItem = Object.assign({}, baseItem);
    state.detailLoading = false;
    if (ov) ov.classList.remove('hidden');
    if (wasHidden) {
      try {
        if (window.history && window.history.pushState) {
          window.history.pushState({ mobOverlay: 'detail' }, '');
        }
      } catch (e) {}
    }
    renderDetailBody();

    const targetKey = getMaterialKey(baseItem);
    const needsHydration = !Array.isArray(baseItem.allocationsByInst) || baseItem.approvedNeed === undefined;

    // Try enriching from client catalog first (Supabase mode)
    const src = getClientCatalogSource();
    if (src.length) {
      const hit = src.find((c) => getMaterialKey(c) === targetKey);
      if (hit) {
        state.detailItem = Object.assign({}, baseItem, hit);
        renderDetailBody();
      }
    }

    // In local server mode, fetch authoritative full detail (batches + allocations) if incomplete
    if (state.source === 'server' && !state.offlineCache && (needsHydration || !baseItem.batches || !baseItem.batches.length || !baseItem.allocationsByInst)) {
      const qTerm = String(baseItem.code || baseItem.kimadiaCode || baseItem.name || '').trim();
      if (!qTerm) return;
      state.detailLoading = true;
      renderDetailBody();
      try {
        const qs = new URLSearchParams();
        qs.set('q', qTerm);
        if (baseItem.year) qs.set('year', String(baseItem.year));
        if (baseItem.category) qs.set('category', String(baseItem.category));
        qs.set('limit', '15');
        const res = await fetch('/api/mobile/material?' + qs.toString(), { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json();
          const list = Array.isArray(data.items) ? data.items : [];
          const exact = list.find((it) => getMaterialKey(it) === targetKey) || list[0];
          if (exact && ov && !ov.classList.contains('hidden')) {
            state.detailItem = Object.assign({}, baseItem, exact);
          }
        }
      } catch (e) {} finally {
        state.detailLoading = false;
        if (ov && !ov.classList.contains('hidden')) renderDetailBody();
      }
    }
  }

  function closeMaterialDetail(fromPopState) {
    const ov = document.getElementById('mob-detail-overlay');
    if (!ov || ov.classList.contains('hidden')) return;
    ov.classList.add('hidden');
    if (!fromPopState && window.history && window.history.state && window.history.state.mobOverlay === 'detail') {
      try { window.history.back(); } catch (e) {}
    }
  }

  function bindDetailButtons(root) {
    (root || document).querySelectorAll('[data-open-detail]').forEach((btn) => {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        openMaterialDetail(btn.dataset.openDetail);
      };
    });
  }

  function bindDynamicEvents() {
    const offRetry = document.getElementById('mob-offline-retry');
    if (offRetry) offRetry.onclick = () => loadSummary();

    const fefoStripBtn = document.getElementById('mob-fefo-alert-strip');
    if (fefoStripBtn) {
      fefoStripBtn.onclick = () => {
        const expAlerts = (state.summary && state.summary.expiryAlerts) || { items: [] };
        const items = Array.isArray(expAlerts.items) ? expAlerts.items : [];
        const body = items.length === 0
          ? '<div class="empty-state">لا توجد وجبات قريبة من انتهاء الصلاحية.</div>'
          : items.map((it) => {
            const bText = it.bucket === 'expired' ? 'منتهي' : (it.bucket === 'd30' ? '≤30 يوم' : (it.bucket === 'd60' ? '≤60 يوم' : '≤90 يوم'));
            const bCls = (it.bucket === 'expired' || it.bucket === 'd30') ? 'b-red' : 'b-amber';
            return `<div class="list-row" style="padding:10px 8px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:8px;color:var(--text);">
              <div>
                <div style="font-weight:800;font-size:13px;">${escapeHtml(it.name || it.code || '-')}</div>
                <div style="font-size:11px;color:var(--muted);">وجبة: ${escapeHtml(it.batchNo || '-')} • نفاذ: ${escapeHtml(it.expiryDate || '-')} • الكمية: ${fmtNum(it.qty)}</div>
              </div>
              <span class="badge ${bCls}">${bText} (${fmtNum(it.daysLeft)}ي)</span>
            </div>`;
          }).join('');
        const host = document.getElementById('mob-drawer-host') || document.body;
        const wrap = document.createElement('div');
        wrap.id = 'mob-fefo-drawer';
        wrap.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9999;display:flex;align-items:flex-end;justify-content:center;';
        wrap.innerHTML = `<div style="background:var(--surface);color:var(--text);width:100%;max-width:640px;max-height:80vh;border-radius:18px 18px 0 0;display:flex;flex-direction:column;overflow:hidden;">
          <div style="padding:14px 16px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;font-weight:900;">
            <span>⚠️ وجبات قرب انتهاء الصلاحية (FEFO 30/60/90)</span>
            <button type="button" id="mob-fefo-close" style="border:1px solid var(--border);background:var(--surface-2);color:var(--text);border-radius:8px;padding:4px 10px;font-weight:800;cursor:pointer;">إغلاق</button>
          </div>
          <div style="overflow-y:auto;padding:8px 14px 20px;">${body}</div>
        </div>`;
        const old = document.getElementById('mob-fefo-drawer');
        if (old) old.remove();
        host.appendChild(wrap);
        wrap.onclick = (e) => { if (e.target === wrap) wrap.remove(); };
        const cl = wrap.querySelector('#mob-fefo-close');
        if (cl) cl.onclick = () => wrap.remove();
      };
    }

    const instInstallBtn = document.getElementById('mob-install-btn');
    if (instInstallBtn) {
      instInstallBtn.onclick = async () => {
        if (!deferredInstallPrompt) return;
        try {
          deferredInstallPrompt.prompt();
          await deferredInstallPrompt.userChoice;
        } catch (e) {}
        deferredInstallPrompt = null;
        safeSetLS(INSTALL_DISMISS_KEY, '1');
        render();
      };
    }
    const instDismissBtn = document.getElementById('mob-install-dismiss');
    if (instDismissBtn) {
      instDismissBtn.onclick = () => {
        safeSetLS(INSTALL_DISMISS_KEY, '1');
        const b = document.getElementById('mob-install-banner');
        if (b) b.remove();
      };
    }

    const yrSel = document.getElementById('mob-year-select');
    if (yrSel) {
      yrSel.onchange = () => {
        state.year = yrSel.value;
        state.recent30Limit = 10;
        state.homeCovOffset = 0;
        state.alertOffset = 0;
        state.instMatOffset = 0;
        render();
        if (state.tab === 'home') loadHomeCoverage(false, true);
        else if (state.tab === 'alerts') loadAlerts(false);
        else if (state.tab === 'institutions') {
          if (state.selectedInst) loadInstitutionDetail(state.selectedInst, false);
          else loadInstitutionsList();
        }
      };
    }

    document.querySelectorAll('[data-cat]').forEach((btn) => {
      btn.onclick = () => {
        state.category = btn.dataset.cat;
        state.recent30Limit = 10;
        state.homeCovOffset = 0;
        state.alertOffset = 0;
        state.instMatOffset = 0;
        render();
        if (state.tab === 'home') loadHomeCoverage(false, true);
        else if (state.tab === 'alerts') loadAlerts(false);
        else if (state.tab === 'institutions') {
          if (state.selectedInst) loadInstitutionDetail(state.selectedInst, false);
          else loadInstitutionsList();
        }
      };
    });

    const recentMore = document.getElementById('mob-recent30-more');
    if (recentMore) {
      recentMore.onclick = () => {
        state.recent30Limit += 20;
        render();
        loadHomeCoverage(false, true);
      };
    }

    // Top Quick Material Search + Need-Year selector (Window 1)
    const quickYrSel = document.getElementById('mob-quick-year-select');
    if (quickYrSel) {
      quickYrSel.onchange = () => {
        state.year = quickYrSel.value;
        state.recent30Limit = 10;
        state.homeCovOffset = 0;
        state.alertOffset = 0;
        state.instMatOffset = 0;
        render();
        loadHomeCoverage(false, true);
      };
    }
    const quickSearchInp = document.getElementById('mob-quick-search-input');
    const quickClear = document.getElementById('mob-quick-search-clear');
    const homeSearchInp = document.getElementById('mob-home-search-input');
    const homeClear = document.getElementById('mob-home-search-clear');
    if (quickSearchInp) {
      quickSearchInp.addEventListener('input', () => {
        state.homeCovQuery = quickSearchInp.value;
        state.homeCovOffset = 0;
        if (homeSearchInp) homeSearchInp.value = quickSearchInp.value;
        if (quickClear) quickClear.classList.toggle('hidden', !quickSearchInp.value);
        if (homeClear) homeClear.classList.toggle('hidden', !quickSearchInp.value);
        clearTimeout(homeSearchTimer);
        homeSearchTimer = setTimeout(() => loadHomeCoverage(false, true), 160);
      });
    }
    if (quickClear) {
      quickClear.onclick = () => {
        state.homeCovQuery = '';
        state.homeCovOffset = 0;
        if (quickSearchInp) { quickSearchInp.value = ''; quickSearchInp.focus(); }
        if (homeSearchInp) homeSearchInp.value = '';
        quickClear.classList.add('hidden');
        if (homeClear) homeClear.classList.add('hidden');
        renderQuickSearchResultsOnly();
        loadHomeCoverage(false, true);
      };
    }

    // Home Window 2 live search (ONLY updates list DOM to keep input focus!)
    if (homeSearchInp) {
      homeSearchInp.addEventListener('input', () => {
        state.homeCovQuery = homeSearchInp.value;
        state.homeCovOffset = 0;
        if (quickSearchInp) quickSearchInp.value = homeSearchInp.value;
        if (homeClear) homeClear.classList.toggle('hidden', !homeSearchInp.value);
        if (quickClear) quickClear.classList.toggle('hidden', !homeSearchInp.value);
        clearTimeout(homeSearchTimer);
        homeSearchTimer = setTimeout(() => loadHomeCoverage(false, true), 180);
      });
    }
    if (homeClear) {
      homeClear.onclick = () => {
        state.homeCovQuery = '';
        state.homeCovOffset = 0;
        if (homeSearchInp) {
          homeSearchInp.value = '';
          homeSearchInp.focus();
        }
        if (quickSearchInp) quickSearchInp.value = '';
        homeClear.classList.add('hidden');
        if (quickClear) quickClear.classList.add('hidden');
        renderQuickSearchResultsOnly();
        loadHomeCoverage(false, true);
      };
    }
    const homeSort = document.getElementById('mob-home-sort-select');
    if (homeSort) {
      homeSort.onchange = () => {
        state.homeCovSort = homeSort.value;
        state.homeCovOffset = 0;
        loadHomeCoverage(false, true);
      };
    }

    // Institutions events
    const instSearch = document.getElementById('mob-inst-search');
    if (instSearch) {
      instSearch.addEventListener('input', () => {
        state.instSearchQuery = instSearch.value;
        clearTimeout(instMatSearchTimer);
        instMatSearchTimer = setTimeout(() => loadInstitutionsList(), 180);
      });
    }
    const instBack = document.getElementById('mob-inst-back-btn');
    if (instBack) {
      instBack.onclick = () => {
        const hadPush = window.history && window.history.state && window.history.state.mobInst;
        state.selectedInst = '';
        state.instSummary = null;
        state.instMatQuery = '';
        render();
        loadInstitutionsList();
        if (hadPush) {
          try { window.history.back(); } catch (e) {}
        }
      };
    }
    const instShare = document.getElementById('mob-inst-share-btn');
    if (instShare) {
      instShare.onclick = () => {
        if (state.instSummary) {
          shareSummaryText(state.instSummary.name, buildInstitutionShareText(state.instSummary, state.instMatItems));
        }
      };
    }
    const instMatSearch = document.getElementById('mob-inst-mat-search');
    if (instMatSearch) {
      instMatSearch.addEventListener('input', () => {
        state.instMatQuery = instMatSearch.value;
        state.instMatOffset = 0;
        clearTimeout(instMatSearchTimer);
        instMatSearchTimer = setTimeout(() => loadInstitutionDetail(state.selectedInst, false), 180);
      });
    }

    // Alerts events
    document.querySelectorAll('[data-alert]').forEach((btn) => {
      btn.onclick = () => {
        state.alertFilter = btn.dataset.alert;
        state.alertOffset = 0;
        render();
        loadAlerts(false);
      };
    });

    // Expiry events
    document.querySelectorAll('[data-expiry-filter]').forEach((btn) => {
      btn.onclick = () => {
        state.expiryFilter = btn.dataset.expiryFilter;
        render();
      };
    });

    bindDetailButtons(document);
  }

  function openPortal(target, fromPopState) {
    state.portal = target;
    if (!fromPopState && hasCloud2Config() && target !== 'hub') {
      try {
        if (window.history && window.history.pushState) {
          window.history.pushState({ mobPortal: target }, '');
        }
      } catch (e) {}
    }
    updateHeader();
    render();
    if (target === 'cloud1') {
      if (state.tab === 'home') loadHomeCoverage(false, true);
      else if (state.tab === 'alerts') loadAlerts(false);
      else if (state.tab === 'institutions') {
        if (state.selectedInst) loadInstitutionDetail(state.selectedInst, false);
        else loadInstitutionsList();
      }
    } else if (target === 'cloud2' && !state.cloud2Data && !state.cloud2Loading) {
      loadCloud2Analytics();
    }
  }

  function getWatchlistKeys() {
    try {
      const arr = JSON.parse(safeGetLS(getScopedKey('nh_obs_watchlist_v1')) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function isInWatchlist(k) { return Boolean(k && getWatchlistKeys().includes(k)); }
  function toggleWatchlist(k) {
    if (!k) return;
    const list = getWatchlistKeys();
    const idx = list.indexOf(k);
    if (idx >= 0) { list.splice(idx, 1); showToast('تمت الإزالة من المواد المراقَبة'); }
    else { list.unshift(k); showToast('⭐ تمت الإضافة إلى المواد المراقَبة'); }
    safeSetLS(getScopedKey('nh_obs_watchlist_v1'), JSON.stringify(list.slice(0, 40)));
  }
  function getWatchlistMatchedItems() {
    const keys = new Set(getWatchlistKeys());
    if (!keys.size) return [];
    const src = getClientCatalogSource();
    return src.filter((m) => keys.has(getMaterialKey(m))).slice(0, 15);
  }
  function computeUnifiedEarlyWarnings() {
    if (!state.summary || !state.cloud2Data) return [];
    const c2Items = Array.isArray(state.cloud2Data.items) ? state.cloud2Data.items : [];
    const src = getClientCatalogSource();
    if (!c2Items.length || !src.length) return [];
    const riskByCode = new Map();
    const riskByName = new Map();
    for (const m of src) {
      const sk = statusMeta(m.status).key;
      if (sk !== 'missing' && sk !== 'shortage') continue;
      const nc = normalizeCode(m.code);
      const nn = normalizeText(m.name);
      if (nc) riskByCode.set(nc, m);
      if (nn) riskByName.set(nn, m);
    }
    const hits = [];
    for (const it of c2Items) {
      const effD = it.daysUntilStockoutFromToday != null ? it.daysUntilStockoutFromToday : it.daysUntilStockout;
      if (!(it.status === 'stocked_out' || (effD !== null && effD <= 30))) continue;
      const match = (normalizeCode(it.materialCode) && riskByCode.get(normalizeCode(it.materialCode)))
        || riskByName.get(normalizeText(it.materialName));
      if (match) hits.push({ c2: it, c1: match, daysLeft: effD });
    }
    return hits.sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0)).slice(0, 5);
  }

  function renderPortalHub() {
    const c1Meta = (state.summary && state.summary.meta) || {};
    const c1DefYr = state.year || pickDefaultYear();
    const c1Kpi = getActiveKpi();
    const c2Meta = (state.cloud2Data && state.cloud2Data.meta) || null;
    const c2Pub = state.cloud2PublishedAt ? fmtBaghdadTime(Date.parse(state.cloud2PublishedAt)) : '';
    const unifiedAlerts = computeUnifiedEarlyWarnings();
    const unifiedHtml = unifiedAlerts.length ? `
      <div class="card" style="border:1.5px solid rgba(220,38,38,0.4);background:var(--err-soft);margin-bottom:12px;">
        <div style="font-size:13px;font-weight:900;color:var(--err);margin-bottom:6px;">🚨 الإنذار المبكر الموحّد (${unifiedAlerts.length} مواد ذات خطر مزدوج)</div>
        <div style="font-size:11px;color:var(--text);margin-bottom:6px;">مواد قريبة النفاذ في المستشفيات (≤30 يوماً) وشحيحة أو مفقودة في مخزن القسم بنفس الوقت:</div>
        ${unifiedAlerts.map((u) => `<div class="sub-item" style="margin-top:4px;font-size:11.5px;"><b>${escapeHtml(u.c2.materialName)}</b> — ${escapeHtml(u.c2.institutionName)} <span class="badge b-err">${u.c2.status === 'stocked_out' ? 'نفدت' : fmtNum(u.daysLeft) + ' ي'}</span> <span class="badge b-warn">مخزن القسم: ${fmtPct(u.c1.coveragePct)}</span></div>`).join('')}
      </div>
    ` : '';

    return `
      ${renderInstallBanner()}
      <div class="card" style="text-align:center;padding:18px 14px;margin-bottom:12px;">
        <img src="./assets/icon-192.png?v=20261227e" alt="شعار صحة نينوى" style="width:68px;height:68px;border-radius:18px;border:2px solid rgba(245,200,76,0.65);box-shadow:0 6px 18px rgba(15,41,66,0.25);margin:0 auto 10px;display:block;object-fit:cover;">
        <div style="font-size:16px;font-weight:900;">بوابة المتابعة والرقابة الموحّدة</div>
        <div style="font-size:12px;color:var(--muted);margin-top:3px;">اختر القسم المطلوب لمتابعة المواقف والإحصائيات (قراءة فقط)</div>
        ${observerProfile ? `<div style="margin-top:8px;"><span class="badge b-ok">مرحباً، ${escapeHtml(observerProfile.full_name)}${observerProfile.department ? ' — ' + escapeHtml(observerProfile.department) : ''}</span></div>` : ''}
      </div>
      ${unifiedHtml}

      <div class="portal-grid">
        <button type="button" class="portal-card c1" id="mob-enter-cloud1">
          <div style="display:flex;align-items:center;gap:10px;">
            <span class="portal-ico">📦</span>
            <div style="min-width:0;">
              <div class="portal-title">موقف الاحتياج والتحصيص</div>
              <div style="font-size:11px;color:var(--teal-text);font-weight:800;">قسم الصيدلة — الوارد، التغطية، والمؤسسات</div>
            </div>
          </div>
          <div class="portal-desc">آخر المواد المستلمة خلال 30 يوماً، نسب التغطية، المؤسسات، المؤشرات، الصلاحية والاحتياطي (FEFO)، والتحقق من الكشوفات عبر رمز QR.</div>
          <div class="portal-stats">
            ${state.summary
              ? `<span class="badge b-teal">${c1DefYr ? 'سنة ' + escapeHtml(c1DefYr) : 'متصل'}</span>
                 <span class="badge b-ok">تغطية ${fmtPct(c1Kpi.overallCoveragePct)}</span>
                 <span class="badge b-muted">${fmtNum(c1Meta.totalCatalogMaterialsCount || c1Kpi.totalItems)} مادة</span>`
              : (state.loading ? '<span class="badge b-warn">جاري تحميل الملخص...</span>' : '<span class="badge b-muted">جاهز للفتح</span>')}
          </div>
          <div class="portal-cta">الدخول إلى موقف الصيدلة ←</div>
        </button>

        <button type="button" class="portal-card c2" id="mob-enter-cloud2">
          <div style="display:flex;align-items:center;gap:10px;">
            <span class="portal-ico">📈</span>
            <div style="min-width:0;">
              <div class="portal-title">موقف الصرف الفعلي والتنبؤ</div>
              <div style="font-size:11px;color:#4f46e5;font-weight:800;">تقارير مخولي المؤسسات الصحية</div>
            </div>
          </div>
          <div class="portal-desc">متابعة الاستلام الفعلي المبلّغ من مخولي المؤسسات، فروقات التحصيص، معدل الصرف اليومي/الشهري، موعد النفاذ المتوقع، والاحتياج السنوي المتوقع.</div>
          <div class="portal-stats">
            ${c2Meta
              ? `<span class="badge b-info">${fmtNum(c2Meta.totalCycles)} دورة</span>
                 <span class="badge ${c2Meta.nearStockout30d > 0 ? 'b-err' : 'b-ok'}">قريبة النفاذ: ${fmtNum(c2Meta.nearStockout30d)}</span>
                 <span class="badge b-warn">فروقات: ${fmtNum(c2Meta.discrepancyCount)}</span>`
              : (state.cloud2Loading
                ? '<span class="badge b-warn">جاري تحميل النتائج...</span>'
                : '<span class="badge b-muted">بانتظار تحديث الموقف</span>')}
          </div>
          ${c2Pub ? `<div style="font-size:10.5px;color:var(--muted);">آخر تحديث للموقف: ${escapeHtml(c2Pub)}</div>` : ''}
          <div class="portal-cta">الدخول إلى الصرف الفعلي ←</div>
        </button>
      </div>
    `;
  }

  function statusCloud2Meta(st) {
    if (st === 'stocked_out') return { label: 'نفدت الكمية (0)', cls: 'b-err' };
    if (st === 'active') return { label: 'قيد القياس', cls: 'b-teal' };
    if (st === 'awaiting_consumption') return { label: 'تم الاستلام — بانتظار الجرد', cls: 'b-info' };
    return { label: 'بانتظار تأكيد الاستلام', cls: 'b-warn' };
  }

  function buildCloud2ShareText(item) {
    if (!item) return '';
    const st = statusCloud2Meta(item.status);
    const disc = item.allocationDiscrepancy;
    const lines = [
      'دائرة صحة نينوى / قسم الصيدلة — نتائج مخولي المؤسسات',
      `المؤسسة: ${item.institutionName || '—'}`,
      `المادة: ${item.materialName || '—'}${item.materialCode ? ' (' + item.materialCode + ')' : ''}`,
      `الحالة: ${st.label}`,
      item.privateAllocatedQty != null ? `المحصص: ${fmtNum(item.privateAllocatedQty)}` : '',
      item.initialReportedQty != null ? `المستلم المبلّغ من المؤسسة: ${fmtNum(item.initialReportedQty)}${item.unit ? ' ' + item.unit : ''}` : '',
      disc != null ? `فرق الاستلام عن التحصيص: ${disc === 0 ? 'مطابق' : (disc > 0 ? '+' : '') + fmtNum(disc)}` : '',
      item.consumedQty != null ? `الكمية المصروفة فعلياً: ${fmtNum(item.consumedQty)}` : '',
      item.lastRemainingQty != null ? `الكمية المتبقية: ${fmtNum(item.lastRemainingQty)}${item.remainingPctOfReceived != null ? ' (' + fmtPct(item.remainingPctOfReceived) + ')' : ''}` : '',
      item.adc != null ? `معدل الصرف: ${fmtNum(item.adc)} / يوم | ${fmtNum(item.amc)} / شهر` : '',
      item.isOverdueStockout
        ? `المدة المتبقية للنفاذ: تجاوز موعد النفاذ منذ ${fmtNum(Math.abs(item.daysUntilStockoutFromToday || 0))} يوم (${item.expectedRunOutDate || ''})`
        : ((item.daysUntilStockoutFromToday != null || item.daysUntilStockout != null)
          ? `المدة المتبقية للنفاذ: ${fmtNum(item.daysUntilStockoutFromToday != null ? item.daysUntilStockoutFromToday : item.daysUntilStockout)} يوم (${item.expectedRunOutDate || ''})`
          : ''),
      item.hasAnomalyIncrease ? 'تنبيه: ارتفاع رصيد غير مفسّر بين قراءتين' : '',
      item.dateOrderAnomaly ? 'تنبيه: شذوذ في ترتيب التواريخ' : '',
      item.projectedAnnualNeedWithBuffer != null ? `الاحتياج السنوي المتوقع (+هامش أمان): ${fmtNum(item.projectedAnnualNeedWithBuffer)}` : '',
      item.privateApprovedNeed ? `الاحتياج السنوي المعتمد: ${fmtNum(item.privateApprovedNeed)}` : '',
      item.needVariancePct != null ? `الفرق عن الاحتياج المعتمد: ${item.needVariancePct > 0 ? '+' : ''}${fmtPct(item.needVariancePct)}` : '',
      Number(item.totalTransferredOutQty) > 0 ? `المُناقَل الصادر: ${fmtNum(item.totalTransferredOutQty)}` : '',
      Number(item.totalTransferredInQty) > 0 ? `المُناقَل الوارد: ${fmtNum(item.totalTransferredInQty)}` : '',
      Number(item.totalDamagedQty) > 0 ? `التالف/المنتهي: ${fmtNum(item.totalDamagedQty)}` : ''
    ];
    return lines.filter(Boolean).join('\n');
  }

  function buildCloud2BurnDownSvg(item) {
    if (!item || item.initialReportedQty == null || !item.initialReportedQty) return '';
    const ivs = Array.isArray(item.intervals) ? item.intervals : [];
    if (!ivs.length) return '';
    const maxQ = Math.max(Number(item.initialReportedQty) || 1, 1);
    const pts = [{ x: 0, y: Number(item.initialReportedQty) || 0 }];
    let cumDays = 0;
    for (const iv of ivs) {
      cumDays += Math.max(1, Number(iv.days) || 1);
      pts.push({ x: cumDays, y: Math.max(0, Number(iv.remainingQty) || 0) });
    }
    const maxDays = Math.max(cumDays + (Number(item.daysUntilStockout) || 0), cumDays, 1);
    const W = 320, H = 120, PL = 36, PR = 12, PT = 12, PB = 22;
    const sx = (d) => PL + (d / maxDays) * (W - PL - PR);
    const sy = (q) => PT + (1 - Math.min(1, Math.max(0, q / maxQ))) * (H - PT - PB);
    const poly = pts.map((p) => `${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
    const lastPt = pts[pts.length - 1];
    const proj = (item.daysUntilStockout != null && item.daysUntilStockout > 0)
      ? `<line x1="${sx(lastPt.x).toFixed(1)}" y1="${sy(lastPt.y).toFixed(1)}" x2="${sx(cumDays + Number(item.daysUntilStockout)).toFixed(1)}" y2="${sy(0).toFixed(1)}" stroke="#dc2626" stroke-width="2" stroke-dasharray="4,3"/>`
      : '';
    const y25 = sy(maxQ * 0.25).toFixed(1);
    return `
      <div class="sub-item" style="padding:8px;">
        <div style="font-size:10.5px;color:var(--muted);font-weight:800;margin-bottom:3px;">منحنى نفاذ الرصيد (المتقطع = توقع النفاذ)</div>
        <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;display:block;direction:ltr;">
          <line x1="${PL}" y1="${PT}" x2="${PL}" y2="${H - PB}" stroke="#cbd5e1" stroke-width="1"/>
          <line x1="${PL}" y1="${H - PB}" x2="${W - PR}" y2="${H - PB}" stroke="#cbd5e1" stroke-width="1"/>
          <line x1="${PL}" y1="${y25}" x2="${W - PR}" y2="${y25}" stroke="#f59e0b" stroke-width="1" stroke-dasharray="3,3"/>
          <text x="${W - PR}" y="${Number(y25) - 2}" font-size="8" fill="#d97706" text-anchor="end">25%</text>
          <text x="${PL - 3}" y="${PT + 4}" font-size="8" fill="#64748b" text-anchor="end">${fmtNum(maxQ)}</text>
          <text x="${PL - 3}" y="${H - PB + 3}" font-size="8" fill="#64748b" text-anchor="end">0</text>
          <polyline fill="none" stroke="#4f46e5" stroke-width="2.2" points="${poly}"/>
          ${proj}
          ${pts.map((p) => `<circle cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="3.2" fill="#4f46e5"/>`).join('')}
        </svg>
      </div>
    `;
  }

  function openCloud2Detail(item) {
    if (!item) return;
    const ov = document.getElementById('mob-detail-overlay');
    const titleEl = document.getElementById('mob-detail-title');
    const body = document.getElementById('mob-detail-body');
    const st = statusCloud2Meta(item.status);
    state.detailItem = {
      _isCloud2: true,
      _c2Raw: item,
      name: `${item.materialName} — ${item.institutionName}`,
      code: item.materialCode || '',
      year: item.year || '',
      status: item.status === 'stocked_out' ? 'shortage' : 'ok',
      approvedNeed: item.privateApprovedNeed || 0,
      receivedQty: item.initialReportedQty != null ? item.initialReportedQty : 0,
      remainingQty: item.lastRemainingQty != null ? item.lastRemainingQty : 0,
      coveragePct: item.remainingPctOfReceived != null ? item.remainingPctOfReceived : 0,
      unit: item.unit || '',
      batches: []
    };
    if (titleEl) titleEl.textContent = `${item.institutionName} — ${item.materialName}`;
    const ivs = Array.isArray(item.intervals) ? item.intervals : [];
    const disc = item.allocationDiscrepancy;
    if (body) {
      const confMap = { high: { label: 'موثوقية عالية', cls: 'b-ok' }, medium: { label: 'موثوقية متوسطة', cls: 'b-info' }, low: { label: 'تقدير أولي', cls: 'b-warn' } };
      const confMeta = confMap[item.confidence] || null;
      const srcMap = { purchase: 'مشتريات فرعية', transfer: 'مناقلة', stock_check: 'جرد رصيد حالي' };
      const srcLbl = (item.sourceType && srcMap[item.sourceType]) ? srcMap[item.sourceType] : '';
      body.innerHTML = `
        <div class="entry-meta" style="margin-bottom:8px;">
          ${item.materialCode ? `<span class="badge b-muted mono">${escapeHtml(item.materialCode)}</span>` : ''}
          ${item.unit ? `<span>${escapeHtml(item.unit)}</span>` : ''}
          ${srcLbl ? `<span class="badge b-warn">${escapeHtml(srcLbl)}</span>` : ''}
          <span class="badge ${st.cls}">${st.label}</span>
          ${confMeta ? `<span class="badge ${confMeta.cls}">${confMeta.label}</span>` : ''}
        </div>
        ${Number(item.openingStockQty) > 0 ? `<div class="sub-item" style="font-weight:800;">الرصيد السابق قبل الاستلام: <b class="c-teal">${fmtNum(item.openingStockQty)}</b>${item.unit ? ' ' + escapeHtml(item.unit) : ''}</div>` : ''}
        <div class="stat-grid">
          <div class="stat-box"><div class="k">المحصص</div><div class="v">${item.privateAllocatedQty != null ? fmtNum(item.privateAllocatedQty) : '—'}</div></div>
          <div class="stat-box"><div class="k">المستلم المبلّغ</div><div class="v c-ok">${item.initialReportedQty != null ? fmtNum(item.initialReportedQty) : '—'}</div></div>
          <div class="stat-box"><div class="k">المصروف</div><div class="v c-warn">${item.consumedQty != null ? fmtNum(item.consumedQty) : '—'}</div></div>
          <div class="stat-box"><div class="k">المتبقي</div><div class="v c-teal">${item.lastRemainingQty != null ? fmtNum(item.lastRemainingQty) : '—'}</div></div>
        </div>
        <div class="stat-grid-3" style="margin-top:8px;">
          <div class="stat-box"><div class="k">الصرف اليومي</div><div class="v">${item.adc != null ? fmtNum(item.adc) : '—'}</div></div>
          <div class="stat-box"><div class="k">متبقي للنفاذ</div><div class="v c-err">${item.isOverdueStockout ? 'تجاوز النفاذ' : ((item.daysUntilStockoutFromToday != null || item.daysUntilStockout != null) ? fmtNum(item.daysUntilStockoutFromToday != null ? item.daysUntilStockoutFromToday : item.daysUntilStockout) + ' يوم' : '—')}</div></div>
          <div class="stat-box"><div class="k">الاحتياج السنوي</div><div class="v c-info">${item.projectedAnnualNeedWithBuffer != null ? fmtNum(item.projectedAnnualNeedWithBuffer) : '—'}</div></div>
        </div>
        ${item.needVariancePct != null ? `<div class="sub-item" style="font-weight:800;">نسبة الفرق عن الاحتياج السنوي المعتمد: <span class="${item.needVariancePct > 15 ? 'c-err' : (item.needVariancePct < -15 ? 'c-info' : 'c-ok')}">${item.needVariancePct > 0 ? '+' : ''}${fmtPct(item.needVariancePct)}</span></div>` : ''}
        ${Number(item.totalTransferredOutQty) > 0 ? `<div class="sub-item" style="font-weight:800;color:var(--info);">الكمية المُناقَلة الصادرة (مخصومة من المصروف): ${fmtNum(item.totalTransferredOutQty)}${item.unit ? ' ' + escapeHtml(item.unit) : ''}</div>` : ''}
        ${Number(item.totalTransferredInQty) > 0 ? `<div class="sub-item" style="font-weight:800;color:var(--ok);">الكمية المُناقَلة الواردة خلال الفترة: ${fmtNum(item.totalTransferredInQty)}${item.unit ? ' ' + escapeHtml(item.unit) : ''}</div>` : ''}
        ${Number(item.totalDamagedQty) > 0 ? `<div class="sub-item" style="font-weight:800;color:var(--warn);">كمية التالف / منتهي الصلاحية المبلّغة: ${fmtNum(item.totalDamagedQty)}${item.unit ? ' ' + escapeHtml(item.unit) : ''}</div>` : ''}
        ${item.hasAnomalyIncrease ? '<div class="sub-item" style="font-weight:800;color:var(--warn);">⚠ تنبيه: ارتفاع غير مفسّر في الرصيد بين قراءتين.</div>' : ''}
        ${item.dateOrderAnomaly ? '<div class="sub-item" style="font-weight:800;color:var(--err);">⚠ تنبيه: شذوذ في ترتيب التواريخ.</div>' : ''}
        ${disc != null ? `<div class="sub-item" style="font-weight:800;color:${disc === 0 ? 'var(--ok)' : (disc < 0 ? 'var(--err)' : 'var(--info)')};">فرق الاستلام المبلّغ عن التحصيص: ${disc === 0 ? 'مطابق تماماً ✓' : (disc > 0 ? '+' : '') + fmtNum(disc)}</div>` : ''}
        ${item.expectedRunOutDate ? `<div class="sub-item">تاريخ النفاذ المتوقع: <b class="mono">${escapeHtml(item.expectedRunOutDate)}</b>${item.nextStageDueDate ? ` | الاستعلام القادم: <b class="mono">${escapeHtml(item.nextStageDueDate)}</b>` : ''}</div>` : ''}
        ${buildCloud2BurnDownSvg(item)}
        <div class="section-title"><span>سجل قراءات الصرف (${ivs.length})</span></div>
        ${ivs.length ? ivs.map((iv) => `
          <div class="sub-item">
            <div style="font-weight:800;">${escapeHtml(iv.stageLabel || ('فترة ' + iv.stageNo))}</div>
            <div class="entry-meta">
              <span class="mono">${escapeHtml(iv.fromDate)} → ${escapeHtml(iv.toDate)}</span>
              <span>الأيام: <b>${fmtNum(iv.days)}</b></span>
              <span>المصروف: <b class="c-warn">${fmtNum(iv.consumedQty)}</b></span>
              <span>المتبقي: <b class="c-teal">${fmtNum(iv.remainingQty)}</b></span>
              <span>ADC: <b>${fmtNum(iv.adc)}</b></span>
            </div>
          </div>
        `).join('') : '<div class="sub-item" style="color:var(--muted);">لم تصل قراءات جرد متبقٍ بعد لهذه الدورة.</div>'}
      `;
    }
    if (ov) {
      const wasHidden = ov.classList.contains('hidden');
      ov.classList.remove('hidden');
      if (wasHidden) {
        try { if (window.history && window.history.pushState) window.history.pushState({ mobOverlay: 'detail' }, ''); } catch (e) {}
      }
    }
  }

  function renderCloud2ListOnly() {
    const wrap = document.getElementById('mob-c2-list-wrap');
    if (!wrap || !state.cloud2Data) return;
    const q = normalizeText(state.cloud2Query);
    const tokens = q ? q.split(' ').filter(Boolean) : [];

    if (state.cloud2Filter === 'institutions') {
      const insts = (Array.isArray(state.cloud2Data.institutions) ? state.cloud2Data.institutions : []).filter((r) => {
        if (!tokens.length) return true;
        const hay = normalizeText(r.institutionName);
        return tokens.every((t) => hay.includes(t));
      });
      wrap.innerHTML = insts.length ? insts.map((r) => `
        <div class="card inst-select-card" data-c2-inst="${escapeHtml(r.institutionName)}">
          <div class="entry-head">
            <div class="entry-title">🏥 ${escapeHtml(r.institutionName)}</div>
            ${r.nearStockoutCount > 0 ? `<span class="badge b-err">قريبة النفاذ: ${fmtNum(r.nearStockoutCount)}</span>` : '<span class="badge b-ok">مستقرة</span>'}
          </div>
          <div class="stat-grid">
            <div class="stat-box"><div class="k">الدورات</div><div class="v">${fmtNum(r.cyclesCount)}</div></div>
            <div class="stat-box"><div class="k">تم الرد</div><div class="v c-ok">${fmtNum(r.answeredCount)}</div></div>
            <div class="stat-box"><div class="k">فروقات</div><div class="v c-warn">${fmtNum(r.discrepancyCount)}</div></div>
            <div class="stat-box"><div class="k">متوسط المتبقي</div><div class="v c-teal">${r.avgRemainingPct != null ? fmtPct(r.avgRemainingPct) : '—'}</div></div>
          </div>
          <div style="font-size:10.5px;color:var(--muted);margin-top:6px;text-align:left;">اضغط لعرض مواد هذه المؤسسة ←</div>
        </div>
      `).join('') : '<div class="card empty-state">لا توجد مؤسسات مطابقة.</div>';
      wrap.querySelectorAll('[data-c2-inst]').forEach((card) => {
        card.onclick = () => {
          state.cloud2Filter = 'all';
          state.cloud2Query = card.dataset.c2Inst || '';
          render();
        };
      });
      return;
    }

    const items = (Array.isArray(state.cloud2Data.items) ? state.cloud2Data.items : []).filter((it) => {
      if (state.cloud2Year && state.cloud2Year !== 'all' && String(it.year || '') !== state.cloud2Year) return false;
      const effD = it.daysUntilStockoutFromToday != null ? it.daysUntilStockoutFromToday : it.daysUntilStockout;
      if (state.cloud2Filter === 'urgent') {
        if (!(it.status === 'stocked_out' || (effD !== null && effD <= 30))) return false;
      } else if (state.cloud2Filter === 'discrepancy') {
        if (!(it.allocationDiscrepancy !== null && Math.abs(it.allocationDiscrepancy) > 0)) return false;
      }
      if (!tokens.length) return true;
      const hay = normalizeText(`${it.institutionName} ${it.materialName} ${it.materialCode}`);
      return tokens.every((t) => hay.includes(t));
    });

    const shown = items.slice(0, state.cloud2Limit || 40);
    wrap.innerHTML = shown.length ? shown.map((it, idx) => {
      const st = statusCloud2Meta(it.status);
      const disc = it.allocationDiscrepancy;
      const effD = it.daysUntilStockoutFromToday != null ? it.daysUntilStockoutFromToday : it.daysUntilStockout;
      return `
        <div class="card">
          <div class="entry-head">
            <div style="min-width:0;flex:1;">
              <div class="entry-title">${escapeHtml(it.materialName)}</div>
              <div class="entry-meta">
                <span><b>🏥 ${escapeHtml(it.institutionName)}</b></span>
                ${it.materialCode ? `<span class="mono">${escapeHtml(it.materialCode)}</span>` : ''}
                <span class="badge ${st.cls}">${st.label}</span>
                ${it.hasAnomalyIncrease ? '<span class="badge b-warn">⚠ ارتفاع رصيد</span>' : ''}
                ${it.dateOrderAnomaly ? '<span class="badge b-err">⚠ شذوذ تاريخ</span>' : ''}
              </div>
            </div>
            <button type="button" class="detail-btn" data-c2-idx="${idx}">التفاصيل</button>
          </div>
          <div class="stat-grid">
            <div class="stat-box"><div class="k">المستلم المبلّغ</div><div class="v c-ok">${it.initialReportedQty != null ? fmtNum(it.initialReportedQty) : '—'}</div></div>
            <div class="stat-box"><div class="k">المتبقي</div><div class="v c-teal">${it.lastRemainingQty != null ? fmtNum(it.lastRemainingQty) : '—'}</div></div>
            <div class="stat-box"><div class="k">للنفاذ</div><div class="v ${effD != null && effD <= 30 ? 'c-err' : ''}">${it.isOverdueStockout ? 'تجاوز النفاذ' : (effD != null ? fmtNum(effD) + ' ي' : '—')}</div></div>
            <div class="stat-box"><div class="k">سنوي متوقع</div><div class="v c-info">${it.projectedAnnualNeedWithBuffer != null ? fmtNum(it.projectedAnnualNeedWithBuffer) : '—'}</div></div>
          </div>
          <div class="entry-meta" style="margin-top:6px;justify-content:space-between;">
            <span>${it.adc != null ? `الصرف: ${fmtNum(it.adc)}/يوم (${fmtNum(it.amc)}/شهر)` : 'بانتظار قراءات الصرف'}</span>
            ${disc != null && disc !== 0 ? `<span class="${disc < 0 ? 'c-err' : 'c-info'}" style="font-weight:800;">فرق استلام: ${disc > 0 ? '+' : ''}${fmtNum(disc)}</span>` : ''}
          </div>
        </div>
      `;
    }).join('') + (items.length > shown.length ? `<div style="text-align:center;margin:10px 0;"><button type="button" class="btn btn-secondary" id="mob-c2-more">عرض المزيد (${items.length - shown.length} متبقية)</button></div>` : '') : '<div class="card empty-state">لا توجد نتائج مطابقة للتصفية الحالية.</div>';

    const c2More = wrap.querySelector('#mob-c2-more');
    if (c2More) {
      c2More.onclick = () => { state.cloud2Limit = (state.cloud2Limit || 40) + 40; renderCloud2ListOnly(); };
    }
    wrap.querySelectorAll('[data-c2-idx]').forEach((btn) => {
      btn.onclick = () => openCloud2Detail(shown[Number(btn.dataset.c2Idx)]);
    });
  }

  function renderCloud2View() {
    const pubStr = state.cloud2PublishedAt ? fmtBaghdadTime(Date.parse(state.cloud2PublishedAt)) : '';
    const switchBar = `
      <div class="portal-switch-bar">
        <button type="button" class="portal-switch-btn" id="mob-switch-c1">📦 موقف الصيدلة</button>
        <button type="button" class="portal-switch-btn active-c2" id="mob-switch-c2">📈 الصرف الفعلي</button>
      </div>
    `;

    if (state.cloud2Loading && !state.cloud2Data) {
      return switchBar + '<div class="card empty-state">جاري تحميل إحصائيات الصرف الفعلي وتقارير المؤسسات...</div>';
    }
    if (state.cloud2Error && !state.cloud2Data) {
      return switchBar + `
        <div class="card empty-state">
          <div style="font-weight:900;color:var(--warn);margin-bottom:6px;">لا توجد بيانات صرف منشورة بعد</div>
          <div style="font-size:12px;margin-bottom:12px;">${escapeHtml(state.cloud2Error)}</div>
          <button type="button" class="btn btn-primary" id="mob-c2-retry">إعادة التحقق</button>
        </div>
      `;
    }

    const m = (state.cloud2Data && state.cloud2Data.meta) || {};
    const c2Years = Array.from(new Set(((state.cloud2Data && state.cloud2Data.items) || []).map((x) => String(x.year || '').trim()).filter(Boolean))).sort().reverse();
    return `
      ${switchBar}
      ${state.cloud2Offline ? '<div class="offline-banner">⚠ وضع عدم الاتصال — يتم عرض آخر نسخة محفوظة محلياً.</div>' : ''}
      ${pubStr ? `<div style="font-size:11px;color:var(--muted);margin-bottom:8px;text-align:center;">آخر تحديث للإحصائيات: <b>${escapeHtml(pubStr)}</b></div>` : ''}
      <div class="kpi-grid">
        <div class="kpi-card"><div class="kpi-label">إجمالي الدورات</div><div class="kpi-val">${fmtNum(m.totalCycles)}</div><div class="kpi-sub">${fmtNum(m.totalInstitutionsTracked)} مؤسسة</div></div>
        <div class="kpi-card"><div class="kpi-label">قريبة النفاذ (≤30 ي)</div><div class="kpi-val c-err">${fmtNum(m.nearStockout30d)}</div><div class="kpi-sub">نفدت: ${fmtNum(m.stockedOutCycles)}</div></div>
        <div class="kpi-card"><div class="kpi-label">فروقات استلام</div><div class="kpi-val c-warn">${fmtNum(m.discrepancyCount)}</div><div class="kpi-sub">عن المحصص</div></div>
      </div>
      <div class="chips" style="margin-bottom:10px;">
        <button type="button" class="chip${state.cloud2Filter === 'all' ? ' active' : ''}" data-c2-filter="all">الكل (${fmtNum(m.totalCycles)})</button>
        <button type="button" class="chip${state.cloud2Filter === 'urgent' ? ' active' : ''}" data-c2-filter="urgent">قريبة النفاذ (${fmtNum(m.nearStockout30d)})</button>
        <button type="button" class="chip${state.cloud2Filter === 'discrepancy' ? ' active' : ''}" data-c2-filter="discrepancy">فروقات استلام (${fmtNum(m.discrepancyCount)})</button>
        <button type="button" class="chip${state.cloud2Filter === 'institutions' ? ' active' : ''}" data-c2-filter="institutions">المؤسسات (${fmtNum(m.totalInstitutionsTracked)})</button>
      </div>
      <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;">
        <input type="search" id="mob-c2-search" class="search-input" style="margin:0;flex:1;" placeholder="ابحث باسم المؤسسة أو المادة أو الرمز..." value="${escapeHtml(state.cloud2Query)}" autocomplete="off">
        ${c2Years.length > 1 ? `<select id="mob-c2-year" class="search-input" style="width:auto;min-width:96px;margin:0;"><option value="all"${state.cloud2Year === 'all' ? ' selected' : ''}>كل السنوات</option>${c2Years.map((y) => `<option value="${escapeHtml(y)}"${state.cloud2Year === y ? ' selected' : ''}>${escapeHtml(y)}</option>`).join('')}</select>` : ''}
      </div>
      <div id="mob-c2-list-wrap"></div>
    `;
  }

  const ABOUT_DISCLAIMER_FULL = 'هذا التطبيق هو أداة رقمية مساندة غير رسمية وُضعت لتبسيط الرقابة والمتابعة وتوحيد المواقف وتقليل العبء الإداري، ولا يُعدّ وثيقة رسمية ولا يُغني بأي حال عن الكتب والمخاطبات الرسمية أو السجلات المخزنية المعتمدة. جميع الأرقام والمؤشرات المعروضة فيه استرشادية وتخضع للتدقيق والاعتماد وفق السجلات والكتب الرسمية فقط.';
  const ABOUT_DISCLAIMER_SHORT = 'تنويه: هذا التطبيق أداة رقمية مساندة غير رسمية لتبسيط المتابعة والمواقف، ولا يُغني عن المخاطبات والكتب الرسمية المعتمدة.';

  async function openMobileAboutModal() {
    const ov = document.getElementById('mob-about-overlay');
    const body = document.getElementById('mob-about-body');
    if (!ov || !body) return;
    const canMsg = Boolean(observerSession && observerProfile && observerProfile.status === 'approved' && runtimeConfig && runtimeConfig.cloud2Url);
    body.innerHTML = `
      <div class="auth-notice warn" style="line-height:1.75;">
        <strong>⚠ تنويه وإخلاء مسؤولية مهم:</strong><br>${escapeHtml(ABOUT_DISCLAIMER_FULL)}
      </div>
      <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px;font-size:12.5px;line-height:1.75;margin-bottom:10px;">
        <div style="font-weight:900;margin-bottom:4px;">حول التطبيق — الإصدار <span dir="ltr">v2.27.4</span></div>
        <div style="color:var(--muted);">منصة قراءة فقط لمتابعة مؤشرات ومواقف الأدوية والمستلزمات الصحية بشكل ميسّر بعد اعتماد الحساب من إدارة النظام.</div>
      </div>
      <details open style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:10px 12px;font-size:12.5px;line-height:1.75;margin-bottom:10px;">
        <summary style="font-weight:900;cursor:pointer;">📖 دليل الاستخدام السريع</summary>
        <ul style="margin:6px 0 0;padding-right:18px;">
          <li><strong>النافذة الأولى (الموقف المخزني):</strong> تعرض آخر المواد المستلمة ونسب التغطية مع بحث مباشر واختيار سنة الاحتياج.</li>
          <li><strong>النافذة الثانية (موقف المؤسسات):</strong> تعرض تحليلات الصرف الفعلي والتغطية المتوقعة ومؤشرات الشحّ والفروقات.</li>
          <li><strong>التحقق من QR:</strong> لمطابقة الكشوف الورقية رقمياً من الزر العلوي.</li>
          <li><strong>التثبيت على الهاتف:</strong> من Chrome على أندرويد (تثبيت التطبيق)، أو من Safari على آيفون (مشاركة ← إضافة إلى الشاشة الرئيسية).</li>
        </ul>
      </details>
      <div style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:12px;">
        <div style="font-weight:900;font-size:13px;margin-bottom:6px;">✉️ إرسال رسالة أو ملاحظة لإدارة النظام</div>
        ${canMsg ? `
          <form id="mob-support-form">
            <div class="auth-field">
              <label>التصنيف</label>
              <select class="auth-input" id="ms-cat">
                <option value="feedback">ملاحظة عامة</option>
                <option value="issue">مشكلة تقنية</option>
                <option value="suggestion">اقتراح تطوير</option>
              </select>
            </div>
            <div class="auth-field">
              <label>نص الرسالة</label>
              <textarea class="auth-input" id="ms-msg" rows="3" maxlength="1500" required placeholder="اكتب رسالتك هنا — تصل مباشرة إلى لوحة إدارة النظام فقط..."></textarea>
            </div>
            <button type="submit" class="btn btn-primary btn-block auth-btn" id="ms-submit">إرسال الرسالة لإدارة النظام</button>
          </form>
          <div id="ms-history" style="margin-top:10px;"></div>
        ` : `
          <div class="auth-notice warn" style="margin-bottom:0;">تُفعّل خانة مراسلة إدارة النظام تلقائياً بعد تسجيل الدخول وتفعيل حسابك.</div>
        `}
      </div>
    `;
    ov.classList.remove('hidden');

    if (canMsg) {
      const histEl = body.querySelector('#ms-history');
      const loadSent = async () => {
        if (!histEl) return;
        try {
          const rows = await cloud2AuthFetch('/rest/v1/nh_support_messages?select=id,category,message_text,status,created_at&order=created_at.desc&limit=5');
          if (!Array.isArray(rows) || !rows.length) { histEl.innerHTML = ''; return; }
          histEl.innerHTML = `<div style="font-size:11.5px;font-weight:800;color:var(--muted);margin-bottom:4px;">آخر رسائلك المرسلة:</div>` + rows.map((r) => {
            const st = r.status === 'unread' ? 'بانتظار القراءة' : 'تمت القراءة ✓';
            return `<div style="background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:7px 9px;font-size:11.5px;margin-bottom:5px;">
              <div style="display:flex;justify-content:space-between;color:var(--muted);margin-bottom:2px;"><span dir="ltr">${escapeHtml(String(r.created_at || '').slice(0, 10))}</span><span>${st}</span></div>
              <div style="white-space:pre-wrap;">${escapeHtml(r.message_text || '')}</div>
            </div>`;
          }).join('');
        } catch (e) { histEl.innerHTML = ''; }
      };
      loadSent();

      const fSup = body.querySelector('#mob-support-form');
      if (fSup) {
        fSup.onsubmit = async (e) => {
          e.preventDefault();
          const btn = body.querySelector('#ms-submit');
          const cat = body.querySelector('#ms-cat').value;
          const msg = body.querySelector('#ms-msg').value.trim();
          if (msg.length < 3) { showToast('يرجى كتابة نص رسالة واضح (3 أحرف على الأقل)'); return; }
          if (btn) { btn.disabled = true; btn.textContent = 'جاري الإرسال...'; }
          try {
            await cloud2AuthFetch('/rest/v1/rpc/nh_submit_support_message', {
              method: 'POST',
              body: { p_app_kind: 'mobile', p_category: cat, p_message: msg }
            });
            body.querySelector('#ms-msg').value = '';
            showToast('تم إرسال رسالتك إلى إدارة النظام بنجاح ✓');
            await loadSent();
          } catch (err) {
            const m = String((err && err.message) || '');
            if (/nh_submit_support_message|does not exist|schema cache|404/i.test(m)) {
              showToast('خدمة الرسائل قيد التفعيل حالياً من إدارة النظام');
            } else {
              showToast('تعذر الإرسال: ' + translateObsAuthError(m));
            }
          } finally {
            if (btn) { btn.disabled = false; btn.textContent = 'إرسال الرسالة لإدارة النظام'; }
          }
        };
      }
    }
  }

  let obsInqTab = 'send';
  let obsInqInsts = [];
  let obsInqSelectedIds = new Set();
  let obsInqInstSearch = '';

  async function openObserverInquiryModal() {
    const ov = document.getElementById('mob-inquiry-overlay');
    const body = document.getElementById('mob-inquiry-body');
    if (!ov || !body) return;
    if (!(observerSession && observerProfile && observerProfile.status === 'approved' && observerProfile.can_create_inquiry)) {
      showToast('حسابك غير مخوّل حالياً لإنشاء استعلامات مباشرة');
      return;
    }
    ov.classList.remove('hidden');
    const renderInqDrawer = async () => {
      const matNames = [];
      const seenMat = new Set();
      const pushMat = (nm) => {
        const clean = String(nm || '').trim();
        if (clean && !seenMat.has(clean)) { seenMat.add(clean); matNames.push(clean); }
      };
      if (Array.isArray(state.catalogItems)) state.catalogItems.forEach((m) => pushMat(m.name || m.nm));
      if (state.summary && Array.isArray(state.summary.recentArrivals)) state.summary.recentArrivals.forEach((m) => pushMat(m.name));
      if (state.summary && Array.isArray(state.summary.coverageItems)) state.summary.coverageItems.forEach((m) => pushMat(m.name));

      const tabsHtml = `
        <div class="auth-tabs" style="margin-bottom:10px;">
          <button type="button" class="auth-tab${obsInqTab === 'send' ? ' active' : ''}" id="oi-tab-send">إرسال استعلام جديد</button>
          <button type="button" class="auth-tab${obsInqTab === 'mine' ? ' active' : ''}" id="oi-tab-mine">استعلاماتي وردود المؤسسات</button>
        </div>
      `;

      if (obsInqTab === 'send') {
        if (!obsInqInsts.length) {
          body.innerHTML = `${tabsHtml}<div class="empty-state">جاري تحميل قائمة المؤسسات...</div>`;
          try {
            const list = await cloud2AuthFetch('/rest/v1/rpc/nh_list_active_institutions', { method: 'POST', body: {} });
            obsInqInsts = Array.isArray(list) ? list : [];
          } catch (e) { obsInqInsts = []; }
        }
        const q = obsInqInstSearch.trim().toLowerCase();
        const filtered = obsInqInsts.filter((i) => !q || String(i.name || '').toLowerCase().includes(q));
        body.innerHTML = `
          ${tabsHtml}
          <form id="oi-form">
            <div class="auth-field">
              <label>اسم المادة (مع اقتراح تلقائي)</label>
              <input type="text" class="auth-input" id="oi-mat" list="oi-mat-list" required placeholder="ابدأ بكتابة اسم المادة...">
              <datalist id="oi-mat-list">${matNames.slice(0, 350).map((n) => `<option value="${escapeHtml(n)}">`).join('')}</datalist>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
              <div class="auth-field"><label>الوحدة (اختياري)</label><input type="text" class="auth-input" id="oi-unit" placeholder="علبة / فيال"></div>
              <div class="auth-field"><label>الرمز (اختياري)</label><input type="text" class="auth-input ltr" id="oi-code"></div>
            </div>
            <div class="auth-field">
              <label>نوع الاستعلام</label>
              <select class="auth-input" id="oi-src">
                <option value="stock_check">جرد الرصيد الحالي (بدون كمية تحصيص)</option>
                <option value="allocation">تأكيد استلام تحصيص</option>
                <option value="purchase">تأكيد استلام مشتريات</option>
                <option value="transfer">تأكيد استلام مناقلة</option>
              </select>
            </div>
            <div class="auth-field">
              <label>ملاحظة للمؤسسة (اختياري)</label>
              <input type="text" class="auth-input" id="oi-note" placeholder="أي توضيح للمخول">
            </div>
            <div class="auth-field">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
                <label style="margin:0;">المؤسسات (<span id="oi-cnt">${obsInqSelectedIds.size}</span>)</label>
                <button type="button" class="btn btn-secondary" id="oi-clr" style="padding:3px 8px;font-size:11px;">مسح التحديد</button>
              </div>
              <input type="search" class="auth-input" id="oi-search" placeholder="بحث في أسماء المؤسسات..." value="${escapeHtml(obsInqInstSearch)}" style="margin-bottom:6px;">
              <div id="oi-inst-list" style="max-height:175px;overflow-y:auto;border:1px solid var(--border);border-radius:10px;padding:4px 8px;background:var(--surface-2);">
                ${filtered.length ? filtered.map((i) => `<label style="display:flex;align-items:center;gap:8px;padding:6px 2px;border-bottom:1px solid var(--border);font-size:12.5px;cursor:pointer;"><input type="checkbox" class="oi-chk" value="${escapeHtml(i.id)}"${obsInqSelectedIds.has(i.id) ? ' checked' : ''}><span>${escapeHtml(i.name)}</span></label>`).join('') : '<div style="padding:10px;font-size:12px;color:var(--muted);text-align:center;">لا توجد مؤسسات مطابقة.</div>'}
              </div>
            </div>
            <button type="submit" class="btn btn-primary btn-block auth-btn" id="oi-submit">إرسال الاستعلام للمؤسسات المحددة</button>
            <div style="font-size:11px;color:var(--muted);margin-top:6px;text-align:center;">تُدمج الردود تلقائياً في إحصائيات لوحة المدير وتقارير Excel.</div>
          </form>
        `;
        body.querySelector('#oi-tab-send').onclick = () => { obsInqTab = 'send'; renderInqDrawer(); };
        body.querySelector('#oi-tab-mine').onclick = () => { obsInqTab = 'mine'; renderInqDrawer(); };
        const bindChks = () => {
          body.querySelectorAll('.oi-chk').forEach((c) => {
            c.onchange = () => {
              if (c.checked) obsInqSelectedIds.add(c.value);
              else obsInqSelectedIds.delete(c.value);
              const cnt = body.querySelector('#oi-cnt');
              if (cnt) cnt.textContent = obsInqSelectedIds.size;
            };
          });
        };
        bindChks();
        const sInp = body.querySelector('#oi-search');
        if (sInp) sInp.oninput = () => {
          obsInqInstSearch = sInp.value;
          const q2 = obsInqInstSearch.trim().toLowerCase();
          const f2 = obsInqInsts.filter((i) => !q2 || String(i.name || '').toLowerCase().includes(q2));
          const listEl = body.querySelector('#oi-inst-list');
          if (listEl) {
            listEl.innerHTML = f2.length ? f2.map((i) => `<label style="display:flex;align-items:center;gap:8px;padding:6px 2px;border-bottom:1px solid var(--border);font-size:12.5px;cursor:pointer;"><input type="checkbox" class="oi-chk" value="${escapeHtml(i.id)}"${obsInqSelectedIds.has(i.id) ? ' checked' : ''}><span>${escapeHtml(i.name)}</span></label>`).join('') : '<div style="padding:10px;font-size:12px;color:var(--muted);text-align:center;">لا توجد مؤسسات مطابقة.</div>';
            bindChks();
          }
        };
        const clr = body.querySelector('#oi-clr');
        if (clr) clr.onclick = () => { obsInqSelectedIds.clear(); renderInqDrawer(); };
        const frm = body.querySelector('#oi-form');
        if (frm) frm.onsubmit = async (e) => {
          e.preventDefault();
          if (!obsInqSelectedIds.size) { showToast('يرجى اختيار مؤسسة واحدة على الأقل'); return; }
          const mat = body.querySelector('#oi-mat').value.trim();
          const btn = body.querySelector('#oi-submit');
          btn.disabled = true; btn.textContent = 'جاري الإرسال...';
          try {
            const res = await cloud2AuthFetch('/rest/v1/rpc/nh_observer_create_inquiry', {
              method: 'POST',
              body: {
                p_institution_ids: Array.from(obsInqSelectedIds),
                p_material_name: mat,
                p_material_code: body.querySelector('#oi-code').value.trim(),
                p_unit: body.querySelector('#oi-unit').value.trim(),
                p_source_type: body.querySelector('#oi-src').value,
                p_prompt_note: body.querySelector('#oi-note').value.trim(),
                p_year: String(new Date().getFullYear())
              }
            });
            obsInqSelectedIds.clear();
            showToast(`تم إرسال الاستعلام إلى ${(res && res.createdCount) || 0} مؤسسة ✓`);
            obsInqTab = 'mine';
            renderInqDrawer();
          } catch (err) {
            const m = String((err && err.message) || '');
            if (/nh_observer_create_inquiry|does not exist|schema cache|404/i.test(m)) {
              showToast('ميزة الاستعلام المباشر قيد التفعيل من إدارة النظام');
            } else {
              showToast('تعذر الإرسال: ' + translateObsAuthError(m));
            }
            btn.disabled = false; btn.textContent = 'إرسال الاستعلام للمؤسسات المحددة';
          }
        };
      } else {
        body.innerHTML = `${tabsHtml}<div class="empty-state">جاري تحميل استعلاماتك...</div>`;
        body.querySelector('#oi-tab-send').onclick = () => { obsInqTab = 'send'; renderInqDrawer(); };
        body.querySelector('#oi-tab-mine').onclick = () => { obsInqTab = 'mine'; renderInqDrawer(); };
        try {
          const r = await cloud2AuthFetch('/rest/v1/rpc/nh_get_my_dispatched_inquiries', { method: 'POST', body: {} });
          const items = (r && Array.isArray(r.items)) ? r.items : [];
          body.innerHTML = `
            ${tabsHtml}
            ${items.length ? items.map((it) => {
              const answered = it.status === 'answered' || it.reported_qty != null;
              return `<div style="background:var(--surface-2);border:1px solid var(--border);border-radius:12px;padding:10px;margin-bottom:8px;font-size:12.5px;">
                <div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                  <strong>${escapeHtml(it.material_name || '')}</strong>
                  <span class="ro-pill" style="background:${answered ? 'var(--ok-soft)' : 'var(--warn-soft)'};color:${answered ? 'var(--ok)' : 'var(--warn)'};">${answered ? 'تم الرد ✓' : 'بانتظار رد المؤسسة'}</span>
                </div>
                <div style="font-size:11.5px;color:var(--muted);margin-top:2px;">${escapeHtml(it.institution_name || '')} • <span dir="ltr">${escapeHtml(String(it.sent_at || '').slice(0, 10))}</span></div>
                ${answered ? `<div style="margin-top:5px;color:var(--ok);line-height:1.6;">
                  الكمية المبلّغ عنها: <b>${fmtNum(it.reported_qty)}</b> ${escapeHtml(it.unit || '')}
                  ${Number(it.opening_stock_qty) > 0 ? ` • رصيد سابق: <b>${fmtNum(it.opening_stock_qty)}</b>` : ''}
                  ${Number(it.transferred_out_qty) > 0 ? ` • مناقلة صادرة: <b>${fmtNum(it.transferred_out_qty)}</b>` : ''}
                  ${Number(it.transferred_in_qty) > 0 ? ` • مناقلة واردة: <b>${fmtNum(it.transferred_in_qty)}</b>` : ''}
                  ${Number(it.damaged_or_expired_qty) > 0 ? ` • تالف: <b>${fmtNum(it.damaged_or_expired_qty)}</b>` : ''}
                  <br><span style="font-size:11px;color:var(--muted);">المخول: ${escapeHtml(it.rep_full_name || '')} (${escapeHtml(it.event_date || '')})${it.response_notes ? ` — ${escapeHtml(it.response_notes)}` : ''}</span>
                </div>` : ''}
              </div>`;
            }).join('') : '<div class="empty-state">لم ترسل أي استعلامات بعد.</div>'}
          `;
          body.querySelector('#oi-tab-send').onclick = () => { obsInqTab = 'send'; renderInqDrawer(); };
          body.querySelector('#oi-tab-mine').onclick = () => { obsInqTab = 'mine'; renderInqDrawer(); };
        } catch (err) {
          body.innerHTML = `${tabsHtml}<div class="auth-notice warn">تعذر جلب الاستعلامات — تأكد من تفعيل تحديث النظام في السحابة.</div>`;
          body.querySelector('#oi-tab-send').onclick = () => { obsInqTab = 'send'; renderInqDrawer(); };
          body.querySelector('#oi-tab-mine').onclick = () => { obsInqTab = 'mine'; renderInqDrawer(); };
        }
      }
    };
    renderInqDrawer();
  }

  function renderObserverAuthView() {
    if (obsAuthLoading) {
      return '<div class="card empty-state">جاري التحقق من حالة حساب المراقب...</div>';
    }
    const errHtml = obsAuthError ? `<div class="auth-notice err">${escapeHtml(obsAuthError)}</div>` : '';
    if (!observerSession) {
      const tabs = `
        <div class="auth-tabs">
          <button type="button" class="auth-tab${obsAuthTab === 'login' ? ' active' : ''}" id="obs-tab-login">تسجيل الدخول</button>
          <button type="button" class="auth-tab${obsAuthTab === 'register' ? ' active' : ''}" id="obs-tab-register">إنشاء حساب جديد</button>
        </div>
      `;
      if (obsAuthTab === 'login') {
        return `
          <div class="card" style="max-width:480px;margin:10px auto;">
            <div style="text-align:center;margin-bottom:12px;">
              <img src="./assets/icon-192.png?v=20261227e" alt="شعار صحة نينوى" style="width:60px;height:60px;border-radius:16px;border:2px solid rgba(245,200,76,0.65);margin-bottom:8px;">
              <div style="font-size:15.5px;font-weight:900;">بوابة المتابعة — تسجيل الدخول</div>
              <div style="font-size:11.5px;color:var(--muted);">مفتوح للتسجيل للجميع — وتُفعّل المشاهدة مباشرة بعد تفعيل الحساب من إدارة النظام (قسم الصيدلة)</div>
            </div>
            ${errHtml}
            ${tabs}
            <form id="obs-form-login">
              <div class="auth-field">
                <label>اسم المستخدم أو البريد الإلكتروني</label>
                <input type="text" class="auth-input ltr" id="obs-login-user" required autocomplete="username" placeholder="مثال: ahmed_audit">
              </div>
              <div class="auth-field">
                <label>كلمة المرور</label>
                <input type="password" class="auth-input ltr" id="obs-login-pass" required autocomplete="current-password">
              </div>
              <button type="submit" class="btn btn-primary btn-block auth-btn">دخول إلى البوابة</button>
            </form>
            <div class="auth-notice warn" style="margin-top:12px;margin-bottom:8px;font-size:11.5px;line-height:1.65;">${escapeHtml(ABOUT_DISCLAIMER_SHORT)}</div>
            <button type="button" class="btn btn-secondary btn-block" id="obs-auth-about-btn">ℹ️ حول التطبيق وإخلاء المسؤولية ودليل الاستخدام</button>
          </div>
        `;
      }
      return `
        <div class="card" style="max-width:480px;margin:10px auto;">
          ${errHtml}
          ${tabs}
          <div class="auth-notice ok">أنشئ حسابك الشخصي مباشرة — بعد التسجيل يتم تفعيل الحساب من إدارة النظام (قسم الصيدلة).</div>
          <form id="obs-form-register">
            <div class="auth-field"><label>الاسم الثلاثي الكامل</label><input type="text" class="auth-input" id="obs-reg-name" required></div>
            <div class="auth-field"><label>القسم / الشعبة / الجهة (اختياري)</label><input type="text" class="auth-input" id="obs-reg-dept" placeholder="مثال: قسم التفتيش / مكتب المدير العام"></div>
            <div class="auth-field"><label>الصفة الوظيفية (اختياري)</label><input type="text" class="auth-input" id="obs-reg-job"></div>
            <div class="auth-field"><label>رقم الهاتف (اختياري)</label><input type="tel" class="auth-input ltr" id="obs-reg-phone"></div>
            <div class="auth-field"><label>اسم المستخدم (إنجليزي بدون مسافات)</label><input type="text" class="auth-input ltr" id="obs-reg-user" required placeholder="مثال: ali_insp"></div>
            <div class="auth-field"><label>كلمة المرور (6 أحرف على الأقل)</label><input type="password" class="auth-input ltr" id="obs-reg-pass" minlength="6" required></div>
            <button type="submit" class="btn btn-primary btn-block auth-btn">إنشاء الحساب وإرساله للموافقة</button>
          </form>
          <div class="auth-notice warn" style="margin-top:12px;margin-bottom:8px;font-size:11.5px;line-height:1.65;">${escapeHtml(ABOUT_DISCLAIMER_SHORT)}</div>
          <button type="button" class="btn btn-secondary btn-block" id="obs-auth-about-btn">ℹ️ حول التطبيق وإخلاء المسؤولية ودليل الاستخدام</button>
        </div>
      `;
    }

    if (!observerProfile) {
      return `
        <div class="card" style="max-width:480px;margin:10px auto;">
          ${errHtml}
          <div class="auth-notice warn">حسابك مسجل الدخول لكن لم يكتمل إرسال طلب الاعتماد — أدخل بياناتك أدناه لإرساله للموافقة.</div>
          <form id="obs-form-link">
            <div class="auth-field"><label>الاسم الثلاثي الكامل</label><input type="text" class="auth-input" id="obs-lk-name" required></div>
            <div class="auth-field"><label>القسم / الجهة (اختياري)</label><input type="text" class="auth-input" id="obs-lk-dept"></div>
            <div class="auth-field"><label>الصفة الوظيفية (اختياري)</label><input type="text" class="auth-input" id="obs-lk-job"></div>
            <div class="auth-field"><label>رقم الهاتف (اختياري)</label><input type="tel" class="auth-input ltr" id="obs-lk-phone"></div>
            <button type="submit" class="btn btn-primary btn-block auth-btn">إرسال طلب الاعتماد</button>
          </form>
          <button type="button" class="btn btn-danger btn-block" id="obs-pending-logout">تسجيل الخروج</button>
        </div>
      `;
    }

    const stTxt = observerProfile.status === 'pending'
      ? 'جاري تفعيل الحساب من إدارة النظام (قسم الصيدلة)'
      : (observerProfile.status === 'suspended' ? 'تم تجميد هذا الحساب مؤقتاً من الإدارة' : 'تم رفض طلب الانضمام');
    const stCls = observerProfile.status === 'pending' ? 'warn' : 'err';
    return `
      <div class="card" style="max-width:480px;margin:10px auto;">
        ${errHtml}
        <div class="auth-notice ${stCls}">${stTxt}</div>
        <div style="font-size:13px;color:var(--muted);margin-bottom:10px;">
          الاسم: <b>${escapeHtml(observerProfile.full_name)}</b><br>
          ${observerProfile.department ? `الجهة: <b>${escapeHtml(observerProfile.department)}</b>` : ''}
        </div>
        <button type="button" class="btn btn-primary btn-block auth-btn" id="obs-check-approval">تحديث حالة الاعتماد</button>
        <button type="button" class="btn btn-danger btn-block" id="obs-pending-logout">تسجيل الخروج</button>
      </div>
    `;
  }

  function bindObserverAuthEvents() {
    const obsAboutBtn = document.getElementById('obs-auth-about-btn');
    if (obsAboutBtn) obsAboutBtn.onclick = openMobileAboutModal;
    const tLog = document.getElementById('obs-tab-login');
    const tReg = document.getElementById('obs-tab-register');
    if (tLog) tLog.onclick = () => { obsAuthTab = 'login'; obsAuthError = ''; render(); };
    if (tReg) tReg.onclick = () => { obsAuthTab = 'register'; obsAuthError = ''; render(); };

    const fLog = document.getElementById('obs-form-login');
    if (fLog) {
      fLog.onsubmit = async (e) => {
        e.preventDefault();
        const email = normalizeObsEmail(document.getElementById('obs-login-user').value);
        const password = document.getElementById('obs-login-pass').value;
        if (!email) { obsAuthError = 'يرجى إدخال اسم مستخدم صالح.'; render(); return; }
        const btn = fLog.querySelector('button[type="submit"]');
        if (btn) { btn.disabled = true; btn.textContent = 'جاري الدخول...'; }
        try {
          const res = await cloud2AuthFetch('/auth/v1/token?grant_type=password', {
            method: 'POST',
            authToken: runtimeConfig.cloud2AnonKey,
            body: { email, password }
          });
          saveObserverSession(res);
          obsAuthError = '';
          await loadObserverProfileAndBoot();
        } catch (err) {
          obsAuthError = translateObsAuthError(err.message);
          render();
        }
      };
    }

    const fReg = document.getElementById('obs-form-register');
    if (fReg) {
      fReg.onsubmit = async (e) => {
        e.preventDefault();
        const fullName = document.getElementById('obs-reg-name').value.trim();
        const dept = document.getElementById('obs-reg-dept').value.trim();
        const job = document.getElementById('obs-reg-job').value.trim();
        const phone = document.getElementById('obs-reg-phone').value.trim();
        const email = normalizeObsEmail(document.getElementById('obs-reg-user').value);
        const password = document.getElementById('obs-reg-pass').value;
        if (!email) { obsAuthError = 'يرجى إدخال اسم مستخدم إنجليزي صالح بدون مسافات.'; render(); return; }
        const btn = fReg.querySelector('button[type="submit"]');
        if (btn) { btn.disabled = true; btn.textContent = 'جاري إنشاء الحساب...'; }
        try {
          const regMeta = { full_name: fullName, department: dept, job_title: job, phone, email };
          safeSetLS(OBS_PENDING_REG_KEY, JSON.stringify(regMeta));
          const su = await cloud2AuthFetch('/auth/v1/signup', {
            method: 'POST',
            authToken: runtimeConfig.cloud2AnonKey,
            body: { email, password }
          });
          let activeSess = (su && su.access_token) ? su : null;
          if (!activeSess) {
            try {
              activeSess = await cloud2AuthFetch('/auth/v1/token?grant_type=password', {
                method: 'POST',
                authToken: runtimeConfig.cloud2AnonKey,
                body: { email, password }
              });
            } catch (e2) {}
          }
          if (activeSess && activeSess.access_token) {
            saveObserverSession(activeSess);
            await completePendingObserverRegistration();
            showToast('تم إرسال طلبك بنجاح بانتظار موافقة المدير ✓');
            await loadObserverProfileAndBoot();
          } else {
            obsAuthTab = 'login';
            obsAuthError = 'تم إنشاء الحساب — سجّل الدخول الآن لإكمال إرسال الطلب.';
            render();
          }
        } catch (err) {
          obsAuthError = translateObsAuthError(err.message);
          render();
        }
      };
    }

    const fLk = document.getElementById('obs-form-link');
    if (fLk) {
      fLk.onsubmit = async (e) => {
        e.preventDefault();
        const btn = fLk.querySelector('button[type="submit"]');
        if (btn) { btn.disabled = true; btn.textContent = 'جاري الإرسال...'; }
        try {
          await cloud2AuthFetch('/rest/v1/rpc/nh_register_observer_profile', {
            method: 'POST',
            body: {
              p_join_code: '',
              p_full_name: document.getElementById('obs-lk-name').value.trim(),
              p_department: document.getElementById('obs-lk-dept').value.trim(),
              p_job_title: document.getElementById('obs-lk-job').value.trim(),
              p_phone: document.getElementById('obs-lk-phone').value.trim(),
              p_email: (observerSession && observerSession.user && observerSession.user.email) || ''
            }
          });
          showToast('تم إرسال طلب الاعتماد بنجاح ✓');
          await loadObserverProfileAndBoot();
        } catch (err) {
          obsAuthError = translateObsAuthError(err.message);
          render();
        }
      };
    }

    const bChk = document.getElementById('obs-check-approval');
    if (bChk) bChk.onclick = () => loadObserverProfileAndBoot();
    const bOut = document.getElementById('obs-pending-logout');
    if (bOut) bOut.onclick = observerSignOut;
  }

  function render() {
    const main = document.getElementById('mob-main');
    if (!main) return;

    const bottomNav = document.querySelector('.bottom-nav');
    const portalBtn = document.getElementById('mob-portal-btn');
    const logoutBtn = document.getElementById('mob-logout-btn');
    const inqBtn = document.getElementById('mob-inquiry-btn');
    const settingsBtn = document.getElementById('mob-settings-btn');
    if (settingsBtn) {
      settingsBtn.classList.toggle('hidden', requiresObserverAuth());
    }
    if (logoutBtn) {
      logoutBtn.classList.toggle('hidden', !(requiresObserverAuth() && observerSession));
    }
    if (inqBtn) {
      const canInq = Boolean(observerSession && observerProfile && observerProfile.status === 'approved' && observerProfile.can_create_inquiry);
      inqBtn.classList.toggle('hidden', !canInq);
    }

    if (requiresObserverAuth() && !isObserverApproved()) {
      if (bottomNav) bottomNav.classList.add('hidden');
      if (portalBtn) portalBtn.classList.add('hidden');
      updateHeader();
      main.innerHTML = renderObserverAuthView();
      bindObserverAuthEvents();
      return;
    }

    if (bottomNav) {
      bottomNav.classList.toggle('hidden', state.portal !== 'cloud1');
    }
    if (portalBtn) {
      portalBtn.classList.toggle('hidden', !(hasCloud2Config() && state.portal !== 'hub'));
    }

    if (state.portal === 'hub' && hasCloud2Config()) {
      main.innerHTML = renderPortalHub();
      const b1 = document.getElementById('mob-enter-cloud1');
      if (b1) b1.onclick = () => openPortal('cloud1', false);
      const b2 = document.getElementById('mob-enter-cloud2');
      if (b2) b2.onclick = () => openPortal('cloud2', false);
      const instInstallBtn = document.getElementById('mob-install-btn');
      if (instInstallBtn) {
        instInstallBtn.onclick = async () => {
          if (!deferredInstallPrompt) return;
          try { deferredInstallPrompt.prompt(); await deferredInstallPrompt.userChoice; } catch (e) {}
          deferredInstallPrompt = null;
          safeSetLS(INSTALL_DISMISS_KEY, '1');
          render();
        };
      }
      const instDismissBtn = document.getElementById('mob-install-dismiss');
      if (instDismissBtn) {
        instDismissBtn.onclick = () => {
          safeSetLS(INSTALL_DISMISS_KEY, '1');
          const b = document.getElementById('mob-install-banner');
          if (b) b.remove();
        };
      }
      return;
    }

    if (state.portal === 'cloud2' && hasCloud2Config()) {
      main.innerHTML = renderCloud2View();
      const sw1 = document.getElementById('mob-switch-c1');
      if (sw1) sw1.onclick = () => openPortal('cloud1', false);
      const rBtn = document.getElementById('mob-c2-retry');
      if (rBtn) rBtn.onclick = loadCloud2Analytics;
      document.querySelectorAll('[data-c2-filter]').forEach((btn) => {
        btn.onclick = () => { state.cloud2Filter = btn.dataset.c2Filter; render(); };
      });
      const c2Inp = document.getElementById('mob-c2-search');
      if (c2Inp) {
        c2Inp.addEventListener('input', () => {
          state.cloud2Query = c2Inp.value;
          state.cloud2Limit = 40;
          renderCloud2ListOnly();
        });
      }
      const c2Yr = document.getElementById('mob-c2-year');
      if (c2Yr) {
        c2Yr.onchange = () => {
          state.cloud2Year = c2Yr.value;
          state.cloud2Limit = 40;
          renderCloud2ListOnly();
        };
      }
      renderCloud2ListOnly();
      return;
    }

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === state.tab);
    });

    if (state.loading && !state.summary) {
      main.innerHTML = '<div class="card empty-state">جاري تحميل مؤشرات المتابعة...</div>';
      return;
    }
    if (state.error && !state.summary) {
      main.innerHTML = `
        <div class="card empty-state">
          <div style="font-weight:900;color:var(--err);margin-bottom:6px;">تعذر جلب بيانات المتابعة</div>
          <div style="font-size:12px;margin-bottom:12px;">${escapeHtml(state.error)}</div>
          <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" id="mob-retry-btn">إعادة المحاولة</button>
            <button type="button" class="btn btn-secondary" id="mob-open-cfg-err-btn">إعدادات الاتصال</button>
          </div>
        </div>
      `;
      const retry = document.getElementById('mob-retry-btn');
      if (retry) retry.onclick = loadSummary;
      const openCfg = document.getElementById('mob-open-cfg-err-btn');
      if (openCfg) openCfg.onclick = () => openSettings('');
      return;
    }

    if (state.tab === 'home') {
      main.innerHTML = renderHome();
      renderHomeCoverageListOnly();
    } else if (state.tab === 'institutions') {
      main.innerHTML = renderInstitutions();
      if (state.selectedInst) renderInstDetailMaterialsOnly();
      else renderInstListOnly();
    } else if (state.tab === 'expiry') {
      main.innerHTML = renderExpiryAndReserve();
    } else {
      main.innerHTML = renderAlerts();
      renderAlertsListOnly();
    }

    bindDynamicEvents();
  }

  function openSettings(hintMsg) {
    const cfg = getEffectiveConfig();
    const ov = document.getElementById('mob-settings-overlay');
    const wasHidden = ov && ov.classList.contains('hidden');
    const modeSel = document.getElementById('mob-mode-select');
    const urlInp = document.getElementById('mob-sb-url');
    const keyInp = document.getElementById('mob-sb-key');
    const hintEl = document.getElementById('mob-settings-hint');
    if (modeSel) modeSel.value = cfg.mode || 'auto';
    if (urlInp) urlInp.value = cfg.url || '';
    if (keyInp) {
      if (cfg.fromPreset) {
        keyInp.value = '';
        keyInp.placeholder = 'مُعدّ تلقائياً للنشر السحابي (اتركه فارغاً للإبقاء عليه)';
      } else {
        keyInp.value = cfg.anonKey || '';
        keyInp.placeholder = 'eyJhbGci...';
      }
    }
    if (hintEl) {
      hintEl.textContent = (typeof hintMsg === 'string' && hintMsg)
        ? hintMsg
        : (cfg.fromPreset ? 'متصل تلقائياً بالخدمة السحابية للقراءة فقط.' : '');
    }
    if (ov) ov.classList.remove('hidden');
    if (wasHidden) {
      try {
        if (window.history && window.history.pushState) {
          window.history.pushState({ mobOverlay: 'settings' }, '');
        }
      } catch (e) {}
    }
  }

  function closeSettings(fromPopState) {
    const ov = document.getElementById('mob-settings-overlay');
    if (!ov || ov.classList.contains('hidden')) return;
    ov.classList.add('hidden');
    if (!fromPopState && window.history && window.history.state && window.history.state.mobOverlay === 'settings') {
      try { window.history.back(); } catch (e) {}
    }
  }

  function applyTheme(dark) {
    document.documentElement.classList.toggle('dark', !!dark);
    safeSetLS(THEME_KEY, dark ? 'dark' : 'light');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', dark ? '#020617' : '#0f2942');
  }

  async function init() {
    const savedTheme = safeGetLS(THEME_KEY);
    if (savedTheme === 'dark') applyTheme(true);

    const needsKeyPrompt = absorbHashConfig();

    window.addEventListener('beforeinstallprompt', (e) => {
      try { e.preventDefault(); } catch (err) {}
      deferredInstallPrompt = e;
      if (state.summary) render();
    });

    window.addEventListener('popstate', () => {
      const detailOv = document.getElementById('mob-detail-overlay');
      if (detailOv && !detailOv.classList.contains('hidden')) {
        closeMaterialDetail(true);
        return;
      }
      const settingsOv = document.getElementById('mob-settings-overlay');
      if (settingsOv && !settingsOv.classList.contains('hidden')) {
        closeSettings(true);
        return;
      }
      if (state.tab === 'institutions' && state.selectedInst) {
        state.selectedInst = '';
        state.instSummary = null;
        state.instMatQuery = '';
        render();
        loadInstitutionsList();
        return;
      }
      if (hasCloud2Config() && state.portal !== 'hub') {
        openPortal('hub', true);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      const detailOv = document.getElementById('mob-detail-overlay');
      if (detailOv && !detailOv.classList.contains('hidden')) {
        closeMaterialDetail(false);
        return;
      }
      const settingsOv = document.getElementById('mob-settings-overlay');
      if (settingsOv && !settingsOv.classList.contains('hidden')) {
        closeSettings(false);
      }
    });

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.dataset.tab;
        if (!nextTab) return;
        state.tab = nextTab;
        render();
        if (nextTab === 'home') loadHomeCoverage(false, true);
        else if (nextTab === 'institutions') {
          if (state.selectedInst) loadInstitutionDetail(state.selectedInst, false);
          else loadInstitutionsList();
        } else if (nextTab === 'alerts') loadAlerts(false);
      });
    });

    const logoutTopBtn = document.getElementById('mob-logout-btn');
    if (logoutTopBtn) {
      logoutTopBtn.onclick = observerSignOut;
    }

    const portalTopBtn = document.getElementById('mob-portal-btn');
    if (portalTopBtn) {
      portalTopBtn.onclick = () => openPortal('hub', false);
    }

    const refBtn = document.getElementById('mob-refresh-btn');
    if (refBtn) {
      refBtn.onclick = () => {
        if (requiresObserverAuth() && !isObserverApproved()) {
          if (observerSession) loadObserverProfileAndBoot();
          return;
        }
        showToast('جاري التحديث...');
        if (state.portal === 'cloud2') {
          loadCloud2Analytics();
        } else if (state.portal === 'hub') {
          if (!state.loading) loadSummary();
          loadCloud2Analytics();
        } else if (!state.loading) {
          loadSummary();
        }
      };
    }

    const thBtn = document.getElementById('mob-theme-btn');
    if (thBtn) thBtn.onclick = () => applyTheme(!document.documentElement.classList.contains('dark'));

    const cfgBtn = document.getElementById('mob-settings-btn');
    if (cfgBtn) cfgBtn.onclick = () => openSettings('');

    const closeBtn = document.getElementById('mob-settings-close');
    if (closeBtn) closeBtn.onclick = () => closeSettings(false);

    const ov = document.getElementById('mob-settings-overlay');
    if (ov) ov.onclick = (e) => { if (e.target === ov) closeSettings(false); };

    const detailClose = document.getElementById('mob-detail-close');
    if (detailClose) detailClose.onclick = () => closeMaterialDetail(false);

    const detailOv = document.getElementById('mob-detail-overlay');
    if (detailOv) detailOv.onclick = (e) => { if (e.target === detailOv) closeMaterialDetail(false); };

    const detailShare = document.getElementById('mob-detail-share-btn');
    if (detailShare) {
      detailShare.onclick = () => {
        if (state.detailItem) {
          const text = state.detailItem._isCloud2
            ? buildCloud2ShareText(state.detailItem._c2Raw)
            : buildMaterialShareText(state.detailItem);
          shareSummaryText(state.detailItem.name || state.detailItem.code, text);
        }
      };
    }

    // v2.21.0: QR Dispatch Voucher Verifier (exact NH-V1 FNV-1a checksum match!)
    let qrCamStream = null;
    let qrScanTimer = null;

    function stopQrCamera() {
      if (qrScanTimer) { clearInterval(qrScanTimer); qrScanTimer = null; }
      if (qrCamStream) {
        try { qrCamStream.getTracks().forEach(t => t.stop()); } catch (e) {}
        qrCamStream = null;
      }
      const wrap = document.getElementById('mob-qr-cam-wrap');
      if (wrap) wrap.classList.add('hidden');
    }

    function verifyDispatchQrText(raw) {
      const txt = String(raw || '').trim();
      const resEl = document.getElementById('mob-qr-result');
      if (!txt) {
        if (resEl) resEl.innerHTML = '<div class="sub-item" style="color:var(--warn);">يرجى مسح أو لصق نص رمز QR أولاً.</div>';
        return { valid: false };
      }
      const parts = txt.split('|');
      const map = {};
      parts.slice(1).forEach(seg => {
        const idx = seg.indexOf(':');
        if (idx > 0) map[seg.slice(0, idx)] = seg.slice(idx + 1);
      });
      if (parts[0] !== 'NH-V1' || !map.NO || !map.CHK) {
        if (resEl) resEl.innerHTML = '<div class="sub-item" style="color:var(--err);font-weight:800;">⚠ رمز غير معروف أو غير صادر عن نظام دائرة صحة نينوى (NH-V1).</div>';
        return { valid: false };
      }
      const sigBase = `${map.NO}|${map.INST || ''}|${map.YR || ''}|${map.ITEMS || 0}|${map.QTY || 0}|${map.DATE || ''}`;
      let hVal = 2166136261;
      for (let hi = 0; hi < sigBase.length; hi++) {
        hVal ^= sigBase.charCodeAt(hi);
        hVal = Math.imul(hVal, 16777619) >>> 0;
      }
      const expectedChk = hVal.toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
      const valid = expectedChk === String(map.CHK).trim().toUpperCase();
      if (resEl) {
        resEl.innerHTML = valid
          ? `<div class="card" style="border:1.5px solid #16a34a;margin:0;background:rgba(22,163,74,0.08);">
               <div style="font-weight:900;color:#15803d;margin-bottom:6px;">✅ كشف رسمي سليم وموثّق</div>
               <div style="font-size:12px;line-height:1.7;">
                 <div><b>رقم الكشف:</b> <span dir="ltr">${escapeHtml(map.NO)}</span></div>
                 <div><b>المؤسسة:</b> ${escapeHtml(map.INST || '-')}</div>
                 <div><b>التاريخ:</b> <span dir="ltr">${escapeHtml(map.DATE || '-')}</span> | <b>السنة:</b> ${escapeHtml(map.YR || '-')}</div>
                 <div><b>عدد المواد:</b> ${escapeHtml(map.ITEMS || '0')} | <b>إجمالي الكمية:</b> ${escapeHtml(map.QTY || '0')}</div>
                 ${map.BY ? `<div><b>بواسطة:</b> ${escapeHtml(map.BY)}</div>` : ''}
                 <div><b>رمز التحقق:</b> <span dir="ltr" style="font-family:monospace;">${escapeHtml(expectedChk)}</span></div>
               </div>
             </div>`
          : `<div class="card" style="border:1.5px solid #dc2626;margin:0;background:rgba(220,38,38,0.08);">
               <div style="font-weight:900;color:#dc2626;">⛔ تحذير: رمز التحقق غير مطابق — قد يكون الكشف معدّلاً أو تالفاً!</div>
               <div style="font-size:11px;margin-top:4px;font-family:monospace;" dir="ltr">Expected: ${escapeHtml(expectedChk)} | Got: ${escapeHtml(map.CHK)}</div>
             </div>`;
      }
      return { valid, expectedChk, data: map };
    }

    const aboutBtn = document.getElementById('mob-about-btn');
    const aboutOv = document.getElementById('mob-about-overlay');
    const aboutClose = document.getElementById('mob-about-close');
    if (aboutBtn) aboutBtn.onclick = openMobileAboutModal;
    if (aboutClose && aboutOv) aboutClose.onclick = () => aboutOv.classList.add('hidden');
    if (aboutOv) aboutOv.onclick = (e) => { if (e.target === aboutOv) aboutOv.classList.add('hidden'); };

    const inqBtn = document.getElementById('mob-inquiry-btn');
    const inqOv = document.getElementById('mob-inquiry-overlay');
    const inqClose = document.getElementById('mob-inquiry-close');
    if (inqBtn) inqBtn.onclick = openObserverInquiryModal;
    if (inqClose && inqOv) inqClose.onclick = () => inqOv.classList.add('hidden');
    if (inqOv) inqOv.onclick = (e) => { if (e.target === inqOv) inqOv.classList.add('hidden'); };

    const qrBtn = document.getElementById('mob-qr-btn');
    const qrOv = document.getElementById('mob-qr-overlay');
    const qrClose = document.getElementById('mob-qr-close');
    const qrVerifyBtn = document.getElementById('mob-qr-verify-btn');
    const qrCamBtn = document.getElementById('mob-qr-cam-btn');
    if (qrBtn && qrOv) {
      qrBtn.onclick = () => { qrOv.classList.remove('hidden'); };
    }
    if (qrClose && qrOv) {
      qrClose.onclick = () => { stopQrCamera(); qrOv.classList.add('hidden'); };
    }
    if (qrVerifyBtn) {
      qrVerifyBtn.onclick = () => {
        const inp = document.getElementById('mob-qr-input');
        verifyDispatchQrText(inp ? inp.value : '');
      };
    }
    if (qrCamBtn) {
      qrCamBtn.onclick = async () => {
        if (qrCamStream) { stopQrCamera(); return; }
        if (!('mediaDevices' in navigator) || !navigator.mediaDevices.getUserMedia || typeof BarcodeDetector === 'undefined') {
          showToast('المتصفح لا يدعم مسح QR بالكاميرا — استخدم اللصق اليدوي');
          return;
        }
        try {
          const wrap = document.getElementById('mob-qr-cam-wrap');
          const video = document.getElementById('mob-qr-video');
          qrCamStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          if (video) { video.srcObject = qrCamStream; await video.play(); }
          if (wrap) wrap.classList.remove('hidden');
          const detector = new BarcodeDetector({ formats: ['qr_code'] });
          qrScanTimer = setInterval(async () => {
            try {
              const codes = await detector.detect(video);
              if (codes && codes.length > 0 && codes[0].rawValue) {
                const inp = document.getElementById('mob-qr-input');
                if (inp) inp.value = codes[0].rawValue;
                stopQrCamera();
                verifyDispatchQrText(codes[0].rawValue);
              }
            } catch (e) {}
          }, 450);
        } catch (e) {
          showToast('تعذر فتح الكاميرا — امنح الإذن أو الصق الرمز يدوياً');
        }
      };
    }

    const saveBtn = document.getElementById('mob-save-settings-btn');
    if (saveBtn) {
      saveBtn.onclick = () => {
        const mode = document.getElementById('mob-mode-select').value;
        const url = document.getElementById('mob-sb-url').value;
        const anonKey = document.getElementById('mob-sb-key').value;
        const finalUrl = url.trim() || (runtimeConfig ? runtimeConfig.url : '');
        const finalKey = anonKey.trim() || (runtimeConfig ? runtimeConfig.anonKey : '');
        if (mode === 'supabase' && (!finalUrl || !finalKey)) {
          showToast('يرجى إدخال رابط Supabase ومفتاح Anon Key');
          return;
        }
        saveStoredConfig({ mode, url: finalUrl, anonKey: finalKey });
        closeSettings(false);
        showToast('تم حفظ إعدادات الاتصال');
        loadSummary();
      };
    }

    const clrBtn = document.getElementById('mob-clear-settings-btn');
    if (clrBtn) {
      clrBtn.onclick = () => {
        safeRemoveLS(SB_CFG_KEY);
        closeSettings(false);
        showToast(runtimeConfig ? 'تمت استعادة الإعدادات الافتراضية للنشر السحابي' : 'تم مسح إعدادات Supabase');
        loadSummary();
      };
    }

    if ('serviceWorker' in navigator && /^https?:$/i.test(window.location.protocol)) {
      const hadSwCtrl = Boolean(navigator.serviceWorker.controller);
      let swReloading = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadSwCtrl || swReloading) return;
        swReloading = true;
        window.location.reload();
      });
      navigator.serviceWorker.register('./mobile-sw.js', { updateViaCache: 'none' })
        .then((reg) => { try { reg.update(); } catch (e) {} })
        .catch(() => {});
    }

    await loadRuntimeConfig();
    if (requiresObserverAuth()) {
      // Scrub any legacy unscoped anonymous cache from prior versions on existing devices
      safeRemoveLS(SUMMARY_CACHE_KEY);
      safeRemoveLS(CLOUD2_CACHE_KEY);
      safeRemoveLS(SB_CFG_KEY);
      idbDel('mobile_catalog').catch(() => {});
      state.portal = 'hub';
      observerSession = loadStoredObserverSession();
      if (observerSession) {
        await loadObserverProfileAndBoot();
      } else {
        render();
      }
      return;
    }
    if (hasCloud2Config()) {
      state.portal = 'hub';
      loadCloud2Analytics();
    }
    if (needsKeyPrompt) {
      openSettings('تم استيراد رابط Supabase بنجاح — يرجى لصق مفتاح القراءة العام (Anon Key) لإكمال الاتصال المباشر.');
    }

    loadSummary();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
