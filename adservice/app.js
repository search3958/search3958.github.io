/* Sentaro AdService — 管理コンソール page engine (2026-12-26 全面刷新)
 *
 * mosaicboard v5 renders the shell (sidebar, tabs, panels) and the full-screen
 * 新規広告 modal (app/main.ui) with bottom-line mosaicboard inputs; Wren
 * (app/logic.wren) owns the tab state + view title. This script talks to the
 * Cloudflare Worker + D1 API and draws the dynamic hosts:
 *   overviewHost      概要 — 表示回数（折れ線）＋ シェア（ステップ）＋ 広告切替・期間切替
 *   viewHeadExtra     概要ヘッダーの広告切替ドロップダウン
 *   availabilityHost  空き状況 — 共通バナー / SaeTab リンクの積み上げステップチャート
 *   ordersHost        注文確認 — ログイン同期 / ローカル注文一覧 / 注文詳細（個別実績・日額引き上げ・Square決済）
 *   slotCardsHost / creativePreviewHost / planSummaryHost / orderQuoteHost  新規広告モーダル
 *   adminHost         管理（?admin=1 のときだけ）
 *
 * Account sync: Artichoke Account (accounts/artichoke-client.js, series "sentaro").
 * Device credentials (id/token_id/decrypt_key) are sent to our Worker, which verifies
 * them server-side against the central Artichoke Worker before listing/linking orders.
 */
