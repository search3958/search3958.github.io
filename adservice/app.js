/* Sentaro Ad Service — 管理コンソール page engine (2026-12-25 自由日額・前払い制).
 *
 * mosaicboard v5 renders the screen (app/main.ui) and Wren (app/logic.wren)
 * owns navigation, view titles, the creative form switch and section visibility.
 * This script talks to the Cloudflare Workers + D1 API and draws the hosts:
 *   overviewSlotsHost   枠サマリー（基準額・件数・合計日額・不足額・自社/AdSenseシェア）
 *   overviewOverallHost 出稿広告全体の実績（1時間ごとの推移チャート＋テーブル＋累計）
 *   overviewKpiHost     管理KPI（管理者接続時のみ）
 *   slotCardsHost       新規出稿: 広告枠カード（banner / saetab_link）
 *   orderQuoteHost      日額 × 日数 = 前払い合計の即時プレビュー
 *   creativePreviewHost / planSummaryHost  クリエイティブと申し込み内容
 *   orderResultHost     注文＋Square決済の状況
 *   lookupResultHost    個別実績（1時間ごと＋累計）・日額引き上げ・全体実績
 *   adminListHost       キャンペーン一覧（管理）
 */
(function () {
  'use strict';

  var DEFAULT_API_BASE = 'https://adservice.takesen2278.workers.dev';
  var ADMIN_MODE = false;
  try { ADMIN_MODE = new URLSearchParams(window.location.search).get('admin') === '1'; } catch (e) { /* ignore */ }
  if (!ADMIN_MODE && document.documentElement) document.documentElement.classList.add('ads-customer');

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
  var PLAN_BADGE = {
    awaiting_payment: 'is-warn',
    awaiting_creative: 'is-warn',
    pending_review: 'is-info',
    active: 'is-ok',
    paused: 'is-neutral',
    completed: 'is-neutral',
    rejected: 'is-danger',
    cancelled: 'is-neutral',
    refunded: 'is-danger'
  };
  var STATUS_TONE = {
    active: 'ok',
    pending_review: 'info',
    awaiting_payment: 'warn',
    awaiting_creative: 'warn',
    paused: 'muted',
    completed: 'slate',
    rejected: 'danger',
    refunded: 'danger',
    cancelled: 'muted'
  };
  var STATUS_ORDER = {
    active: 0,
    pending_review: 1,
    paused: 2,
    awaiting_payment: 3,
    awaiting_creative: 4,
    completed: 5,
    rejected: 6,
    refunded: 7,
    cancelled: 8
  };
  var PAYMENT_SHORT = {
    created: '未払い',
    pending: '支払い待ち',
    completed: '支払い済み',
    failed: '決済失敗',
    refunded: '返金済み'
  };

  var STATE = {
    apiBase: '',
    config: null,
    rules: null,
    slots: [],
    slotStats: {},            // slotId -> stats payload
    selectedSlotId: '',
    currentOrder: null,       // { id, token }
    currentOrderData: null,   // { order, payment, payments, budget_changes, daily }
    lookupStats: null,        // GET /v1/orders/:id/stats payload
    lookupSlotStats: {},      // slotId -> stats payload (lookup view)
    budget: { mode: 'new', input: '', quote: null, checkoutUrl: '', change: null, busy: false },
    adminToken: '',
    adminSummary: null,
    adminCampaigns: [],
    adminRecent: [],
    availableFailed: false,
    apiReachable: true,
    adminSort: { key: '', dir: 'asc' },
    adminSearch: '',
    adminSelected: {},
    columnsHidden: {}
  };

  var els = null;
  var started = false;

  /* ---------- tiny helpers ------------------------------------------------- */

  function field(id) { return document.querySelector('#app-root [data-mb-id="' + id + '"]'); }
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
  function fmtDateTime(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      return d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(' ', '\u00A0');
    } catch (e) { return d.toISOString(); }
  }
  function fmtShort(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      return d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(' ', '\u00A0');
    } catch (e) { return d.toISOString(); }
  }
  /** UTC hour bucket -> JST label "MM/DD HH:00" */
  function hourLabel(hourIso) {
    if (!hourIso) return '—';
    var d = new Date(hourIso);
    if (isNaN(d.getTime())) return String(hourIso);
    try {
      return d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(' ', '\u00A0');
    } catch (e) { return d.toISOString(); }
  }
  /** Effective hour -> "HH:00 JST" plus date if not today (JST). */
  function nextHourLabel(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      var time = d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit' });
      var date = d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit' });
      return date + ' ' + time;
    } catch (e) { return String(iso); }
  }
  function slotName(slotId) {
    var s = STATE.slots.filter(function (x) { return x.id === slotId; })[0];
    if (s) return s.name;
    return slotId === 'saetab_link' ? 'SaeTab リンク' : 'Sentaro系列 共通バナー';
  }
  function slotShort(slotId) { return slotId === 'saetab_link' ? 'SaeTab リンク' : '共通バナー'; }
  function slotInfo(slotId) { return STATE.slots.filter(function (x) { return x.id === slotId; })[0] || null; }
  function ruleFor(slotId) {
    var r = STATE.rules && STATE.rules.slots ? STATE.rules.slots[slotId] : null;
    return r || null;
  }
  function remainingDays(remainingMs) {
    if (remainingMs === null || remainingMs === undefined) return '—';
    var days = remainingMs / 86400000;
    if (days <= 0) return '0日';
    if (days >= 1) return days.toFixed(days < 10 ? 1 : 0) + '日';
    return (days * 24).toFixed(1) + '時間';
  }
  function rstate(key) {
    try { return window.mosaicboard.runtime.state.get(key); } catch (e) { return undefined; }
  }
  function setState(key, value) {
    try { window.mosaicboard.runtime.state.set(key, value); } catch (e) { /* ignore */ }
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

  function errorMessage(res, fallback) {
    var msg = res && res.json && res.json.error && res.json.error.message;
    if (msg) return msg;
    if (res && res.error) return '通信できませんでした。少し待ってから、もう一度お試しください';
    return fallback || 'うまくいきませんでした。少し待ってから、もう一度お試しください';
  }

  function statusDotHtml(status) {
    var tone = STATUS_TONE[status] || 'muted';
    return '<span class="ad-status ad-st-' + tone + '"><span class="ad-dot" aria-hidden="true"></span>' + esc(STATUS_LABEL[status] || status) + '</span>';
  }

  function setChip(kind) {
    var chip = field('connChip');
    if (!chip) return;
    chip.classList.toggle('is-pending', kind === 'pending');
    chip.classList.toggle('is-ok', kind === 'ok');
  }

  function showApiNotice() {
    var host = field('apiNoticeHost');
    STATE.apiReachable = false;
    if (!host) return;
    host.innerHTML = '' +
      '<div class="ad-notice" role="status">' +
        '<span class="ad-notice-icon mb-symbol mb-icon-info" aria-hidden="true"></span>' +
        '<div class="ad-notice-body">' +
          '<p class="ad-notice-title">読み込めませんでした</p>' +
          '<p class="ad-notice-text">通信状況を確認して、もう一度お試しください。</p>' +
        '</div>' +
        '<button type="button" class="ad-btn is-text" data-retry-load="1">もう一度読み込む</button>' +
      '</div>';
  }

  function hideApiNotice() {
    var host = field('apiNoticeHost');
    STATE.apiReachable = true;
    if (host) host.innerHTML = '';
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
    try {
      var params = new URLSearchParams(window.location.search);
      var fromQuery = params.get('api');
      if (fromQuery) return fromQuery.replace(/\/+$/, '');
    } catch (e) { /* ignore */ }
    try {
      var saved = window.localStorage.getItem('adservice.apiBase');
      if (saved && !/example\.workers\.dev/.test(saved)) return saved.replace(/\/+$/, '');
      if (saved) window.localStorage.removeItem('adservice.apiBase');
    } catch (e) { /* ignore */ }
    if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
      return window.location.origin;
    }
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
      var proto = node.tagName === 'TEXTAREA'
        ? window.HTMLTextAreaElement.prototype
        : window.HTMLInputElement.prototype;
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

  /* ---------- 枠サマリー / 全体実績 (overview) ------------------------------ */

  function loadAvailability() {
    return api('/v1/slots').then(function (res) {
      if (!res.ok || !res.json) {
        STATE.availableFailed = true;
        renderSlotCards();
        renderOverviewSlots();
        renderOrderQuote();
        return false;
      }
      STATE.availableFailed = false;
      STATE.slots = res.json.slots || [];
      STATE.rules = res.json.rules || null;
      if (STATE.selectedSlotId) {
        var still = slotInfo(STATE.selectedSlotId);
        if (!still || !still.available) STATE.selectedSlotId = '';
      }
      if (!STATE.selectedSlotId) {
        var first = STATE.slots.filter(function (s) { return s.available; })[0];
        if (first) selectSlot(first.id, { silent: true });
        else emit('noselect');
      }
      renderSlotCards();
      renderOverviewSlots();
      renderOrderQuote();
      renderPlanSummary();
      renderPreview();
      updateSteps();
      return true;
    });
  }

  function loadSlotStats(slotId) {
    return api('/v1/slots/' + encodeURIComponent(slotId) + '/stats').then(function (res) {
      if (res.ok && res.json && res.json.stats) {
        STATE.slotStats[slotId] = res.json.stats;
        renderOverviewOverall();
        renderLookupResult();
      }
    });
  }

  function loadAllSlotStats() {
    var slots = STATE.slots.length ? STATE.slots : [{ id: 'banner' }, { id: 'saetab_link' }];
    return Promise.all(slots.map(function (s) { return loadSlotStats(s.id); }));
  }

  function allocationBarHtml(shareOwn, shareHouse) {
    var own = Math.max(0, Math.min(1, Number(shareOwn) || 0));
    var house = Math.max(0, Math.min(1, Number(shareHouse) || 0));
    var total = own + house;
    if (total <= 0) return '';
    var ownPct = Math.round((own / total) * 100);
    var housePct = 100 - ownPct;
    return '<div class="ad-allocbar" aria-hidden="true">' +
      (ownPct > 0 ? '<span class="ad-allocbar-own" style="width:' + ownPct + '%"></span>' : '') +
      (housePct > 0 ? '<span class="ad-allocbar-house" style="width:' + housePct + '%"></span>' : '') +
    '</div>' +
    '<div class="ad-allocbar-legend">' +
      '<span class="ad-legend"><i class="ad-swatch is-own"></i>出稿広告 ' + pct(own, 2) + '</span>' +
      '<span class="ad-legend"><i class="ad-swatch is-house"></i>自社/AdSense ' + pct(house, 2) + '</span>' +
    '</div>';
  }

  function renderOverviewSlots() {
    var host = field('overviewSlotsHost');
    if (!host) return;
    var slots = STATE.slots || [];
    if (!slots.length) {
      host.innerHTML = STATE.availableFailed
        ? '<div class="ad-empty"><b>空き状況を読み込めませんでした</b><span>少し待ってから、もう一度お試しください。</span></div>'
        : '<div class="ad-empty">読み込み中…</div>';
      return;
    }
    host.innerHTML = '<div class="ad-slot-grid">' + slots.map(function (s) {
      var alloc = s.allocation || {};
      var ownShare = 1 - (Number(alloc.house_share) || 0);
      var minTotalShare = Number(alloc.base_share_total) || 0;
      var badge = s.remaining <= 0
        ? '<span class="ad-badge is-danger">満員</span>'
        : (s.available ? '<span class="ad-badge is-ok">受付中</span>' : '<span class="ad-badge is-neutral">停止中</span>');
      return '' +
        '<article class="ad-slot-card" data-slot-id="' + esc(s.id) + '">' +
          '<div class="ad-slot-card-head">' +
            '<span class="ad-slot-card-name">' + esc(s.name) + '</span>' + badge +
            '<span class="ad-slot-card-count"><b>' + num(s.active_count) + '</b> / ' + num(s.capacity) + ' 件 <span class="ad-slot-used">（受付中 ' + num(s.used) + '）</span></span>' +
          '</div>' +
          '<dl class="ad-metric-grid">' +
            '<div><dt>日額の範囲</dt><dd>' + yen(s.min_daily_yen) + '〜' + yen(s.max_daily_yen) + '<span class="ad-unit">/日</span></dd></div>' +
            '<div><dt>基準日額合計</dt><dd>' + yen(s.floor_min_daily_yen) + '<span class="ad-unit">/日</span></dd></div>' +
            '<div><dt>掲載中 合計日額</dt><dd>' + yen(s.sum_daily_budget_yen) + '<span class="ad-unit">/日</span></dd></div>' +
            '<div><dt>不足額</dt><dd class="' + (s.shortfall_yen > 0 ? 'is-warn' : '') + '">' + yen(s.shortfall_yen) + '<span class="ad-unit">/日</span></dd></div>' +
            '<div><dt>自社/AdSense枠シェア</dt><dd class="' + (s.house_share > 0 ? 'is-warn' : '') + '">' + pct(s.house_share, 2) + '</dd></div>' +
            '<div><dt>計算上の最低シェア</dt><dd>' + pct(minTotalShare, 2) + ' <span class="ad-unit">（3.5% × ' + num(s.active_count) + '件）</span></dd></div>' +
          '</dl>' +
          allocationBarHtml(ownShare, alloc.house_share) +
          '<p class="ad-slot-note">各広告に 3.5% の最低表示シェアを割り当て、残りを日額比率で配分します。基準日額合計に足りない分は自社広告/AdSense枠に割り当てます。実際の表示シェアは抽選結果により計算値と一致しないことがあります。</p>' +
        '</article>';
    }).join('') + '</div>';
  }

  function hourlyChartHtml(hourly, opts) {
    opts = opts || {};
    var rows = (hourly || []).slice(-24);
    if (!rows.length) return '<p class="ad-empty ad-empty-plain">まだ1時間ごとの実績はありません。</p>';
    var max = 0;
    rows.forEach(function (r) {
      var v = opts.adValue ? (Number(opts.adValue(r)) + Number(opts.houseValue ? opts.houseValue(r) : 0)) : Number(opts.value(r));
      if (v > max) max = v;
    });
    if (max <= 0) {
      return '<p class="ad-empty ad-empty-plain">まだ表示回数はありません（計測が入ると1時間ごとの棒グラフが表示されます）。</p>';
    }
    var cols = rows.map(function (r) {
      var adV = Number(opts.adValue ? opts.adValue(r) : opts.value(r)) || 0;
      var houseV = Number(opts.houseValue ? opts.houseValue(r) : 0) || 0;
      var adH = Math.round((adV / max) * 100);
      var houseH = Math.round((houseV / max) * 100);
      var title = hourLabel(r.hour) + ' ' + (opts.title ? opts.title(r) : ('表示 ' + num(adV + houseV)));
      return '<div class="ad-chart-col" title="' + esc(title) + '">' +
        '<div class="ad-chart-stack">' +
          (houseV > 0 ? '<span class="ad-chart-seg is-house" style="height:' + houseH + '%"></span>' : '') +
          (adV > 0 ? '<span class="ad-chart-seg is-ads" style="height:' + adH + '%"></span>' : '') +
        '</div>' +
      '</div>';
    }).join('');
    var first = rows[0] ? hourLabel(rows[0].hour) : '';
    var last = rows[rows.length - 1] ? hourLabel(rows[rows.length - 1].hour) : '';
    return '' +
      '<div class="ad-chart" role="img" aria-label="1時間ごとの推移（直近24時間）">' + cols + '</div>' +
      '<div class="ad-chart-axis"><span>' + esc(first) + '</span><span>' + esc(last) + '</span></div>';
  }

  function overallBlockHtml(slotId, stats, title) {
    if (!stats) {
      return '<section class="ad-overall-block"><h4 class="ad-overall-title">' + esc(title) + '</h4><p class="ad-empty ad-empty-plain">読み込み中…</p></section>';
    }
    var t = stats.totals || {};
    var alloc = stats.allocation || {};
    var hourly = stats.hourly || [];
    var rows = hourly.slice(-24).slice().reverse().map(function (h) {
      return '<tr>' +
        '<td>' + esc(hourLabel(h.hour)) + '</td>' +
        '<td class="num">' + num(h.slot_impressions) + '</td>' +
        '<td class="num">' + num(h.ads_impressions) + '</td>' +
        '<td class="num">' + num(h.house_impressions) + '</td>' +
        '<td class="num">' + pct(h.ads_computed_share, 2) + '</td>' +
        '<td class="num">' + pct(h.ads_actual_share, 2) + '</td>' +
        '<td class="num">' + num(h.ads_clicks) + '</td>' +
      '</tr>';
    }).join('');
    return '' +
      '<section class="ad-overall-block">' +
        '<div class="ad-overall-head">' +
          '<h4 class="ad-overall-title">' + esc(title) + '</h4>' +
          '<span class="ad-overall-sub">掲載中 ' + num(alloc.active_count || 0) + '件 ・ 合計日額 ' + yen(alloc.sum_daily_budget_yen) + '/日 ・ 不足額 ' + yen(alloc.shortfall_yen) + '/日 ・ 自社/AdSense枠 ' + pct(alloc.house_share, 2) + '</span>' +
        '</div>' +
        '<div class="ad-stat-row">' +
          '<div class="ad-stat"><span class="ad-stat-label">全広告 合計表示回数</span><b class="ad-stat-num">' + num(t.ads_impressions) + '</b><span class="ad-stat-sub">枠内総表示 ' + num(t.slot_impressions) + '（自社/AdSense ' + num(t.house_impressions) + '）</span></div>' +
          '<div class="ad-stat"><span class="ad-stat-label">全広告 計算上のシェア</span><b class="ad-stat-num">' + pct(t.ads_computed_share_avg, 2) + '</b><span class="ad-stat-sub">1時間ごとの計算値の平均</span></div>' +
          '<div class="ad-stat"><span class="ad-stat-label">全広告 実際のシェア</span><b class="ad-stat-num">' + pct(t.ads_actual_share, 2) + '</b><span class="ad-stat-sub">全広告合計 ÷ 枠内総表示</span></div>' +
        '</div>' +
        hourlyChartHtml(hourly, {
          adValue: function (r) { return r.ads_impressions; },
          houseValue: function (r) { return r.house_impressions; },
          title: function (r) { return '広告 ' + num(r.ads_impressions) + ' / 自社 ' + num(r.house_impressions) + '（計算 ' + pct(r.ads_computed_share, 1) + '・実際 ' + pct(r.ads_actual_share, 1) + '）'; }
        }) +
        '<div class="ad-table-wrap ad-table-compact">' +
          '<table class="ad-table"><thead><tr>' +
            '<th>時間（JST）</th><th class="num">枠内総表示</th><th class="num">広告表示</th><th class="num">自社/AdSense</th><th class="num">計算上シェア</th><th class="num">実際のシェア</th><th class="num">クリック</th>' +
          '</tr></thead><tbody>' +
            (rows || '<tr><td colspan="7" class="ad-empty-cell">まだデータはありません</td></tr>') +
          '</tbody></table>' +
        '</div>' +
      '</section>';
  }

  function renderOverviewOverall() {
    var host = field('overviewOverallHost');
    if (!host) return;
    var slots = STATE.slots.length ? STATE.slots : [{ id: 'banner' }, { id: 'saetab_link' }];
    host.innerHTML = slots.map(function (s) {
      return overallBlockHtml(s.id, STATE.slotStats[s.id], s.name || slotName(s.id));
    }).join('');
  }

  function compareCampaigns(a, b) {
    var oa = STATUS_ORDER[a.status] !== undefined ? STATUS_ORDER[a.status] : 9;
    var ob = STATUS_ORDER[b.status] !== undefined ? STATUS_ORDER[b.status] : 9;
    if (oa !== ob) return oa - ob;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  }

  function recentRowHtml(c) {
    return '' +
      '<tr>' +
        '<td class="ad-td-status" data-label="ステータス">' + statusDotHtml(c.status) + '</td>' +
        '<td class="ad-td-camp"><div class="ad-camp-name">' + esc(c.advertiser_name) + '</div>' +
          '<div class="ad-camp-sub"><code>' + esc(c.id) + '</code> ・ ' + esc(fmtDateTime(c.created_at)) + '</div></td>' +
        '<td class="ad-td-plan" data-label="枠 / 日額"><div class="ad-plan-cell-name">' + esc(slotShort(c.slot_id)) + '</div><div class="ad-cell-sub">' + yen(c.daily_budget_yen) + '/日 ・ ' + num(c.duration_days) + '日</div></td>' +
        '<td class="ad-td-num ad-td-clicks num" data-label="表示"><span class="ad-num-main">' + num(c.impressions_total) + '</span><div class="ad-cell-sub">クリック ' + num(c.clicks_total) + '</div></td>' +
      '</tr>';
  }

  function renderOverviewRecent() {
    var host = field('overviewRecentHost');
    if (!host) return;
    var list = (STATE.adminRecent || []).slice(0, 5);
    if (!list.length) {
      host.innerHTML = '<p class="ad-empty">' + (STATE.adminToken ? 'キャンペーンはまだありません。' : '管理者トークンで接続すると、最近のキャンペーンが表示されます。') + '</p>';
      return;
    }
    host.innerHTML = '' +
      '<div class="ad-gtable-wrap"><div class="ad-gtable-scroll">' +
        '<table class="ad-gtable ad-gtable-compact">' +
          '<thead><tr><th>ステータス</th><th>キャンペーン</th><th>枠 / 日額</th><th class="num">表示</th></tr></thead>' +
          '<tbody>' + list.map(recentRowHtml).join('') + '</tbody>' +
        '</table>' +
      '</div></div>';
  }

  function renderOverviewKpi(summary) {
    var host = field('overviewKpiHost');
    if (!host) return;
    var has = !!summary;
    var c = (summary && summary.campaigns) || {};
    var r = (summary && summary.revenue) || {};
    var t = (summary && summary.today_stats) || {};
    var tot = (summary && summary.total_stats) || {};
    function kpiSub(parts) {
      return parts.map(function (part) { return '<span class="ad-kpi-seg">' + esc(part) + '</span>'; }).join('');
    }
    var cards = [
      { label: '配信中', value: has ? String(c.active || 0) : '—', sub: has ? kpiSub(['審査待ち ' + (c.pending_review || 0), '決済待ち ' + (c.awaiting_payment || 0), '停止中 ' + (c.paused || 0)]) : kpiSub(['管理者接続で表示']) },
      { label: '表示回数', value: has ? num(tot.impressions) : '—', sub: has ? kpiSub(['本日 +' + num(t.impressions), '2秒以上完全表示']) : kpiSub(['管理者接続で表示']) },
      { label: 'クリック数', value: has ? num(tot.clicks) : '—', sub: has ? kpiSub(['本日 +' + num(t.clicks)]) : kpiSub(['管理者接続で表示']) },
      { label: '売上（純額）', value: has ? yen(r.net_jpy) : '—', sub: has ? kpiSub(['支払済 ' + yen(r.gross_paid_jpy), '返金 ' + yen(r.refunded_jpy)]) : kpiSub(['管理者接続で表示']) }
    ];
    host.innerHTML = '<div class="ad-kpi-grid">' + cards.map(function (card, index) {
      return '<div class="ad-kpi' + (index === 0 ? ' is-featured' : '') + '">' +
        '<span class="ad-kpi-label">' + esc(card.label) + '</span>' +
        '<b class="ad-kpi-num">' + esc(card.value) + '</b>' +
        '<span class="ad-kpi-sub">' + card.sub + '</span>' +
      '</div>';
    }).join('') + '</div>' +
      (has ? '' : '<p class="ad-kpi-note">管理者トークンを接続すると、配信・売上の実数が表示されます（設定タブ）。</p>');
  }

  function renderOverview() {
    if (ADMIN_MODE) {
      renderOverviewKpi(STATE.adminSummary);
      renderOverviewRecent();
    } else {
      var kpi = field('overviewKpiHost'); if (kpi) kpi.innerHTML = '';
      var recent = field('overviewRecentHost'); if (recent) recent.innerHTML = '';
    }
    renderOverviewSlots();
    renderOverviewOverall();
  }

  /* ---------- 新規出稿: 枠カード + 日額・日数 + 見積り ---------------------- */

  function renderSlotCards() {
    var host = field('slotCardsHost');
    if (!host) return;
    var slots = STATE.slots || [];
    if (!slots.length) {
      host.innerHTML = STATE.availableFailed
        ? '<div class="ad-empty"><b>広告枠を読み込めませんでした</b><span>少し待ってから、もう一度お試しください。</span></div>'
        : '<div class="ad-empty">読み込み中…</div>';
      return;
    }
    host.innerHTML = '<div class="ad-slotpick-grid">' + slots.map(function (s) {
      var selected = s.id === STATE.selectedSlotId;
      var soldout = !s.available && s.remaining <= 0;
      return '' +
        '<article class="ad-slotpick' + (selected ? ' is-selected' : '') + '" data-slot-pick="' + esc(s.id) + '">' +
          '<div class="ad-slotpick-head">' +
            '<span class="ad-plan-radio" aria-hidden="true"></span>' +
            '<h3 class="ad-slotpick-name">' + esc(s.name) + '</h3>' +
            (soldout ? '<span class="ad-badge is-danger">満員</span>' : (s.available ? '<span class="ad-badge is-ok">受付中</span>' : '<span class="ad-badge is-neutral">停止中</span>')) +
          '</div>' +
          '<p class="ad-slotpick-line">日額 ' + yen(s.min_daily_yen) + '〜' + yen(s.max_daily_yen) + ' /日 ・ 1〜' + num((STATE.rules && STATE.rules.max_duration_days) || 90) + '日</p>' +
          '<p class="ad-slotpick-line">空き ' + num(s.remaining) + ' / ' + num(s.capacity) + ' 件（掲載中 ' + num(s.active_count) + '件・合計日額 ' + yen(s.sum_daily_budget_yen) + '/日）</p>' +
          '<button type="button" class="ad-plan-btn" data-slot-pick-btn="' + esc(s.id) + '"' + (!s.available ? ' disabled' : '') + '>' +
            (selected ? '選択中' : (soldout ? '満員' : 'この枠を選ぶ')) +
          '</button>' +
        '</article>';
    }).join('') + '</div>';
  }

  function selectedSlot() { return slotInfo(STATE.selectedSlotId); }

  function selectSlot(slotId, opts) {
    opts = opts || {};
    var s = slotInfo(slotId);
    if (!s) { STATE.selectedSlotId = ''; renderSlotCards(); emit('noselect'); renderOrderQuote(); renderPlanSummary(); renderPreview(); updateSteps(); return; }
    if (!s.available && !opts.force) {
      toast('この枠は現在満員です');
      return;
    }
    STATE.selectedSlotId = s.id;
    var rule = ruleFor(s.id);
    var hint = field('dailyBudgetHint');
    if (hint && rule) hint.textContent = '最低' + yen(rule.min_daily_yen) + '〜最大' + yen(rule.max_daily_yen) + '（1円単位）';
    if (!opts.silent) emit('selected', s.id, s.creative_type, s.name);
    else emit('selected', s.id, s.creative_type, s.name);
    renderSlotCards();
    renderOrderQuote();
    renderPlanSummary();
    renderPreview();
    updateSteps();
  }

  function orderQuoteState() {
    var s = selectedSlot();
    if (!s) return { ok: false, message: '広告枠を選択してください' };
    var rule = ruleFor(s.id) || { min_daily_yen: s.min_daily_yen, max_daily_yen: s.max_daily_yen, max_duration_days: 90, floor_min_daily_yen: s.floor_min_daily_yen };
    var dailyRaw = val('dailyBudgetInput').trim();
    var daysRaw = val('durationInput').trim();
    var daily = Number(dailyRaw);
    var days = Number(daysRaw);
    var maxDays = Number((STATE.rules && STATE.rules.max_duration_days) || 90);
    if (!dailyRaw) return { ok: false, message: '1日あたりの日額を入力してください', daily: null, days: null };
    if (!isFinite(daily) || Math.floor(daily) !== daily) return { ok: false, message: '日額は整数（1円単位）で入力してください' };
    if (daily < rule.min_daily_yen) return { ok: false, message: 'この枠の最低日額は ' + yen(rule.min_daily_yen) + '/日 です' };
    if (daily > rule.max_daily_yen) return { ok: false, message: '日額は最大 ' + yen(rule.max_daily_yen) + '/日 までです' };
    if (!daysRaw) return { ok: false, message: '掲載日数を入力してください', daily: daily, days: null };
    if (!isFinite(days) || Math.floor(days) !== days) return { ok: false, message: '掲載日数は整数で入力してください', daily: daily };
    if (days < 1 || days > maxDays) return { ok: false, message: '掲載日数は 1日〜' + maxDays + '日 で入力してください', daily: daily };
    return { ok: true, daily: daily, days: days, total: daily * days, rule: rule, slot: s };
  }

  function renderOrderQuote() {
    var host = field('orderQuoteHost');
    if (!host) return;
    var q = orderQuoteState();
    if (!q.ok) {
      host.innerHTML = '<p class="ad-quote-line is-muted">' + esc(q.message) + '</p>';
      return;
    }
    host.innerHTML = '' +
      '<div class="ad-quote">' +
        '<span class="ad-quote-main">前払い合計 <b>' + yen(q.total) + '</b></span>' +
        '<span class="ad-quote-sub">' + yen(q.daily) + '/日 × ' + num(q.days) + '日（税込）</span>' +
        '<span class="ad-quote-sub">各広告の最低表示シェア 3.5% ・ 基準日額合計 ' + yen(q.rule.floor_min_daily_yen) + '/日</span>' +
      '</div>';
  }

  /* ---------- creative form + live preview --------------------------------- */

  var PREVIEW_FIELDS = {
    iconUrl: true, titleInput: true, textInput: true,
    link1Label: true, link1Url: true, link2Label: true, link2Url: true,
    saetabIconUrl: true, saetabTitle: true, saetabUrl: true
  };
  var ORDER_FIELDS = { dailyBudgetInput: true, durationInput: true };

  function collectCreative() {
    var s = selectedSlot();
    if (!s) return null;
    if (s.creative_type === 'saetab_link' || s.id === 'saetab_link') {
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

  function iconMarkup(url, title) {
    var letter = esc((title || '?').trim().slice(0, 1) || '?');
    var img = url ? '<img class="ad-icon-img" src="' + esc(url) + '" alt="" loading="lazy">' : '';
    return '<span class="ad-icon-box"><span class="ad-icon-letter">' + letter + '</span>' + img + '</span>';
  }
  function hostOf(url) {
    try { return new URL(url).host; } catch (e) { return url || ''; }
  }
  function wireBrokenImages(host) {
    if (!host) return;
    Array.prototype.forEach.call(host.querySelectorAll('img'), function (img) {
      if (img.dataset.adWired) return;
      img.dataset.adWired = '1';
      img.addEventListener('error', function () { img.classList.add('is-broken'); });
      img.addEventListener('load', function () { img.classList.remove('is-broken'); });
    });
  }

  function creativePreviewHtml(creative) {
    if (!creative) return '<p class="ad-empty">枠を選ぶと、ここに入稿内容のライブプレビューが表示されます。</p>';
    if (creative.type === 'saetab_link') {
      return '' +
        '<div class="ad-pv-saetab">' +
          iconMarkup(creative.icon_url, creative.title) +
          '<span class="ad-pv-body">' +
            '<span class="ad-pv-title">' + (esc(creative.title) || '<span class="ad-pv-ph">タイトル</span>') + '</span>' +
            '<span class="ad-pv-url">' + esc(hostOf(creative.url) || 'リンク先 URL') + '</span>' +
          '</span>' +
          '<span class="ad-pv-arrow" aria-hidden="true">→</span>' +
          '<span class="ad-pv-tag">広告</span>' +
        '</div>';
    }
    var links = (creative.links || []).map(function (link) {
      if (!link.label && !link.url) return '';
      return '<span class="ad-pv-link">' + (esc(link.label) || 'リンク') + ' →</span>';
    }).join('');
    return '' +
      '<div class="ad-pv-banner">' +
        iconMarkup(creative.icon_url, creative.title) +
        '<span class="ad-pv-body">' +
          '<span class="ad-pv-title">' + (esc(creative.title) || '<span class="ad-pv-ph">タイトル</span>') + '</span>' +
          '<span class="ad-pv-text">' + (esc(creative.text) || '<span class="ad-pv-ph">テキスト</span>') + '</span>' +
          '<span class="ad-pv-links">' + (links || '<span class="ad-pv-ph">リンク</span>') + '</span>' +
        '</span>' +
        '<span class="ad-pv-tag">広告</span>' +
      '</div>';
  }

  function renderPreview() {
    var host = field('creativePreviewHost');
    if (host) {
      var s = selectedSlot();
      if (!s) { host.innerHTML = creativePreviewHtml(null); }
      else {
        host.innerHTML = creativePreviewHtml(collectCreative());
        wireBrokenImages(host);
      }
    }
    renderPlanSummary();
  }

  /* ---------- selected slot summary + guided step states ------------------- */

  function planSummaryHtml() {
    var s = selectedSlot();
    if (!s) return '<p class="ad-empty">枠を選ぶと、ここにお申し込み内容が表示されます。</p>';
    var q = orderQuoteState();
    var rule = ruleFor(s.id) || {};
    var rows = [
      ['広告枠', esc(s.name)],
      ['日額', q.daily ? '<b>' + yen(q.daily) + '</b>/日' : '—'],
      ['掲載日数', q.days ? num(q.days) + '日' : '—'],
      ['前払い合計', q.ok ? '<b>' + yen(q.total) + '</b>（税込）' : '—'],
      ['掲載期間', '承認から ' + (q.days || (rule.max_duration_days ? '—' : '—')) + (q.days ? '日間' : '')],
      ['最低表示シェア', '3.5%／件 ・ 基準日額 ' + yen(rule.floor_min_daily_yen) + '/日']
    ];
    return '<dl class="ad-sum-list">' + rows.map(function (r) {
      return '<div class="ad-sum-row"><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>';
    }).join('') + '</dl>' +
      '<p class="ad-slot-note">前払い制です。掲載中の日額引き上げ（追加入金）は「注文確認」から行えます。</p>';
  }

  function renderPlanSummary() {
    var host = field('planSummaryHost');
    if (!host) return;
    host.innerHTML = planSummaryHtml();
  }

  function setStep(stepId, stateId, done, doneText, todoText) {
    var step = field(stepId);
    var label = field(stateId);
    if (step) step.classList.toggle('is-done', done);
    if (label) label.classList.toggle('is-done', done);
    setState(stateId, done ? doneText : todoText);
  }
  function setProg(id, done, current) {
    var el = field(id);
    if (!el) return;
    el.classList.toggle('is-done', !!done);
    el.classList.toggle('is-current', !!current);
  }

  function updateSteps() {
    var s = selectedSlot();
    var q = orderQuoteState();
    var planDone = !!(s && q.ok);
    var creativeDone = false;
    if (s) {
      if (s.creative_type === 'saetab_link' || s.id === 'saetab_link') {
        creativeDone = !!(val('saetabTitle').trim() && val('saetabUrl').trim());
      } else {
        creativeDone = !!(val('titleInput').trim() && val('textInput').trim());
      }
    }
    var advName = val('advertiserName').trim();
    var advEmail = val('advertiserEmail').trim();
    var advDone = !!advName && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(advEmail);
    setStep('stepPlan', 'stepPlanState', planDone, '設定済み', '未選択');
    setStep('stepCreative', 'stepCreativeState', creativeDone, '入力済み', '未入力');
    setStep('stepAdvertiser', 'stepAdvertiserState', advDone, '入力済み', '未入力');
    setProg('stepProg1', planDone, !planDone);
    setProg('stepProg2', creativeDone, planDone && !creativeDone);
    setProg('stepProg3', advDone, planDone && creativeDone && !advDone);
  }

  function onInputCapture(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    if (target.hasAttribute && target.hasAttribute('data-budget-input')) {
      STATE.budget.input = String(target.value || '');
      STATE.budget.quote = null;
      STATE.budget.checkoutUrl = '';
      renderBudgetQuoteHost();
      return;
    }
    var holder = target.closest('[data-mb-id]');
    if (!holder) return;
    var id = holder.getAttribute('data-mb-id');
    if (PREVIEW_FIELDS[id]) renderPreview();
    if (ORDER_FIELDS[id]) { renderOrderQuote(); renderPlanSummary(); updateSteps(); }
    if (id === 'advertiserName' || id === 'advertiserEmail' || PREVIEW_FIELDS[id]) updateSteps();
    if (id === 'adminSearch') {
      STATE.adminSearch = String(target.value || '');
      renderAdminCampaigns();
    }
  }

  /* ---------- order result (creation + checkout) --------------------------- */

  function paymentSummaryText(data) {
    if (!data || !data.payment) return '未作成';
    var p = data.payment;
    return (PAYMENT_LABEL[p.status] || '確認中') + '（' + yen(p.amount_jpy) + (p.purpose === 'budget_topup' ? '・日額引き上げ' : '・前払い') + '）';
  }

  function emitOrderState() {
    var data = STATE.currentOrderData;
    var order = data && data.order;
    var label = order ? (STATUS_LABEL[order.status] || order.status) : '';
    var hasCheckout = !!(data && data.payment && data.payment.checkout_url && data.payment.status !== 'completed' && order && order.status === 'awaiting_payment');
    emit('order', label, hasCheckout ? '1' : '0');
  }

  function renderOrderResult() {
    var host = field('orderResultHost');
    if (!host) return;
    var data = STATE.currentOrderData;
    if (!data || !data.order) { host.innerHTML = ''; return; }
    var order = data.order;
    var payment = data.payment;
    var token = STATE.currentOrder && STATE.currentOrder.id === order.id ? STATE.currentOrder.token : '';
    var rows = [
      ['注文ID', '<code>' + esc(order.id) + '</code> <button type="button" class="ad-mini-btn" data-copy="' + esc(order.id) + '" data-copy-label="注文IDをコピーしました">コピー</button>'],
      ['状況', '<span class="ad-badge ' + (PLAN_BADGE[order.status] || 'is-neutral') + '">' + esc(STATUS_LABEL[order.status] || order.status) + '</span>'],
      ['広告枠', esc(slotName(order.slot_id))],
      ['日額 × 日数', '<b>' + yen(order.daily_budget_yen) + '</b>/日 × ' + num(order.duration_days) + '日 ＝ <b>' + yen(order.initial_price_jpy) + '</b>（前払い）'],
      ['広告主', esc(order.advertiser_name) + '（' + esc(order.advertiser_email) + '）'],
      ['決済', esc(paymentSummaryText(data)) + (order.payment_due_at && order.status === 'awaiting_payment' ? '・期限 ' + esc(fmtDateTime(order.payment_due_at)) : '')]
    ];
    if (order.pending_daily_budget_yen !== null && order.pending_daily_budget_yen !== undefined) {
      rows.push(['次正時から反映', '<b>' + yen(order.pending_daily_budget_yen) + '</b>/日（' + esc(nextHourLabel(order.pending_effective_hour)) + ' JST〜）']);
    }
    if (token) {
      rows.splice(1, 0, ['確認用コード', '<code class="ad-token">' + esc(token) + '</code> <button type="button" class="ad-mini-btn" data-copy="' + esc(token) + '" data-copy-label="確認用コードをコピーしました">コピー</button>']);
    }
    var checkout = payment && payment.checkout_url && payment.status !== 'completed' && order.status === 'awaiting_payment' ? payment.checkout_url : '';
    host.innerHTML = '' +
      '<dl class="ad-kv">' + rows.map(function (r) { return '<dt>' + r[0] + '</dt><dd>' + r[1] + '</dd>'; }).join('') + '</dl>' +
      (checkout ? '<p class="ad-checkout-link"><a href="' + esc(checkout) + '" target="_blank" rel="noopener">支払いページを新しいタブで開く</a></p>' : '') +
      (order.creative ? '<div class="ad-result-preview">' + creativePreviewHtml(order.creative) + '</div>' : '');
    wireBrokenImages(host);
  }

  function validateCreative(creative) {
    if (!creative) return '広告枠を選択してください';
    if (!/^https?:\/\/\S+$/.test(creative.icon_url || '')) return 'アイコン画像のURLを http(s) で入力してください';
    if (!(creative.title || '').trim()) return 'タイトルを入力してください';
    if (creative.type === 'saetab_link') {
      if (!/^https?:\/\/\S+$/.test(creative.url || '')) return 'リンク先URLを http(s) で入力してください';
    } else {
      if (!(creative.text || '').trim()) return '広告本文を入力してください';
      if (!creative.links.length) return 'リンクを1つ以上入力してください';
      for (var i = 0; i < creative.links.length; i++) {
        if (!creative.links[i].label || !/^https?:\/\/\S+$/.test(creative.links[i].url || '')) return 'リンクのラベルとURL（http(s)）を入力してください';
      }
    }
    return '';
  }

  function createOrderCommand() {
    var s = selectedSlot();
    if (!s) { toast('先に広告枠を選択してください'); return; }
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
    api('/v1/orders', { method: 'POST', body: body }).then(function (res) {
      if (!res.ok) { toast(errorMessage(res, '注文を作成できませんでした')); return; }
      var created = res.json;
      STATE.currentOrder = { id: created.order.id, token: created.order_token };
      STATE.currentOrderData = { order: created.order, payment: null, payments: [], budget_changes: [], daily: [] };
      try { window.localStorage.setItem('adservice.lastOrder', JSON.stringify(STATE.currentOrder)); } catch (e) { /* ignore */ }
      fillLookupInputs(STATE.currentOrder.id, STATE.currentOrder.token);
      renderOrderResult();
      emitOrderState();
      toast('注文を作成しました。決済ページを発行しています…');
      var token = STATE.currentOrder.token;
      var id = STATE.currentOrder.id;
      return api('/v1/orders/' + encodeURIComponent(id) + '/checkout', {
        method: 'POST', headers: { 'X-Order-Token': token }, body: {}
      }).then(function (checkoutRes) {
        if (!checkoutRes.ok) {
          toast(errorMessage(checkoutRes, '決済ページを発行できませんでした'));
        } else {
          STATE.currentOrderData.payment = checkoutRes.json.payment;
          STATE.currentOrderData.payments = [checkoutRes.json.payment];
          renderOrderResult();
          emitOrderState();
          toast('決済ページを発行しました。「決済ページを開く」から支払いへ進んでください');
        }
        return loadAvailability().then(function () { return loadAllSlotStats(); });
      });
    });
  }

  function refreshOrder(opts) {
    opts = opts || {};
    if (!STATE.currentOrder || !STATE.currentOrder.id) { if (!opts.silent) toast('確認する注文がありません'); return Promise.resolve(); }
    var id = STATE.currentOrder.id;
    var token = STATE.currentOrder.token;
    return api('/v1/orders/' + encodeURIComponent(id), { headers: { 'X-Order-Token': token } }).then(function (res) {
      if (!res.ok) {
        if (res.status === 401 || res.status === 404) {
          if (!opts.silent) toast('注文が見つかりませんでした。注文IDと確認用コードをご確認ください');
          return;
        }
        if (!opts.silent) toast(errorMessage(res, '注文状況を取得できませんでした'));
        return;
      }
      var before = STATE.currentOrderData && STATE.currentOrderData.order ? STATE.currentOrderData.order.status : '';
      STATE.currentOrderData = res.json;
      renderOrderResult();
      emitOrderState();
      if (!opts.silent) {
        var now = res.json.order.status;
        if (before !== now && now === 'pending_review') toast('支払いを確認しました。審査待ちに進みました');
        else if (before !== now && now === 'awaiting_creative') toast('お支払いを確認しました。広告の内容をご入力ください');
        else toast('現在の状況: ' + (STATUS_LABEL[now] || '確認中'));
      }
    });
  }

  function openCheckoutCommand() {
    var data = STATE.currentOrderData;
    var url = data && data.payment && data.payment.checkout_url;
    if (!url || !data.order || data.order.status !== 'awaiting_payment') { toast('開ける決済ページがありません'); return; }
    window.open(url, '_blank', 'noopener');
  }

  function submitCreativeCommand() {
    if (!STATE.currentOrder) { toast('先に注文を作成してください'); return; }
    var creative = collectCreative();
    if (!creative) { toast('先に広告枠を選択してください'); return; }
    var invalidCreative = validateCreative(creative);
    if (invalidCreative) { toast(invalidCreative); return; }
    api('/v1/orders/' + encodeURIComponent(STATE.currentOrder.id) + '/creative', {
      method: 'POST', headers: { 'X-Order-Token': STATE.currentOrder.token }, body: { creative: creative }
    }).then(function (res) {
      if (!res.ok) { toast(errorMessage(res, '入稿内容を更新できませんでした')); return; }
      if (STATE.currentOrderData) STATE.currentOrderData.order = res.json.order;
      renderOrderResult();
      emitOrderState();
      toast('入稿内容を更新しました');
    });
  }

  /* ---------- lookup (注文確認): 個別実績 + 日額引き上げ + 全体実績 ------- */

  function fillLookupInputs(id, token) {
    var idField = field('lookupOrderId');
    var tokenField = field('lookupToken');
    if (idField) idField.value = id || '';
    if (tokenField) tokenField.value = token || '';
  }

  function stepsHtml(status) {
    var flow = [
      ['awaiting_payment', '決済待ち'], ['awaiting_creative', '入稿待ち'], ['pending_review', '審査待ち'], ['active', '配信中'], ['completed', '完了']
    ];
    var idx = flow.map(function (f) { return f[0]; }).indexOf(status);
    if (status === 'paused') idx = 3;
    if (status === 'refunded' || status === 'rejected' || status === 'cancelled') idx = -1;
    return '<ol class="ad-steps">' + flow.map(function (f, i) {
      var cls = idx === -1 ? '' : (i < idx ? 'is-done' : (i === idx ? 'is-now' : ''));
      return '<li class="' + cls + '"><span>' + f[1] + '</span></li>';
    }).join('') + '</ol>' +
      (idx === -1 ? '<p class="ad-alert is-danger">この注文は「' + esc(STATUS_LABEL[status] || status) + '」になりました。</p>' : '') +
      (status === 'paused' ? '<p class="ad-alert is-warn">現在、配信を停止しています。</p>' : '');
  }

  function hourlyTableHtml(hourly) {
    if (!hourly || !hourly.length) return '<p class="ad-empty">まだ1時間ごとの計測データはありません。</p>';
    var rows = hourly.slice(-48).slice().reverse().map(function (h) {
      return '<tr>' +
        '<td>' + esc(hourLabel(h.hour)) + '</td>' +
        '<td class="num">' + num(h.impressions) + '</td>' +
        '<td class="num">' + pct(h.computed_share, 2) + '</td>' +
        '<td class="num">' + pct(h.actual_share, 2) + '</td>' +
        '<td class="num">' + num(h.clicks) + '</td>' +
        '<td class="num">' + num(h.served) + '</td>' +
      '</tr>';
    }).join('');
    return '<div class="ad-table-wrap"><table class="ad-table"><thead><tr>' +
      '<th>時間（JST・1時間ごと）</th><th class="num">表示回数</th><th class="num">計算上のシェア</th><th class="num">実際のシェア</th><th class="num">クリック</th><th class="num">抽選回数</th>' +
      '</tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<p class="ad-table-note">実際のシェア = その時間の広告表示回数 ÷ 枠内総表示回数（自社/AdSense枠を含む）。抽選結果により計算上のシェアとの一致は保証されません。</p>';
  }

  function budgetChangesHtml(changes) {
    if (!changes || !changes.length) return '<p class="ad-empty ad-empty-plain">日額変更の履歴はありません。</p>';
    var rows = changes.map(function (c) {
      return '<tr>' +
        '<td>' + esc(fmtDateTime(c.created_at)) + '</td>' +
        '<td class="num">' + yen(c.old_daily_budget_yen) + ' → ' + yen(c.new_daily_budget_yen) + '</td>' +
        '<td class="num">' + yen(c.amount_jpy) + '</td>' +
        '<td>' + esc(BUDGET_CHANGE_LABEL[c.status] || c.status) + (c.status === 'scheduled' ? '<br><span class="ad-cell-sub">' + esc(nextHourLabel(c.effective_hour)) + ' JST〜</span>' : '') + '</td>' +
      '</tr>';
    }).join('');
    return '<div class="ad-table-wrap"><table class="ad-table"><thead><tr><th>申請日時</th><th class="num">日額の変更</th><th class="num">追加金額</th><th>状況</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }

  function budgetSectionHtml(order, changes) {
    var parts = [];
    var pending = order.pending_daily_budget_yen !== null && order.pending_daily_budget_yen !== undefined;
    if (pending) {
      parts.push('<p class="ad-alert is-warn">次の正時（' + esc(nextHourLabel(order.pending_effective_hour)) + ' JST）から <b>' + yen(order.pending_daily_budget_yen) + '/日</b> に反映予定です。それまでは現在の日額 ' + yen(order.daily_budget_yen) + '/日 で配信します。</p>');
    }
    var canIncrease = order.status === 'active' && order.ends_at && new Date(order.ends_at).getTime() > Date.now() && !pending;
    if (canIncrease) {
      var b = STATE.budget;
      var maxNew = (STATE.rules && STATE.rules.max_daily_yen) || 8000;
      parts.push('' +
        '<div class="ad-budget-box">' +
          '<h4 class="ad-subhead">日額を引き上げる（追加入金・次正時から反映）</h4>' +
          '<div class="ad-budget-modes" role="group" aria-label="入力方法">' +
            '<button type="button" class="ad-mode-btn' + (b.mode === 'new' ? ' is-on' : '') + '" data-budget-mode="new">新しい日額で指定</button>' +
            '<button type="button" class="ad-mode-btn' + (b.mode === 'add' ? ' is-on' : '') + '" data-budget-mode="add">追加日額で指定</button>' +
          '</div>' +
          '<div class="ad-budget-row">' +
            '<label class="ad-budget-label" for="budgetInput">' + (b.mode === 'add' ? '追加する日額（円/日）' : '新しい日額（円/日）') + '</label>' +
            '<input id="budgetInput" class="ad-budget-input" data-budget-input="1" type="number" inputmode="numeric" min="1" step="1" placeholder="' + (b.mode === 'add' ? ('+' + Math.max(1, order.daily_budget_yen)) : String(Math.min(maxNew, order.daily_budget_yen + 10))) + '" value="' + esc(b.input) + '">' +
            '<button type="button" class="ad-btn is-primary" data-budget-preview="1">差額を計算</button>' +
          '</div>' +
          '<p class="ad-budget-rule">差額 ＝ 切り上げ（(新日額 − 現在日額) × 残り時間 ÷ 24時間）、最低1円。現在 ' + yen(order.daily_budget_yen) + '/日・残り ' + esc(remainingDays(order.remaining_ms)) + '・上限 ' + yen(maxNew) + '/日</p>' +
          '<div id="budgetQuoteHost" class="ad-budget-quote"></div>' +
          '<p class="ad-budget-note">日額の変更は次の1時間区切り（正時）から配信確率に反映されます。それまでは旧日額で配信します。</p>' +
        '</div>');
    } else if (order.status === 'active' && pending === false && order.ends_at && new Date(order.ends_at).getTime() <= Date.now()) {
      parts.push('<p class="ad-alert is-warn">掲載期間が終了しているため、これ以上の日額引き上げはできません。</p>');
    }
    // an unpaid budget-change checkout may exist
    var awaiting = (changes || []).filter(function (c) { return c.status === 'awaiting_payment'; })[0];
    if (awaiting && STATE.budget.checkoutUrl) {
      parts.push('<p class="ad-checkout-link"><a href="' + esc(STATE.budget.checkoutUrl) + '" target="_blank" rel="noopener">日額引き上げの決済ページを新しいタブで開く（' + yen(awaiting.amount_jpy) + '）</a></p>');
    }
    return parts.length ? '<section class="ad-status-section"><h4 class="ad-subhead">日額設定・引き上げ</h4>' + parts.join('') + '</section>' : '';
  }

  function renderBudgetQuoteHost() {
    var host = document.getElementById('budgetQuoteHost');
    if (!host) return;
    var b = STATE.budget;
    if (!b.quote) {
      host.innerHTML = b.busy ? '<p class="ad-quote-line">計算中…</p>' : '';
      return;
    }
    var q = b.quote;
    var html = '' +
      '<div class="ad-quote ad-quote-card">' +
        '<div class="ad-quote-row"><span>現在の日額</span><b>' + yen(q.old_daily_budget_yen) + '/日</b></div>' +
        '<div class="ad-quote-row"><span>新しい日額</span><b>' + yen(q.new_daily_budget_yen) + '/日（+' + yen(q.additional_daily_yen) + '/日）</b></div>' +
        '<div class="ad-quote-row"><span>残り期間</span><b>' + esc(remainingDays(q.remaining_ms)) + '</b></div>' +
        '<div class="ad-quote-row"><span>追加でお支払い</span><b class="ad-quote-amount">' + yen(q.amount_jpy) + '</b></div>' +
        '<div class="ad-quote-row"><span>反映予定</span><b>' + esc(nextHourLabel(q.effective_hour)) + ' JST（次の正時）から</b></div>' +
      '</div>';
    if (b.checkoutUrl) {
      html += '<div class="ad-quote-actions">' +
        '<a class="ad-btn is-primary" href="' + esc(b.checkoutUrl) + '" target="_blank" rel="noopener">決済ページを開く（Square Sandbox）</a>' +
        '<button type="button" class="ad-btn" data-budget-refresh="1">支払い状況を確認</button>' +
      '</div>' +
      '<p class="ad-budget-note">お支払い後、Webhook（または支払い状況の確認）で予約日額が登録されます。</p>';
    } else {
      html += '<div class="ad-quote-actions">' +
        '<button type="button" class="ad-btn is-primary" data-budget-submit="1"' + (b.busy ? ' disabled' : '') + '>差額を支払って日額を引き上げる</button>' +
      '</div>';
    }
    host.innerHTML = html;
  }

  function budgetPreviewCommand() {
    if (!STATE.currentOrder) return;
    var mode = STATE.budget.mode;
    var inputEl = document.querySelector('#app-root [data-budget-input]');
    var raw = inputEl ? String(inputEl.value || '').trim() : String(STATE.budget.input || '').trim();
    STATE.budget.input = raw;
    var value = Number(raw);
    if (!raw || !isFinite(value) || Math.floor(value) !== value || value < 1) {
      toast(STATE.budget.mode === 'add' ? '追加する日額を1円以上の整数で入力してください' : '新しい日額を1円以上の整数で入力してください');
      return;
    }
    var body = mode === 'add' ? { additional_daily_yen: value } : { new_daily_budget_yen: value };
    STATE.budget.busy = true;
    STATE.budget.quote = null;
    STATE.budget.checkoutUrl = '';
    renderBudgetQuoteHost();
    api('/v1/orders/' + encodeURIComponent(STATE.currentOrder.id) + '/budget/preview', {
      method: 'POST', headers: { 'X-Order-Token': STATE.currentOrder.token }, body: body
    }).then(function (res) {
      STATE.budget.busy = false;
      if (!res.ok) {
        STATE.budget.quote = null;
        renderBudgetQuoteHost();
        toast(errorMessage(res, '差額を計算できませんでした'));
        return;
      }
      STATE.budget.quote = res.json.quote;
      renderBudgetQuoteHost();
    });
  }

  function budgetSubmitCommand() {
    if (!STATE.currentOrder) return;
    if (!STATE.budget.quote) { toast('先に「差額を計算」を押してください'); return; }
    var q = STATE.budget.quote;
    var body = { new_daily_budget_yen: q.new_daily_budget_yen };
    STATE.budget.busy = true;
    renderBudgetQuoteHost();
    api('/v1/orders/' + encodeURIComponent(STATE.currentOrder.id) + '/budget', {
      method: 'POST', headers: { 'X-Order-Token': STATE.currentOrder.token }, body: body
    }).then(function (res) {
      STATE.budget.busy = false;
      if (!res.ok) {
        renderBudgetQuoteHost();
        toast(errorMessage(res, '日額引き上げの決済を作成できませんでした'));
        return;
      }
      STATE.budget.checkoutUrl = res.json.checkout_url || '';
      STATE.budget.quote = res.json.quote || STATE.budget.quote;
      if (STATE.currentOrderData) {
        STATE.currentOrderData.budget_changes = [res.json.change].concat(STATE.currentOrderData.budget_changes || []);
      }
      renderBudgetQuoteHost();
      toast('差額の決済ページを発行しました。お支払い後に「支払い状況を確認」を押してください');
    });
  }

  function renderLookupResult() {
    var host = field('lookupResultHost');
    if (!host) return;
    var data = STATE.currentOrderData;
    if (!data || !data.order) {
      if (STATE.lookupStats === null && !host.dataset.renderedOnce) { host.innerHTML = ''; return; }
      host.innerHTML = '';
      return;
    }
    var order = data.order;
    var stats = STATE.lookupStats || { totals: {}, hourly: [], allocation: {} };
    var t = stats.totals || {};
    var alloc = stats.allocation || {};
    var slotStat = STATE.lookupSlotStats[order.slot_id] || STATE.slotStats[order.slot_id] || null;
    var pending = order.pending_daily_budget_yen !== null && order.pending_daily_budget_yen !== undefined;
    var payment = data.payment;
    var chartRows = stats.hourly || [];

    host.innerHTML = '' +
      '<article class="ad-card ad-lookup-card">' +
        '<div class="ad-lookup-head">' +
          '<div><h3 class="ad-card-title">' + esc(order.id) + '</h3>' +
          '<p class="ad-card-sub">' + esc(order.advertiser_name) + ' ・ ' + esc(slotName(order.slot_id)) + ' ・ ' + yen(order.daily_budget_yen) + '/日 × ' + num(order.duration_days) + '日</p></div>' +
          '<span class="ad-badge ' + (PLAN_BADGE[order.status] || 'is-neutral') + '">' + esc(STATUS_LABEL[order.status] || order.status) + '</span>' +
        '</div>' +
        stepsHtml(order.status) +

        '<div class="ad-stat-row ad-stat-row-4">' +
          '<div class="ad-stat"><span class="ad-stat-label">現在の日額</span><b class="ad-stat-num">' + yen(order.daily_budget_yen) + '<span class="ad-unit">/日</span></b>' +
            '<span class="ad-stat-sub">' + (pending ? '次正時（' + esc(nextHourLabel(order.pending_effective_hour)) + '）から ' + yen(order.pending_daily_budget_yen) + '/日' : '累計お支払い ' + yen(order.total_paid_jpy)) + '</span></div>' +
          '<div class="ad-stat"><span class="ad-stat-label">累計表示回数</span><b class="ad-stat-num">' + num(order.impressions_total) + '</b><span class="ad-stat-sub">クリック ' + num(order.clicks_total) + '</span></div>' +
          '<div class="ad-stat"><span class="ad-stat-label">累計 計算上シェア</span><b class="ad-stat-num">' + pct(t.computed_share_avg > 0 ? t.computed_share_avg : t.computed_share_current, 2) + '</b><span class="ad-stat-sub">現在 ' + pct(t.computed_share_current, 2) + '</span></div>' +
          '<div class="ad-stat"><span class="ad-stat-label">累計 実際のシェア</span><b class="ad-stat-num">' + pct(t.actual_share, 2) + '</b><span class="ad-stat-sub">' + num(t.hourly_impressions) + ' ÷ 枠内総表示 ' + num(t.slot_impressions_total) + '</span></div>' +
        '</div>' +

        '<dl class="ad-kv ad-kv-compact">' +
          '<dt>掲載期間</dt><dd>' + esc(fmtDateTime(order.started_at)) + ' 〜 ' + esc(order.ends_at ? fmtDateTime(order.ends_at) : '（承認後に確定）') + (order.remaining_ms !== null && order.remaining_ms !== undefined ? '（残り ' + esc(remainingDays(order.remaining_ms)) + '）' : '') + '</dd>' +
          '<dt>決済</dt><dd>' + esc(paymentSummaryText(data)) + (payment && payment.paid_at ? '・' + esc(fmtDateTime(payment.paid_at)) : '') + '</dd>' +
          '<dt>広告枠の配分状況</dt><dd>掲載中 ' + num(alloc.active_count || 0) + '件 ・ 合計日額 ' + yen(alloc.sum_daily_budget_yen) + '/日 ・ 不足額 ' + yen(alloc.shortfall_yen) + '/日 ・ 自社/AdSense枠 ' + pct(alloc.house_share, 2) + '</dd>' +
        '</dl>' +
        '<div class="ad-result-preview">' + creativePreviewHtml(order.creative) + '</div>' +
        budgetSectionHtml(order, data.budget_changes || []) +

        '<section class="ad-status-section">' +
          '<h4 class="ad-subhead">個別実績（1時間ごと・JST）</h4>' +
          hourlyChartHtml(chartRows, {
            value: function (r) { return r.impressions; },
            title: function (r) { return '表示 ' + num(r.impressions) + '（計算 ' + pct(r.computed_share, 1) + '・実際 ' + pct(r.actual_share, 1) + '）'; }
          }) +
          hourlyTableHtml(chartRows) +
        '</section>' +

        '<section class="ad-status-section">' +
          '<h4 class="ad-subhead">日額変更の履歴</h4>' +
          budgetChangesHtml(data.budget_changes || []) +
        '</section>' +

        '<section class="ad-status-section">' +
          '<h4 class="ad-subhead">出稿広告全体の実績（' + esc(slotName(order.slot_id)) + '）</h4>' +
          overallBlockHtml(order.slot_id, slotStat, slotName(order.slot_id)) +
        '</section>' +
      '</article>';
    wireBrokenImages(host);
    renderBudgetQuoteHost();
  }

  function lookupOrderCommand() {
    var id = val('lookupOrderId').trim();
    var token = val('lookupToken').trim();
    if (!id || !token) { toast('注文IDと確認用コードを入力してください'); return; }
    STATE.budget = { mode: STATE.budget.mode || 'new', input: '', quote: null, checkoutUrl: '', change: null, busy: false };
    api('/v1/orders/' + encodeURIComponent(id), { headers: { 'X-Order-Token': token } }).then(function (res) {
      if (!res.ok) {
        STATE.currentOrderData = null;
        STATE.lookupStats = null;
        renderLookupResult();
        toast(errorMessage(res, '照会できませんでした。注文IDと確認用コードをご確認ください'));
        return;
      }
      STATE.currentOrder = { id: id, token: token };
      STATE.currentOrderData = res.json;
      STATE.lookupStats = null;
      try { window.localStorage.setItem('adservice.lastOrder', JSON.stringify(STATE.currentOrder)); } catch (e) { /* ignore */ }
      renderOrderResult();
      emitOrderState();
      var slotId = res.json.order.slot_id;
      Promise.all([
        api('/v1/orders/' + encodeURIComponent(id) + '/stats', { headers: { 'X-Order-Token': token } }),
        api('/v1/slots/' + encodeURIComponent(slotId) + '/stats')
      ]).then(function (results) {
        var statsRes = results[0];
        var slotRes = results[1];
        if (statsRes.ok) STATE.lookupStats = statsRes.json;
        if (slotRes.ok && slotRes.json && slotRes.json.stats) {
          STATE.lookupSlotStats[slotId] = slotRes.json.stats;
          STATE.slotStats[slotId] = slotRes.json.stats;
        }
        renderLookupResult();
      });
    });
  }

  /* ---------- campaigns data table (管理) ----------------------------------- */

  function adminHeaders() { return { 'Authorization': 'Bearer ' + STATE.adminToken }; }

  function adminActionsHtml(c) {
    var out = [];
    var p = c.payment;
    var canRefund = p && p.status === 'completed';
    if (c.status === 'pending_review') {
      out.push('<button type="button" class="ad-btn is-primary" data-admin-action="approve" data-id="' + esc(c.id) + '" title="承認して配信開始">承認</button>');
      out.push('<button type="button" class="ad-btn is-danger" data-admin-action="reject" data-id="' + esc(c.id) + '" title="審査却下">却下</button>');
    }
    if (c.status === 'active') {
      out.push('<button type="button" class="ad-btn" data-admin-action="pause" data-id="' + esc(c.id) + '" title="配信を一時停止">停止</button>');
      out.push('<button type="button" class="ad-btn is-danger" data-admin-action="end" data-id="' + esc(c.id) + '" title="手動終了">終了</button>');
    }
    if (c.status === 'paused') {
      out.push('<button type="button" class="ad-btn is-primary" data-admin-action="resume" data-id="' + esc(c.id) + '" title="配信を再開">再開</button>');
      out.push('<button type="button" class="ad-btn is-danger" data-admin-action="end" data-id="' + esc(c.id) + '" title="手動終了">終了</button>');
    }
    if (canRefund) {
      out.push('<button type="button" class="ad-btn is-danger" data-admin-action="refund" data-id="' + esc(c.id) + '" data-payment-id="' + esc(p.id) + '" title="返金記録（' + esc(yen(p.amount_jpy)) + '）">返金</button>');
    }
    return out.join('');
  }

  var COLUMN_DEFS = [
    { key: 'plan', label: '枠 / 日額' },
    { key: 'prog', label: '表示' },
    { key: 'clicks', label: 'クリック' },
    { key: 'days', label: '掲載期間' },
    { key: 'pay', label: '決済' }
  ];

  function campaignProgress(c) {
    var remaining = c.remaining_ms;
    if (c.status === 'active' && remaining !== null && remaining !== undefined) {
      var total = Number(c.duration_days || 1) * 86400000;
      var elapsed = Math.max(0, total - remaining);
      return { pct: Math.max(0, Math.min(100, Math.round((elapsed / total) * 100))), text: remaining > 0 ? '残り ' + remainingDays(remaining) : '期間終了' };
    }
    if (c.status === 'completed') return { pct: 100, text: '完了' };
    return { pct: 0, text: '—' };
  }

  function campaignRowHtml(c) {
    var p = c.payment;
    var imp = Number(c.impressions_total || 0);
    var clicks = Number(c.clicks_total || 0);
    var prog = campaignProgress(c);
    var payText = p ? (PAYMENT_SHORT[p.status] || p.status) : 'なし';
    var payCls = !p ? 'is-muted' : (p.status === 'completed' ? 'is-ok' : ((p.status === 'failed' || p.status === 'refunded') ? 'is-danger' : 'is-muted'));
    var actions = adminActionsHtml(c);
    var selected = !!STATE.adminSelected[c.id];
    var pending = c.pending_daily_budget_yen !== null && c.pending_daily_budget_yen !== undefined;
    return '' +
      '<tr' + (selected ? ' class="is-selected"' : '') + '>' +
        '<td class="ad-td-check"><input type="checkbox" class="ad-check" data-select-row="' + esc(c.id) + '"' + (selected ? ' checked' : '') + ' aria-label="' + esc(c.advertiser_name) + ' を選択"></td>' +
        '<td class="ad-td-status" data-label="ステータス">' + statusDotHtml(c.status) + '</td>' +
        '<td class="ad-td-camp">' +
          '<div class="ad-camp-name">' + esc(c.advertiser_name) + '</div>' +
          '<div class="ad-camp-sub"><code>' + esc(c.id) + '</code> ・ ' + esc(fmtDateTime(c.created_at)) + '</div>' +
        '</td>' +
        '<td class="ad-td-plan" data-label="枠 / 日額">' +
          '<div class="ad-plan-cell-name">' + esc(slotShort(c.slot_id)) + '</div>' +
          '<div class="ad-cell-sub">' + yen(c.daily_budget_yen) + '/日' + (pending ? ' → ' + yen(c.pending_daily_budget_yen) + '/日（' + esc(nextHourLabel(c.pending_effective_hour)) + '〜）' : '') + '</div>' +
        '</td>' +
        '<td class="ad-td-prog num" data-label="表示">' +
          '<div class="ad-prog">' +
            '<div class="ad-prog-top"><b>' + num(imp) + '</b><span>表示</span></div>' +
            '<div class="ad-meter" aria-hidden="true"><span style="width:' + prog.pct + '%"></span></div>' +
            '<div class="ad-prog-sub">' + esc(prog.text) + '</div>' +
          '</div>' +
        '</td>' +
        '<td class="ad-td-num ad-td-clicks num" data-label="クリック"><span class="ad-num-main">' + num(clicks) + '</span></td>' +
        '<td class="ad-td-num ad-td-days num" data-label="掲載期間"><span class="ad-num-main">' + num(c.duration_days) + '日</span><div class="ad-cell-sub">' + esc(c.started_at ? fmtShort(c.started_at) : '—') + ' 〜 ' + esc(c.ends_at && c.status !== 'cancelled' ? fmtShort(c.ends_at) : '—') + '</div></td>' +
        '<td class="ad-td-pay" data-label="決済"><span class="ad-pay-tag ' + payCls + '">' + esc(payText) + '</span></td>' +
        '<td class="ad-td-actions">' + (actions ? '<div class="ad-row-actions">' + actions + '</div>' : '') + '</td>' +
      '</tr>';
  }

  function sortValue(c, key) {
    if (key === 'status') return STATUS_ORDER[c.status] !== undefined ? STATUS_ORDER[c.status] : 9;
    if (key === 'name') return String(c.advertiser_name || '').toLowerCase();
    if (key === 'plan') return Number(c.daily_budget_yen || 0);
    if (key === 'impressions') return Number(c.impressions_total || 0);
    if (key === 'clicks') return Number(c.clicks_total || 0);
    if (key === 'days') return Number(c.duration_days || 0);
    return 0;
  }

  function adminSortComparator() {
    var sort = STATE.adminSort;
    if (!sort.key) return compareCampaigns;
    return function (a, b) {
      var va = sortValue(a, sort.key);
      var vb = sortValue(b, sort.key);
      var cmp = 0;
      if (typeof va === 'string' || typeof vb === 'string') cmp = String(va).localeCompare(String(vb));
      else cmp = Number(va) - Number(vb);
      if (cmp === 0) cmp = compareCampaigns(a, b);
      return sort.dir === 'desc' ? -cmp : cmp;
    };
  }

  function adminVisibleCampaigns() {
    var q = (STATE.adminSearch || '').trim().toLowerCase();
    var list = STATE.adminCampaigns.filter(function (c) {
      if (!q) return true;
      var hay = [c.advertiser_name, c.id, c.plan_name, c.plan_id, c.advertiser_email, c.slot_id].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });
    return list.sort(adminSortComparator());
  }

  function updateAdminToolbarState(visibleList) {
    var list = visibleList || adminVisibleCampaigns();
    var countEl = field('adminCount');
    var selectedIds = Object.keys(STATE.adminSelected).filter(function (id) { return STATE.adminSelected[id]; });
    if (countEl) {
      countEl.textContent = list.length + ' 件' + (selectedIds.length ? ' ・ ' + selectedIds.length + ' 件選択' : '');
    }
    var clearBtn = field('adminClearSelBtn');
    if (clearBtn) clearBtn.style.display = selectedIds.length ? '' : 'none';
    Array.prototype.forEach.call(document.querySelectorAll('#app-root [data-mb-id="adminListHost"] [data-select-all]'), function (box) {
      var all = list.length > 0 && list.every(function (c) { return !!STATE.adminSelected[c.id]; });
      box.checked = all;
      box.indeterminate = !all && list.some(function (c) { return STATE.adminSelected[c.id]; });
    });
  }

  function sortTh(key, label, cls) {
    var active = STATE.adminSort.key === key;
    var extra = active ? (STATE.adminSort.dir === 'desc' ? ' is-sorted-desc' : ' is-sorted-asc') : '';
    return '<th' + (cls ? ' class="' + cls + extra + '"' : (extra ? ' class="' + extra.trim() + '"' : '')) + '>' +
      '<button type="button" class="ad-th-sort" data-sort="' + key + '" title="' + label + ' で並び替え">' + label + '<span class="ad-sort-ind" aria-hidden="true"></span></button></th>';
  }

  function renderAdminCampaigns() {
    var host = field('adminListHost');
    if (!host) return;
    ['plan', 'prog', 'clicks', 'days', 'pay'].forEach(function (col) {
      host.classList.toggle('hide-col-' + col, !!STATE.columnsHidden[col]);
    });
    if (!STATE.adminCampaigns.length) {
      host.innerHTML = '<div class="ad-gtable-wrap"><p class="ad-empty ad-empty-plain">該当するキャンペーンはありません。</p></div>';
      updateAdminToolbarState([]);
      return;
    }
    var sorted = adminVisibleCampaigns();
    if (!sorted.length) {
      host.innerHTML = '<div class="ad-gtable-wrap"><p class="ad-empty ad-empty-plain">検索条件に一致するキャンペーンはありません。</p></div>';
      updateAdminToolbarState([]);
      return;
    }
    host.innerHTML = '' +
      '<div class="ad-gtable-wrap"><div class="ad-gtable-scroll">' +
        '<table class="ad-gtable ad-camp-table">' +
          '<thead><tr>' +
            '<th class="ad-th-check"><input type="checkbox" class="ad-check" data-select-all aria-label="すべて選択"></th>' +
            sortTh('status', 'ステータス') +
            sortTh('name', 'キャンペーン') +
            sortTh('plan', '枠 / 日額', 'ad-th-plan') +
            sortTh('impressions', '表示', 'num ad-th-prog') +
            sortTh('clicks', 'クリック', 'num ad-th-clicks') +
            sortTh('days', '掲載期間', 'num ad-th-days') +
            '<th class="ad-th-pay">決済</th>' +
            '<th class="ad-th-actions">操作</th>' +
          '</tr></thead>' +
          '<tbody>' + sorted.map(campaignRowHtml).join('') + '</tbody>' +
        '</table>' +
      '</div></div>';
    updateAdminToolbarState(sorted);
  }

  function renderAdminColMenu() {
    var body = field('adminBody');
    if (!body || document.getElementById('adminColMenu')) return;
    var menu = document.createElement('div');
    menu.id = 'adminColMenu';
    menu.className = 'ad-colmenu';
    menu.hidden = true;
    menu.innerHTML = '<p class="ad-colmenu-title">表示する列</p>' + COLUMN_DEFS.map(function (col) {
      return '<label class="ad-colmenu-item"><input type="checkbox" class="ad-check" data-col-toggle="' + col.key + '"' + (STATE.columnsHidden[col.key] ? '' : ' checked') + '><span>' + col.label + '</span></label>';
    }).join('');
    body.appendChild(menu);
  }

  function clearAdminSelection() {
    STATE.adminSelected = {};
    renderAdminCampaigns();
  }

  function embedSnippet(slot) {
    return '<div class="adservice-box" data-ad-slot="' + slot + '"></div>\n'
      + '<script src="https://search3958.github.io/adservice/embed.js" defer></script>';
  }

  function embedBlockHtml(label, slot) {
    var snippet = embedSnippet(slot);
    return '<div class="ad-codeblock">'
      + '<div class="ad-code-head"><span class="ad-code-label">' + esc(label) + '</span>'
      + '<button type="button" class="ad-mini-btn" data-copy="' + esc(snippet) + '" data-copy-label="埋め込みコードをコピーしました">コピー</button></div>'
      + '<pre class="ad-code-pre"><code>' + esc(snippet) + '</code></pre>'
      + '</div>';
  }

  function renderEmbedCard() {
    var host = field('embedHost');
    if (!host || host.getAttribute('data-rendered') === '1') return;
    host.setAttribute('data-rendered', '1');
    host.innerHTML = '<div class="ad-embed-blocks">'
      + embedBlockHtml('共通バナー（banner）', 'banner')
      + embedBlockHtml('SaeTab リンク（saetab_link）', 'saetab_link')
      + '</div>'
      + '<p class="ad-embed-note">2秒以上の完全表示で impression、クリック時に click を自動計測します。抽選で自社/AdSense枠が選ばれた場合は .adservice-box 内に Sentaro 自社広告カード（<code>ADSENSE_CLIENT</code> 設定時は AdSense コンテナ）を描画します。通信失敗時は枠を綺麗に非表示にします（<code>data-ad-fallback="placeholder"</code> で代替表示）。<br>任意属性: <code>data-ad-theme="light|dark|auto"</code>・<code>data-ad-target="_blank|_self"</code>・<code>data-ad-surface="site-home"</code>・<code>data-adsense-client</code></p>'
      + '<p class="ad-embed-demo"><a href="https://search3958.github.io/adservice/demo.html" target="_blank" rel="noopener">埋め込みデモを開く ↗</a></p>';
  }

  function loadAdminCampaigns(filterOverride) {
    var filter = filterOverride !== undefined && filterOverride !== null ? filterOverride : (rstate('adminStatusFilter') || '');
    var query = filter ? ('?status=' + encodeURIComponent(filter)) : '';
    return api('/v1/admin/campaigns' + query, { headers: adminHeaders() }).then(function (res) {
      if (!res.ok) { toast(errorMessage(res, 'キャンペーン一覧を取得できませんでした')); return; }
      STATE.adminCampaigns = res.json.campaigns || [];
      renderAdminCampaigns();
    });
  }

  function loadAdminRecent() {
    return api('/v1/admin/campaigns?limit=5', { headers: adminHeaders() }).then(function (res) {
      if (!res.ok) return;
      STATE.adminRecent = res.json.campaigns || [];
      renderOverviewRecent();
    });
  }

  function loadAdminSummary() {
    return api('/v1/admin/summary', { headers: adminHeaders() }).then(function (res) {
      if (!res.ok) return false;
      STATE.adminSummary = res.json;
      renderOverviewKpi(res.json);
      return true;
    });
  }

  function refreshAdminAll() {
    return loadAdminSummary().then(function (ok) {
      if (!ok) {
        STATE.adminSummary = null;
        STATE.adminRecent = [];
        emit('adminoff');
        renderOverviewKpi(null);
        renderOverviewRecent();
        toast('管理者トークンが正しくありません');
        return;
      }
      return loadAdminCampaigns().then(function () {
        return loadAdminRecent();
      }).then(function () {
        emit('adminok', STATE.adminCampaigns.length);
      });
    });
  }

  function connectAdminCommand() {
    var typed = val('adminToken').trim();
    if (typed) STATE.adminToken = typed;
    if (!STATE.adminToken) { toast('管理者トークンを入力してください'); return; }
    refreshAdminAll().then(function () {
      if (STATE.adminSummary) {
        try { window.sessionStorage.setItem('adservice.adminToken', STATE.adminToken); } catch (e) { /* ignore */ }
      }
    });
  }

  function adminAction(action, id, paymentId) {
    var cfg = {
      approve: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/approve', body: {}, done: '承認して配信を開始しました' },
      reject: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/reject', body: { reason: '審査却下（管理画面）' }, done: 'キャンペーンを却下しました' },
      pause: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/pause', body: { reason: '管理画面から停止' }, done: '配信を停止しました' },
      resume: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/resume', body: {}, done: '配信を再開しました' },
      end: { url: '/v1/admin/campaigns/' + encodeURIComponent(id) + '/end', body: { reason: '管理画面から手動終了' }, done: 'キャンペーンを手動終了しました' },
      refund: { url: '/v1/admin/payments/' + encodeURIComponent(paymentId) + '/refund', body: { reason: '管理画面から返金' }, done: '返金を記録しました' }
    }[action];
    if (!cfg) return;
    api(cfg.url, { method: 'POST', headers: adminHeaders(), body: cfg.body }).then(function (res) {
      if (!res.ok) { toast(errorMessage(res, '操作に失敗しました')); return; }
      toast(cfg.done);
      refreshAdminAll();
    });
  }

  /* ---------- API connection ------------------------------------------------ */

  function loadConfig() {
    return api('/v1/config').then(function (res) {
      if (res.ok && res.json) {
        STATE.config = res.json;
        if (res.json.rules) STATE.rules = res.json.rules;
      }
    });
  }

  function connectApiCommand(opts) {
    opts = opts || {};
    var base = val('apiBase').trim().replace(/\/+$/, '') || STATE.apiBase || resolveApiBase();
    if (!/^https?:\/\//.test(base)) base = resolveApiBase();
    STATE.apiBase = base;
    try { window.localStorage.setItem('adservice.apiBase', base); } catch (e) { /* ignore */ }
    setChip('pending');
    emit('status', '読み込み中…');
    return loadConfig().then(function () {
      return loadAvailability().then(function (ok) {
        if (!ok && base !== DEFAULT_API_BASE) {
          try { window.localStorage.removeItem('adservice.apiBase'); } catch (e) { /* ignore */ }
          STATE.apiBase = DEFAULT_API_BASE;
          setState('apiBase', DEFAULT_API_BASE);
          var f = field('apiBase'); if (f) f.value = DEFAULT_API_BASE;
          return connectApiCommand(opts);
        }
        if (!ok) {
          setChip('idle');
          showApiNotice(base);
          emit('status', '読み込めませんでした');
          if (opts.explicit) toast('読み込めませんでした。少し待ってから、もう一度お試しください');
          return;
        }
        hideApiNotice();
        setChip('ok');
        emit('status', '読み込みました');
        return loadAllSlotStats();
      });
    });
  }

  /* ---------- bridge commands from Wren ------------------------------------- */

  function onCommand(ticket) {
    if (!ticket) return;
    var parts = ticket.split('|');
    var command = parts[0];
    var arg = parts.length > 2 ? parts[1] : '';
    if (command === 'connectApi') connectApiCommand({ explicit: true });
    else if (command === 'createOrder') createOrderCommand();
    else if (command === 'openCheckout') openCheckoutCommand();
    else if (command === 'refreshOrder') { refreshOrder({}).then(function () { lookupOrderCommand(); }); }
    else if (command === 'submitCreative') submitCreativeCommand();
    else if (command === 'lookupOrder') lookupOrderCommand();
    else if (command === 'connectAdmin') { if (ADMIN_MODE) connectAdminCommand(); }
    else if (command === 'refreshAdmin') {
      if (!STATE.adminToken) { toast('先に管理者トークンで接続してください'); return; }
      refreshAdminAll().then(function () { toast('最新の情報に更新しました'); });
    } else if (command === 'refreshAll') {
      if (STATE.adminToken) {
        refreshAdminAll().then(function () { toast('最新の情報に更新しました'); });
      } else {
        connectApiCommand({ explicit: true });
      }
    } else if (command === 'clearSelection') {
      clearAdminSelection();
    } else if (command === 'toggleColumns') {
      var colMenu = document.getElementById('adminColMenu');
      if (colMenu) colMenu.hidden = !colMenu.hidden;
    } else if (command === 'adminFilter') {
      if (STATE.adminToken) loadAdminCampaigns(arg).then(function () { emit('adminok', STATE.adminCampaigns.length); });
    } else if (command === 'tab') {
      if (ADMIN_MODE && (arg === 'campaigns' || arg === 'overview' || arg === 'admin') && STATE.adminToken && !STATE.adminSummary) refreshAdminAll();
      if (arg === 'overview' || arg === 'status') loadAllSlotStats();
    }
  }

  /* ---------- delegated clicks --------------------------------------------- */

  function onClickCapture(event) {
    var target = event.target;
    if (!target || !target.closest) return;

    var copyBtn = target.closest('[data-copy]');
    if (copyBtn) {
      copyText(copyBtn.getAttribute('data-copy') || '', copyBtn.getAttribute('data-copy-label') || 'コピーしました');
      return;
    }

    var slotPick = target.closest('[data-slot-pick-btn]');
    if (slotPick) {
      if (slotPick.disabled) return;
      selectSlot(slotPick.getAttribute('data-slot-pick-btn'));
      return;
    }
    var slotCard = target.closest('[data-slot-pick]');
    if (slotCard) {
      if (target.closest('[data-slot-pick-btn]')) return;
      var sid = slotCard.getAttribute('data-slot-pick');
      var si = slotInfo(sid);
      if (si && !si.available) { toast('この枠は現在満員です'); return; }
      selectSlot(sid);
      return;
    }

    var modeBtn = target.closest('[data-budget-mode]');
    if (modeBtn) {
      STATE.budget.mode = modeBtn.getAttribute('data-budget-mode') === 'add' ? 'add' : 'new';
      STATE.budget.quote = null;
      STATE.budget.checkoutUrl = '';
      renderLookupResult();
      return;
    }
    if (target.closest('[data-budget-preview]')) { budgetPreviewCommand(); return; }
    if (target.closest('[data-budget-submit]')) { budgetSubmitCommand(); return; }
    if (target.closest('[data-budget-refresh]')) {
      refreshOrder({ silent: true }).then(function () { lookupOrderCommand(); toast('支払い状況を確認しています…'); });
      return;
    }
    var openUrl = target.closest('[data-open-url]');
    if (openUrl) { window.open(openUrl.getAttribute('data-open-url'), '_blank', 'noopener'); return; }

    var actionBtn = target.closest('[data-admin-action]');
    if (actionBtn) {
      adminAction(actionBtn.getAttribute('data-admin-action'), actionBtn.getAttribute('data-id'), actionBtn.getAttribute('data-payment-id'));
      return;
    }

    if (target.closest('[data-retry-load]')) { connectApiCommand({ explicit: true }); return; }
    var gotoTab = target.closest('[data-goto-tab]');
    if (gotoTab) {
      var tabBtn = document.querySelector('#app-root .mb-tab[data-mb-value="' + gotoTab.getAttribute('data-goto-tab') + '"]');
      if (tabBtn) tabBtn.click();
      return;
    }

    var colToggle = target.closest('[data-col-toggle]');
    if (colToggle) {
      var colKey = colToggle.getAttribute('data-col-toggle');
      STATE.columnsHidden[colKey] = !STATE.columnsHidden[colKey];
      renderAdminCampaigns();
      return;
    }

    var openMenu = document.getElementById('adminColMenu');
    if (openMenu && !openMenu.hidden && !target.closest('#adminColMenu')) openMenu.hidden = true;

    var sortBtn = target.closest('[data-sort]');
    if (sortBtn) {
      var sortKey = sortBtn.getAttribute('data-sort');
      if (STATE.adminSort.key === sortKey) {
        STATE.adminSort.dir = STATE.adminSort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        STATE.adminSort.key = sortKey;
        STATE.adminSort.dir = (sortKey === 'impressions' || sortKey === 'clicks' || sortKey === 'days' || sortKey === 'plan') ? 'desc' : 'asc';
      }
      renderAdminCampaigns();
      return;
    }

    var selectAll = target.closest('[data-select-all]');
    if (selectAll) {
      var visible = adminVisibleCampaigns();
      if (selectAll.checked) {
        visible.forEach(function (c) { STATE.adminSelected[c.id] = true; });
      } else {
        visible.forEach(function (c) { delete STATE.adminSelected[c.id]; });
      }
      renderAdminCampaigns();
      return;
    }

    var selectRow = target.closest('[data-select-row]');
    if (selectRow) {
      var rowId = selectRow.getAttribute('data-select-row');
      if (selectRow.checked) STATE.adminSelected[rowId] = true;
      else delete STATE.adminSelected[rowId];
      renderAdminCampaigns();
      return;
    }
  }

  /* ---------- attach --------------------------------------------------------- */

  function attach() {
    if (els) return true;
    var slotCardsHost = field('slotCardsHost');
    var ticket = field('jobTicket');
    var pageEvent = field('pageEvent');
    var previewHost = field('creativePreviewHost');
    var resultHost = field('orderResultHost');
    var adminHost = field('adminListHost');
    var kpiHost = field('overviewKpiHost');
    if (!slotCardsHost || !ticket || !pageEvent || !previewHost || !resultHost || !adminHost || !kpiHost) return false;

    els = { slotCardsHost: slotCardsHost, ticket: ticket, pageEvent: pageEvent, previewHost: previewHost, resultHost: resultHost, adminHost: adminHost };

    document.addEventListener('input', onInputCapture, true);
    document.addEventListener('click', onClickCapture, true);

    STATE.apiBase = resolveApiBase();
    setState('apiBase', STATE.apiBase);
    var apiField = field('apiBase');
    if (apiField) apiField.value = STATE.apiBase;

    try {
      var savedAdmin = ADMIN_MODE ? window.sessionStorage.getItem('adservice.adminToken') : null;
      if (savedAdmin) {
        STATE.adminToken = savedAdmin;
        var adminField = field('adminToken');
        if (adminField) adminField.value = savedAdmin;
      }
    } catch (e) { /* ignore */ }

    try {
      var last = window.localStorage.getItem('adservice.lastOrder');
      if (last) {
        var parsed = JSON.parse(last);
        if (parsed && parsed.id && parsed.token) {
          STATE.currentOrder = parsed;
          fillLookupInputs(parsed.id, parsed.token);
        }
      }
    } catch (e) { /* ignore */ }

    watch('jobTicket', onCommand);
    renderAdminColMenu();
    renderEmbedCard();
    updateAdminToolbarState([]);
    renderSlotCards();
    renderOrderQuote();
    renderPreview();
    renderOverview();

    connectApiCommand();

    if (STATE.currentOrder) {
      refreshOrder({ silent: true }).then(function () {
        if (STATE.currentOrderData && STATE.currentOrderData.order) {
          lookupOrderCommand();
          var params = new URLSearchParams(window.location.search);
          if (params.get('paid') === '1') toast('お支払いありがとうございました。状況を確認しました');
        }
        if (ADMIN_MODE && STATE.adminToken) refreshAdminAll();
      });
    } else if (ADMIN_MODE && STATE.adminToken) {
      refreshAdminAll();
    }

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