(function () {
  'use strict';

  var DEFAULT_API_BASE = 'https://adservice.takesen2278.workers.dev';
  var ARTICHOKE_BASE = 'https://artichoke-account.artichoke-dg.workers.dev';
  var ARTICHOKE_SDK_URL = '../accounts/artichoke-client.js';
  var LOCAL_ORDERS_KEY = 'adservice.myOrders.v2';
  var LAST_ORDER_KEY = 'adservice.lastOrder';
  var HOUR = 3600000;
  var DAY = 86400000;
  var JST = 9 * HOUR;

  /* ──────────────────────────────────────────────────────────────────────
   * 一時停止フラグ (2026-12-31)
   * SaeTabリンク（NewTab）広告（slot: saetab_link）を「新規広告」の枠選択から
   * 一時的に外す。再開するときはこの 1 行を false にするだけ。
   * 既存の注文履歴・空き状況グラフ・配信API（/v1/serve?slot=saetab_link）・
   * ハウス枠は一切変えず、新規作成の枠選択だけを止める（ガチガチのロックはしない）。
   * ────────────────────────────────────────────────────────────────────── */
  var SAETAB_LINK_TEMPORARILY_DISABLED = true;
  var SAETAB_LINK_PAUSED_LABEL = '一時停止中';

  function isSlotPaused(slotId) {
    return SAETAB_LINK_TEMPORARILY_DISABLED && slotId === 'saetab_link';
  }

  function isSlotSelectable(s) {
    return !!s && !!s.available && !isSlotPaused(s.id);
  }

  // 新規広告の既定枠: 選べる枠のうち共通バナー（banner）を優先する。
  function defaultSelectableSlotId() {
    var slots = (STATE.slots || []).filter(isSlotSelectable);
    for (var i = 0; i < slots.length; i++) {
      if (slots[i].id === 'banner') return slots[i].id;
    }
    return slots.length ? slots[0].id : '';
  }

  var ADMIN_MODE = false;
  try { ADMIN_MODE = new URLSearchParams(window.location.search).get('admin') === '1'; } catch (e) { /* ignore */ }
  if (ADMIN_MODE && document.documentElement) document.documentElement.classList.add('ads-admin');

  var STATUS_LABEL = {
    awaiting_payment: '決済待ち',
    awaiting_creative: '入稿待ち',
    pending_review: '審査待ち',
    active: '配信中',
    paused: '停止中',
    completed: '完了',
    rejected: '却下',
    cancelled: 'キャンセル',
    refunded: '返金済み'
  };
  var STATUS_TONE = {
    active: 'ok',
    pending_review: 'info',
    awaiting_payment: 'warn',
    awaiting_creative: 'warn',
    paused: 'muted',
    completed: 'neutral',
    rejected: 'danger',
    refunded: 'danger',
    cancelled: 'muted'
  };
  var PAYMENT_LABEL = {
    created: '未払い（発行済み）',
    pending: '支払い待ち',
    completed: '支払い済み',
    failed: '決済失敗',
    refunded: '返金済み'
  };
  var BUDGET_CHANGE_LABEL = {
    awaiting_payment: '支払い待ち',
    scheduled: '次正時から反映予定',
    applied: '反映済み',
    cancelled: 'キャンセル',
    failed: '失敗'
  };
  var PERIOD_LABEL = { '24h': '24時間', '7d': '7日間', 'all': '累計' };
  /* v5 chart palette — no yellow, no green anywhere. */
  var CH_BLUE = '#347CF4';        /* 実シェア / あなたシェア / 表示回数 */
  var CH_BLACK = '#202124';      /* 想定（計算）シェア */
  var CH_GAP_LIGHT = '#CFE0FB';  /* 想定 > 実際 のズレ帯（薄い青） */
  var CH_GAP_GRAY = '#D3D6DA';   /* 想定 < 実際 のズレ帯（灰色） */
  var CH_OTHER = ['#9AA0A6', '#43474D']; /* 他の広告: 灰色・黒の交互 */

  var STATE = {
    apiBase: '',
    config: null,
    rules: null,
    slots: [],
    slotStats: {},
    apiReachable: true,
    tab: 'overview',
    overview: { adFilter: 'all', period: '24h' },
    overviewOrderStats: {},   // orderId -> { hourly, totals } (campaignStats payload)
    overviewOrderLoading: {},
    overviewOrderFailed: {},
    overviewModel: null,
    availModels: {},
    newAd: { open: false, slotId: '', busy: false, draft: {}, prefill: null, pendingOpen: false, coupon: { applied: null, error: '', checking: false, seq: 0, timer: null } },
    createdModal: null,
    orders: {
      loggedIn: false,
      accountId: '',
      accountName: '',
      accountOrders: [],
      localOrders: [],
      localDetails: {},
      localErrors: {},
      listError: '',
      selectedId: '',
      detailSource: '',
      detail: null,
      headSummary: null,
      detailLoading: false,
      detailError: '',
      listPromise: null,
      navigating: false,
      budget: { mode: 'new', input: '', quote: null, checkoutUrl: '', busy: false },
      authBusy: false,
      addBusy: false
    },
    admin: { token: '', summary: null, campaigns: [], coupons: [], couponForm: { type: 'percent' }, error: '', busy: false },
    artichoke: null
  };

  /* ---------- tiny helpers ------------------------------------------------- */

  function field(id) { return document.querySelector('#app-root [data-mb-id="' + id + '"]'); }
  function qs(sel) { return document.querySelector(sel); }
  function val(id) { var node = field(id); return node ? String(node.value || '') : ''; }
  function esc(text) {
    return String(text === undefined || text === null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function yen(n) { return '¥' + Number(n || 0).toLocaleString('ja-JP'); }
  function num(n) { return Number(n || 0).toLocaleString('ja-JP'); }
  function pct(x, digits) {
    var v = Number(x || 0) * 100;
    var d = digits === undefined ? 1 : digits;
    return v.toFixed(d) + '%';
  }
  function signedPt(x) {
    var v = Number(x || 0) * 100;
    var d = (v >= 0 ? '+' : '') + v.toFixed(1);
    return (d === '-0.0' ? '0.0' : d) + 'pt';
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function jstDate(ms) { return new Date(ms + JST); }
  function jstHourLabel(ms) { var d = jstDate(ms); return pad2(d.getUTCHours()) + ':00'; }
  function jstMinuteLabel(ms) { var d = jstDate(ms); return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()); }
  function jstDateLabel(ms) { var d = jstDate(ms); return (d.getUTCMonth() + 1) + '/' + d.getUTCDate(); }
  function jstDayKey(ms) { var d = jstDate(ms); return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()); }
  function hourKeyOf(value) {
    var ms = typeof value === 'number' ? value : Date.parse(value);
    if (!isFinite(ms)) return 0;
    return Math.floor(ms / HOUR) * HOUR;
  }
  function fmtDateTime(iso) {
    if (!iso) return '—';
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return String(iso);
    var d = jstDate(ms);
    return d.getUTCFullYear() + '/' + pad2(d.getUTCMonth() + 1) + '/' + pad2(d.getUTCDate()) + ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
  }
  function fmtShort(iso) {
    if (!iso) return '—';
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return String(iso);
    var d = jstDate(ms);
    return (d.getUTCMonth() + 1) + '/' + d.getUTCDate() + ' ' + pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes());
  }
  function nextHourLabel(iso) {
    if (!iso) return '—';
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return String(iso);
    return jstDateLabel(ms) + ' ' + jstHourLabel(ms);
  }
  function remainingDays(remainingMs) {
    if (remainingMs === null || remainingMs === undefined) return '—';
    var days = remainingMs / DAY;
    if (days <= 0) return '0日';
    if (days >= 1) return days.toFixed(days < 10 ? 1 : 0) + '日';
    return (days * 24).toFixed(1) + '時間';
  }
  function slotInfo(slotId) { return STATE.slots.filter(function (x) { return x.id === slotId; })[0] || null; }
  function slotShort(slotId) { return slotId === 'saetab_link' ? 'SaeTabリンク' : '共通バナー'; }
  function ruleFor(slotId) {
    var r = STATE.rules && STATE.rules.slots ? STATE.rules.slots[slotId] : null;
    return r || null;
  }
  function rstate(key) {
    try { return window.mosaicboard.runtime.state.get(key); } catch (e) { return undefined; }
  }
  function emit() {
    var node = field('pageEvent');
    if (!node) return;
    var text = Array.prototype.slice.call(arguments).map(function (v) {
      return String(v === undefined || v === null ? '' : v).replace(/\|/g, '/');
    }).join('|');
    node.value = text;
    node.dispatchEvent(new Event('input', { bubbles: true }));
    node.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function toast(message) { emit('toast', message); }

  function debounce(fn, ms) {
    var timer = null;
    return function () {
      var args = arguments, self = this;
      if (timer) clearTimeout(timer);
      timer = setTimeout(function () { timer = null; fn.apply(self, args); }, ms);
    };
  }

  function legacyCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(area);
    return ok;
  }
  function copyText(text, message) {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { toast(message); })
        .catch(function () { toast(legacyCopy(text) ? message : 'コピーできませんでした'); });
    } else {
      toast(legacyCopy(text) ? message : 'コピーできませんでした');
    }
  }
  function copyBtnHtml(text, label) {
    return '<button type="button" class="ad-mini-btn" data-copy="' + esc(text) + '" data-copy-label="' + esc(label) + '">コピー</button>';
  }
  function errorMessage(res, fallback) {
    var msg = res && res.json && res.json.error && res.json.error.message;
    if (msg) return msg;
    if (res && res.error) return '通信できませんでした。少し待ってから、もう一度お試しください';
    return fallback || 'うまくいきませんでした。少し待ってから、もう一度お試しください';
  }
  function scrollToTop() {
    var sc = document.querySelector('#app-root .mb-window-content');
    if (sc) sc.scrollTop = 0;
  }
  function checkSvg() {
    return '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  /* ---------- v10 full-screen loading spinner overlay ----------------------
   * 決済へ進む / 無料で掲載する（注文作成）、自分の注文の読み込み（一覧・詳細）の
   * 間、画面全体を白っぽい半透明の幕とコバルト #1A73E8 のリングで覆う。
   * showSpinner() は「閉じる関数」を返す（同じ show に対して1回だけ閉じる）。
   * 速すぎてチラつかないよう、最低 300ms は表示する。 */
  var SPINNER = { el: null, textEl: null, count: 0, MIN_MS: 300 };

  function ensureSpinner() {
    if (SPINNER.el) return SPINNER.el;
    var el = document.createElement('div');
    el.className = 'ad-spinner-overlay';
    el.setAttribute('data-ad-spinner', '');
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<div class="ad-spinner"><span class="ad-spinner-ring" aria-hidden="true"></span><span class="ad-spinner-text">読み込み中…</span></div>';
    document.body.appendChild(el);
    SPINNER.el = el;
    SPINNER.textEl = el.querySelector('.ad-spinner-text');
    return el;
  }

  function showSpinner(text) {
    var el = ensureSpinner();
    SPINNER.count += 1;
    if (text && SPINNER.textEl) SPINNER.textEl.textContent = text;
    el.classList.add('is-on');
    el.setAttribute('aria-hidden', 'false');
    var shownAt = Date.now();
    var closed = false;
    return function endSpinner() {
      if (closed) return;
      closed = true;
      var wait = Math.max(0, SPINNER.MIN_MS - (Date.now() - shownAt));
      var release = function () {
        SPINNER.count = Math.max(0, SPINNER.count - 1);
        if (SPINNER.count === 0 && SPINNER.el) {
          SPINNER.el.classList.remove('is-on');
          SPINNER.el.setAttribute('aria-hidden', 'true');
        }
      };
      if (wait > 0) window.setTimeout(release, wait); else release();
    };
  }

  /* ---------- v10 order-created modal --------------------------------------
   * 有料注文が作成され Square の決済ページが発行できたら（注文が作成されました →
   * 今すぐ決済しますか？支払い期限は10分後です。／後で・今すぐ決済）を出す。 */
  function closeOrderCreatedModal() {
    var el = document.querySelector('[data-ad-created-modal]');
    if (el && el.parentNode) el.parentNode.removeChild(el);
  }

  function showOrderCreatedModal(info) {
    closeOrderCreatedModal();
    STATE.createdModal = {
      orderId: info.orderId,
      checkoutUrl: info.checkoutUrl,
      expiresAt: info.expiresAt || '',
      source: info.source || 'local'
    };
    var deadline = '';
    if (STATE.createdModal.expiresAt) {
      var ms = Date.parse(STATE.createdModal.expiresAt);
      if (isFinite(ms)) deadline = '<span class="ad-modal-deadline">支払い期限 ' + esc(fmtDateTime(STATE.createdModal.expiresAt)) + ' まで</span>';
    }
    var overlay = document.createElement('div');
    overlay.className = 'ad-modal-overlay';
    overlay.setAttribute('data-ad-created-modal', '');
    overlay.innerHTML =
      '<div class="ad-modal" role="dialog" aria-modal="true" aria-labelledby="adCreatedModalTitle">' +
        '<h2 class="ad-modal-title" id="adCreatedModalTitle">注文が作成されました</h2>' +
        '<p class="ad-modal-text">今すぐ決済しますか？支払い期限は10分後です。</p>' +
        deadline +
        '<div class="ad-modal-actions">' +
          '<button type="button" class="ad-btn is-tonal" data-created-later="1">後で</button>' +
          '<button type="button" class="ad-btn is-filled" data-created-pay="1">今すぐ決済</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);
    window.requestAnimationFrame(function () { overlay.classList.add('is-on'); });
  }

  // 「後で」: モーダルを閉じて 新規広告を抜け、注文確認の一覧へ（あとで支払える）。
  function createdModalLater() {
    closeOrderCreatedModal();
    STATE.createdModal = null;
    leaveNewScreen().then(function () {
      resetNewForm();
      gotoOrdersList();
    });
  }

  // 「今すぐ決済」: Square の決済ページを同じタブで開く（ポップアップブロッカーに遮られない）。
  function createdModalPayNow() {
    var modal = STATE.createdModal;
    if (!modal || !modal.checkoutUrl) { closeOrderCreatedModal(); STATE.createdModal = null; return; }
    var url = modal.checkoutUrl;
    closeOrderCreatedModal();
    STATE.createdModal = null;
    try { window.location.assign(url); } catch (e) { window.location.href = url; }
  }

  /* ---------- mosaicboard v5 renderer modules (v8.1) ------------------------
   *
   * The console's dynamic hosts are plain HTML (painted with innerHTML), so they
   * load and call the SAME modules the mosaicboard v5 engine uses itself:
   *   squircle.js  SquircleClipper + smoothCornerPath → clip-path: path(...)
   *   motion.js    DURATION / EASING / animate / finished → .mb-menu open/close
   * Nothing is re-implemented here; only the selector / menu markup the engine
   * would generate for its own <select> is supplied for the .ad-* surfaces. */

  var MB_V5_RENDERER = '/frameworks/mosaicboard/v5/renderer/web/';
  var mbModules = null;
  var mbMotion = null;
  var adClipper = null;

  function loadMbModules() {
    if (!mbModules) {
      mbModules = Promise.all([
        import(MB_V5_RENDERER + 'squircle.js'),
        import(MB_V5_RENDERER + 'motion.js')
      ]).then(function (mods) {
        return { squircle: mods[0], motion: mods[1] };
      }).catch(function () { return null; });
    }
    return mbModules;
  }

  /* Painted surfaces of the console that take the mosaicboard smooth-corner
   * outline. mosaicboard's SquircleClipper matches only its own .mb-* widgets,
   * so the same clipper gets this selector for the console's .ad-* cards/pills. */
  var AD_SQUIRCLE_SELECTOR = [
    '#app-root .ad-kpi',
    '#app-root .ad-chart-card',
    '#app-root .ad-card',
    '#app-root .ad-slotpick',
    '#app-root .ad-slotpick-pill',
    '#app-root .ad-pv-banner',
    '#app-root .ad-pv-saetab',
    '#app-root .ad-sync-row',
    '#app-root .ad-account-row',
    '#app-root .ad-orders-section',
    '#app-root .ad-add-block',
    '#app-root .ad-order-card',
    '#app-root .ad-stat-tile',
    '#app-root .ad-budget-box',
    '#app-root .ad-quote-grid',
    '#app-root .ad-seg',
    '#app-root .ad-seg-btn',
    '#app-root .ad-btn',
    '#app-root .ad-mini-btn',
    '#app-root .ad-step-pill',
    '#app-root .ad-select-trigger',
    '#app-root .ad-icon-box',
    '#app-root .ad-avatar',
    '#app-root [data-mb-id="previewCard"]'
  ].join(', ');

  function startAdSquircle(squircle) {
    if (adClipper || !squircle || !squircle.SquircleClipper) return;
    var sel = AD_SQUIRCLE_SELECTOR;
    var clipper = new squircle.SquircleClipper({ document: document, window: window });
    function collect(node) {
      var out = [];
      if (!node || node.nodeType !== 1) return out;
      if (typeof node.matches === 'function' && node.matches(sel)) out.push(node);
      if (typeof node.querySelectorAll === 'function') {
        var list = node.querySelectorAll(sel);
        for (var i = 0; i < list.length; i++) out.push(list[i]);
      }
      return out;
    }
    /* Same ResizeObserver/MutationObserver machinery as mosaicboard's own
       clipper (_plan/_commit), only the element filter is widened. */
    clipper.applyTree = function (node) {
      if (!node || node.nodeType !== 1) return;
      this._batch(collect(node));
    };
    clipper.apply = function (el) {
      if (!el || el.nodeType !== 1 || !el.matches || !el.matches(sel)) return;
      this._batch([el]);
    };
    clipper._release = function (node) {
      if (node.isConnected) return;
      if (this._observer) this._observer.unobserve(node);
      this._states.delete(node);
      if (typeof node.querySelectorAll !== 'function') return;
      var list = node.querySelectorAll(sel);
      for (var i = 0; i < list.length; i++) {
        if (this._observer) this._observer.unobserve(list[i]);
        this._states.delete(list[i]);
      }
    };
    clipper.attach(document.getElementById('app-root') || document.body);
    adClipper = clipper;

    /* Pseudo-element surfaces (＋新規 white circle, rail active pill) cannot be
       observed as elements, so their fixed-size outlines are published as CSS
       custom properties computed by the real smoothCornerPath(). */
    try {
      var sp = squircle.smoothCornerPath;
      var rs = document.documentElement.style;
      rs.setProperty('--ad-sq-circle-36', 'path("' + sp(36, 36, 18) + '")');
      rs.setProperty('--ad-sq-circle-34', 'path("' + sp(34, 34, 17) + '")');
      rs.setProperty('--ad-sq-tabpill-50x34', 'path("' + sp(50, 34, 999) + '")');
      rs.setProperty('--ad-sq-tabpill-44x26', 'path("' + sp(44, 26, 999) + '")');
    } catch (e) { /* ignore */ }
  }

  /* The responsive breakpoints change some border-radii (30px ↔ 22px …) while
   * the clipper caches the radius per element; clear the caches on resize and
   * re-measure so every card keeps the right squircle. */
  function refreshAdSquircle() {
    if (!adClipper) return;
    adClipper._radii = new WeakMap();
    adClipper._states.forEach(function (state) { state.measured = false; });
    adClipper.applyTree(document.getElementById('app-root') || document.body);
  }

  /* ---------- API ---------------------------------------------------------- */

  function api(path, opts) {
    opts = opts || {};
    var base = (STATE.apiBase || '').replace(/\/+$/, '');
    var headers = Object.assign({ 'Accept': 'application/json' }, opts.headers || {});
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    var controller = window.AbortController ? new AbortController() : null;
    var timer = controller ? window.setTimeout(function () { controller.abort(); }, 12000) : null;
    return fetch(base + path, {
      method: opts.method || 'GET',
      headers: headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      cache: 'no-store',
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      return res.text().then(function (text) {
        var json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        return { ok: res.ok, status: res.status, json: json, text: text };
      });
    }).catch(function (err) {
      var msg = String((err && err.message) || err);
      if (err && err.name === 'AbortError') msg = 'タイムアウト（12秒）';
      return { ok: false, status: 0, json: null, error: msg };
    }).then(function (res) {
      if (timer) window.clearTimeout(timer);
      return res;
    });
  }

  function resolveApiBase() {
    /* v8 security: the console ALWAYS talks to this fixed Worker origin.
     * ?api=… query overrides and the old localStorage 'adservice.apiBase' key
     * were removed completely (2026-12-26), so a crafted link cannot redirect
     * API calls, order tokens or checkout links to another server. */
    return DEFAULT_API_BASE;
  }

  /* ---------- jobTicket watcher (same bridge as the other tools) ----------- */

  var watchers = Object.create(null);
  function watch(id, handler, immediate) {
    if (watchers[id]) return;
    var watcher = { handler: handler, node: null, last: '' };
    function later(text) {
      window.setTimeout(function () {
        try { handler(text); } catch (error) { console.error('[adservice] handler failed', error); }
      }, 0);
    }
    function deliver(text) {
      if (text === watcher.last) return;
      watcher.last = text;
      later(text);
    }
    watchers[id] = watcher;
    function install() {
      var node = field(id);
      if (!node || node === watcher.node) return;
      watcher.node = node;
      watcher.last = String(node.value || '');
      var proto = node.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      var descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      try {
        Object.defineProperty(node, 'value', {
          configurable: true,
          get: function () { return descriptor.get.call(this); },
          set: function (next) {
            descriptor.set.call(this, next);
            var text = String(next === undefined || next === null ? '' : next);
            if (text === watcher.last) return;
            watcher.last = text;
            later(text);
          }
        });
      } catch (error) {
        console.error('[adservice] could not watch ' + id, error);
      }
      if (immediate && watcher.last) later(watcher.last);
    }
    install();
    window.setInterval(function () {
      install();
      var node = field(id);
      if (!node) return;
      deliver(String(node.value || ''));
    }, 150);
  }

  /* ======================================================================== */
  /* Local orders (localStorage) + Artichoke Account                          */
  /* ======================================================================== */

  function readLocalOrders() {
    var list = [];
    try {
      var raw = window.localStorage.getItem(LOCAL_ORDERS_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) list = parsed;
      }
      if (!list.length) {
        var lastRaw = window.localStorage.getItem(LAST_ORDER_KEY);
        if (lastRaw) {
          var last = JSON.parse(lastRaw);
          if (last && last.id && last.token) {
            list = [{ id: last.id, token: last.token, added_at: new Date().toISOString() }];
            try { window.localStorage.setItem(LOCAL_ORDERS_KEY, JSON.stringify(list)); } catch (e2) { /* ignore */ }
          }
        }
      }
    } catch (e) { list = []; }
    return list.filter(function (o) { return o && typeof o.id === 'string' && o.id && typeof o.token === 'string' && o.token; });
  }
  function writeLocalOrders(list) {
    try { window.localStorage.setItem(LOCAL_ORDERS_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ }
    STATE.orders.localOrders = list;
  }
  function saveLocalOrder(id, token) {
    var list = readLocalOrders().filter(function (o) { return o.id !== id; });
    list.unshift({ id: id, token: token, added_at: new Date().toISOString() });
    writeLocalOrders(list);
  }
  function removeLocalOrder(id) {
    writeLocalOrders(readLocalOrders().filter(function (o) { return o.id !== id; }));
  }
  function localToken(id) {
    var lo = STATE.orders.localOrders.filter(function (x) { return x.id === id; })[0];
    return lo ? lo.token : '';
  }

  function ensureArtichokeClient() {
    if (STATE.artichoke) return Promise.resolve(STATE.artichoke);
    return import(ARTICHOKE_SDK_URL).then(function (mod) {
      var client = new mod.ArtichokeClient({
        baseUrl: ARTICHOKE_BASE,
        seriesId: 'sentaro',
        requesterOrigin: window.location.origin
      });
      STATE.artichoke = client;
      return client;
    });
  }
  function currentAuth() {
    var client = STATE.artichoke;
    if (!client || typeof client.loadCredentials !== 'function') return null;
    var c = client.loadCredentials();
    if (!c || !c.id || !c.token_id || !c.decrypt_key) return null;
    return { id: c.id, token_id: c.token_id, decrypt_key: c.decrypt_key };
  }
  function setLoggedIn(creds) {
    STATE.orders.loggedIn = true;
    STATE.orders.accountId = creds.id;
    STATE.orders.accountName = creds.id;
  }
  function setLoggedOut() {
    STATE.orders.loggedIn = false;
    STATE.orders.accountId = '';
    STATE.orders.accountName = '';
    STATE.orders.accountOrders = [];
  }

  function ssoSessionCheck() {
    // Read-only check (always 200): avoids a noisy 401 when nobody is signed in to Artichoke.
    if (window.location.protocol !== 'https:') return Promise.resolve({ authenticated: false });
    return fetch(ARTICHOKE_BASE + '/v1/sso/session', { method: 'GET', credentials: 'include', cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (json) { return json && json.authenticated === true ? json : { authenticated: false }; })
      .catch(function () { return { authenticated: false }; });
  }

  function initAccount() {
    ensureArtichokeClient().then(function (client) {
      var hash = '';
      try { hash = window.location.hash || ''; } catch (e) { hash = ''; }
      var handled = Promise.resolve();
      if (hash.indexOf('artichoke_sso_') >= 0) {
        handled = Promise.resolve().then(function () { return client.completeSSORedirect(); }).catch(function () { /* ignore */ });
      }
      return handled.then(function () {
        if (client.isLoggedIn()) return client.loadCredentials();
        // Silent SSO: only when a central Artichoke session exists and terms/privacy are agreed.
        return ssoSessionCheck().then(function (sso) {
          if (!sso || sso.authenticated !== true) return null;
          if (!sso.consent || sso.consent.agreed !== true) return null;
          return client.trySilentSSO().catch(function () { return { ok: false }; }).then(function (res) {
            return res && res.ok ? client.loadCredentials() : null;
          });
        });
      });
    }).then(function (creds) {
      if (creds && creds.id && creds.token_id && creds.decrypt_key) {
        setLoggedIn(creds);
        return syncAccountOrders({});
      }
      setLoggedOut();
      if (STATE.tab === 'orders') renderOrders();
      renderOverview();
      return null;
    }).catch(function () {
      /* SDK unavailable (offline / local file) — keep local-only mode */
    });
  }

  function linkLocalOrdersToAccount() {
    var auth = currentAuth();
    if (!auth) return Promise.resolve(false);
    var known = {};
    STATE.orders.accountOrders.forEach(function (o) { known[o.id] = true; });
    var todo = STATE.orders.localOrders.filter(function (lo) { return !known[lo.id]; });
    if (!todo.length) return Promise.resolve(false);
    var linkedAny = false;
    return todo.reduce(function (chain, lo) {
      return chain.then(function () {
        return api('/v1/account/orders/' + encodeURIComponent(lo.id) + '/link', {
          method: 'POST', headers: { 'X-Order-Token': lo.token }, body: { account: auth }
        }).then(function (res) { if (res.ok) linkedAny = true; });
      });
    }, Promise.resolve()).then(function () { return linkedAny; });
  }

  function syncAccountOrders(opts) {
    opts = opts || {};
    var auth = currentAuth();
    if (!auth) return Promise.resolve(false);
    return api('/v1/account/orders', { method: 'POST', body: { account: auth } }).then(function (res) {
      if (!res.ok) {
        if (res.status === 401) {
          if (STATE.artichoke && STATE.artichoke.clearCredentials) {
            try { STATE.artichoke.clearCredentials(); } catch (e) { /* ignore */ }
          }
          setLoggedOut();
          STATE.orders.listError = 'ログインの有効期限が切れました。もう一度ログインしてください';
        } else {
          STATE.orders.listError = errorMessage(res, '注文を読み込めませんでした');
        }
        renderOrders(); renderOverview();
        return false;
      }
      STATE.orders.listError = '';
      setLoggedIn({ id: (res.json.account && res.json.account.id) || auth.id });
      if (res.json.account && res.json.account.name) STATE.orders.accountName = res.json.account.name;
      STATE.orders.accountOrders = res.json.orders || [];
      if (STATE.orders.selectedId && STATE.orders.detailSource === 'account') {
        var still = STATE.orders.accountOrders.some(function (o) { return o.id === STATE.orders.selectedId; });
        if (still && STATE.orders.detail) STATE.orders.detail.order = mergeOrderSummary(STATE.orders.detail.order, STATE.orders.accountOrders.filter(function (o) { return o.id === STATE.orders.selectedId; })[0]);
      }
      renderOrders(); renderOverview();
      if (opts.skipLink) return true;
      return linkLocalOrdersToAccount().then(function (linked) {
        if (linked) return syncAccountOrders({ skipLink: true });
        return true;
      });
    });
  }

  function mergeOrderSummary(current, fresh) {
    if (!current || !fresh) return current;
    return Object.assign({}, current, fresh, { creative: current.creative || fresh.creative });
  }

  function doLogin() {
    if (STATE.orders.authBusy) return;
    STATE.orders.authBusy = true;
    renderOrders();
    ensureArtichokeClient().then(function (client) {
      return client.loginWithUI({ mode: 'popup', loginMode: 'password' }).then(function (res) {
        STATE.orders.authBusy = false;
        if (!res || res.cancelled) { renderOrders(); return null; }
        var creds = client.loadCredentials();
        if (creds) setLoggedIn(creds);
        toast('ログインしました');
        STATE.orders.listError = '';
        return syncAccountOrders({});
      });
    }).catch(function (err) {
      STATE.orders.authBusy = false;
      renderOrders();
      toast('ログインできませんでした。もう一度お試しください');
    });
  }

  function doLogout() {
    var client = STATE.artichoke;
    if (!client) { setLoggedOut(); renderOrders(); renderOverview(); return; }
    Promise.resolve().then(function () { return client.logout({ mode: 'iframe' }); }).catch(function () {
      try { client.clearCredentials(); } catch (e) { /* ignore */ }
    }).then(function () {
      setLoggedOut();
      STATE.orders.selectedId = ''; STATE.orders.detail = null;
      renderOrders(); renderOverview();
      toast('ログアウトしました');
    });
  }

  function refreshLocalOrders() {
    STATE.orders.localOrders = readLocalOrders();
    if (!STATE.orders.localErrors) STATE.orders.localErrors = {};
    var tasks = STATE.orders.localOrders.map(function (lo) {
      return api('/v1/orders/' + encodeURIComponent(lo.id), { headers: { 'X-Order-Token': lo.token } }).then(function (res) {
        if (res.ok && res.json && res.json.order) {
          STATE.orders.localDetails[lo.id] = res.json;
          delete STATE.orders.localErrors[lo.id];
        } else {
          STATE.orders.localErrors[lo.id] = (res.status === 401 || res.status === 404)
            ? '見つかりません（削除された可能性があります）'
            : errorMessage(res, '読み込めませんでした');
        }
      });
    });
    return Promise.all(tasks).then(function () {
      if (STATE.tab === 'orders' && !STATE.orders.selectedId) renderOrders();
      renderOverview();
    });
  }

  // v10: 自分の注文（一覧）の読み込み。全画面スピナーを出し、同時に複数回呼ばれても1本にまとめる。
  function loadOrdersList() {
    if (STATE.orders.listPromise) return STATE.orders.listPromise;
    var endSpinner = showSpinner('自分の注文を読み込んでいます');
    var work = Promise.resolve().then(function () { return refreshLocalOrders(); });
    if (STATE.orders.loggedIn && currentAuth()) {
      work = work.then(function () { return syncAccountOrders({}); });
    }
    STATE.orders.listPromise = work.then(function () {
      endSpinner();
      STATE.orders.listPromise = null;
    }, function () {
      endSpinner();
      STATE.orders.listPromise = null;
    });
    return STATE.orders.listPromise;
  }

  /* ======================================================================== */
  /* SVG charts                                                               */
  /* ======================================================================== */

  function chartWidth(box) {
    var w = box && box.clientWidth ? box.clientWidth : 0;
    if (!w) w = box && box.parentElement && box.parentElement.clientWidth ? box.parentElement.clientWidth : 0;
    return Math.max(240, Math.round(w || 600));
  }
  function chartHeight(box, w) {
    return w < 520 ? 176 : 196;
  }
  function niceMax(v) {
    if (!isFinite(v) || v <= 0) return 1;
    var exp = Math.floor(Math.log10(v));
    var f = v / Math.pow(10, exp);
    var nf = f <= 1 ? 1 : (f <= 2 ? 2 : (f <= 5 ? 5 : 10));
    return nf * Math.pow(10, exp);
  }
  function clampY(y, top, bottom) { return Math.max(top, Math.min(bottom, y)); }
  function f1(n) { return Math.round(n * 10) / 10; }
  function clamp01(v) { v = Number(v); if (!isFinite(v)) return 0; return Math.max(0, Math.min(1, v)); }

  function bucketLabel(ms, kind, period) {
    if (kind === 'day' || period === '7d') return jstDateLabel(ms);
    return jstHourLabel(ms);
  }
  function xAxisLabels(buckets, kind, period, xticks) {
    var n = buckets.length;
    if (!n) return '';
    var idxs = n <= 2 ? [0, n - 1] : [0, Math.floor((n - 1) / 2), n - 1];
    var out = [];
    idxs.forEach(function (i, k) {
      if (k > 0 && idxs[k - 1] === i) return;
      var anchor = idxs.length > 1 && k === 0 ? 'start' : (k === idxs.length - 1 ? 'end' : 'middle');
      out.push('<text x="' + f1(xticks[i]) + '" y="AXIS_Y" text-anchor="' + anchor + '" class="ad-svg-label">' + esc(bucketLabel(buckets[i].t, kind, period)) + '</text>');
    });
    return out.join('');
  }

  /* Smooth line chart (表示回数 — v5: blue line + soft blue area) */
  function buildLineChartSvg(model, W, H, gradientId) {
    var buckets = model.buckets;
    var n = buckets.length;
    var values = buckets.map(function (b) { return Number(b.impressions) || 0; });
    var hasData = values.some(function (v) { return v > 0; });
    var padL = 10, padR = 14, padT = 20, padB = 28;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var baseY = padT + plotH;
    var maxV = niceMax(Math.max.apply(null, values.concat([1])));
    var xs = [], ys = [];
    for (var i = 0; i < n; i++) {
      xs.push(n === 1 ? padL + plotW / 2 : padL + (plotW * i) / (n - 1));
      ys.push(padT + plotH * (1 - values[i] / maxV));
    }
    var out = ['<svg class="ad-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(model.ariaLabel || '表示回数') + '">'];
    if (hasData) {
      out.push('<defs><linearGradient id="' + gradientId + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="' + CH_BLUE + '" stop-opacity="0.14"/><stop offset="1" stop-color="' + CH_BLUE + '" stop-opacity="0"/>' +
        '</linearGradient></defs>');
    }
    // grid + y labels (max at top, 0 at bottom)
    out.push('<line x1="' + padL + '" y1="' + padT + '" x2="' + (W - padR) + '" y2="' + padT + '" class="ad-svg-grid"/>');
    out.push('<line x1="' + padL + '" y1="' + (padT + plotH / 2) + '" x2="' + (W - padR) + '" y2="' + (padT + plotH / 2) + '" class="ad-svg-grid"/>');
    out.push('<line x1="' + padL + '" y1="' + baseY + '" x2="' + (W - padR) + '" y2="' + baseY + '" class="ad-svg-grid is-base"/>');
    out.push('<text x="' + padL + '" y="' + (padT - 7) + '" class="ad-svg-label">' + esc(num(maxV)) + '</text>');
    out.push('<text x="' + padL + '" y="' + (baseY - 5) + '" class="ad-svg-label is-muted">0</text>');
    // x labels
    var axisLabels = xAxisLabels(buckets, model.kind || 'hour', model.period || '24h', xs).replace(/AXIS_Y/g, String(H - 8));
    out.push(axisLabels);
    if (!hasData) {
      out.push('<line x1="' + padL + '" y1="' + baseY + '" x2="' + (W - padR) + '" y2="' + baseY + '" stroke="#DADCE0" stroke-width="1.6" stroke-dasharray="4 5"/>');
      out.push('<text x="' + f1(W / 2) + '" y="' + f1(padT + plotH / 2) + '" text-anchor="middle" class="ad-svg-empty">まだ表示回数はありません</text>');
      out.push('</svg>');
      return out.join('');
    }
    // smooth path — monotone cubic (Fritsch-Carlson) so zero-heavy series never overshoot
    var d = 'M' + f1(xs[0]) + ',' + f1(ys[0]);
    if (n === 1) {
      d += ' L' + f1(xs[0] + 18) + ',' + f1(ys[0]);
    } else {
      var delta = [];
      for (var s0 = 0; s0 < n - 1; s0++) {
        var dx = xs[s0 + 1] - xs[s0];
        delta.push(dx !== 0 ? (ys[s0 + 1] - ys[s0]) / dx : 0);
      }
      var slopes = [];
      for (var s1 = 0; s1 < n; s1++) {
        if (s1 === 0) slopes.push(delta[0]);
        else if (s1 === n - 1) slopes.push(delta[n - 2]);
        else if (delta[s1 - 1] * delta[s1] <= 0) slopes.push(0);
        else {
          var avg = (delta[s1 - 1] + delta[s1]) / 2;
          var lim = 3 * Math.min(Math.abs(delta[s1 - 1]), Math.abs(delta[s1]));
          slopes.push(Math.sign(avg) * Math.min(Math.abs(avg), lim));
        }
      }
      for (var j = 0; j < n - 1; j++) {
        var h = xs[j + 1] - xs[j];
        var c1x = xs[j] + h / 3, c1y = clampY(ys[j] + slopes[j] * h / 3, padT, baseY);
        var c2x = xs[j + 1] - h / 3, c2y = clampY(ys[j + 1] - slopes[j + 1] * h / 3, padT, baseY);
        d += ' C' + f1(c1x) + ',' + f1(c1y) + ' ' + f1(c2x) + ',' + f1(c2y) + ' ' + f1(xs[j + 1]) + ',' + f1(ys[j + 1]);
      }
    }
    if (n === 1) {
      out.push('<path d="' + d + '" fill="none" stroke="' + CH_BLUE + '" stroke-width="2.4" stroke-linecap="round"/>');
    } else {
      var area = d + ' L' + f1(xs[n - 1]) + ',' + f1(baseY) + ' L' + f1(xs[0]) + ',' + f1(baseY) + ' Z';
      out.push('<path d="' + area + '" fill="url(#' + gradientId + ')"/>');
      out.push('<path d="' + d + '" fill="none" stroke="' + CH_BLUE + '" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>');
    }
    // dots — v7: zero hours get a small faint dot, measured points stay crisp
    var showDots = n <= 48;
    if (showDots) {
      for (var k = 0; k < n; k++) {
        var isZero = !(values[k] > 0);
        out.push('<circle class="ad-line-dot' + (isZero ? ' is-zero' : ' is-value') + '" cx="' + f1(xs[k]) + '" cy="' + f1(ys[k]) + '" r="' + (isZero ? '1.9' : '3.1') + '" fill="' + (isZero ? 'none' : '#FFFFFF') + '" stroke="' + (isZero ? '#BFD3FA' : CH_BLUE) + '" stroke-width="' + (isZero ? '1.4' : '1.9') + '"><title>' +
          esc(bucketLabel(buckets[k].t, model.kind || 'hour', model.period || '24h')) + ': ' + esc(num(values[k])) + '</title></circle>');
      }
    }
    // latest point highlight
    var li = n - 1;
    if (values[li] > 0) {
      out.push('<circle cx="' + f1(xs[li]) + '" cy="' + f1(ys[li]) + '" r="7" fill="' + CH_BLUE + '" opacity="0.14"/>');
      out.push('<circle cx="' + f1(xs[li]) + '" cy="' + f1(ys[li]) + '" r="3.4" fill="' + CH_BLUE + '"/>');
    } else {
      out.push('<circle cx="' + f1(xs[li]) + '" cy="' + f1(ys[li]) + '" r="5" fill="' + CH_BLUE + '" opacity="0.10"/>');
      out.push('<circle cx="' + f1(xs[li]) + '" cy="' + f1(ys[li]) + '" r="2.4" fill="' + CH_BLUE + '"/>');
    }
    out.push('</svg>');
    return out.join('');
  }

  /* Share step chart (v5): 想定（計算）シェア = 黒 / 実際のシェア = 青.
   * ズレ帯: 想定 > 実際 → 薄い青 (is-expected-high) / 想定 < 実際 → 灰色 (is-expected-low).
   * No yellow, no red, no green. */
  function buildShareStepSvg(model, W, H, opts) {
    opts = opts || {};
    var buckets = model.buckets || [];
    var n = buckets.length;
    var pts = [];
    buckets.forEach(function (b, i) {
      if (b.computed === null || b.computed === undefined) return;
      var actual = (b.actual === null || b.actual === undefined) ? 0 : Number(b.actual);
      pts.push({ i: i, computed: clamp01(b.computed), actual: clamp01(actual), measured: !!b.hasData });
    });
    var padL = 38, padR = 14, padT = 18, padB = 28;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    function xAt(i) { return n <= 1 ? padL + plotW / 2 : padL + (plotW * i) / (n - 1); }
    function yAt(v) { return padT + plotH * (1 - v); }
    var out = ['<svg class="ad-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(opts.ariaLabel || 'シェア') + '">'];
    [0, 0.25, 0.5, 0.75, 1].forEach(function (g) {
      var gy = yAt(g);
      out.push('<line x1="' + padL + '" y1="' + f1(gy) + '" x2="' + (W - padR) + '" y2="' + f1(gy) + '" class="ad-svg-grid' + (g === 0 ? ' is-base' : '') + '"/>');
      out.push('<text x="' + (padL - 7) + '" y="' + f1(gy + 3.5) + '" text-anchor="end" class="ad-svg-label is-muted">' + Math.round(g * 100) + '%</text>');
    });
    var xs = [];
    for (var i = 0; i < n; i++) xs.push(xAt(i));
    out.push(xAxisLabels(buckets, model.kind || 'hour', model.period || '24h', xs).replace(/AXIS_Y/g, String(H - 8)));
    if (!pts.length) {
      out.push('<text x="' + f1(padL + plotW / 2) + '" y="' + f1(padT + plotH / 2) + '" text-anchor="middle" class="ad-svg-empty">まだシェアのデータはありません</text>');
      out.push('</svg>');
      return out.join('');
    }
    // ズレ帯 — one step band per bucket, coloured by which line is on top
    var rightX = W - padR;
    for (var g = 0; g < pts.length; g++) {
      var gp = pts[g];
      var gx1 = xAt(gp.i);
      var gx2 = g + 1 < pts.length ? xAt(pts[g + 1].i) : rightX;
      if (gx2 <= gx1) continue;
      var diff = gp.computed - gp.actual;
      if (Math.abs(diff) < 0.0001) continue;
      var yTop = yAt(Math.max(gp.computed, gp.actual));
      var yBot = yAt(Math.min(gp.computed, gp.actual));
      var up = diff > 0;
      out.push('<rect x="' + f1(gx1) + '" y="' + f1(yTop) + '" width="' + f1(gx2 - gx1 + 0.5) + '" height="' + f1(Math.max(1, yBot - yTop)) + '" class="ad-gap-band ' + (up ? 'is-expected-high' : 'is-expected-low') + '" fill="' + (up ? CH_GAP_LIGHT : CH_GAP_GRAY) + '" data-gap="' + (up ? 'expected-high' : 'expected-low') + '" shape-rendering="crispEdges"/>');
    }
    // stepped path helpers
    function stepLine(prop) {
      var d = 'M' + f1(xAt(pts[0].i)) + ',' + f1(yAt(pts[0][prop]));
      for (var k = 1; k < pts.length; k++) {
        d += ' H' + f1(xAt(pts[k].i)) + ' V' + f1(yAt(pts[k][prop]));
      }
      return d;
    }
    // 想定（計算） = 黒 の線, 実際 = 青 の線
    if (pts.length === 1) {
      var px = xAt(pts[0].i);
      out.push('<line class="ad-share-computed" data-series="computed" x1="' + f1(px - 20) + '" y1="' + f1(yAt(pts[0].computed)) + '" x2="' + f1(px + 20) + '" y2="' + f1(yAt(pts[0].computed)) + '" stroke="' + CH_BLACK + '" stroke-width="2.2" stroke-linecap="round"/>');
      out.push('<line class="ad-share-actual" data-series="actual" x1="' + f1(px - 20) + '" y1="' + f1(yAt(pts[0].actual)) + '" x2="' + f1(px + 20) + '" y2="' + f1(yAt(pts[0].actual)) + '" stroke="' + CH_BLUE + '" stroke-width="2.4" stroke-linecap="round"/>');
    } else {
      out.push('<path class="ad-share-computed" data-series="computed" d="' + stepLine('computed') + '" fill="none" stroke="' + CH_BLACK + '" stroke-width="2.2" stroke-linejoin="round"/>');
      out.push('<path class="ad-share-actual" data-series="actual" d="' + stepLine('actual') + '" fill="none" stroke="' + CH_BLUE + '" stroke-width="2.4" stroke-linejoin="round"/>');
    }
    for (var k4 = 0; k4 < pts.length; k4++) {
      // v7: dots mark the hours that actually carried impressions
      if (!pts[k4].measured) continue;
      var b = buckets[pts[k4].i];
      out.push('<circle cx="' + f1(xAt(pts[k4].i)) + '" cy="' + f1(yAt(pts[k4].actual)) + '" r="3" fill="#FFFFFF" stroke="' + CH_BLUE + '" stroke-width="1.9"><title>' +
        esc(bucketLabel(b.t, model.kind || 'hour', model.period || '24h')) + ' 実際 ' + esc(pct(pts[k4].actual, 1)) + ' / 想定 ' + esc(pct(pts[k4].computed, 1)) + ' / ズレ ' + esc(signedPt(pts[k4].actual - pts[k4].computed)) + '</title></circle>');
    }
    out.push('</svg>');
    return out.join('');
  }

  /* Availability stacked step chart (v5):
   *   他の各広告 = 灰色・黒の交互 / あなたシェア = 青 / 自社広告・空欄 = 色付けしない（白のまま） */
  function buildAvailabilitySvg(model, W, H) {
    var buckets = model.buckets || [];
    var segments = model.segments || [];
    var n = buckets.length;
    var padL = 38, padR = 14, padT = 18, padB = 28;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    function xAt(i) { return n <= 1 ? padL + plotW / 2 : padL + (plotW * i) / (n - 1); }
    function yAt(v) { return padT + plotH * (1 - clamp01(v)); }
    var out = ['<svg class="ad-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(model.ariaLabel || '空き状況') + '">'];
    [0, 0.25, 0.5, 0.75, 1].forEach(function (g) {
      var gy = yAt(g);
      out.push('<line x1="' + padL + '" y1="' + f1(gy) + '" x2="' + (W - padR) + '" y2="' + f1(gy) + '" class="ad-svg-grid' + (g === 0 ? ' is-base' : '') + '"/>');
      out.push('<text x="' + (padL - 7) + '" y="' + f1(gy + 3.5) + '" text-anchor="end" class="ad-svg-label is-muted">' + Math.round(g * 100) + '%</text>');
    });
    var xs = [];
    for (var i = 0; i < n; i++) xs.push(xAt(i));
    out.push(xAxisLabels(buckets, model.kind || 'hour', model.period || '24h', xs).replace(/AXIS_Y/g, String(H - 8)));
    if (!n) { out.push('</svg>'); return out.join(''); }
    var anyAds = buckets.some(function (b) { return clamp01(b.ads) > 0; });
    var rightX = W - padR;
    var cum = 0;
    segments.forEach(function (seg) {
      if (!(seg.rel > 0)) return;
      if (!anyAds) { cum += seg.rel; return; }
      var lo = cum;
      var hi = cum + seg.rel;
      cum = hi;
      var d = 'M' + f1(xAt(0)) + ',' + f1(yAt(clamp01(buckets[0].ads) * hi));
      for (var k = 1; k < n; k++) d += ' H' + f1(xAt(k)) + ' V' + f1(yAt(clamp01(buckets[k].ads) * hi));
      d += ' H' + f1(rightX);
      for (var k2 = n - 1; k2 >= 0; k2--) d += ' H' + f1(xAt(k2)) + ' V' + f1(yAt(clamp01(buckets[k2].ads) * lo));
      d += ' Z';
      var label = seg.kind === 'you' ? 'あなたシェア' : '他のシェア';
      out.push('<path class="ad-avail-seg ' + (seg.kind === 'you' ? 'is-you' : 'is-other') + '" data-seg="' + seg.kind + '" d="' + d + '" fill="' + seg.color + '" stroke="#FFFFFF" stroke-width="1" stroke-linejoin="round"><title>' +
        esc(label) + ' ' + esc(pct(seg.rel * (model.curAds || 0), 1)) + '</title></path>');
    });
    out.push('</svg>');
    return out.join('');
  }

  /* ======================================================================== */
  /* 概要 (overview)                                                          */
  /* ======================================================================== */

  function orderTitle(order) {
    if (!order) return '';
    if (order.creative && order.creative.title) return order.creative.title;
    if (order.advertiser_name) return order.advertiser_name;
    return order.id || '';
  }

  function ownOrderChoices() {
    var seen = {}, list = [];
    if (STATE.orders.loggedIn) {
      STATE.orders.accountOrders.forEach(function (o) {
        if (!seen[o.id]) { seen[o.id] = true; list.push({ id: o.id, label: orderTitle(o) }); }
      });
    }
    STATE.orders.localOrders.forEach(function (lo) {
      if (seen[lo.id]) return;
      seen[lo.id] = true;
      var d = STATE.orders.localDetails[lo.id];
      list.push({ id: lo.id, label: d && d.order ? orderTitle(d.order) : ('注文 ' + lo.id) });
    });
    return list;
  }

  /* ======================================================================== */
  /* Header dropdowns as real mosaicboard M2 menus (v8.1)                      */
  /*                                                                          */
  /* The trigger keeps the pill face (blue 24時間 ▾ / outlined 全ての広告 ▾);    */
  /* pressing it opens the engine's own .mb-menu markup: 20px shell, 0px rows, */
  /* trailing check, opening scale/opacity on DURATION.menu with                */
  /* EASING.emphasizedIn and closing on EASING.close — the same code path as   */
  /* web-renderer.js _openSelectMenu / _closeSelectMenu.                        */
  /* ======================================================================== */

  var AD_MENU_CHECK_PATH = 'M5 12.5l4.2 4.3L19 7';
  var AD_MENU = { open: null };

  function adMenuOptions(kind) {
    if (kind === 'overview-filter') {
      var out = [{ value: 'all', label: 'すべての広告' }];
      ownOrderChoices().forEach(function (c) {
        out.push({ value: 'order:' + c.id, label: c.label });
      });
      return out;
    }
    if (kind === 'overview-period') {
      return ['24h', '7d', 'all'].map(function (p) {
        return { value: p, label: PERIOD_LABEL[p] };
      });
    }
    return [];
  }

  function adMenuValue(kind) {
    if (kind === 'overview-filter') {
      var cur = STATE.overview.adFilter || 'all';
      if (cur !== 'all') {
        var found = false;
        var list = adMenuOptions(kind);
        for (var i = 0; i < list.length; i++) if (list[i].value === cur) { found = true; break; }
        if (!found) cur = STATE.overview.adFilter = 'all';
      }
      return cur;
    }
    if (kind === 'overview-period') return STATE.overview.period || '24h';
    return '';
  }

  function adMenuLabel(kind, value) {
    var list = adMenuOptions(kind);
    for (var i = 0; i < list.length; i++) if (list[i].value === value) return list[i].label;
    return value;
  }

  /* Same node markup svgIcon() builds in web-renderer.js (24px viewBox, stroke 2). */
  function adMenuCheckSvg() {
    return '<svg class="mb-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      '<path d="' + AD_MENU_CHECK_PATH + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>';
  }

  function highlightAdMenu() {
    var open = AD_MENU.open;
    if (!open) return;
    var cur = adMenuValue(open.kind);
    open.items.forEach(function (item) {
      var selected = item.getAttribute('data-mb-value') === cur;
      item.setAttribute('aria-selected', selected ? 'true' : 'false');
      item.classList.toggle('mb-menu-item-selected', selected);
      var check = item.querySelector('.mb-menu-check');
      if (check) check.setAttribute('aria-hidden', selected ? 'false' : 'true');
    });
  }

  function setAdMenuActive(index, scroll, visual) {
    var open = AD_MENU.open;
    if (!open) return;
    var clamped = Math.max(0, Math.min(open.items.length - 1, index));
    open.active = clamped;
    open.items.forEach(function (item, i) {
      item.classList.toggle('mb-menu-item-active', visual !== false && i === clamped);
    });
    var active = open.items[clamped];
    open.trigger.setAttribute('aria-activedescendant', (active && active.id) || '');
    if (scroll && active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
  }

  function closeAdMenu(immediate) {
    var open = AD_MENU.open;
    if (!open) return;
    AD_MENU.open = null;
    open.trigger.setAttribute('aria-expanded', 'false');
    open.trigger.removeAttribute('aria-activedescendant');
    open.trigger.classList.remove('is-open');
    open.listeners.forEach(function (l) { l.el.removeEventListener(l.type, l.listener, l.options); });
    var menu = open.menu;
    var remove = function () { if (menu.parentNode) menu.parentNode.removeChild(menu); };
    var motion = mbMotion;
    if (immediate || !motion || !motion.animate) { remove(); return; }
    var animation = motion.animate(menu, [
      { opacity: 1, transform: 'none' },
      { opacity: 0, transform: 'scale(0.94)' }
    ], { duration: motion.DURATION.fast + 40, easing: motion.EASING.close });
    if (!animation) { remove(); return; }
    motion.finished(animation).then(remove);
  }

  function openAdMenu(trigger) {
    var kind = trigger.getAttribute('data-ad-menu');
    if (!kind) return;
    if (AD_MENU.open) closeAdMenu(true);
    var options = adMenuOptions(kind);
    if (!options.length) return;
    var cur = adMenuValue(kind);
    var doc = document;
    var menu = doc.createElement('div');
    menu.className = 'mb-menu';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('data-ad-menu-list', kind);
    menu.setAttribute('aria-label', trigger.getAttribute('aria-label') || '');
    var items = [];
    options.forEach(function (option, index) {
      var item = doc.createElement('div');
      item.className = 'mb-menu-item';
      item.setAttribute('role', 'option');
      item.setAttribute('data-mb-component', 'option');
      item.setAttribute('data-mb-value', option.value);
      item.setAttribute('id', 'ad-menu-' + kind + '-option-' + index);
      item.tabIndex = -1;
      var itemLabel = doc.createElement('span');
      itemLabel.className = 'mb-menu-label';
      itemLabel.textContent = option.label;
      item.appendChild(itemLabel);
      var check = doc.createElement('span');
      check.className = 'mb-menu-check';
      check.setAttribute('aria-hidden', 'true');
      check.innerHTML = adMenuCheckSvg();
      item.appendChild(check);
      item.addEventListener('click', function () {
        chooseAdMenuOption(kind, trigger, option.value);
      });
      item.addEventListener('mousemove', function () { setAdMenuActive(index, false, true); });
      items.push(item);
      menu.appendChild(item);
    });
    /* Placement identical to web-renderer.js _openSelectMenu. */
    var rect = trigger.getBoundingClientRect();
    var itemHeight = 48;
    var estimated = Math.min(items.length * itemHeight, 360);
    var below = rect.bottom + estimated + 12 <= window.innerHeight;
    var width = Math.max(rect.width, 200);
    menu.style.minWidth = width + 'px';
    if (below) menu.style.top = (rect.bottom + 6) + 'px';
    else menu.style.top = Math.max(8, rect.top - 6 - estimated) + 'px';
    menu.style.left = Math.min(rect.left, window.innerWidth - width - 12) + 'px';
    doc.body.appendChild(menu);
    var motion = mbMotion;
    if (motion && motion.animate) {
      var animation = motion.animate(menu, [
        { opacity: 0, transform: 'scale(0.92) translateY(-6px)' },
        { opacity: 1, transform: 'none' }
      ], { duration: motion.DURATION.menu, easing: motion.EASING.emphasizedIn });
      if (!animation) menu.style.opacity = '1';
    } else {
      menu.style.opacity = '1';
    }
    var open = { kind: kind, trigger: trigger, menu: menu, items: items, active: -1, listeners: [] };
    AD_MENU.open = open;
    trigger.setAttribute('aria-expanded', 'true');
    trigger.classList.add('is-open');
    highlightAdMenu();
    var selectedIndex = -1;
    options.forEach(function (o, i) { if (o.value === cur) selectedIndex = i; });
    setAdMenuActive(selectedIndex >= 0 ? selectedIndex : 0, false, false);

    var onPointerDown = function (event) {
      if (menu.contains(event.target) || trigger.contains(event.target)) return;
      closeAdMenu();
    };
    var onKey = function (event) {
      var current = AD_MENU.open;
      if (!current || current.trigger !== trigger) return;
      switch (event.key) {
        case 'Escape':
          event.preventDefault(); event.stopPropagation();
          closeAdMenu(); trigger.focus();
          break;
        case 'ArrowDown':
          event.preventDefault(); setAdMenuActive(current.active + 1, true, true);
          break;
        case 'ArrowUp':
          event.preventDefault(); setAdMenuActive(current.active - 1, true, true);
          break;
        case 'Home':
          event.preventDefault(); setAdMenuActive(0, true, true);
          break;
        case 'End':
          event.preventDefault(); setAdMenuActive(current.items.length - 1, true, true);
          break;
        case 'Enter':
        case ' ':
        case 'Spacebar': {
          event.preventDefault();
          var item = current.items[current.active];
          if (item) chooseAdMenuOption(current.kind, current.trigger, item.getAttribute('data-mb-value'));
          break;
        }
        case 'Tab':
          closeAdMenu();
          break;
        default: break;
      }
    };
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onKey, true);
    open.listeners = [
      { el: doc, type: 'pointerdown', listener: onPointerDown, options: true },
      { el: doc, type: 'keydown', listener: onKey, options: true }
    ];
  }

  function toggleAdMenu(trigger) {
    if (AD_MENU.open && AD_MENU.open.trigger === trigger) { closeAdMenu(); return; }
    openAdMenu(trigger);
  }

  function syncAdMenuTrigger(kind) {
    var btn = qs('#app-root [data-ad-menu="' + kind + '"]');
    if (!btn) return;
    var valueEl = btn.querySelector('.ad-select-value');
    if (valueEl) valueEl.textContent = adMenuLabel(kind, adMenuValue(kind));
  }

  function chooseAdMenuOption(kind, trigger, value) {
    closeAdMenu();
    if (kind === 'overview-filter') {
      STATE.overview.adFilter = String(value || 'all');
      if (STATE.overview.adFilter.indexOf('order:') === 0) ensureOverviewOrderStats(STATE.overview.adFilter.slice(6));
      syncAdMenuTrigger(kind);
      renderOverview();
    } else if (kind === 'overview-period') {
      STATE.overview.period = String(value || '24h');
      syncAdMenuTrigger(kind);
      if (STATE.tab === 'availability') renderAvailability();
      else renderOverview();
    }
    if (trigger && trigger.isConnected) { try { trigger.focus(); } catch (e) { /* ignore */ } }
  }

  function overviewFilterHtml() {
    var choices = ownOrderChoices();
    var cur = STATE.overview.adFilter || 'all';
    if (cur !== 'all' && !choices.some(function (c) { return 'order:' + c.id === cur; })) cur = STATE.overview.adFilter = 'all';
    var label = 'すべての広告';
    for (var i = 0; i < choices.length; i++) {
      if ('order:' + choices[i].id === cur) { label = choices[i].label; break; }
    }
    return '<button type="button" class="ad-select-trigger ad-filter-trigger ad-filter-pill" data-ad-menu="overview-filter" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-label="広告を切り替え">' +
      '<span class="ad-select-value">' + esc(label) + '</span></button>';
  }

  function periodPillHtml() {
    var cur = STATE.overview.period || '24h';
    return '<button type="button" class="ad-select-trigger ad-period-trigger" data-ad-menu="overview-period" role="combobox" aria-haspopup="listbox" aria-expanded="false" aria-label="期間">' +
      '<span class="ad-select-value">' + esc(PERIOD_LABEL[cur] || cur) + '</span></button>';
  }

  function renderViewHeadExtra() {
    closeAdMenu(true);
    var host = field('viewHeadExtra');
    if (host) host.innerHTML = STATE.tab === 'overview' ? overviewFilterHtml() : '';
    var ph = field('periodHost');
    if (ph) ph.innerHTML = (STATE.tab === 'overview' || STATE.tab === 'availability') ? periodPillHtml() : '';
  }

  function getSlotHourlyAll() {
    var map = {};
    ['banner', 'saetab_link'].forEach(function (slotId) {
      var stats = STATE.slotStats[slotId];
      if (!stats || !stats.hourly) return;
      stats.hourly.forEach(function (h) {
        var k = hourKeyOf(h.hour);
        var m = map[k] || (map[k] = { hourKey: k, slot_impressions: 0, ads_impressions: 0, ads_computed_share: 0, hasSnapshot: 0 });
        var slotImp = Number(h.slot_impressions) || 0;
        m.slot_impressions += slotImp;
        m.ads_impressions += Number(h.ads_impressions) || 0;
        if (slotImp > 0) {
          m.ads_computed_share += Number(h.ads_computed_share) || 0;
          m.hasSnapshot += 1;
        }
      });
    });
    return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return a.hourKey - b.hourKey; });
  }

  function overviewFilterSource(id) {
    if (STATE.orders.loggedIn && STATE.orders.accountOrders.some(function (o) { return o.id === id; })) return 'account';
    return 'local';
  }

  function ensureOverviewOrderStats(id) {
    if (!id) return;
    if (STATE.overviewOrderStats[id]) return;
    if (STATE.overviewOrderFailed && STATE.overviewOrderFailed[id]) return;
    if (STATE.orders.detail && STATE.orders.selectedId === id && STATE.orders.detail.stats) {
      STATE.overviewOrderStats[id] = STATE.orders.detail.stats;
      return;
    }
    if (STATE.overviewOrderLoading[id]) return;
    var source = overviewFilterSource(id);
    STATE.overviewOrderLoading[id] = true;
    var req;
    if (source === 'account') {
      var auth = currentAuth();
      if (!auth) { STATE.overviewOrderLoading[id] = false; return; }
      req = api('/v1/account/orders/' + encodeURIComponent(id), { method: 'POST', body: { account: auth } }).then(function (res) {
        if (res.ok && res.json && res.json.stats) STATE.overviewOrderStats[id] = res.json.stats;
      });
    } else {
      var token = localToken(id);
      if (!token) { STATE.overviewOrderLoading[id] = false; return; }
      req = api('/v1/orders/' + encodeURIComponent(id) + '/stats', { headers: { 'X-Order-Token': token } }).then(function (res) {
        if (res.ok && res.json) STATE.overviewOrderStats[id] = res.json;
      });
    }
    req.then(function () {
      STATE.overviewOrderLoading[id] = false;
      if (!STATE.overviewOrderStats[id]) {
        if (!STATE.overviewOrderFailed) STATE.overviewOrderFailed = {};
        STATE.overviewOrderFailed[id] = true;
      }
      if (STATE.tab === 'overview' && STATE.overview.adFilter === 'order:' + id) renderOverview();
      else if (STATE.tab === 'availability') renderAvailability();
    });
  }

  function overviewModel() {
    var period = STATE.overview.period || '24h';
    var filter = STATE.overview.adFilter || 'all';
    var rowsByHour = {};
    if (filter === 'all') {
      getSlotHourlyAll().forEach(function (m) {
        rowsByHour[m.hourKey] = {
          impressions: m.ads_impressions,
          slotImpressions: m.slot_impressions,
          computed: m.hasSnapshot > 0 ? m.ads_computed_share : null,
          data: m.slot_impressions > 0
        };
      });
    } else {
      var id = filter.slice(6);
      var stats = STATE.overviewOrderStats[id];
      var hourly = (stats && stats.hourly) || [];
      hourly.forEach(function (h) {
        var k = hourKeyOf(h.hour);
        var slotImp = Number(h.slot_impressions) || 0;
        var imp = Number(h.impressions) || 0;
        rowsByHour[k] = {
          impressions: imp,
          slotImpressions: slotImp,
          computed: Number(h.computed_share) || 0,
          data: slotImp > 0 || imp > 0 || (Number(h.computed_share) || 0) > 0
        };
      });
    }

    var now = Date.now();
    var curHour = Math.floor(now / HOUR) * HOUR;
    var todayStart = Math.floor((now + JST) / DAY) * DAY - JST;
    var buckets = [];
    var kind = 'hour';
    if (period === '24h') {
      for (var i = 23; i >= 0; i--) buckets.push({ t: curHour - i * HOUR, kind: 'hour' });
    } else if (period === '7d') {
      kind = 'day';
      for (var d = 6; d >= 0; d--) buckets.push({ t: todayStart - d * DAY, kind: 'day' });
    } else {
      var keys = Object.keys(rowsByHour).map(Number).sort(function (a, b) { return a - b; });
      if (!keys.length) {
        for (var i2 = 23; i2 >= 0; i2--) buckets.push({ t: curHour - i2 * HOUR, kind: 'hour' });
      } else {
        var first = keys[0];
        var last = Math.max(keys[keys.length - 1], curHour);
        if (last - first <= 72 * HOUR) {
          kind = 'hour';
          for (var t = first; t <= last; t += HOUR) buckets.push({ t: t, kind: 'hour' });
        } else {
          kind = 'day';
          var sDay = Math.floor((first + JST) / DAY) * DAY - JST;
          for (var t2 = sDay; t2 <= todayStart; t2 += DAY) buckets.push({ t: t2, kind: 'day' });
        }
      }
    }

    var idx = {};
    var bmap = buckets.map(function (b, i) {
      idx[b.kind === 'hour' ? 'h:' + b.t : 'd:' + jstDayKey(b.t)] = i;
      return { t: b.t, kind: b.kind, impressions: 0, slotImpressions: 0, computedSum: 0, computedCount: 0, hasData: false, computed: null, actual: null };
    });
    Object.keys(rowsByHour).forEach(function (kStr) {
      var row = rowsByHour[kStr];
      var hk = Number(kStr);
      var bi = kind === 'hour' ? idx['h:' + hk] : idx['d:' + jstDayKey(hk)];
      if (bi === undefined) return;
      var b = bmap[bi];
      b.impressions += row.impressions;
      b.slotImpressions += row.slotImpressions;
      if (row.data) {
        b.hasData = true;
        if (row.computed !== null && row.computed !== undefined && row.computed > 0) {
          b.computedSum += Number(row.computed);
          b.computedCount += 1;
        }
      }
    });
    bmap.forEach(function (b) {
      b.computed = b.hasData && b.computedCount > 0 ? b.computedSum / b.computedCount : null;
      b.actual = b.hasData && b.slotImpressions > 0 ? b.impressions / b.slotImpressions : null;
      delete b.computedSum; delete b.computedCount;
    });
    var total = bmap.reduce(function (a, b) { return a + b.impressions; }, 0);
    var sumImp = 0, sumSlot = 0, cNum = 0, cDen = 0;
    bmap.forEach(function (b) {
      sumImp += b.impressions; sumSlot += b.slotImpressions;
      if (b.computed !== null) {
        var wgt = b.slotImpressions > 0 ? b.slotImpressions : 1;
        cNum += b.computed * wgt; cDen += wgt;
      }
    });
    var summary = null;
    if (cDen > 0) {
      summary = { computed: cNum / cDen, actual: sumSlot > 0 ? sumImp / sumSlot : 0 };
      summary.gap = summary.actual - summary.computed;
    }
    var hasData = bmap.some(function (b) { return b.hasData; });
    /* v7: 表示シェアの折れ線を全区間で描く。
     *  - 想定（計算）シェアは配分が変わるまで一定なので、スナップショットの無い
     *    時間は前後の実測値で埋める（前方優先で繰り越し、先頭の欠けは後方から埋める）。
     *  - 実際のシェアは表示が 0 件の時間は 0%（Worker の ads_actual_share と同じ扱い）。
     *  summary は埋める前の実測だけで計算済み（値を変えない）。 */
    var carry = null;
    bmap.forEach(function (b) {
      if (b.computed !== null) carry = b.computed;
      else if (carry !== null) b.computed = carry;
    });
    carry = null;
    for (var bi2 = bmap.length - 1; bi2 >= 0; bi2--) {
      if (bmap[bi2].computed !== null) carry = bmap[bi2].computed;
      else if (carry !== null) bmap[bi2].computed = carry;
    }
    bmap.forEach(function (b) {
      if (b.actual === null || b.actual === undefined) b.actual = 0;
    });
    return {
      buckets: bmap, period: period, kind: kind, filter: filter,
      totalImpressions: total, summary: summary, hasData: hasData,
      ariaLabel: '表示回数の推移'
    };
  }

  function renderOverview() {
    var host = field('overviewHost');
    if (!host) return;
    if (!STATE.slots.length) {
      host.innerHTML = STATE.apiReachable === false ? apiErrorCardHtml() : '<div class="ad-loading">読み込み中…</div>';
      return;
    }
    var model = overviewModel();
    STATE.overviewModel = model;
    var periodSub = { '24h': '過去24時間', '7d': '過去7日間', 'all': '累計' }[model.period] || '過去24時間';
    var summary = model.summary;
    var legend = '<div class="ad-legend">' +
      '<span class="ad-legend-item"><i class="ad-dot is-computed"></i>想定シェア</span>' +
      '<span class="ad-legend-item"><i class="ad-dot is-actual"></i>実シェア</span>' +
      '</div>';
    host.innerHTML =
      '<section class="ad-block" data-block="impressions">' +
        '<div class="ad-block-head">' +
          '<div class="ad-block-title-row"><h2 class="ad-block-title">表示回数</h2></div>' +
        '</div>' +
        '<div class="ad-kpi-row">' +
          '<div class="ad-kpi ad-kpi-imp">' +
            '<b class="ad-kpi-big">' + esc(num(model.totalImpressions)) + '<small>回</small></b>' +
            '<span class="ad-kpi-sub">' + esc(periodSub) + '</span>' +
          '</div>' +
          '<div class="ad-card ad-chart-card"><div class="ad-chart" data-chart="overview-impressions"></div></div>' +
        '</div>' +
      '</section>' +
      '<section class="ad-block" data-block="share">' +
        '<div class="ad-block-head">' +
          '<div class="ad-block-title-col">' +
            '<div class="ad-block-title-row"><h2 class="ad-block-title">表示シェア</h2></div>' +
            '<p class="ad-block-note">表示は補正を行わない完全なランダムなため、想定と実際の表示シェアで若干のズレが発生します。</p>' +
          '</div>' +
          legend +
        '</div>' +
        '<div class="ad-kpi-row">' +
          '<div class="ad-kpi ad-kpi-share">' +
            '<div class="ad-kpi-item"><span class="ad-kpi-label">想定シェア</span><b class="ad-kpi-big">' + (summary ? esc(pct(summary.computed, 1)) : '—') + '</b></div>' +
            '<div class="ad-kpi-item"><span class="ad-kpi-label">実際のシェア</span><b class="ad-kpi-big">' + (summary ? esc(pct(summary.actual, 1)) : '—') + '</b></div>' +
          '</div>' +
          '<div class="ad-card ad-chart-card"><div class="ad-chart" data-chart="overview-share"></div></div>' +
        '</div>' +
      '</section>';
    paintOverviewCharts();
  }

  function paintOverviewCharts() {
    var model = STATE.overviewModel;
    if (!model) return;
    var imp = qs('#app-root [data-chart="overview-impressions"]');
    if (imp) {
      var w1 = chartWidth(imp);
      imp.innerHTML = buildLineChartSvg(model, w1, chartHeight(imp, w1), 'adLineFillOv');
    }
    var sh = qs('#app-root [data-chart="overview-share"]');
    if (sh) {
      var w2 = chartWidth(sh);
      sh.innerHTML = buildShareStepSvg(model, w2, chartHeight(sh, w2), { ariaLabel: 'シェアの推移' });
    }
  }

  /* ======================================================================== */
  /* 空き状況 (availability)                                                  */
  /* ======================================================================== */

  function ownSlotAds(slotId) {
    var list = [], seen = {};
    function add(id, order) {
      if (!order || seen[id]) return;
      seen[id] = true;
      if (order.slot_id !== slotId || order.status !== 'active') return;
      var st = STATE.overviewOrderStats[id];
      var share = 0;
      if (st) {
        if (st.totals && st.totals.computed_share_current !== undefined && st.totals.computed_share_current !== null) share = Number(st.totals.computed_share_current) || 0;
        else if (st.allocation && st.allocation.computed_share_current !== undefined && st.allocation.computed_share_current !== null) share = Number(st.allocation.computed_share_current) || 0;
      }
      list.push({ id: id, share: share, hasStats: !!st || !!(STATE.overviewOrderFailed && STATE.overviewOrderFailed[id]) });
    }
    if (STATE.orders.loggedIn) STATE.orders.accountOrders.forEach(function (o) { add(o.id, o); });
    STATE.orders.localOrders.forEach(function (lo) {
      var d = STATE.orders.localDetails[lo.id];
      if (d && d.order) add(lo.id, d.order);
    });
    return list;
  }

  /* Bands of the availability chart: 他の各広告 (灰色・黒の交互) → あなたシェア (青).
   * 自社広告・空欄 is never drawn — it stays the white of the card. */
  function availabilitySegments(slotId, model) {
    var own = ownSlotAds(slotId);
    var ownCount = own.length;
    var ownTotal = own.reduce(function (a, o) { return a + (o.share || 0); }, 0);
    var activeCount = Math.max(0, model.activeCount);
    var adsTotal = model.curAds;
    var others = Math.max(0, activeCount - ownCount);
    var ownRel = (adsTotal > 0 && ownTotal > 0) ? Math.min(1, ownTotal / adsTotal) : 0;
    var segs = [];
    var otherRel = others > 0 ? Math.max(0, 1 - ownRel) / others : 0;
    for (var j = 0; j < others; j++) {
      segs.push({ kind: 'other', rel: otherRel, color: CH_OTHER[j % 2] });
    }
    if (ownCount > 0 && ownRel > 0) {
      for (var i = 0; i < ownCount; i++) segs.push({ kind: 'you', rel: ownRel / ownCount, color: CH_BLUE });
    }
    var rest = 1 - segs.reduce(function (a, s) { return a + s.rel; }, 0);
    if (rest > 0.001) segs.push({ kind: 'other', rel: rest, color: CH_OTHER[segs.length % 2] });
    return segs;
  }

  function buildAvailabilityModel(slotId) {
    var stats = STATE.slotStats[slotId] || null;
    var slot = slotInfo(slotId) || {};
    var alloc = (stats && stats.allocation) || slot.allocation || {};
    var houseShare = Number(alloc.house_share !== undefined ? alloc.house_share : (slot.house_share || 0));
    var curAds = clamp01(1 - houseShare);
    var period = STATE.overview.period || '24h';
    var hourlyMap = {};
    ((stats && stats.hourly) || []).forEach(function (h) {
      var a = clamp01(h.ads_computed_share);
      var ho = clamp01(h.house_computed_share);
      if (a + ho <= 0) return;
      hourlyMap[hourKeyOf(h.hour)] = { ads: a };
    });
    var now = Date.now();
    var curHour = Math.floor(now / HOUR) * HOUR;
    var todayStart = Math.floor((now + JST) / DAY) * DAY - JST;
    var buckets = [];
    function push(t, k) { buckets.push({ t: t, k: k, sum: 0, count: 0, ads: 0, house: 1, hasData: false }); }
    var kind = 'hour';
    if (period === '7d') {
      kind = 'day';
      for (var d = 6; d >= 0; d--) push(todayStart - d * DAY, 'day');
    } else if (period === 'all') {
      var keys = Object.keys(hourlyMap).map(Number).sort(function (a, b) { return a - b; });
      var first = keys.length ? keys[0] : curHour - 23 * HOUR;
      var last = Math.max(keys.length ? keys[keys.length - 1] : curHour, curHour);
      if (last - first <= 72 * HOUR) {
        kind = 'hour';
        for (var t = first; t <= last; t += HOUR) push(t, 'hour');
      } else {
        kind = 'day';
        var sDay = Math.floor((first + JST) / DAY) * DAY - JST;
        for (var t2 = sDay; t2 <= todayStart; t2 += DAY) push(t2, 'day');
      }
    } else {
      for (var i = 23; i >= 0; i--) push(curHour - i * HOUR, 'hour');
    }
    var idx = {};
    buckets.forEach(function (b, i) { idx[b.k === 'hour' ? 'h:' + b.t : 'd:' + jstDayKey(b.t)] = i; });
    Object.keys(hourlyMap).forEach(function (kStr) {
      var hk = Number(kStr);
      var bi = kind === 'hour' ? idx['h:' + hk] : idx['d:' + jstDayKey(hk)];
      if (bi === undefined) return;
      var b = buckets[bi];
      b.sum += hourlyMap[kStr].ads;
      b.count += 1;
      b.hasData = true;
    });
    buckets.forEach(function (b) {
      b.ads = b.count > 0 ? clamp01(b.sum / b.count) : curAds;
      b.house = clamp01(1 - b.ads);
      delete b.sum; delete b.count; delete b.k;
    });
    var model = {
      slotId: slotId,
      period: period,
      kind: kind,
      buckets: buckets,
      curAds: curAds,
      curHouse: clamp01(1 - curAds),
      activeCount: Number(alloc.active_count !== undefined ? alloc.active_count : (slot.active_count || 0)),
      capacity: Number(slot.capacity || 20),
      free: Number(slot.remaining !== undefined ? slot.remaining : Math.max(0, Number(slot.capacity || 20) - Number(slot.active_count || 0))),
      maxShare: curAds,
      sumDaily: Number(alloc.sum_daily_budget_yen !== undefined ? alloc.sum_daily_budget_yen : (slot.sum_daily_budget_yen || 0)),
      floorMin: Number(alloc.floor_min_daily_yen !== undefined ? alloc.floor_min_daily_yen : (slot.floor_min_daily_yen || 0)),
      shortfall: Number(alloc.shortfall_yen !== undefined ? alloc.shortfall_yen : (slot.shortfall_yen || 0)),
      available: slot.available !== false,
      ariaLabel: slotShort(slotId) + 'の空き状況'
    };
    model.segments = availabilitySegments(slotId, model);
    return model;
  }

  function availabilityLegendHtml() {
    return '<div class="ad-legend">' +
      '<span class="ad-legend-item"><i class="ad-dot is-empty"></i>空欄・自社</span>' +
      '<span class="ad-legend-item"><i class="ad-dot is-other"></i>他のシェア</span>' +
      '<span class="ad-legend-item"><i class="ad-dot is-you"></i>あなたシェア</span>' +
      '</div>';
  }

  function renderAvailability() {
    var host = field('availabilityHost');
    if (!host) return;
    if (!STATE.slots.length) {
      host.innerHTML = STATE.apiReachable === false ? apiErrorCardHtml() : '<div class="ad-loading">読み込み中…</div>';
      return;
    }
    STATE.availModels = {};
    var pendingOwn = [];
    host.innerHTML = ['banner', 'saetab_link'].map(function (slotId) {
      var model = buildAvailabilityModel(slotId);
      STATE.availModels[slotId] = model;
      ownSlotAds(slotId).forEach(function (o) { if (!o.hasStats) pendingOwn.push(o.id); });
      return '<section class="ad-block" data-slot="' + esc(slotId) + '">' +
        '<div class="ad-block-head">' +
          '<h2 class="ad-block-title">' + esc(slotShort(slotId)) + '</h2>' +
          availabilityLegendHtml() +
        '</div>' +
        '<div class="ad-kpi-row">' +
          '<div class="ad-kpi ad-kpi-share">' +
            '<div class="ad-kpi-item"><span class="ad-kpi-label">空き枠数</span><b class="ad-kpi-big">' + esc(num(model.free)) + '</b></div>' +
            '<div class="ad-kpi-item"><span class="ad-kpi-label">広告の最大シェア</span><b class="ad-kpi-big">' + esc(pct(model.maxShare, 1)) + '</b></div>' +
          '</div>' +
          '<div class="ad-card ad-chart-card"><div class="ad-chart" data-chart="avail-' + slotId + '"></div></div>' +
        '</div>' +
      '</section>';
    }).join('');
    paintAvailabilityCharts();
    pendingOwn.forEach(function (id) { ensureOverviewOrderStats(id); });
  }

  function paintAvailabilityCharts() {
    Object.keys(STATE.availModels || {}).forEach(function (slotId) {
      var box = qs('#app-root [data-chart="avail-' + slotId + '"]');
      if (!box) return;
      var model = STATE.availModels[slotId];
      var w = chartWidth(box);
      box.innerHTML = buildAvailabilitySvg(model, w, chartHeight(box, w));
    });
  }

  /* ======================================================================== */
  /* 注文確認 (orders + account sync + detail)                               */
  /* ======================================================================== */

  function statusPill(status) {
    var tone = STATUS_TONE[status] || 'neutral';
    return '<span class="ad-status is-' + tone + '">' + esc(STATUS_LABEL[status] || status) + '</span>';
  }
  function iconBoxHtml(url, title) {
    var letter = esc((title || '?').trim().slice(0, 1) || '?');
    var img = url ? '<img class="ad-icon-img" src="' + esc(url) + '" alt="" loading="lazy">' : '';
    return '<span class="ad-icon-box"><span class="ad-icon-letter">' + letter + '</span>' + img + '</span>';
  }
  function hostOf(url) { try { return new URL(url).host; } catch (e) { return url || ''; } }
  function wireBrokenImages(host) {
    if (!host) return;
    Array.prototype.forEach.call(host.querySelectorAll('img'), function (img) {
      if (img.dataset.adWired) return;
      img.dataset.adWired = '1';
      img.addEventListener('error', function () { img.classList.add('is-broken'); });
      img.addEventListener('load', function () { img.classList.remove('is-broken'); });
    });
  }
  function apiErrorCardHtml() {
    return '<div class="ad-error-card"><p>読み込めませんでした</p><button type="button" class="ad-btn is-tonal" data-retry-load="1">もう一度読み込む</button></div>';
  }

  function paymentSummaryText(data) {
    var order = data && data.order;
    if ((!data || !data.payment) && order && order.coupon_code) {
      // 100%-off coupon order: paid without Square
      return Number(order.amount_jpy) === 0 ? 'クーポン適用（無料）' : 'クーポン適用（' + yen(order.amount_jpy) + '）';
    }
    if (!data || !data.payment) return '未作成';
    var p = data.payment;
    return (PAYMENT_LABEL[p.status] || '確認中') + '（' + yen(p.amount_jpy) + (p.purpose === 'budget_topup' ? '・日額引き上げ' : '・前払い') + '）';
  }

  function ordersListItems() {
    var items = [];
    var seen = {};
    if (STATE.orders.loggedIn) {
      STATE.orders.accountOrders.forEach(function (o) {
        seen[o.id] = true;
        items.push({ id: o.id, source: 'account', order: o, payment: o.payment });
      });
    }
    STATE.orders.localOrders.forEach(function (lo) {
      if (seen[lo.id]) return;
      seen[lo.id] = true;
      var d = STATE.orders.localDetails[lo.id];
      items.push({
        id: lo.id, source: 'local', token: lo.token,
        order: d && d.order ? d.order : null,
        payment: d && d.payment ? d.payment : null,
        error: STATE.orders.localErrors ? STATE.orders.localErrors[lo.id] : ''
      });
    });
    return items;
  }

  function orderCardHtml(item) {
    var o = item.order;
    if (!o) {
      return '<div class="ad-order-card is-error">' + iconBoxHtml('', item.id) +
        '<span class="ad-order-body"><span class="ad-order-title">' + esc(item.id) + '</span>' +
        '<span class="ad-order-sub">' + esc(item.error || '読み込み中…') + '</span></span>' +
        (item.error ? '<button type="button" class="ad-mini-btn" data-local-remove="' + esc(item.id) + '">削除</button>' : '') +
        '</div>';
    }
    var title = orderTitle(o);
    var sub = [slotShort(o.slot_id), yen(o.daily_budget_yen) + '/日 × ' + num(o.duration_days) + '日', fmtShort(o.created_at)].join(' ・ ');
    if (o.coupon_code) sub += ' ・ クーポン' + (Number(o.amount_jpy) === 0 ? '（無料）' : '');
    return '<button type="button" class="ad-order-card" data-order-open="' + esc(o.id) + '" data-order-source="' + esc(item.source) + '">' +
      iconBoxHtml(o.creative && o.creative.icon_url, title) +
      '<span class="ad-order-body">' +
        '<span class="ad-order-title">' + esc(title) + '</span>' +
        '<span class="ad-order-sub">' + esc(sub) + '</span>' +
      '</span>' +
      '<span class="ad-order-side">' + statusPill(o.status) +
        '<span class="ad-order-imp">' + esc(num(o.impressions_total)) + ' 表示</span>' +
      '</span>' +
      '<span class="ad-order-chev" aria-hidden="true">›</span>' +
    '</button>';
  }

  function renderOrders() {
    var host = field('ordersHost');
    if (!host) return;
    var html = '';
    if (!STATE.orders.loggedIn) {
      html += '<div class="ad-sync-row">' +
        '<div class="ad-sync-text">ログインして同期しませんか？</div>' +
        '<button type="button" class="ad-btn is-filled" data-login-btn' + (STATE.orders.authBusy ? ' disabled' : '') + '>' +
          (STATE.orders.authBusy ? 'ログイン中…' : 'ログイン') + '</button>' +
      '</div>';
    } else {
      var name = STATE.orders.accountName || STATE.orders.accountId || '?';
      var initial = name.trim().slice(0, 1).toUpperCase();
      html += '<div class="ad-account-row">' +
        '<span class="ad-avatar">' + esc(initial) + '</span>' +
        '<span class="ad-account-meta"><b>' + esc(name) + '</b><span>ログイン中 ・ アカウントに同期</span></span>' +
        '<button type="button" class="ad-btn is-text" data-logout-btn>ログアウト</button>' +
      '</div>';
    }
    if (STATE.orders.listError) html += '<div class="ad-inline-note is-error">' + esc(STATE.orders.listError) + '</div>';

    var items = ordersListItems();
    html += '<section class="ad-orders-section">' +
      '<div class="ad-section-head"><h2 class="ad-section-title">自分の注文</h2></div>';
    if (!items.length) {
      html += '<p class="ad-empty-plain">まだ注文はありません</p>';
    } else {
      html += '<div class="ad-order-list">' + items.map(orderCardHtml).join('') + '</div>';
    }
    html += '</section>';

    html += '<section class="ad-add-block">' +
      '<h2 class="ad-section-title">注文IDで追加</h2>' +
      '<div class="ad-add-row">' +
        '<input class="ad-underline-input" data-add-order-id placeholder="注文ID" autocomplete="off" spellcheck="false"/>' +
        '<input class="ad-underline-input" data-add-order-token placeholder="確認用コード" autocomplete="off" spellcheck="false"/>' +
        '<button type="button" class="ad-btn is-tonal" data-add-order-btn' + (STATE.orders.addBusy ? ' disabled' : '') + '>追加</button>' +
      '</div>' +
    '</section>';
    host.innerHTML = html;
    wireBrokenImages(host);
  }

  function statTile(label, value, sub) {
    return '<div class="ad-stat-tile"><span class="ad-stat-label">' + esc(label) + '</span>' +
      '<b class="ad-stat-value">' + value + '</b>' +
      '<span class="ad-stat-sub">' + (sub || '') + '</span></div>';
  }
  function kv(label, valueHtml) {
    return '<div class="ad-kv-row"><dt>' + esc(label) + '</dt><dd>' + valueHtml + '</dd></div>';
  }

  // v10: 注文詳細の右上ヘッダーに置く操作（決済ページを開く / キャンセル / 同じ内容の広告を作成）。
  // 「状態を更新」（重複）は右上の更新ボタンに一本化したのでここには出さない。
  function orderHeadActionsHtml(order, detail, token) {
    if (!order) return '';
    var out = [];
    if (order.status === 'awaiting_payment') {
      var payment = detail && detail.payment;
      if (payment && payment.checkout_url && payment.status !== 'completed') {
        out.push('<a class="ad-btn is-filled" href="' + esc(payment.checkout_url) + '" target="_blank" rel="noopener">決済ページを開く</a>');
      } else if (token) {
        out.push('<button type="button" class="ad-btn is-filled" data-order-checkout="' + esc(order.id) + '">決済ページを発行</button>');
      }
      out.push('<button type="button" class="ad-btn is-danger" data-order-cancel="' + esc(order.id) + '">キャンセル</button>');
    }
    out.push('<button type="button" class="ad-btn is-tonal" data-order-duplicate="' + esc(order.id) + '">同じ内容の広告を作成</button>');
    return '<div class="ad-head-actions">' + out.join('') + '</div>';
  }

  function budgetQuoteHtml(quote) {
    if (!quote) return '';
    return '<div class="ad-quote-grid">' +
      '<div><span>現在の日額</span><b>' + esc(yen(quote.old_daily_budget_yen)) + '/日</b></div>' +
      '<div><span>新しい日額</span><b>' + esc(yen(quote.new_daily_budget_yen)) + '/日</b></div>' +
      '<div><span>追加でお支払い</span><b class="is-amount">' + esc(yen(quote.amount_jpy)) + '</b></div>' +
      '<div><span>反映予定</span><b>' + esc(nextHourLabel(quote.effective_hour)) + '〜</b></div>' +
    '</div>';
  }

  function budgetSectionHtml(order, changes, token) {
    var parts = [];
    var pending = order.pending_daily_budget_yen !== null && order.pending_daily_budget_yen !== undefined;
    if (pending) {
      parts.push('<p class="ad-inline-note">次の正時（' + esc(nextHourLabel(order.pending_effective_hour)) + '）から <b>' + esc(yen(order.pending_daily_budget_yen)) + '/日</b> に反映予定です。</p>');
    }
    var canIncrease = order.status === 'active' && order.ends_at && Date.parse(order.ends_at) > Date.now() && !pending;
    if (canIncrease) {
      var b = STATE.orders.budget;
      var maxNew = (STATE.rules && STATE.rules.max_daily_yen) || 8000;
      var placeholder = b.mode === 'add' ? ('+' + Math.max(1, order.daily_budget_yen)) : String(Math.min(maxNew, order.daily_budget_yen + 10));
      var html = '';
      html += '<div class="ad-seg" role="group" aria-label="入力方法">' +
        '<button type="button" class="ad-seg-btn' + (b.mode === 'new' ? ' is-on' : '') + '" data-budget-mode="new">新しい日額で指定</button>' +
        '<button type="button" class="ad-seg-btn' + (b.mode === 'add' ? ' is-on' : '') + '" data-budget-mode="add">追加日額で指定</button>' +
        '</div>';
      html += '<div class="ad-budget-row">' +
        '<input class="ad-underline-input ad-budget-input" data-budget-input type="number" inputmode="numeric" min="1" step="1" placeholder="' + esc(placeholder) + '" value="' + esc(b.input) + '" aria-label="' + (b.mode === 'add' ? '追加する日額' : '新しい日額') + '"/>' +
        '<button type="button" class="ad-btn is-tonal" data-budget-preview="1"' + (b.busy ? ' disabled' : '') + '>差額を計算</button>' +
        '</div>';
      html += budgetQuoteHtml(b.quote);
      if (b.checkoutUrl) {
        html += '<div class="ad-actions-row">' +
          '<a class="ad-btn is-filled" href="' + esc(b.checkoutUrl) + '" target="_blank" rel="noopener">決済ページを開く</a>' +
          '<button type="button" class="ad-btn is-tonal" data-order-refresh="' + esc(order.id) + '">支払い状況を確認</button>' +
          '</div>';
      } else if (b.quote) {
        html += '<div class="ad-actions-row"><button type="button" class="ad-btn is-filled" data-budget-submit="1"' + (b.busy ? ' disabled' : '') + '>差額を支払って日額を引き上げる</button></div>';
      }
      parts.push('<section class="ad-budget-box"><h3 class="ad-subhead">日額を引き上げる</h3>' + html + '</section>');
    }
    var awaiting = (changes || []).filter(function (c) { return c.status === 'awaiting_payment'; })[0];
    if (awaiting && STATE.orders.budget.checkoutUrl) {
      parts.push('<div class="ad-actions-row"><a class="ad-btn is-filled" href="' + esc(STATE.orders.budget.checkoutUrl) + '" target="_blank" rel="noopener">日額引き上げの決済ページを開く（' + esc(yen(awaiting.amount_jpy)) + '）</a></div>');
    }
    return parts.length ? parts.join('') : '';
  }

  function hourlyTableHtml(hourly) {
    if (!hourly || !hourly.length) return '<p class="ad-empty-plain">まだ1時間ごとの計測データはありません。</p>';
    var rows = hourly.slice(-48).slice().reverse().map(function (h) {
      return '<tr>' +
        '<td>' + esc(fmtShort(h.hour)) + '</td>' +
        '<td class="num">' + esc(num(h.impressions)) + '</td>' +
        '<td class="num">' + esc(pct(h.computed_share, 2)) + '</td>' +
        '<td class="num">' + esc(pct(h.actual_share, 2)) + '</td>' +
        '<td class="num">' + esc(num(h.clicks)) + '</td>' +
        '</tr>';
    }).join('');
    return '<div class="ad-table-wrap"><table class="ad-table"><thead><tr>' +
      '<th>時間</th><th class="num">表示回数</th><th class="num">計算上</th><th class="num">実際</th><th class="num">クリック</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function budgetChangesHtml(changes) {
    var rows = changes.map(function (c) {
      return '<tr>' +
        '<td>' + esc(fmtDateTime(c.created_at)) + '</td>' +
        '<td class="num">' + esc(yen(c.old_daily_budget_yen)) + ' → ' + esc(yen(c.new_daily_budget_yen)) + '</td>' +
        '<td class="num">' + esc(yen(c.amount_jpy)) + '</td>' +
        '<td>' + esc(BUDGET_CHANGE_LABEL[c.status] || c.status) + (c.status === 'scheduled' ? '（' + esc(nextHourLabel(c.effective_hour)) + '〜）' : '') + '</td>' +
      '</tr>';
    }).join('');
    return '<div class="ad-table-wrap"><table class="ad-table"><thead><tr><th>申請日時</th><th class="num">日額の変更</th><th class="num">追加金額</th><th>状況</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function orderDetailTargets() {
    return {
      head: field('orderHeadHost'),
      actions: field('orderHeadActions'),
      body: field('orderDetailHost')
    };
  }

  // v10: 注文詳細は独立した全画面スクリーン（app/order.ui）に描画する。
  //   orderHeadHost    タイトル・注文ID・状態
  //   orderHeadActions 右上の操作（決済ページを開く / キャンセル / 同じ内容の広告を作成）
  //   orderDetailHost  本文（統計・KV・プレビュー・日額引き上げ・グラフ・表）
  function renderOrderDetail() {
    var tg = orderDetailTargets();
    if (!tg.body && !tg.head && !tg.actions) return;
    var id = STATE.orders.selectedId;
    var detail = STATE.orders.detail;
    var summary = (detail && detail.order) || STATE.orders.headSummary || null;
    var token = STATE.orders.detailSource === 'local' ? localToken(id) : '';

    if (tg.head) {
      var headTitle = summary ? orderTitle(summary) : id;
      tg.head.innerHTML = '<div class="ad-order-head">' +
        '<h2 class="ad-order-heading">' + esc(headTitle) + '</h2>' +
        '<div class="ad-detail-id"><code>' + esc(id) + '</code>' + copyBtnHtml(id, '注文IDをコピーしました') +
          (summary ? ' ' + statusPill(summary.status) : '') + '</div>' +
        '</div>';
    }
    if (tg.actions) {
      tg.actions.innerHTML = summary ? orderHeadActionsHtml(summary, detail, token) : '';
    }
    if (!tg.body) return;
    var host = tg.body;
    if (STATE.orders.detailLoading) {
      host.innerHTML = '<div class="ad-loading">注文を読み込んでいます…</div>';
      return;
    }
    if (STATE.orders.detailError) {
      host.innerHTML = '<div class="ad-card ad-empty">' + esc(STATE.orders.detailError) + '</div>';
      return;
    }
    if (!detail || !detail.order) { host.innerHTML = ''; return; }
    var order = detail.order;
    var stats = detail.stats || { totals: {}, hourly: [], allocation: {} };
    var tot = stats.totals || {};
    var pending = order.pending_daily_budget_yen !== null && order.pending_daily_budget_yen !== undefined;
    var computedCur = tot.computed_share_current !== undefined && tot.computed_share_current !== null ? tot.computed_share_current : (stats.allocation && stats.allocation.computed_share_current);
    var computedAvg = tot.computed_share_avg;
    var budget = budgetSectionHtml(order, detail.budget_changes || [], token);

    var html = '<article class="ad-card ad-detail-card">' +
      '<div class="ad-stat-grid">' +
        statTile('現在日額', esc(yen(order.daily_budget_yen)) + '<small>/日</small>', pending ? '次正時から ' + esc(yen(order.pending_daily_budget_yen)) + '/日' : (order.coupon_code && Number(order.amount_jpy) === 0 ? 'クーポンで無料' : '累計 ' + esc(yen(order.total_paid_jpy)))) +
        statTile('累計表示回数', esc(num(order.impressions_total)), 'クリック ' + esc(num(order.clicks_total))) +
        statTile('計算上シェア', esc(pct(computedCur, 2)), '平均 ' + esc(pct(computedAvg, 2))) +
        statTile('実際のシェア', esc(pct(tot.actual_share, 2)), esc(num(tot.hourly_impressions)) + ' ÷ 枠内総表示 ' + esc(num(tot.slot_impressions_total))) +
      '</div>' +
      '<dl class="ad-kv">' +
        kv('掲載期間', esc(fmtDateTime(order.started_at)) + ' 〜 ' + esc(order.ends_at ? fmtDateTime(order.ends_at) : '（承認後に確定）') +
          (order.remaining_ms !== null && order.remaining_ms !== undefined ? '（残り ' + esc(remainingDays(order.remaining_ms)) + '）' : '')) +
        kv('終了日時', esc(order.ends_at ? fmtDateTime(order.ends_at) : '未定')) +
        kv('決済', esc(paymentSummaryText(detail)) +
          (detail.payment && detail.payment.paid_at ? ' ・ ' + esc(fmtDateTime(detail.payment.paid_at)) : '')) +
        (order.status === 'awaiting_payment' && order.payment_due_at ? kv('支払い期限', esc(fmtDateTime(order.payment_due_at))) : '') +
        (order.coupon_code ? kv('クーポン', esc(order.coupon_code) +
          (Number(order.discount_amount_jpy) ? '（−' + esc(yen(order.discount_amount_jpy)) + '）' : '') +
          (order.original_amount_jpy ? ' ・ 通常 ' + esc(yen(order.original_amount_jpy)) : '')) : '') +
        (token ? kv('確認用コード', '<code class="ad-token">' + esc(token) + '</code>' + copyBtnHtml(token, '確認用コードをコピーしました')) : '') +
      '</dl>' +
      (order.creative ? '<div class="ad-detail-preview">' + creativePreviewHtml(order.creative) + '</div>' : '') +
      budget +
      '</article>';

    var shareTone = (tot.actual_share !== undefined && tot.actual_share !== null && computedAvg !== undefined && computedAvg !== null)
      ? '<div class="ad-legend">' +
          '<span class="ad-legend-item"><i class="ad-dot is-actual"></i>実際 <b>' + esc(pct(tot.actual_share, 1)) + '</b></span>' +
          '<span class="ad-legend-item"><i class="ad-dot is-computed"></i>想定 <b>' + esc(pct(computedAvg, 1)) + '</b></span>' +
          '<span class="ad-legend-item"><i class="ad-dot is-gap"></i>ズレ <b>' + esc(signedPt(Number(tot.actual_share || 0) - Number(computedAvg || 0))) + '</b></span>' +
        '</div>' : '';
    html += '<article class="ad-card ad-chart-card">' +
      '<div class="ad-block-head"><div class="ad-block-title-row"><h2 class="ad-block-title">表示回数</h2>' +
      '<span class="ad-block-total">累計 ' + esc(num(order.impressions_total)) + ' 回</span></div></div>' +
      '<div class="ad-chart" data-chart="detail-impressions"></div>' +
      '</article>' +
      '<article class="ad-card ad-chart-card">' +
      '<div class="ad-block-head"><div class="ad-block-title-row"><h2 class="ad-block-title">シェア</h2></div>' + shareTone + '</div>' +
      '<div class="ad-chart" data-chart="detail-share"></div>' +
      '</article>' +
      '<article class="ad-card ad-table-card">' +
      '<h2 class="ad-block-title">1時間ごとの実績</h2>' + hourlyTableHtml(stats.hourly || []) +
      '</article>';

    if (detail.budget_changes && detail.budget_changes.length) {
      html += '<article class="ad-card ad-table-card"><h2 class="ad-block-title">日額変更の履歴</h2>' + budgetChangesHtml(detail.budget_changes) + '</article>';
    }
    host.innerHTML = html;
    wireBrokenImages(host);
    paintDetailCharts();
  }

  function detailModel() {
    var detail = STATE.orders.detail;
    var hourly = (detail && detail.stats && detail.stats.hourly) || [];
    var buckets = hourly.map(function (h) {
      var slotImp = Number(h.slot_impressions) || 0;
      var imp = Number(h.impressions) || 0;
      var computed = Number(h.computed_share);
      return {
        t: hourKeyOf(h.hour), kind: 'hour',
        impressions: imp, slotImpressions: slotImp,
        computed: isFinite(computed) ? computed : null,
        actual: slotImp > 0 ? imp / slotImp : Number(h.actual_share) || 0,
        hasData: slotImp > 0 || imp > 0 || (isFinite(computed) && computed > 0)
      };
    });
    if (!buckets.length) {
      var curHour = Math.floor(Date.now() / HOUR) * HOUR;
      var empty = [];
      for (var i = 23; i >= 0; i--) empty.push({ t: curHour - i * HOUR, kind: 'hour', impressions: 0, slotImpressions: 0, computed: null, actual: null, hasData: false });
      return { buckets: empty, period: '24h', kind: 'hour', totalImpressions: 0, hasData: false, ariaLabel: '個別の表示回数' };
    }
    return {
      buckets: buckets, period: 'all', kind: 'hour',
      totalImpressions: buckets.reduce(function (a, b) { return a + b.impressions; }, 0),
      hasData: true, ariaLabel: '個別の表示回数'
    };
  }

  function paintDetailCharts() {
    var imp = qs('#app-root [data-chart="detail-impressions"]');
    var sh = qs('#app-root [data-chart="detail-share"]');
    if (!imp && !sh) return;
    var model = detailModel();
    if (imp) { var w1 = chartWidth(imp); imp.innerHTML = buildLineChartSvg(model, w1, chartHeight(imp, w1), 'adLineFillDetail'); }
    if (sh) { var w2 = chartWidth(sh); sh.innerHTML = buildShareStepSvg(model, w2, chartHeight(sh, w2), { ariaLabel: '個別シェアの推移' }); }
  }

  function loadOrderDetail(id, source, opts) {
    opts = opts || {};
    var endSpinner = opts.spinner ? showSpinner('注文を読み込んでいます') : null;
    var finish = function () {
      if (endSpinner) { endSpinner(); endSpinner = null; }
    };
    STATE.orders.detailLoading = true;
    STATE.orders.detailError = '';
    if (STATE.orders.selectedId === id) renderOrderDetail();
    var req;
    if (source === 'account') {
      var auth = currentAuth();
      if (!auth) {
        STATE.orders.detailLoading = false;
        STATE.orders.detailError = 'ログインが必要です';
        renderOrderDetail();
        finish();
        return Promise.resolve();
      }
      req = api('/v1/account/orders/' + encodeURIComponent(id), { method: 'POST', body: { account: auth } }).then(function (res) {
        if (!res.ok) return { ok: false, res: res };
        var json = res.json;
        return { ok: true, detail: { order: json.order, payment: json.payment, payments: json.payments || [], budget_changes: json.budget_changes || [], daily: json.daily || [], stats: json.stats || null, slot_stats: json.slot_stats || null } };
      });
    } else {
      var token = localToken(id);
      if (!token) {
        STATE.orders.detailLoading = false;
        STATE.orders.detailError = '確認用コードが見つかりません';
        renderOrderDetail();
        finish();
        return Promise.resolve();
      }
      req = api('/v1/orders/' + encodeURIComponent(id), { headers: { 'X-Order-Token': token } }).then(function (res) {
        if (!res.ok) return { ok: false, res: res };
        var base = res.json;
        return api('/v1/orders/' + encodeURIComponent(id) + '/stats', { headers: { 'X-Order-Token': token } }).then(function (sres) {
          return { ok: true, detail: { order: base.order, payment: base.payment, payments: base.payments || [], budget_changes: base.budget_changes || [], daily: base.daily || [], stats: sres.ok ? sres.json : null, slot_stats: null } };
        });
      });
    }
    return req.then(function (result) {
      if (STATE.orders.selectedId !== id) return;
      STATE.orders.detailLoading = false;
      if (!result.ok) {
        STATE.orders.detailError = errorMessage(result.res, '注文を読み込めませんでした');
        renderOrderDetail();
        return;
      }
      STATE.orders.detail = result.detail;
      STATE.orders.headSummary = result.detail.order;
      if (result.detail.stats) STATE.overviewOrderStats[id] = result.detail.stats;
      renderOrderDetail();
    }).then(finish, finish);
  }

  function findOrderSummary(id, source) {
    if (source === 'account') {
      for (var i = 0; i < STATE.orders.accountOrders.length; i += 1) {
        if (STATE.orders.accountOrders[i].id === id) return STATE.orders.accountOrders[i];
      }
      return null;
    }
    var d = STATE.orders.localDetails[id];
    return d && d.order ? d.order : null;
  }

  // v10: 注文を開く = mosaicboard の独立した全画面スクリーン app/order.ui へ
  // UI.navigate('order')（transition="fullscreen" → 本物の enterScreen/leaveScreen 420ms）。
  function openOrderDetail(id, source) {
    var src = source || 'local';
    if (STATE.orders.navigating && STATE.orders.selectedId === id) return;
    STATE.orders.selectedId = id;
    STATE.orders.detailSource = src;
    STATE.orders.detail = null;
    STATE.orders.headSummary = findOrderSummary(id, src);
    STATE.orders.detailError = '';
    STATE.orders.detailLoading = true;
    STATE.orders.budget = { mode: 'new', input: '', quote: null, checkoutUrl: '', busy: false };
    var rt = mbRuntime();
    if (rt && rt.currentScreen !== 'order') {
      STATE.orders.navigating = true;
      try {
        var p = rt.navigate('order');
        if (p && typeof p.then === 'function') {
          p.then(function () { STATE.orders.navigating = false; }, function () { STATE.orders.navigating = false; renderOrders(); });
        } else {
          STATE.orders.navigating = false;
        }
      } catch (e) { STATE.orders.navigating = false; }
    }
    renderOrderDetail(); // スクリーンがまだマウント前なら no-op（onOrderScreenMounted が描く）
    loadOrderDetail(id, src, { spinner: true });
  }

  function closeOrderDetail() {
    STATE.orders.selectedId = '';
    STATE.orders.detail = null;
    STATE.orders.headSummary = null;
    STATE.orders.detailError = '';
    STATE.orders.detailLoading = false;
    var rt = mbRuntime();
    if (rt && rt.currentScreen === 'order') {
      try {
        var pending = rt.back();
        if (pending && typeof pending.then === 'function') {
          pending.then(function () { renderOrders(); }, function () { renderOrders(); });
        }
      } catch (e) { renderOrders(); }
    } else {
      renderOrders();
    }
  }

  // 注文詳細スクリーンの「更新」ボタン（右上）: 詳細を読み直す。
  function refreshOrderDetail() {
    var id = STATE.orders.selectedId;
    if (!id) return;
    loadOrderDetail(id, STATE.orders.detailSource, { spinner: true }).then(function () {
      refreshLocalOrders();
      toast('状態を更新しました');
    });
  }

  // 「同じ内容の広告を作成」: クリエイティブと広告主情報だけを引き継ぎ、
  // 枠（slot_id）と価格（日額・日数）は未入力のまま 新規広告 を開く。
  function duplicateOrderCommand(id) {
    var detail = STATE.orders.detail;
    var order = (detail && detail.order) || STATE.orders.headSummary;
    if (!order) return;
    var c = order.creative || {};
    var links = Array.isArray(c.links) ? c.links : [];
    var type = (c.type === 'saetab_link' || order.slot_id === 'saetab_link') ? 'saetab_link' : 'banner';
    STATE.newAd.draft = {
      dailyBudgetInput: '',
      durationInput: '',
      couponInput: '',
      iconUrl: type === 'banner' ? (c.icon_url || '') : '',
      titleInput: type === 'banner' ? (c.title || '') : '',
      textInput: type === 'banner' ? (c.text || '') : '',
      link1Label: (links[0] && links[0].label) || '',
      link1Url: (links[0] && links[0].url) || '',
      link2Label: (links[1] && links[1].label) || '',
      link2Url: (links[1] && links[1].url) || '',
      saetabIconUrl: type === 'saetab_link' ? (c.icon_url || '') : '',
      saetabTitle: type === 'saetab_link' ? (c.title || '') : '',
      saetabUrl: type === 'saetab_link' ? (c.url || '') : '',
      advertiserName: order.advertiser_name || '',
      advertiserEmail: order.advertiser_email || ''
    };
    STATE.newAd.slotId = '';
    STATE.newAd.prefill = { creativeType: type, fromOrderId: order.id };
    STATE.newAd.pendingOpen = true;
    STATE.newAd.coupon = { applied: null, error: '', checking: false, seq: 0, timer: null };
    STATE.orders.selectedId = '';
    STATE.orders.detail = null;
    STATE.orders.headSummary = null;
    STATE.orders.detailError = '';
    STATE.orders.detailLoading = false;
    var rt = mbRuntime();
    if (!rt) { STATE.newAd.pendingOpen = false; return; }
    var go = Promise.resolve();
    if (rt.currentScreen === 'order') {
      try { go = Promise.resolve(rt.back()).catch(function () { /* ignore */ }); } catch (e) { go = Promise.resolve(); }
    }
    // 注文詳細の leaveScreen（420ms）が終わってから 新規広告 へ遷移する
    go.then(function () {
      return new Promise(function (resolve) { window.setTimeout(resolve, 460); });
    }).then(function () {
      return rt.navigate('new');
    }).catch(function () { STATE.newAd.pendingOpen = false; });
  }

  function budgetPreviewCommand() {
    var id = STATE.orders.selectedId;
    if (!id) return;
    var inputEl = qs('#app-root [data-budget-input]');
    var raw = inputEl ? String(inputEl.value || '').trim() : String(STATE.orders.budget.input || '').trim();
    STATE.orders.budget.input = raw;
    var value = Number(raw);
    var mode = STATE.orders.budget.mode;
    if (!raw || !isFinite(value) || Math.floor(value) !== value || value < 1) {
      toast(mode === 'add' ? '追加する日額を1円以上の整数で入力してください' : '新しい日額を1円以上の整数で入力してください');
      return;
    }
    var body = mode === 'add' ? { additional_daily_yen: value } : { new_daily_budget_yen: value };
    var headers = {};
    if (STATE.orders.detailSource === 'local') headers['X-Order-Token'] = localToken(id);
    else { var auth = currentAuth(); if (!auth) { toast('ログインが必要です'); return; } body.account = auth; }
    STATE.orders.budget.busy = true;
    STATE.orders.budget.quote = null;
    STATE.orders.budget.checkoutUrl = '';
    renderOrderDetail();
    api('/v1/orders/' + encodeURIComponent(id) + '/budget/preview', { method: 'POST', headers: headers, body: body }).then(function (res) {
      STATE.orders.budget.busy = false;
      if (!res.ok) { toast(errorMessage(res, '差額を計算できませんでした')); renderOrderDetail(); return; }
      STATE.orders.budget.quote = res.json.quote;
      renderOrderDetail();
    });
  }

  function budgetSubmitCommand() {
    var id = STATE.orders.selectedId;
    if (!id || !STATE.orders.budget.quote) { toast('先に「差額を計算」を押してください'); return; }
    var body = { new_daily_budget_yen: STATE.orders.budget.quote.new_daily_budget_yen };
    var headers = {};
    if (STATE.orders.detailSource === 'local') headers['X-Order-Token'] = localToken(id);
    else { var auth = currentAuth(); if (!auth) { toast('ログインが必要です'); return; } body.account = auth; }
    STATE.orders.budget.busy = true;
    renderOrderDetail();
    api('/v1/orders/' + encodeURIComponent(id) + '/budget', { method: 'POST', headers: headers, body: body }).then(function (res) {
      STATE.orders.budget.busy = false;
      if (!res.ok) { toast(errorMessage(res, '日額引き上げの決済を作成できませんでした')); renderOrderDetail(); return; }
      STATE.orders.budget.checkoutUrl = res.json.checkout_url || '';
      STATE.orders.budget.quote = res.json.quote || STATE.orders.budget.quote;
      if (STATE.orders.detail) {
        STATE.orders.detail.budget_changes = [res.json.change].concat(STATE.orders.detail.budget_changes || []);
      }
      renderOrderDetail();
      toast('差額の決済ページを発行しました。お支払い後に「支払い状況を確認」を押してください');
    });
  }

  function orderCheckoutCommand(id) {
    var token = localToken(id);
    if (!token) return;
    api('/v1/orders/' + encodeURIComponent(id) + '/checkout', { method: 'POST', headers: { 'X-Order-Token': token }, body: {} }).then(function (res) {
      if (!res.ok) { toast(errorMessage(res, '決済ページを発行できませんでした')); return; }
      var url = res.json.payment && res.json.payment.checkout_url;
      if (url) window.open(url, '_blank', 'noopener');
      loadOrderDetail(id, STATE.orders.detailSource);
    });
  }

  // v8: 購入者による注文キャンセル（支払い待ちのみ）。確認ダイアログ → Worker の cancel API。
  function orderCancelCommand(id) {
    if (!id) return;
    var ok = window.confirm('この注文をキャンセルしますか？\n枠が解放され、発行済みの決済ページ（Square の支払いリンク）は無効になります。');
    if (!ok) return;
    var headers = {};
    var body = {};
    if (STATE.orders.detailSource === 'local') {
      var token = localToken(id);
      if (!token) { toast('確認用コードが見つかりません'); return; }
      headers['X-Order-Token'] = token;
    } else {
      var auth = currentAuth();
      if (!auth) { toast('ログインが必要です'); return; }
      body.account = auth;
    }
    var btn = qs('#app-root [data-order-cancel="' + id + '"]');
    if (btn) { btn.disabled = true; }
    api('/v1/orders/' + encodeURIComponent(id) + '/cancel', { method: 'POST', headers: headers, body: body }).then(function (res) {
      if (btn) { btn.disabled = false; }
      if (!res.ok) { toast(errorMessage(res, 'キャンセルできませんでした')); return; }
      toast('注文をキャンセルしました。枠を解放しました');
      if (STATE.orders.detail && res.json && res.json.order) STATE.orders.detail.order = res.json.order;
      if (STATE.orders.detail && res.json && res.json.payment) STATE.orders.detail.payment = res.json.payment;
      if (STATE.orders.headSummary && res.json && res.json.order) STATE.orders.headSummary = Object.assign({}, STATE.orders.headSummary, res.json.order);
      renderOrderDetail();
      loadOrderDetail(id, STATE.orders.detailSource);
      refreshLocalOrders();
      loadAllSlotStats().then(function () { if (STATE.tab === 'availability') renderAvailability(); });
    });
  }

  function addOrderById() {
    var idEl = qs('#app-root [data-add-order-id]');
    var tkEl = qs('#app-root [data-add-order-token]');
    var id = idEl ? String(idEl.value || '').trim() : '';
    var token = tkEl ? String(tkEl.value || '').trim() : '';
    if (!id || !token) { toast('注文IDと確認用コードを入力してください'); return; }
    if (STATE.orders.addBusy) return;
    STATE.orders.addBusy = true;
    var btn = qs('#app-root [data-add-order-btn]'); if (btn) btn.disabled = true;
    api('/v1/orders/' + encodeURIComponent(id), { headers: { 'X-Order-Token': token } }).then(function (res) {
      STATE.orders.addBusy = false;
      var b = qs('#app-root [data-add-order-btn]'); if (b) b.disabled = false;
      if (!res.ok) {
        toast(errorMessage(res, '注文が見つかりませんでした。注文IDと確認用コードをご確認ください'));
        return;
      }
      saveLocalOrder(id, token);
      STATE.orders.localDetails[id] = res.json;
      if (STATE.orders.loggedIn && currentAuth()) {
        api('/v1/account/orders/' + encodeURIComponent(id) + '/link', { method: 'POST', headers: { 'X-Order-Token': token }, body: { account: currentAuth() } }).then(function (lres) {
          if (lres.ok) syncAccountOrders({ skipLink: true });
        });
      }
      toast('注文を追加しました');
      openOrderDetail(id, STATE.orders.loggedIn ? 'local' : 'local');
    });
  }

  /* ======================================================================== */
  /* 新規広告（全画面モーダル）                                               */
  /* ======================================================================== */

  function selectedSlot() { return slotInfo(STATE.newAd.slotId); }

  // v10: 広告の種類。枠が未選択でも「同じ内容の広告を作成」の引き継ぎ中は
  // 元の注文の種類でプレビューと入力欄を出す（枠はあくまで未選択のまま）。
  function activeCreativeType() {
    var s = selectedSlot();
    if (s) return (s.creative_type === 'saetab_link' || s.id === 'saetab_link') ? 'saetab_link' : 'banner';
    if (STATE.newAd.prefill && STATE.newAd.prefill.creativeType) return STATE.newAd.prefill.creativeType;
    return '';
  }

  function collectCreative() {
    var type = activeCreativeType();
    if (!type) return null;
    if (type === 'saetab_link') {
      return {
        type: 'saetab_link',
        icon_url: val('saetabIconUrl').trim(),
        title: val('saetabTitle').trim(),
        url: val('saetabUrl').trim()
      };
    }
    var links = [];
    var l1 = { label: val('link1Label').trim(), url: val('link1Url').trim() };
    if (l1.label || l1.url) links.push(l1);
    var l2 = { label: val('link2Label').trim(), url: val('link2Url').trim() };
    if (l2.label || l2.url) links.push(l2);
    return {
      type: 'banner',
      icon_url: val('iconUrl').trim(),
      title: val('titleInput').trim(),
      text: val('textInput').trim(),
      links: links
    };
  }

  // v10: アイコン画像のURL と リンク1 は任意（空でOK）。値がある時だけ形式を検証し、
  // リンクは「表示文字とURLの両方」がそろっている時だけ有効（片方だけは明確なエラー）。
  function validateCreative(creative) {
    if (!creative) return '広告の種類を選択してください';
    var iconUrl = (creative.icon_url || '').trim();
    if (iconUrl && !/^https?:\/\/\S+$/.test(iconUrl)) return 'アイコン画像のURLは http(s) で入力してください（任意）';
    if (!(creative.title || '').trim()) return 'タイトルを入力してください';
    if (creative.type === 'saetab_link') {
      if (!/^https?:\/\/\S+$/.test(creative.url || '')) return 'リンク先URLを http(s) で入力してください';
    } else {
      if (!(creative.text || '').trim()) return '広告本文を入力してください';
      var links = creative.links || [];
      if (links.length > 2) return 'リンクは最大2件です';
      for (var i = 0; i < links.length; i += 1) {
        var l = links[i] || {};
        var label = (l.label || '').trim();
        var url = (l.url || '').trim();
        if (!label && !url) continue;
        if (!label) return 'リンク' + (i + 1) + 'の表示文字を入力してください（URLだけのリンクは登録できません）';
        if (!url) return 'リンク' + (i + 1) + 'のURLを入力してください（表示文字だけのリンクは登録できません）';
        if (!/^https?:\/\/\S+$/.test(url)) return 'リンク' + (i + 1) + 'のURLは http(s) で入力してください';
      }
    }
    return '';
  }

  /* ---- v8 ad preview -----------------------------------------------------
   * The preview card always shows a real ad mockup that follows the embed.js
   * creative spec (banner: icon + title + text + link pills + PR tag;
   * saetab_link: icon + title + host + arrow + PR tag). Untyped fields show
   * muted sample text so the card is never empty; typing swaps each field in
   * real time and switching 共通バナー ↔ SaeTabリンク switches the layout. */
  var PREVIEW_SAMPLE_BANNER = {
    title: 'ここにタイトルが入ります',
    text: 'ここに広告の本文が入ります。入力した内容がリアルタイムでプレビューに反映されます。'
  };
  var PREVIEW_SAMPLE_SAETAB = {
    title: 'ここにタイトルが入ります',
    url: 'example.com'
  };

  function creativePreviewHtml(creative) {
    var c = creative || {};
    var type = c.type === 'saetab_link' ? 'saetab_link' : 'banner';
    var iconUrl = (c.icon_url || '').trim();
    var title = (c.title || '').trim();
    if (type === 'saetab_link') {
      var url = (c.url || '').trim();
      return '<div class="ad-pv-saetab">' + iconBoxHtml(iconUrl, title || 'A') +
        '<span class="ad-pv-body"><span class="ad-pv-title' + (title ? '' : ' is-ph') + '">' +
          esc(title || PREVIEW_SAMPLE_SAETAB.title) + '</span>' +
        '<span class="ad-pv-url' + (url ? '' : ' is-ph') + '">' + esc(hostOf(url) || PREVIEW_SAMPLE_SAETAB.url) + '</span></span>' +
        '<span class="ad-pv-arrow" aria-hidden="true">→</span>' +
        '<span class="ad-pv-tag">PR</span></div>';
    }
    var text = (c.text || '').trim();
    var links = (c.links || []).filter(function (l) {
      return l && ((l.label || '').trim() || (l.url || '').trim());
    });
    var linksHtml = links.length ? '<span class="ad-pv-links">' + links.map(function (link) {
      var label = (link.label || '').trim() || hostOf(link.url) || 'リンク';
      return '<span class="ad-pv-link">' + esc(label) + ' <span class="ad-pv-link-arrow" aria-hidden="true">→</span></span>';
    }).join('') + '</span>' : '';
    // v10: リンク1 は任意。未入力のときは空のリンクピルもサンプルも出さない。
    // アイコン画像のURLが無い時は iconBoxHtml が頭文字のフォールバックだけを出す。
    return '<div class="ad-pv-banner">' + iconBoxHtml(iconUrl, title || 'A') +
      '<span class="ad-pv-body"><span class="ad-pv-title' + (title ? '' : ' is-ph') + '">' +
        esc(title || PREVIEW_SAMPLE_BANNER.title) + '</span>' +
        '<span class="ad-pv-text' + (text ? '' : ' is-ph') + '">' + esc(text || PREVIEW_SAMPLE_BANNER.text) + '</span>' +
        linksHtml + '</span>' +
      '<span class="ad-pv-tag">PR</span></div>';
  }

  function updateDailyBudgetHint() {
    var hint = field('dailyBudgetHint');
    var s = selectedSlot();
    var rule = s ? (ruleFor(s.id) || {}) : null;
    if (hint) {
      var min = rule && rule.min_daily_yen !== undefined ? rule.min_daily_yen : (s ? s.min_daily_yen : 22);
      var max = rule && rule.max_daily_yen !== undefined ? rule.max_daily_yen : 8000;
      hint.textContent = yen(min) + '〜' + yen(max);
    }
    var durHint = field('durationHint');
    if (durHint) durHint.textContent = '1〜' + num((STATE.rules && STATE.rules.max_duration_days) || 90) + '日';
  }

  function syncSlotFieldVisibility() {
    var type = activeCreativeType();
    var banner = field('bannerFields');
    var saetab = field('saetabFields');
    if (banner) banner.hidden = type !== 'banner';
    if (saetab) saetab.hidden = type !== 'saetab_link';
  }

  function slotCardsSignature(slots) {
    return slots.map(function (s) {
      return [s.id, s.available ? 1 : 0, s.remaining, s.min_daily_yen, s.max_daily_yen].join(':');
    }).join('|');
  }

  function syncSlotCardSelection() {
    var host = field('slotCardsHost');
    if (!host) return;
    Array.prototype.forEach.call(host.querySelectorAll('[data-slot-pick]'), function (btn) {
      var id = btn.getAttribute('data-slot-pick');
      var selected = id === STATE.newAd.slotId && !isSlotPaused(id);
      // class toggle only (no innerHTML rebuild) so the pill/check/label CSS transitions run
      btn.classList.toggle('is-selected', selected);
      btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
    });
  }

  function renderSlotCards() {
    var host = field('slotCardsHost');
    if (!host) return;
    var slots = STATE.slots || [];
    if (!slots.length) {
      host.innerHTML = STATE.apiReachable === false ? '<div class="ad-empty">広告枠を読み込めませんでした</div>' : '<div class="ad-empty">読み込み中…</div>';
      return;
    }
    // Reuse the existing cards when the slot data has not changed: switching the
    // selection then animates in place (選択中 ↔ 未選択 chip transition, v8).
    var sig = slotCardsSignature(slots);
    if (host.getAttribute('data-slot-sig') === sig && host.querySelector('.ad-slotpick-grid')) {
      syncSlotCardSelection();
      return;
    }
    host.setAttribute('data-slot-sig', sig);
    host.innerHTML = '<div class="ad-slotpick-grid">' + slots.map(function (s) {
      var paused = isSlotPaused(s.id);
      var selected = s.id === STATE.newAd.slotId && !paused;
      var soldout = !s.available && s.remaining <= 0;
      var rule = ruleFor(s.id) || {};
      var min = rule.min_daily_yen !== undefined ? rule.min_daily_yen : (s.min_daily_yen || (s.id === 'saetab_link' ? 33 : 22));
      var max = rule.max_daily_yen !== undefined ? rule.max_daily_yen : (s.max_daily_yen || 8000);
      var pill = paused
        ? '<span class="ad-slotpick-pill ad-slotpick-pill-paused" aria-hidden="true">' + SAETAB_LINK_PAUSED_LABEL + '</span>'
        : '<span class="ad-slotpick-pill" aria-hidden="true">' +
            '<span class="ad-slotpick-check">' + checkSvg() + '</span>' +
            '<span class="ad-slotpick-pill-text">' +
              '<span class="ad-slotpick-pill-on">選択中</span>' +
              '<span class="ad-slotpick-pill-off">未選択</span>' +
            '</span>' +
          '</span>';
      return '<button type="button" class="ad-slotpick' + (selected ? ' is-selected' : '') + (soldout ? ' is-soldout' : '') + (paused ? ' is-paused' : '') + '" data-slot-pick="' + esc(s.id) + '" aria-pressed="' + (selected ? 'true' : 'false') + '"' + ((soldout || paused) ? ' disabled aria-disabled="true"' : '') + (paused ? ' title="SaeTabリンク（NewTab）広告は' + SAETAB_LINK_PAUSED_LABEL + 'です"' : '') + '>' +
        pill +
        '<span class="ad-slotpick-name">' + esc(slotShort(s.id)) + '</span>' +
        '<span class="ad-slotpick-price">' + esc(yen(min)) + '〜' + esc(num(max)) + '/日</span>' +
      '</button>';
    }).join('') + '</div>';
  }

  function selectSlot(slotId) {
    var s = slotInfo(slotId);
    if (!s) return;
    if (isSlotPaused(s.id)) { toast('この枠は現在' + SAETAB_LINK_PAUSED_LABEL + 'です'); return; }
    if (!s.available) { toast('この枠は現在満員です'); return; }
    STATE.newAd.slotId = s.id;
    syncSlotFieldVisibility();
    updateDailyBudgetHint();
    renderSlotCards(); // same slot data → in-place class toggle (animated chip)
    renderPreview();
    renderOrderQuote();
    updateSteps();
    scheduleCouponRevalidate();
  }

  function orderQuoteState() {
    var s = selectedSlot();
    if (!s) return { ok: false, message: '広告の種類を選択してください' };
    var rule = ruleFor(s.id) || { min_daily_yen: s.min_daily_yen, max_daily_yen: s.max_daily_yen };
    var maxDays = Number((STATE.rules && STATE.rules.max_duration_days) || 90);
    var dailyRaw = val('dailyBudgetInput').trim();
    var daysRaw = val('durationInput').trim();
    var daily = Number(dailyRaw);
    var days = Number(daysRaw);
    if (!dailyRaw) return { ok: false, message: '1日あたりの日額を入力してください' };
    if (!isFinite(daily) || Math.floor(daily) !== daily) return { ok: false, message: '日額は整数（1円単位）で入力してください' };
    if (daily < rule.min_daily_yen) return { ok: false, message: 'この枠の最低日額は ' + yen(rule.min_daily_yen) + '/日 です' };
    if (daily > rule.max_daily_yen) return { ok: false, message: '日額は最大 ' + yen(rule.max_daily_yen) + '/日 までです' };
    if (!daysRaw) return { ok: false, message: '掲載日数を入力してください' };
    if (!isFinite(days) || Math.floor(days) !== days) return { ok: false, message: '掲載日数は整数で入力してください' };
    if (days < 1 || days > maxDays) return { ok: false, message: '掲載日数は 1日〜' + maxDays + '日 で入力してください' };
    return { ok: true, daily: daily, days: days, total: daily * days, rule: rule, slot: s };
  }

  function creativeHasContent(creative) {
    if (!creative) return false;
    if ((creative.icon_url || '').trim() || (creative.title || '').trim() || (creative.text || '').trim() || (creative.url || '').trim()) return true;
    return !!(creative.links && creative.links.some(function (l) { return (l.label || '').trim() || (l.url || '').trim(); }));
  }

  function renderPreview() {
    var creative = activeCreativeType() ? collectCreative() : null;
    var host = field('creativePreviewHost');
    if (host) {
      // v8: always show a real ad mockup (sample text for empty fields) — no "プレビュー欄" placeholder text.
      host.innerHTML = creative ? creativePreviewHtml(creative) : '';
      wireBrokenImages(host);
    }
    renderPlanSummary();
  }

  function renderPlanSummary() {
    var host = field('planSummaryHost');
    if (!host) return;
    var s = selectedSlot();
    if (!s) { host.innerHTML = ''; return; }
    var q = orderQuoteState();
    var rows = [
      ['広告の種類', esc(slotShort(s.id))],
      ['日額', (val('dailyBudgetInput').trim() ? esc(yen(Number(val('dailyBudgetInput')) || 0)) : '—') + '<small>/日</small>'],
      ['掲載日数', (val('durationInput').trim() ? esc(num(Number(val('durationInput')) || 0)) + '日' : '—')]
    ];
    host.innerHTML = '<dl class="ad-sum-list">' + rows.map(function (r) {
      return '<div class="ad-sum-row"><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>';
    }).join('') + '</dl>';
  }

  function renderOrderQuote() {
    var host = field('orderQuoteHost');
    if (!host) return;
    var q = orderQuoteState();
    if (!q.ok) {
      var s = selectedSlot();
      var show = s && (val('dailyBudgetInput').trim() || val('durationInput').trim());
      host.innerHTML = show
        ? '<p class="ad-quote-note is-error">' + esc(q.message) + '</p>'
        : '<p class="ad-quote-note is-muted">日額と日数を入力すると前払い合計を表示します</p>';
      return;
    }
    var cs = couponState();
    var eff = couponEffective(q);
    if (eff) {
      // Receipt breakdown when a coupon is applied: 小計 / クーポン割引 / お支払い合計
      host.innerHTML = '<div class="ad-receipt">' +
        '<div class="ad-sum-row"><dt>小計（通常料金）</dt><dd>' + esc(yen(eff.original_amount_jpy)) + '</dd></div>' +
        '<div class="ad-sum-row is-discount"><dt>クーポン割引（' + esc(eff.code) + '）</dt><dd>−' + esc(yen(eff.discount_amount_jpy)) + '</dd></div>' +
        '<div class="ad-receipt-rule" role="presentation"></div>' +
        '<div class="ad-receipt-total' + (eff.is_free ? ' is-free' : '') + '"><span>お支払い合計（税込）</span><b>' + esc(yen(eff.final_amount_jpy)) + '</b></div>' +
        '<span class="ad-quote-sub">' + esc(yen(q.daily)) + '/日 × ' + esc(num(q.days)) + '日</span>' +
      '</div>';
      return;
    }
    host.innerHTML = '<div class="ad-quote">' +
      '<span class="ad-quote-label">前払い合計（税込）</span>' +
      '<b class="ad-quote-amount">' + esc(yen(q.total)) + '</b>' +
      '<span class="ad-quote-sub">' + esc(yen(q.daily)) + '/日 × ' + esc(num(q.days)) + '日</span>' +
    '</div>';
  }

  /* ---- coupon code (2026-12-27) -------------------------------------------
   * クーポンコード入力欄: POST /v1/coupons/validate でサーバー判定（額・割引は
   * 常に Worker 側の計算を表示）。適用中に枠・日額・日数が変わったら 500ms
   * デバウンスで自動再確認し、表示の割引額・合計を最新に保つ。
   * 100%OFF（final_amount_jpy === 0）のときは送信ボタンを「無料で掲載する」に
   * 変え、注文作成後に Square の決済ページ発行をスキップする。 */

  function couponState() {
    if (!STATE.newAd.coupon) STATE.newAd.coupon = { applied: null, error: '', checking: false, seq: 0, timer: null };
    return STATE.newAd.coupon;
  }

  function couponAppliedForQuote(q) {
    var cs = couponState();
    return !!(q && q.ok && cs.applied);
  }

  // Same formula as the Worker's computeDiscount — used only for the instant
  // display right after a price edit, while the silent re-validate is in flight.
  // The authoritative numbers from /v1/coupons/validate replace these at once.
  function couponEstimate(applied, total) {
    var v = Math.max(0, Math.floor(Number(applied.discount_value) || 0));
    var discount = applied.discount_type === 'percent'
      ? Math.floor((total * Math.min(100, v)) / 100)
      : Math.min(total, v);
    discount = Math.max(0, Math.min(total, discount));
    return {
      original_amount_jpy: total,
      discount_amount_jpy: discount,
      final_amount_jpy: total - discount,
      is_free: total > 0 && total - discount === 0
    };
  }

  function couponEffective(q) {
    var cs = couponState();
    var applied = cs.applied;
    if (!q || !q.ok || !applied) return null;
    if (applied.original_amount_jpy === q.total) {
      return Object.assign({ code: applied.code, discount_type: applied.discount_type, discount_value: applied.discount_value, message: applied.message }, applied);
    }
    var est = couponEstimate(applied, q.total);
    var message = est.is_free
      ? '100%OFF — 無料'
      : (applied.discount_type === 'percent'
        ? applied.discount_value + '%OFF（−' + yen(est.discount_amount_jpy) + '）'
        : yen(applied.discount_value) + 'OFF（−' + yen(est.discount_amount_jpy) + '）');
    return Object.assign({ code: applied.code, discount_type: applied.discount_type, discount_value: applied.discount_value }, est, { message: message });
  }

  function updateCouponButton() {
    var btn = field('couponApplyBtn');
    if (!btn) return;
    var applied = !!couponState().applied;
    var label = btn.querySelector('.mb-label');
    if (label) label.textContent = applied ? '解除' : '適用';
    btn.classList.toggle('is-applied', applied);
    btn.setAttribute('aria-label', applied ? 'クーポンを解除' : 'クーポンを適用');
  }

  function renderCouponStatus() {
    var host = field('couponStatusHost');
    var cs = couponState();
    updateCouponButton();
    if (!host) return;
    if (cs.error) {
      host.innerHTML = '<p class="ad-quote-note is-error">' + esc(cs.error) + '</p>';
    } else if (cs.applied) {
      var eff = couponEffective(orderQuoteState());
      var msg = (eff && eff.message) || cs.applied.message || ('クーポン「' + cs.applied.code + '」適用中');
      host.innerHTML = '<p class="ad-quote-note is-coupon">' + esc(msg) + '</p>';
    } else {
      host.innerHTML = '';
    }
  }

  function validateCouponRequest(code, opts) {
    opts = opts || {};
    var cs = couponState();
    var q = orderQuoteState();
    var s = selectedSlot();
    if (!s || !q.ok) {
      cs.error = 'クーポンを適用する前に、広告の種類と日額・日数を正しく入力してください';
      cs.applied = null;
      renderCouponStatus();
      renderOrderQuote();
      updateSteps();
      return Promise.resolve(false);
    }
    var seq = ++cs.seq;
    cs.checking = true;
    var body = { code: code, slot_id: s.id, daily_budget_yen: q.daily, days: q.days };
    var auth = currentAuth();
    if (auth) body.account = auth;
    return api('/v1/coupons/validate', { method: 'POST', body: body }).then(function (res) {
      if (seq !== cs.seq) return false; // a newer check superseded this one
      cs.checking = false;
      var json = res.json || {};
      if (res.ok && json.valid === true) {
        cs.applied = {
          code: json.code,
          discount_type: json.discount_type,
          discount_value: json.discount_value,
          original_amount_jpy: json.original_amount_jpy,
          discount_amount_jpy: json.discount_amount_jpy,
          final_amount_jpy: json.final_amount_jpy,
          is_free: !!json.is_free,
          message: json.message || ''
        };
        cs.error = '';
        renderCouponStatus();
        renderOrderQuote();
        updateSteps();
        if (!opts.silent) toast('クーポンを適用しました');
        return true;
      }
      // A transient failure during a silent re-check keeps the applied coupon as-is.
      if (opts.silent && (res.status === 0 || res.status === 429)) {
        cs.error = res.status === 429
          ? 'クーポンの再確認が集中しています。しばらくしてから再度お試しください'
          : 'クーポンを再確認できませんでした（通信エラー）';
        renderCouponStatus();
        return false;
      }
      cs.applied = null;
      if (json && typeof json.message === 'string' && json.message) cs.error = json.message;
      else cs.error = errorMessage(res, 'クーポンを確認できませんでした');
      renderCouponStatus();
      renderOrderQuote();
      updateSteps();
      if (!opts.silent) toast(cs.error);
      return false;
    });
  }

  function scheduleCouponRevalidate() {
    var cs = couponState();
    if (!cs.applied) return;
    if (cs.timer) window.clearTimeout(cs.timer);
    cs.timer = window.setTimeout(function () {
      cs.timer = null;
      if (!cs.applied) return;
      validateCouponRequest(cs.applied.code, { silent: true });
    }, 500);
  }

  function applyCouponCommand() {
    var cs = couponState();
    if (cs.applied) {
      // 解除: keep the typed code so it can be applied again in one tap
      cs.applied = null;
      cs.error = '';
      cs.seq += 1;
      if (cs.timer) { window.clearTimeout(cs.timer); cs.timer = null; }
      renderCouponStatus();
      renderOrderQuote();
      updateSteps();
      toast('クーポンを解除しました');
      return;
    }
    var code = val('couponInput').trim();
    if (!code) {
      cs.error = 'クーポンコードを入力してください';
      renderCouponStatus();
      return;
    }
    validateCouponRequest(code, {});
  }

  function updateSteps() {
    var s = selectedSlot();
    var q = orderQuoteState();
    var step1 = !!(s && q.ok);
    var creative = s ? collectCreative() : null;
    var step2 = !!(s && validateCreative(creative) === '');
    var advName = val('advertiserName').trim();
    var advMail = val('advertiserEmail').trim();
    var step3 = !!advName && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(advMail);
    var marks = [step1, step2, step3];
    var firstOpen = marks.indexOf(false);
    var active = firstOpen === -1 ? 3 : firstOpen + 1;
    [1, 2, 3].forEach(function (n) {
      var el = field('newStep' + n);
      if (el) {
        el.classList.toggle('is-done', !!marks[n - 1]);
        el.classList.toggle('is-active', n === active);
      }
    });
    var pills = field('stepPillsHost');
    if (pills) {
      pills.innerHTML = [1, 2, 3].map(function (n) {
        return '<span class="ad-step-pill' + (n <= active ? ' is-on' : '') + '" data-step="' + n + '"></span>';
      }).join('');
    }
    var submit = field('newSubmitBtn');
    if (submit) {
      var complete = !!(step1 && step2 && step3);
      submit.classList.toggle('is-incomplete', !complete);
      submit.setAttribute('aria-disabled', complete ? 'false' : 'true');
      // 100%OFF coupon → the primary action becomes「無料で掲載する」
      var eff = couponEffective(q);
      var freeNow = !!(eff && Number(eff.final_amount_jpy) === 0);
      var subLabel = submit.querySelector('.mb-label');
      if (subLabel) subLabel.textContent = freeNow ? '無料で掲載する' : '決済へ進む';
    }
  }

  /* ---- 新規広告 screen (app/new.ui — manifest.screens.new) -----------------
   *
   * 新規広告 is NOT a CSS overlay. It is its own mosaicboard <window> screen:
   * Wren calls UI.navigate("new") from the pressed ＋新規 button, so the engine
   * runs its own smooth container-transform transition (the new window expands
   * from that button's rect, the console behind scales to 0.94 and dims) and
   * UI.back() replays it in reverse. This script only paints the hosts and
   * keeps the form draft while the screen is swapped in and out. */

  var NEW_FORM_FIELDS = ['dailyBudgetInput', 'durationInput', 'iconUrl', 'titleInput', 'textInput',
    'link1Label', 'link1Url', 'link2Label', 'link2Url', 'saetabIconUrl', 'saetabTitle', 'saetabUrl',
    'advertiserName', 'advertiserEmail', 'couponInput'];

  function mbRuntime() {
    try { return window.mosaicboard && window.mosaicboard.runtime ? window.mosaicboard.runtime : null; } catch (e) { return null; }
  }

  function restoreNewDraft() {
    var draft = STATE.newAd.draft || {};
    NEW_FORM_FIELDS.forEach(function (id) {
      var node = field(id);
      if (node) node.value = draft[id] !== undefined ? String(draft[id]) : '';
    });
  }

  function prepareNewAd() {
    if (STATE.newAd.prefill) {
      // v10 「同じ内容の広告を作成」: 枠（slot_id）は未選択のままにする — ユーザーが選ぶ。
      STATE.newAd.slotId = '';
    } else if (!isSlotSelectable(selectedSlot())) {
      STATE.newAd.slotId = defaultSelectableSlotId();
    }
    STATE.newAd.open = true;
    STATE.newAd.busy = false;
    restoreNewDraft();
    syncSlotFieldVisibility();
    updateDailyBudgetHint();
    renderSlotCards();
    renderPreview();
    renderOrderQuote();
    renderCouponStatus();
    updateSteps();
    scheduleCouponRevalidate();
  }

  function resetNewForm() {
    STATE.newAd.draft = {};
    STATE.newAd.busy = false;
    STATE.newAd.prefill = null;
    STATE.newAd.pendingOpen = false;
    STATE.newAd.coupon = { applied: null, error: '', checking: false, seq: 0, timer: null };
    NEW_FORM_FIELDS.forEach(function (id) {
      var node = field(id);
      if (node) node.value = '';
    });
    renderCouponStatus();
  }

  // The 新規広告 screen was mounted (fresh DOM from mosaicboard).
  function onNewScreenMounted() {
    STATE.newAd.pendingOpen = false;
    prepareNewAd();
  }

  // The console screen was mounted again (first load, or back from 新規広告 / 注文詳細):
  // its dynamic hosts are fresh DOM, so paint everything again.
  function onMainScreenMounted() {
    STATE.newAd.open = false;
    if (!STATE.newAd.pendingOpen) STATE.newAd.prefill = null;
    STATE.orders.navigating = false;
    STATE.tab = rstate('tab') || STATE.tab || 'overview';
    renderAll();
  }

  // 注文詳細 screen (app/order.ui) was mounted.
  function onOrderScreenMounted() {
    STATE.orders.navigating = false;
    if (!STATE.orders.selectedId) {
      var rt = mbRuntime();
      if (rt && rt.currentScreen === 'order' && rt.history && rt.history.length > 0) {
        try { rt.back(); } catch (e) { /* ignore */ }
      }
      return;
    }
    renderOrderDetail();
    if (!STATE.orders.detail && !STATE.orders.detailLoading) {
      loadOrderDetail(STATE.orders.selectedId, STATE.orders.detailSource, { spinner: true });
    }
  }

  // Closes 新規広告 with the engine's own reverse transition (the same
  // leaveScreen replay UI.back() uses) and resolves once the console is back.
  function leaveNewScreen() {
    STATE.newAd.open = false;
    var rt = mbRuntime();
    if (rt && rt.currentScreen === 'new' && rt.history && rt.history.length > 0) {
      try {
        var pending = rt.back();
        if (pending && typeof pending.then === 'function') {
          return pending.then(function () { return true; }, function () { return false; });
        }
      } catch (e) { /* fall through */ }
    }
    return Promise.resolve(false);
  }

  function gotoOrderAfterCreate(orderId, source) {
    STATE.tab = 'orders';
    renderViewHeadExtra();
    emit('goto', 'orders');
    renderOrders();
    refreshLocalOrders();
    var auth = currentAuth();
    if (STATE.orders.loggedIn && auth) {
      syncAccountOrders({ skipLink: true }).then(function () { openOrderDetail(orderId, source); });
    } else {
      openOrderDetail(orderId, source);
    }
    loadAllSlotStats().then(function () { if (STATE.tab === 'availability') renderAvailability(); });
  }

  // v10: 注文確認の一覧へ（「後で」でモーダルを閉じたあと）。一覧の読み込みは
  // 全画面スピナー付きの loadOrdersList() が行う。
  function gotoOrdersList() {
    STATE.tab = 'orders';
    renderViewHeadExtra();
    emit('goto', 'orders');
    renderOrders();
    loadOrdersList();
    loadAllSlotStats().then(function () { if (STATE.tab === 'availability') renderAvailability(); });
  }

  function createOrderCommand() {
    if (STATE.newAd.busy) return;
    var s = selectedSlot();
    if (!s) { toast('広告の種類を選択してください'); return; }
    if (!s.available) { toast('この枠は現在満員です'); return; }
    var q = orderQuoteState();
    if (!q.ok) { toast(q.message); return; }
    var creative = collectCreative();
    var invalid = validateCreative(creative);
    if (invalid) { toast(invalid); return; }
    if (!val('advertiserName').trim()) { toast('広告主名を入力してください'); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(val('advertiserEmail').trim())) { toast('メールアドレスを正しく入力してください'); return; }

    var body = {
      slot_id: s.id,
      daily_budget_yen: q.daily,
      duration_days: q.days,
      advertiser_name: val('advertiserName').trim(),
      advertiser_email: val('advertiserEmail').trim(),
      creative: creative
    };
    var cs = couponState();
    if (cs.applied) body.coupon_code = cs.applied.code;
    var auth = currentAuth();
    if (auth) body.account = auth;

    STATE.newAd.busy = true;
    // v10: 注文作成のあいだ、全画面の読み込みスピナーを出す（成功・失敗どちらでも閉じる）。
    var endSpinner = showSpinner('注文を作成しています');
    api('/v1/orders', { method: 'POST', body: body }).then(function (res) {
      if (!res.ok) {
        STATE.newAd.busy = false;
        endSpinner();
        toast(errorMessage(res, '注文を作成できませんでした'));
        return null;
      }
      var created = res.json;
      var order = created.order;
      var token = created.order_token;
      saveLocalOrder(order.id, token);
      STATE.orders.localDetails[order.id] = { order: order, payment: null, payments: [], budget_changes: [], daily: [] };
      var linked = !!created.account_linked;
      var after = Promise.resolve();
      if (auth && !linked) {
        after = api('/v1/account/orders/' + encodeURIComponent(order.id) + '/link', {
          method: 'POST', headers: { 'X-Order-Token': token }, body: { account: auth }
        }).then(function (lres) { linked = lres.ok; }).catch(function () { /* ignore */ });
      }
      var source = (STATE.orders.loggedIn && linked) ? 'account' : 'local';
      // 100%OFF coupon: no Square checkout at all — the order is already paid/free.
      var isFree = created.is_free === true || (!!created.coupon_code && Number(created.amount_jpy) === 0);
      if (isFree) {
        return after.then(function () {
          STATE.newAd.busy = false;
          endSpinner();
          toast('クーポンで無料掲載の注文を作成しました');
          leaveNewScreen().then(function () {
            resetNewForm();
            gotoOrderAfterCreate(order.id, source);
          });
        });
      }
      // 有料注文: Square の決済ページ（checkout_url）を発行して、注文作成モーダルを出す。
      return after.then(function () {
        return api('/v1/orders/' + encodeURIComponent(order.id) + '/checkout', {
          method: 'POST', headers: { 'X-Order-Token': token }, body: {}
        }).then(function (cres) {
          STATE.newAd.busy = false;
          endSpinner();
          var checkoutUrl = cres.ok && cres.json && cres.json.checkout_url ? cres.json.checkout_url : '';
          if (!checkoutUrl) {
            toast(errorMessage(cres, '決済ページを発行できませんでした'));
            leaveNewScreen().then(function () {
              resetNewForm();
              gotoOrderAfterCreate(order.id, source);
            });
            return;
          }
          if (cres.json.payment) STATE.orders.localDetails[order.id].payment = cres.json.payment;
          if (created.expires_at && !order.payment_due_at) order.payment_due_at = created.expires_at;
          STATE.orders.localDetails[order.id].order = order;
          showOrderCreatedModal({
            orderId: order.id,
            checkoutUrl: checkoutUrl,
            expiresAt: created.expires_at || order.payment_due_at || '',
            source: source
          });
        });
      });
    });
  }

  /* ======================================================================== */
  /* 管理（?admin=1 のときだけ表示）                                          */
  /* ======================================================================== */

  function adminHeaders() { return { 'Authorization': 'Bearer ' + STATE.admin.token }; }

  function metricHtml(label, valueHtml, sub) {
    return '<div class="ad-metric"><span class="ad-metric-label">' + esc(label) + '</span>' +
      '<b class="ad-metric-value">' + valueHtml + '</b>' +
      (sub ? '<span class="ad-metric-sub">' + sub + '</span>' : '') + '</div>';
  }

  function renderAdmin() {
    var host = field('adminHost');
    if (!host) return;
    if (!ADMIN_MODE) { host.innerHTML = ''; return; }
    if (!STATE.admin.token) {
      host.innerHTML = '<div class="ad-card ad-admin-login">' +
        '<h2 class="ad-section-title">管理者接続</h2>' +
        '<div class="ad-add-row"><input class="ad-underline-input" data-admin-token-input type="password" placeholder="管理者トークン" autocomplete="off"/>' +
        '<button type="button" class="ad-btn is-filled" data-admin-connect="1">接続</button></div>' +
        (STATE.admin.error ? '<p class="ad-quote-note is-error">' + esc(STATE.admin.error) + '</p>' : '') +
        '</div>';
      return;
    }
    var summary = STATE.admin.summary;
    var html = '';
    if (summary) {
      var c = summary.campaigns || {}, r = summary.revenue || {};
      html += '<div class="ad-metrics ad-admin-metrics">' +
        metricHtml('配信中', esc(num(c.active)), '') +
        metricHtml('審査待ち', esc(num(c.pending_review)), '') +
        metricHtml('決済待ち', esc(num(c.awaiting_payment)), '') +
        metricHtml('売上', esc(yen(r.net_jpy)), '') +
      '</div>';
    }
    html += '<div class="ad-actions-row"><button type="button" class="ad-btn is-tonal" data-admin-refresh="1">更新</button>' +
      '<button type="button" class="ad-btn is-text" data-admin-disconnect="1">切断</button></div>';
    if (STATE.admin.error) html += '<div class="ad-inline-note is-error">' + esc(STATE.admin.error) + '</div>';
    var list = STATE.admin.campaigns || [];
    html += '<div class="ad-card ad-table-card"><h2 class="ad-block-title">注文・キャンペーン</h2>' +
      '<div class="ad-table-wrap"><table class="ad-table"><thead><tr><th>状態</th><th>広告主 / ID</th><th class="num">日額</th><th class="num">表示</th><th>操作</th></tr></thead><tbody>' +
      (list.length ? list.map(function (cmp) {
        var actions = [];
        if (cmp.status === 'pending_review') {
          actions.push('<button type="button" class="ad-mini-btn is-primary" data-admin-action="approve" data-id="' + esc(cmp.id) + '">承認</button>');
          actions.push('<button type="button" class="ad-mini-btn is-danger" data-admin-action="reject" data-id="' + esc(cmp.id) + '">却下</button>');
        }
        if (cmp.status === 'awaiting_payment') {
          actions.push('<button type="button" class="ad-mini-btn is-danger" data-admin-action="cancel" data-id="' + esc(cmp.id) + '">キャンセル</button>');
        }
        if (cmp.status === 'active') {
          actions.push('<button type="button" class="ad-mini-btn" data-admin-action="pause" data-id="' + esc(cmp.id) + '">停止</button>');
          actions.push('<button type="button" class="ad-mini-btn is-danger" data-admin-action="end" data-id="' + esc(cmp.id) + '">終了</button>');
        }
        if (cmp.status === 'paused') {
          actions.push('<button type="button" class="ad-mini-btn is-primary" data-admin-action="resume" data-id="' + esc(cmp.id) + '">再開</button>');
          actions.push('<button type="button" class="ad-mini-btn is-danger" data-admin-action="end" data-id="' + esc(cmp.id) + '">終了</button>');
        }
        if (cmp.payment && cmp.payment.status === 'completed') {
          actions.push('<button type="button" class="ad-mini-btn is-danger" data-admin-action="refund" data-id="' + esc(cmp.id) + '" data-payment-id="' + esc(cmp.payment.id) + '">返金</button>');
        }
        return '<tr>' +
          '<td>' + statusPill(cmp.status) + '</td>' +
          '<td><div class="ad-admin-name">' + esc(cmp.advertiser_name) + '</div><div class="ad-admin-sub"><code>' + esc(cmp.id) + '</code> ・ ' + esc(slotShort(cmp.slot_id)) + '</div></td>' +
          '<td class="num">' + esc(yen(cmp.daily_budget_yen)) + '/日<br><span class="ad-admin-sub">' + esc(num(cmp.duration_days)) + '日</span></td>' +
          '<td class="num">' + esc(num(cmp.impressions_total)) + '</td>' +
          '<td><div class="ad-row-actions">' + actions.join('') + '</div></td>' +
        '</tr>';
      }).join('') : '<tr><td colspan="5" class="ad-empty-cell">キャンペーンはありません</td></tr>') +
      '</tbody></table></div></div>';
    html += adminCouponsHtml();
    host.innerHTML = html;
  }

  /* Admin coupon management (2026-12-27) — only inside ?admin=1 with a valid admin
     token. Customers never see this section. */
  function adminCouponsHtml() {
    var coupons = STATE.admin.coupons || [];
    var cf = STATE.admin.couponForm || { type: 'percent' };
    var type = cf.type === 'fixed' ? 'fixed' : 'percent';
    var anonAllowed = !!cf.allowAnonymous;
    var perUserUnlimited = cf.perUserUnlimited === true;
    var form =
      '<div class="ad-add-row ad-coupon-form">' +
        '<input class="ad-underline-input" data-coupon-new-code placeholder="コード（例: SELF100）" autocomplete="off" spellcheck="false" value="' + esc(cf.code || '') + '"/>' +
        '<div class="ad-seg" role="group" aria-label="割引の種類">' +
          '<button type="button" class="ad-seg-btn' + (type === 'percent' ? ' is-on' : '') + '" data-coupon-new-type="percent">%OFF</button>' +
          '<button type="button" class="ad-seg-btn' + (type === 'fixed' ? ' is-on' : '') + '" data-coupon-new-type="fixed">円引き</button>' +
        '</div>' +
        '<input class="ad-underline-input" data-coupon-new-value type="number" inputmode="numeric" min="1" step="1" placeholder="' + (type === 'fixed' ? '割引額（円）' : '割引率（%）') + '" value="' + esc(cf.value || '') + '"/>' +
        '<input class="ad-underline-input" data-coupon-new-max type="number" inputmode="numeric" min="1" step="1" placeholder="回数上限（空=無制限）" value="' + esc(cf.max || '') + '"/>' +
        '<div class="ad-seg" role="group" aria-label="1人あたりの上限">' +
          '<button type="button" class="ad-seg-btn' + (!perUserUnlimited ? ' is-on' : '') + '" data-coupon-new-peruser="once">1人1回</button>' +
          '<button type="button" class="ad-seg-btn' + (perUserUnlimited ? ' is-on' : '') + '" data-coupon-new-peruser="unlimited">1人無制限</button>' +
        '</div>' +
        '<div class="ad-seg" role="group" aria-label="100%OFFの利用条件">' +
          '<button type="button" class="ad-seg-btn' + (!anonAllowed ? ' is-on' : '') + '" data-coupon-new-anon="0">要ログイン</button>' +
          '<button type="button" class="ad-seg-btn' + (anonAllowed ? ' is-on' : '') + '" data-coupon-new-anon="1">匿名可</button>' +
        '</div>' +
        '<button type="button" class="ad-btn is-filled" data-coupon-create="1"' + (STATE.admin.busy ? ' disabled' : '') + '>作成</button>' +
      '</div>';
    var rows = coupons.map(function (c) {
      var discount = c.discount_type === 'percent'
        ? esc(c.discount_value) + '%OFF'
        : '¥' + esc(Number(c.discount_value || 0).toLocaleString('ja-JP')) + '引き';
      var perUser = c.max_uses_per_user === null || c.max_uses_per_user === undefined
        ? '1人無制限'
        : '1人' + esc(String(c.max_uses_per_user)) + '回';
      var account = c.allowed_user_id
        ? '<code>' + esc(c.allowed_user_id) + '</code>'
        : (c.allow_anonymous ? '誰でも（匿名可）' : '誰でも（要ログイン）');
      var actions =
        '<button type="button" class="ad-mini-btn" data-coupon-toggle="' + esc(c.code) + '" data-active="' + (c.active ? '0' : '1') + '">' + (c.active ? '無効化' : '有効化') + '</button>' +
        '<button type="button" class="ad-mini-btn is-danger" data-coupon-delete="' + esc(c.code) + '">削除</button>';
      return '<tr>' +
        '<td><div class="ad-admin-name"><code>' + esc(c.code) + '</code></div>' + (c.note ? '<div class="ad-admin-sub">' + esc(c.note) + '</div>' : '') + '</td>' +
        '<td>' + discount + '</td>' +
        '<td class="num">' + esc(num(c.used_count)) + (c.max_uses !== null ? ' / ' + esc(num(c.max_uses)) : '') + '<br><span class="ad-admin-sub">' + perUser + '</span></td>' +
        '<td>' + (c.expires_at ? esc(fmtDateTime(c.expires_at)) + (c.expired ? '（期限切れ）' : '') : '—') + '</td>' +
        '<td>' + account + '</td>' +
        '<td><div class="ad-row-actions">' + (c.active ? '' : '<span class="ad-admin-sub">無効</span>') + actions + '</div></td>' +
      '</tr>';
    }).join('');
    return '<div class="ad-card ad-table-card"><h2 class="ad-block-title">クーポン</h2>' + form +
      '<div class="ad-table-wrap"><table class="ad-table"><thead><tr><th>コード</th><th>割引</th><th class="num">使用</th><th>期限</th><th>アカウント</th><th>操作</th></tr></thead><tbody>' +
      (coupons.length ? rows : '<tr><td colspan="6" class="ad-empty-cell">クーポンはありません</td></tr>') +
      '</tbody></table></div></div>';
  }

  function adminCreateCoupon() {
    var cf = STATE.admin.couponForm || { type: 'percent' };
    var code = String(cf.code || '').trim();
    var value = String(cf.value || '').trim();
    var max = String(cf.max || '').trim();
    if (!code) { toast('クーポンコードを入力してください'); return; }
    if (!value) { toast(cf.type === 'fixed' ? '割引額（円）を入力してください' : '割引率（%）を入力してください'); return; }
    var body = {
      code: code,
      discount_type: cf.type === 'fixed' ? 'fixed' : 'percent',
      discount_value: Number(value),
      max_uses_per_user: cf.perUserUnlimited === true ? null : 1,
      allow_anonymous: cf.allowAnonymous === true
    };
    if (max) body.max_uses = Number(max);
    STATE.admin.busy = true;
    api('/v1/admin/coupons', { method: 'POST', headers: adminHeaders(), body: body }).then(function (res) {
      STATE.admin.busy = false;
      if (!res.ok) { toast(errorMessage(res, 'クーポンを作成できませんでした')); renderAdmin(); return; }
      STATE.admin.couponForm = { type: cf.type === 'fixed' ? 'fixed' : 'percent', allowAnonymous: cf.allowAnonymous === true, perUserUnlimited: cf.perUserUnlimited === true };
      toast('クーポンを作成しました');
      loadAdmin();
    });
  }

  function adminCouponPatch(code, body, done) {
    api('/v1/admin/coupons/' + encodeURIComponent(code), { method: 'PATCH', headers: adminHeaders(), body: body }).then(function (res) {
      if (!res.ok) { toast(errorMessage(res, 'クーポンを更新できませんでした')); return; }
      toast(done);
      loadAdmin();
    });
  }

  function adminCouponDelete(code) {
    if (!window.confirm('クーポン「' + code + '」を削除しますか？')) return;
    api('/v1/admin/coupons/' + encodeURIComponent(code), { method: 'DELETE', headers: adminHeaders() }).then(function (res) {
      if (!res.ok) { toast(errorMessage(res, 'クーポンを削除できませんでした')); return; }
      toast('クーポンを削除しました');
      loadAdmin();
    });
  }

  function loadAdmin() {
    if (!ADMIN_MODE || !STATE.admin.token) return Promise.resolve();
    STATE.admin.error = '';
    return Promise.all([
      api('/v1/admin/summary', { headers: adminHeaders() }),
      api('/v1/admin/campaigns?limit=100', { headers: adminHeaders() }),
      api('/v1/admin/coupons', { headers: adminHeaders() })
    ]).then(function (results) {
      var sres = results[0], cres = results[1], jres = results[2];
      if (!sres.ok || !cres.ok) {
        STATE.admin.error = errorMessage(sres.ok ? cres : sres, '管理者トークンが正しくありません');
        STATE.admin.summary = null; STATE.admin.campaigns = []; STATE.admin.coupons = [];
      } else {
        STATE.admin.summary = sres.json;
        STATE.admin.campaigns = cres.json.campaigns || [];
        STATE.admin.coupons = jres.ok ? (jres.json.coupons || []) : [];
      }
      renderAdmin();
    });
  }

  function adminAction(action, id, paymentId) {
    var cfg = {
      approve: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/approve', body: {}, done: '承認して配信を開始しました' },
      reject: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/reject', body: { reason: '審査却下（管理画面）' }, done: 'キャンペーンを却下しました' },
      pause: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/pause', body: { reason: '管理画面から停止' }, done: '配信を停止しました' },
      resume: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/resume', body: {}, done: '配信を再開しました' },
      end: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/end', body: { reason: '管理画面から手動終了' }, done: 'キャンペーンを手動終了しました' },
      cancel: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/cancel', body: { reason: '管理画面からキャンセル' }, done: '注文をキャンセルして枠を解放しました' },
      refund: { url: '/v1/admin/payments/' + encodeURIComponent(paymentId) + '/refund', body: { reason: '管理画面から返金' }, done: '返金を記録しました' }
    }[action];
    if (!cfg) return;
    api(cfg.url, { method: 'POST', headers: adminHeaders(), body: cfg.body }).then(function (res) {
      if (!res.ok) { toast(errorMessage(res, '操作に失敗しました')); return; }
      toast(cfg.done);
      loadAdmin();
    });
  }

  /* ======================================================================== */
  /* Data loading                                                             */
  /* ======================================================================== */

  function loadConfig() {
    return api('/v1/config').then(function (res) {
      if (res.ok && res.json) {
        STATE.config = res.json;
        if (res.json.rules) STATE.rules = res.json.rules;
      }
    });
  }

  function loadAvailability() {
    return api('/v1/slots').then(function (res) {
      if (!res.ok || !res.json) {
        STATE.apiReachable = false;
        return false;
      }
      STATE.apiReachable = true;
      STATE.slots = res.json.slots || [];
      STATE.rules = res.json.rules || STATE.rules;
      var still = slotInfo(STATE.newAd.slotId);
      if (!isSlotSelectable(still)) {
        if (STATE.newAd.prefill && STATE.newAd.open) {
          // v10 「同じ内容の広告を作成」中: 枠は未選択のままにする（自動選択しない）
          STATE.newAd.slotId = '';
        } else {
          STATE.newAd.slotId = defaultSelectableSlotId();
        }
      }
      syncSlotFieldVisibility();
      updateDailyBudgetHint();
      return true;
    });
  }

  function loadSlotStats(slotId) {
    return api('/v1/slots/' + encodeURIComponent(slotId) + '/stats').then(function (res) {
      if (res.ok && res.json && res.json.stats) STATE.slotStats[slotId] = res.json.stats;
    });
  }

  function loadAllSlotStats() {
    var ids = (STATE.slots.length ? STATE.slots : [{ id: 'banner' }, { id: 'saetab_link' }]).map(function (s) { return s.id; });
    return Promise.all(ids.map(loadSlotStats));
  }

  function renderModalHosts() {
    renderSlotCards();
    syncSlotFieldVisibility();
    updateDailyBudgetHint();
    renderPreview();
    renderOrderQuote();
    renderCouponStatus();
    updateSteps();
  }

  function renderAll() {
    renderViewHeadExtra();
    renderOverview();
    renderAvailability();
    renderOrders();
    renderOrderDetail();
    renderModalHosts();
    if (ADMIN_MODE) renderAdmin();
  }

  function refreshAllData(opts) {
    opts = opts || {};
    return loadConfig().then(function () {
      return loadAvailability();
    }).then(function (ok) {
      if (!ok) {
        renderAll();
        emit('status', '読み込めませんでした');
        if (opts.explicit) toast('読み込めませんでした。少し待ってから、もう一度お試しください');
        return false;
      }
      emit('status', '読み込みました');
      return loadAllSlotStats().then(function () {
        if (STATE.tab === 'orders' && !STATE.orders.selectedId) return loadOrdersList();
        return refreshLocalOrders().then(function () {
          if (STATE.orders.loggedIn && currentAuth()) return syncAccountOrders({});
          return null;
        });
      }).then(function () {
        if (ADMIN_MODE && STATE.admin.token) return loadAdmin();
        return null;
      }).then(function () {
        renderAll();
        if (STATE.orders.selectedId) loadOrderDetail(STATE.orders.selectedId, STATE.orders.detailSource);
        if (opts.explicit) toast('最新の情報に更新しました');
        return true;
      });
    });
  }

  /* ======================================================================== */
  /* Events                                                                   */
  /* ======================================================================== */

  var PREVIEW_FIELDS = {
    iconUrl: true, titleInput: true, textInput: true,
    link1Label: true, link1Url: true, link2Label: true, link2Url: true,
    saetabIconUrl: true, saetabTitle: true, saetabUrl: true
  };

  function onInputCapture(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    if (target.hasAttribute && target.hasAttribute('data-budget-input')) {
      STATE.orders.budget.input = String(target.value || '');
      STATE.orders.budget.quote = null;
      STATE.orders.budget.checkoutUrl = '';
      return;
    }
    if (target.hasAttribute && (target.hasAttribute('data-coupon-new-code') || target.hasAttribute('data-coupon-new-value') || target.hasAttribute('data-coupon-new-max'))) {
      if (!STATE.admin.couponForm) STATE.admin.couponForm = { type: 'percent' };
      if (target.hasAttribute('data-coupon-new-code')) STATE.admin.couponForm.code = String(target.value || '');
      if (target.hasAttribute('data-coupon-new-value')) STATE.admin.couponForm.value = String(target.value || '');
      if (target.hasAttribute('data-coupon-new-max')) STATE.admin.couponForm.max = String(target.value || '');
      return;
    }
    var holder = target.closest('[data-mb-id]');
    if (!holder) return;
    var id = holder.getAttribute('data-mb-id');
    if (NEW_FORM_FIELDS.indexOf(id) !== -1) {
      if (!STATE.newAd.draft) STATE.newAd.draft = {};
      STATE.newAd.draft[id] = String(target.value || '');
    }
    if (id === 'dailyBudgetInput' || id === 'durationInput') {
      renderPreview();
      renderOrderQuote();
      renderCouponStatus();
      updateSteps();
      scheduleCouponRevalidate();
      return;
    }
    if (id === 'couponInput') {
      var cs = couponState();
      if (cs.applied && String(target.value || '').trim().toUpperCase() !== cs.applied.code) {
        cs.applied = null; // code text edited → the applied quote no longer matches
        cs.seq += 1;
        if (cs.timer) { window.clearTimeout(cs.timer); cs.timer = null; }
      }
      cs.error = '';
      renderCouponStatus();
      renderOrderQuote();
      updateSteps();
      return;
    }
    if (PREVIEW_FIELDS[id]) { renderPreview(); renderOrderQuote(); updateSteps(); return; }
    if (id === 'advertiserName' || id === 'advertiserEmail') { updateSteps(); return; }
  }

  function onChangeCapture(event) {
    /* v8.1: the two header dropdowns are no longer native <select>; they are
       the mosaicboard .mb-menu triggers (data-ad-menu), and choosing an option
       runs chooseAdMenuOption(). Nothing left to catch on `change` here. */
    var target = event.target;
    if (!target || !target.getAttribute) return;
  }

  function onClickCapture(event) {
    var target = event.target;
    if (!target || !target.closest) return;

    // ---- header dropdown triggers (mosaicboard .mb-menu, v8.1) -------------
    var menuTrigger = target.closest('[data-ad-menu]');
    if (menuTrigger && menuTrigger.closest('#app-root')) { toggleAdMenu(menuTrigger); return; }

    var copyBtn = target.closest('[data-copy]');
    if (copyBtn) {
      copyText(copyBtn.getAttribute('data-copy') || '', copyBtn.getAttribute('data-copy-label') || 'コピーしました');
      return;
    }
    var retry = target.closest('[data-retry-load]');
    if (retry) { refreshAllData({ explicit: true }); return; }

    // ---- v10: 注文作成モーダル（後で / 今すぐ決済）-------------------------
    if (target.closest('[data-created-later]')) { createdModalLater(); return; }
    if (target.closest('[data-created-pay]')) { createdModalPayNow(); return; }
    var dupBtn = target.closest('[data-order-duplicate]');
    if (dupBtn) { duplicateOrderCommand(dupBtn.getAttribute('data-order-duplicate')); return; }

    // ---- new ad modal -------------------------------------------------------
    var slotPick = target.closest('[data-slot-pick]');
    if (slotPick) {
      if (slotPick.disabled) return;
      selectSlot(slotPick.getAttribute('data-slot-pick'));
      return;
    }

    // ---- orders -------------------------------------------------------------
    if (target.closest('[data-login-btn]')) { doLogin(); return; }
    if (target.closest('[data-logout-btn]')) { doLogout(); return; }
    var openBtn = target.closest('[data-order-open]');
    if (openBtn) {
      openOrderDetail(openBtn.getAttribute('data-order-open'), openBtn.getAttribute('data-order-source') || 'local');
      return;
    }
    if (target.closest('[data-order-back]')) { closeOrderDetail(); return; }
    var removeBtn = target.closest('[data-local-remove]');
    if (removeBtn) {
      var rid = removeBtn.getAttribute('data-local-remove');
      removeLocalOrder(rid);
      delete STATE.orders.localDetails[rid];
      if (STATE.orders.localErrors) delete STATE.orders.localErrors[rid];
      renderOrders();
      toast('ローカル注文を削除しました');
      return;
    }
    if (target.closest('[data-add-order-btn]')) { addOrderById(); return; }

    var refreshOrderBtn = target.closest('[data-order-refresh]');
    if (refreshOrderBtn) {
      var rId = refreshOrderBtn.getAttribute('data-order-refresh');
      loadOrderDetail(rId, STATE.orders.detailSource).then(function () {
        refreshLocalOrders();
        toast('状態を更新しました');
      });
      return;
    }
    var checkoutBtn = target.closest('[data-order-checkout]');
    if (checkoutBtn) { orderCheckoutCommand(checkoutBtn.getAttribute('data-order-checkout')); return; }
    var cancelOrderBtn = target.closest('[data-order-cancel]');
    if (cancelOrderBtn) { orderCancelCommand(cancelOrderBtn.getAttribute('data-order-cancel')); return; }

    var modeBtn = target.closest('[data-budget-mode]');
    if (modeBtn) {
      STATE.orders.budget.mode = modeBtn.getAttribute('data-budget-mode') === 'add' ? 'add' : 'new';
      STATE.orders.budget.quote = null;
      STATE.orders.budget.checkoutUrl = '';
      renderOrderDetail();
      return;
    }
    if (target.closest('[data-budget-preview]')) { budgetPreviewCommand(); return; }
    if (target.closest('[data-budget-submit]')) { budgetSubmitCommand(); return; }

    // ---- admin --------------------------------------------------------------
    if (target.closest('[data-admin-connect]')) {
      var tin = qs('#app-root [data-admin-token-input]');
      var token = tin ? String(tin.value || '').trim() : '';
      if (!token) { toast('管理者トークンを入力してください'); return; }
      STATE.admin.token = token;
      try { window.sessionStorage.setItem('adservice.adminToken', token); } catch (e) { /* ignore */ }
      loadAdmin();
      return;
    }
    if (target.closest('[data-admin-refresh]')) { loadAdmin().then(function () { toast('更新しました'); }); return; }
    if (target.closest('[data-admin-disconnect]')) {
      STATE.admin.token = ''; STATE.admin.summary = null; STATE.admin.campaigns = []; STATE.admin.coupons = [];
      try { window.sessionStorage.removeItem('adservice.adminToken'); } catch (e) { /* ignore */ }
      renderAdmin();
      return;
    }
    // ---- admin coupons ----
    var cTypeBtn = target.closest('[data-coupon-new-type]');
    if (cTypeBtn) {
      if (!STATE.admin.couponForm) STATE.admin.couponForm = {};
      STATE.admin.couponForm.type = cTypeBtn.getAttribute('data-coupon-new-type') === 'fixed' ? 'fixed' : 'percent';
      renderAdmin();
      return;
    }
    var cPerUserBtn = target.closest('[data-coupon-new-peruser]');
    if (cPerUserBtn) {
      if (!STATE.admin.couponForm) STATE.admin.couponForm = {};
      STATE.admin.couponForm.perUserUnlimited = cPerUserBtn.getAttribute('data-coupon-new-peruser') === 'unlimited';
      renderAdmin();
      return;
    }
    var cAnonBtn = target.closest('[data-coupon-new-anon]');
    if (cAnonBtn) {
      if (!STATE.admin.couponForm) STATE.admin.couponForm = {};
      STATE.admin.couponForm.allowAnonymous = cAnonBtn.getAttribute('data-coupon-new-anon') === '1';
      renderAdmin();
      return;
    }
    if (target.closest('[data-coupon-create]')) { adminCreateCoupon(); return; }
    var cToggle = target.closest('[data-coupon-toggle]');
    if (cToggle) {
      var nextActive = cToggle.getAttribute('data-active') === '1';
      adminCouponPatch(cToggle.getAttribute('data-coupon-toggle'), { active: nextActive }, nextActive ? 'クーポンを有効化しました' : 'クーポンを無効化しました');
      return;
    }
    var cDelBtn = target.closest('[data-coupon-delete]');
    if (cDelBtn) { adminCouponDelete(cDelBtn.getAttribute('data-coupon-delete')); return; }
    var adminBtn = target.closest('[data-admin-action]');
    if (adminBtn) {
      adminAction(adminBtn.getAttribute('data-admin-action'), adminBtn.getAttribute('data-id'), adminBtn.getAttribute('data-payment-id'));
      return;
    }
  }

  /* ---------- bridge commands from Wren ------------------------------------- */

  function handleTab(view) {
    STATE.tab = view || 'overview';
    renderViewHeadExtra();
    scrollToTop();
    if (STATE.tab === 'overview') {
      var filter = STATE.overview.adFilter || 'all';
      if (filter.indexOf('order:') === 0) ensureOverviewOrderStats(filter.slice(6));
      renderOverview();
    } else if (STATE.tab === 'availability') {
      loadAllSlotStats().then(function () { renderAvailability(); });
      renderAvailability();
    } else if (STATE.tab === 'orders') {
      renderOrders();
      loadOrdersList();
    } else if (STATE.tab === 'admin') {
      renderAdmin();
      if (STATE.admin.token) loadAdmin();
    }
  }

  function onCommand(ticket) {
    if (!ticket) return;
    var parts = ticket.split('|');
    var command = parts[0];
    var arg = parts.length > 2 ? parts[1] : '';
    if (command === 'createOrder') createOrderCommand();
    else if (command === 'applyCoupon') applyCouponCommand();
    else if (command === 'refreshAll') refreshAllData({ explicit: true });
    else if (command === 'closeOrder') closeOrderDetail();
    else if (command === 'refreshOrder') refreshOrderDetail();
    else if (command === 'tab') handleTab(arg);
  }

  /* ---------- mosaicboard screen watcher ------------------------------------
   *
   * Screens are swapped by the engine (main.ui <-> new.ui <-> order.ui). Each swap mounts
   * fresh host elements, so when the main console hosts appear again (first
   * load, or back from 新規広告 / 注文詳細) everything is painted once more; when the
   * 新規広告 hosts appear the form is filled from the draft in STATE; when the
   * 注文詳細 hosts appear the order header/body is painted. */

  var lastMainHost = null;
  var lastNewHost = null;
  var lastOrderHost = null;

  function screenTick() {
    var mh = field('overviewHost');
    if (mh && mh !== lastMainHost) {
      lastMainHost = mh;
      onMainScreenMounted();
    }
    var nh = field('slotCardsHost');
    if (nh && nh !== lastNewHost) {
      lastNewHost = nh;
      onNewScreenMounted();
    }
    var oh = field('orderDetailHost');
    if (oh && oh !== lastOrderHost) {
      lastOrderHost = oh;
      onOrderScreenMounted();
    }
  }

  /* ---------- resize -------------------------------------------------------- */

  var onResize = debounce(function () {
    if (STATE.tab === 'overview') paintOverviewCharts();
    else if (STATE.tab === 'availability') paintAvailabilityCharts();
    else if (field('orderDetailHost') && STATE.orders.selectedId) paintDetailCharts();
    refreshAdSquircle();
  }, 120);

  /* ---------- attach --------------------------------------------------------- */

  var attached = false;
  var started = false;

  function attach() {
    if (attached) return true;
    if (!field('overviewHost') || !field('ordersHost') || !field('availabilityHost') || !field('jobTicket') || !field('pageEvent')) return false;
    attached = true;

    document.addEventListener('input', onInputCapture, true);
    document.addEventListener('change', onChangeCapture, true);
    document.addEventListener('click', onClickCapture, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target && e.target.getAttribute && e.target.getAttribute('data-mb-id') === 'couponInput') {
        e.preventDefault();
        applyCouponCommand();
        return;
      }
      if (e.key === 'Escape' || e.key === 'Esc') {
        if (STATE.createdModal) { createdModalLater(); return; }
        if (STATE.newAd.open) { leaveNewScreen(); return; }
        var rt = mbRuntime();
        if (rt && rt.currentScreen === 'order') closeOrderDetail();
      }
    });
    window.addEventListener('resize', onResize);

    STATE.apiBase = resolveApiBase();
    STATE.tab = rstate('tab') || 'overview';
    STATE.orders.localOrders = readLocalOrders();
    STATE.orders.localDetails = {};
    STATE.orders.localErrors = {};
    try {
      if (ADMIN_MODE) {
        var savedAdmin = window.sessionStorage.getItem('adservice.adminToken');
        if (savedAdmin) STATE.admin.token = savedAdmin;
      }
    } catch (e) { /* ignore */ }

    watch('jobTicket', onCommand);
    lastMainHost = field('overviewHost');
    lastNewHost = field('slotCardsHost');
    lastOrderHost = field('orderDetailHost');
    renderAll();
    window.setInterval(screenTick, 60);

    // mosaicboard v5 renderer modules: squircle clips on the .ad-* cards and
    // motion.js timing for the .mb-menu dropdowns (v8.1).
    loadMbModules().then(function (mods) {
      if (!mods) return;
      mbMotion = mods.motion;
      startAdSquircle(mods.squircle);
    });


    refreshAllData().then(function () {
      if (ADMIN_MODE && STATE.admin.token) loadAdmin();
      var params = new URLSearchParams(window.location.search);
      if (params.get('paid') === '1') {
        toast('お支払いありがとうございました。状況を確認しました');
        if (STATE.orders.loggedIn) syncAccountOrders({});
        refreshLocalOrders();
      }
    });
    initAccount();
    return true;
  }

  function poll() {
    if (started) return;
    if (attach()) { started = true; return; }
    window.setTimeout(poll, 80);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', poll, { once: true });
  } else {
    poll();
  }

  window.__adsConsole = STATE;
})();
