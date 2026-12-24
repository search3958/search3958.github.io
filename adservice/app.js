/* Sentaro Ad Service — 管理コンソール page engine.
 *
 * mosaicboard v5 renders the screen (app/main.ui) and Wren (app/logic.wren)
 * owns the navigation (left rail tabs), view titles / connection chip label,
 * the form switch and section visibility. This script talks to the Cloudflare
 * Workers + D1 API and draws the dynamic hosts (Google Ads console style):
 *   overviewKpiHost      overview KPI strip (配信中 / 表示回数 / クリック数 / 売上（純額）)
 *   overviewSlotsHost    slot availability bars + per-plan usage
 *   overviewRecentHost   latest 5 campaigns table excerpt
 *   plansHost            plan selection cards (step 1)
 *   creativePreviewHost  live preview for banner / SaeTab link creatives
 *   planSummaryHost      selected plan summary (sticky right panel)
 *   orderResultHost      order + checkout summary
 *   lookupResultHost     order status / achievement / daily stats
 *   adminListHost        campaign data table with approve / reject / pause / resume / end / refund
 *
 * Step completion labels (stepPlanState / stepCreativeState / stepAdvertiserState)
 * live in mosaicboard state so the Wren-defined texts stay in sync.
 *
 * API base: ?api=… → localStorage "adservice.apiBase" → same origin on
 * localhost/127.0.0.1 → DEFAULT_API_BASE.
 */
(function () {
  'use strict';

  var DEFAULT_API_BASE = 'https://adservice.takesen2278.workers.dev';
  // 管理機能（全キャンペーン・承認/停止/返金・接続設定）は通常表示では出さない。
  // 運営側だけが ?admin=1 を付けたときのみ表示する。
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

  // Status dot tone (green / blue / amber / gray / slate / red)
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

  // Table sort order: actionable / live campaigns first, then the rest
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
    plans: [],
    slots: [],
    selectedPlanId: '',
    currentOrder: null,       // { id, token }
    currentOrderData: null,   // { order, payment, payments, daily }
    adminToken: '',
    adminSummary: null,
    adminCampaigns: [],
    adminRecent: [],
    plansFailed: false,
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
  function planName(planId) {
    var plan = (STATE.plans || []).filter(function (x) { return x.id === planId; })[0];
    return plan ? plan.name : '選択したプラン';
  }
  function fmtDateTime(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    try {
      return d.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).replace(' ', '\u00A0');
    } catch (e) { return d.toISOString(); }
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

  /* Neutral inline notice shown when the API endpoint is unreachable.
     No red error state: the console stays readable with placeholder data. */
  function showApiNotice(endpoint) {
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

  /* ---------- plan cards --------------------------------------------------- */

  function goalLabel(plan) {
    if (plan.goal_type === 'click') {
      return 'クリック ' + Number(plan.goal_count).toLocaleString('ja-JP') + '回以上 かつ ' + plan.goal_days + '日間以上';
    }
    return '2秒以上の完全表示 ' + Number(plan.goal_count).toLocaleString('ja-JP') + '回以上 かつ ' + plan.goal_days + '日間以上';
  }

  function renderPlans() {
    var host = field('plansHost');
    if (!host) return;
    if (!STATE.plans.length) {
      host.innerHTML = STATE.plansFailed
        ? '<div class="ad-empty"><b>プランを読み込めませんでした</b><span>少し待ってから、もう一度お試しください。</span></div>'
        : '<div class="ad-empty">読み込み中…</div>';
      return;
    }
    host.innerHTML = STATE.plans.map(function (plan) {
      var used = plan.used || 0;
      var cap = plan.slot_cap || 1;
      var pct = Math.min(100, Math.round((used / cap) * 100));
      var selected = plan.id === STATE.selectedPlanId;
      var soldout = !plan.available && plan.used >= plan.slot_cap;
      var badgeClass = soldout ? 'is-danger' : (plan.available ? 'is-ok' : 'is-neutral');
      var badgeText = soldout ? '満員' : (plan.available ? '受付中' : '停止中');
      var typeName = plan.slot_id === 'saetab_link' ? 'SaeTab リンク' : '共通バナー';
      return '' +
        '<article class="ad-plan' + (selected ? ' is-selected' : '') + '" data-plan-id="' + esc(plan.id) + '">' +
          '<span class="ad-plan-radio" aria-hidden="true"></span>' +
          '<div class="ad-plan-main">' +
            '<div class="ad-plan-name-row">' +
              '<h3 class="ad-plan-name">' + esc(plan.name) + '</h3>' +
              '<span class="ad-badge ' + badgeClass + '">' + badgeText + '</span>' +
            '</div>' +
            '<p class="ad-plan-goal">' + esc(typeName) + ' ・ ' + esc(goalLabel(plan)) + '</p>' +
            '<div class="ad-plan-usage">' +
              '<span class="ad-plan-cap">枠 ' + used + ' / ' + plan.slot_cap + '（残り ' + plan.remaining + '）</span>' +
              '<div class="ad-meter" aria-hidden="true"><span style="width:' + pct + '%"></span></div>' +
            '</div>' +
          '</div>' +
          '<div class="ad-plan-side">' +
            '<span class="ad-price-num">' + yen(plan.price_jpy) + '</span>' +
            '<span class="ad-price-unit">税込・都度</span>' +
            '<button type="button" class="ad-plan-btn" data-plan-id="' + esc(plan.id) + '"' + (!plan.available ? ' disabled' : '') + '>' +
              (selected ? '選択中' : (soldout ? '満員' : '<span class="ad-btn-long">このプランを選ぶ</span><span class="ad-btn-short">選ぶ</span>')) +
            '</button>' +
          '</div>' +
        '</article>';
    }).join('');
  }

  function selectPlan(planId, opts) {
    opts = opts || {};
    var plan = STATE.plans.filter(function (p) { return p.id === planId; })[0];
    if (!plan) {
      STATE.selectedPlanId = '';
      renderPlans();
      renderPreview();
      updateSteps();
      emit('noselect');
      return;
    }
    if (!plan.available && !opts.force) {
      toast('このプランの枠は現在満員です');
      return;
    }
    STATE.selectedPlanId = plan.id;
    renderPlans();
    emit('selected', plan.id, plan.slot_id, plan.name);
    renderPreview();
    updateSteps();
  }

  /* ---------- creative form + live preview --------------------------------- */

  var PREVIEW_FIELDS = {
    iconUrl: true, titleInput: true, textInput: true,
    link1Label: true, link1Url: true, link2Label: true, link2Url: true,
    saetabIconUrl: true, saetabTitle: true, saetabUrl: true
  };

  function selectedPlan() {
    return STATE.plans.filter(function (p) { return p.id === STATE.selectedPlanId; })[0] || null;
  }

  function collectCreative() {
    var plan = selectedPlan();
    if (!plan) return null;
    if (plan.slot_id === 'saetab_link') {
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
    if (!creative) return '<p class="ad-empty">プランを選ぶと、ここに入稿内容のライブプレビューが表示されます。</p>';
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
      var plan = selectedPlan();
      if (!plan) { host.innerHTML = creativePreviewHtml(null); }
      else {
        host.innerHTML = creativePreviewHtml(collectCreative());
        wireBrokenImages(host);
      }
    }
    renderPlanSummary();
  }

  /* ---------- selected plan summary + guided step states ------------------ */

  function planSummaryHtml(plan) {
    if (!plan) return '<p class="ad-empty">プランを選ぶと、ここに選択中のプラン概要が表示されます。</p>';
    var used = plan.used || 0;
    var cap = plan.slot_cap || 1;
    var pct = Math.min(100, Math.round((used / cap) * 100));
    var typeName = plan.slot_id === 'saetab_link' ? 'SaeTab リンク' : '共通バナー';
    return '' +
      '<dl class="ad-sum-list">' +
        '<div class="ad-sum-row"><dt>プラン</dt><dd>' + esc(plan.name) + '</dd></div>' +
        '<div class="ad-sum-row"><dt>料金</dt><dd><b>' + yen(plan.price_jpy) + '</b>（税込・都度）</dd></div>' +
        '<div class="ad-sum-row"><dt>配信タイプ</dt><dd>' + typeName + '</dd></div>' +
        '<div class="ad-sum-row"><dt>保証目標</dt><dd>' + esc(goalLabel(plan)) + '</dd></div>' +
        '<div class="ad-sum-row"><dt>枠</dt><dd>' + used + ' / ' + cap + '（残り ' + plan.remaining + '）</dd></div>' +
      '</dl>' +
      '<div class="ad-meter ad-sum-meter" aria-hidden="true"><span style="width:' + pct + '%"></span></div>';
  }

  function renderPlanSummary() {
    var host = field('planSummaryHost');
    if (!host) return;
    host.innerHTML = planSummaryHtml(selectedPlan());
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
    var plan = selectedPlan();
    var planDone = !!plan;
    var creativeDone = false;
    if (plan) {
      if (plan.slot_id === 'saetab_link') {
        creativeDone = !!(val('saetabTitle').trim() && val('saetabUrl').trim());
      } else {
        creativeDone = !!(val('titleInput').trim() && val('textInput').trim());
      }
    }
    var advName = val('advertiserName').trim();
    var advEmail = val('advertiserEmail').trim();
    var advDone = !!advName && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(advEmail);
    setStep('stepPlan', 'stepPlanState', planDone, '選択済み', '未選択');
    setStep('stepCreative', 'stepCreativeState', creativeDone, '入力済み', '未入力');
    setStep('stepAdvertiser', 'stepAdvertiserState', advDone, '入力済み', '未入力');
    setProg('stepProg1', planDone, !planDone);
    setProg('stepProg2', creativeDone, planDone && !creativeDone);
    setProg('stepProg3', advDone, planDone && creativeDone && !advDone);
  }

  function onInputCapture(event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var holder = target.closest('[data-mb-id]');
    if (!holder) return;
    var id = holder.getAttribute('data-mb-id');
    if (PREVIEW_FIELDS[id]) renderPreview();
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
    return (PAYMENT_LABEL[p.status] || '確認中') + '（' + yen(p.amount_jpy) + '）';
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
      ['プラン', esc(planName(order.plan_id)) + ' — ' + yen(order.price_jpy)],
      ['広告主', esc(order.advertiser_name) + '（' + esc(order.advertiser_email) + '）'],
      ['決済', esc(paymentSummaryText(data)) + (order.payment_due_at && order.status === 'awaiting_payment' ? '・期限 ' + esc(fmtDateTime(order.payment_due_at)) : '')]
    ];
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
    if (!creative) return 'プランを選択してください';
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
    var plan = selectedPlan();
    if (!plan) { toast('先にプランを選択してください'); return; }
    var creative = collectCreative();
    var invalid = validateCreative(creative);
    if (invalid) { toast(invalid); return; }
    if (!val('advertiserName').trim()) { toast('広告主名を入力してください'); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(val('advertiserEmail').trim())) { toast('メールアドレスを正しく入力してください'); return; }
    var body = {
      plan_id: plan.id,
      advertiser_name: val('advertiserName').trim(),
      advertiser_email: val('advertiserEmail').trim(),
      creative: creative
    };
    api('/v1/orders', { method: 'POST', body: body }).then(function (res) {
      if (!res.ok) { toast(errorMessage(res, '注文を作成できませんでした')); return; }
      var created = res.json;
      STATE.currentOrder = { id: created.order.id, token: created.order_token };
      STATE.currentOrderData = { order: created.order, payment: null, payments: [], daily: [] };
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
        return loadPlans({ keepSelection: true, silent: true });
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
    var plan = selectedPlan();
    var creative = collectCreative();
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

  /* ---------- lookup (注文確認) -------------------------------------------- */

  function fillLookupInputs(id, token) {
    var idField = field('lookupOrderId');
    var tokenField = field('lookupToken');
    if (idField) idField.value = id || '';
    if (tokenField) tokenField.value = token || '';
  }

  function achievementHtml(achievement) {
    if (!achievement) return '';
    var countLabel = achievement.goal_type === 'click' ? 'クリック達成率' : '表示達成率';
    return '' +
      '<div class="ad-ach">' +
        '<div class="ad-ach-row"><span class="ad-ach-label">' + countLabel + '</span>' +
          '<div class="ad-meter"><span style="width:' + achievement.count_rate + '%"></span></div>' +
          '<span class="ad-ach-num">' + achievement.count_current.toLocaleString('ja-JP') + ' / ' + achievement.goal_count.toLocaleString('ja-JP') + '（' + achievement.count_rate + '%）</span></div>' +
        '<div class="ad-ach-row"><span class="ad-ach-label">日数達成率</span>' +
          '<div class="ad-meter"><span style="width:' + achievement.days_rate + '%"></span></div>' +
          '<span class="ad-ach-num">' + achievement.days_current + ' / ' + achievement.goal_days + '日（' + achievement.days_rate + '%）</span></div>' +
        '<div class="ad-ach-total">総合達成率 <b>' + achievement.overall_rate + '%</b>' +
          (achievement.achieved ? ' <span class="ad-badge is-ok">保証達成</span>' : ' <span class="ad-badge is-neutral">残り ' + achievement.remaining_count.toLocaleString('ja-JP') + '回・' + achievement.remaining_days + '日</span>') + '</div>' +
      '</div>';
  }

  function dailyTableHtml(daily) {
    if (!daily || !daily.length) return '<p class="ad-empty">まだ計測データはありません。</p>';
    var rows = daily.slice().reverse().map(function (d) {
      return '<tr><td>' + esc(d.day) + '</td><td>' + Number(d.impressions).toLocaleString('ja-JP') + '</td><td>' + Number(d.clicks).toLocaleString('ja-JP') + '</td></tr>';
    }).join('');
    return '<div class="ad-table-wrap"><table class="ad-table"><thead><tr><th>日付</th><th>表示された回数</th><th>クリック</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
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

  function renderLookupResult(payload, stats) {
    var host = field('lookupResultHost');
    if (!host) return;
    if (!payload || !payload.order) { host.innerHTML = '<p class="ad-empty">注文が見つかりませんでした。</p>'; return; }
    var order = payload.order;
    var payment = payload.payment;
    var achievement = (stats && stats.achievement) || order.achievement;
    var daily = (stats && stats.daily) || payload.daily || [];
    host.innerHTML = '' +
      '<article class="ad-card ad-lookup-card">' +
        '<div class="ad-lookup-head">' +
          '<div><h3 class="ad-card-title">' + esc(order.id) + '</h3>' +
          '<p class="ad-card-sub">' + esc(order.advertiser_name) + ' ・ ' + esc(planName(order.plan_id)) + ' ・ ' + yen(order.price_jpy) + '</p></div>' +
          '<span class="ad-badge ' + (PLAN_BADGE[order.status] || 'is-neutral') + '">' + esc(STATUS_LABEL[order.status] || order.status) + '</span>' +
        '</div>' +
        stepsHtml(order.status) +
        '<div class="ad-lookup-grid">' +
          '<div class="ad-lookup-block">' +
            '<h4>広告の内容</h4>' + creativePreviewHtml(order.creative) +
            '<dl class="ad-kv ad-kv-compact">' +
              '<dt>決済</dt><dd>' + esc(paymentSummaryText(payload)) + (payment && payment.paid_at ? '・' + esc(fmtDateTime(payment.paid_at)) : '') + '</dd>' +
              '<dt>入稿日時</dt><dd>' + esc(fmtDateTime(order.submitted_at)) + '</dd>' +
              '<dt>配信開始</dt><dd>' + esc(fmtDateTime(order.started_at)) + '</dd>' +
              '<dt>終了</dt><dd>' + esc(order.ends_at ? fmtDateTime(order.ends_at) : '—') + '</dd>' +
            '</dl>' +
          '</div>' +
          '<div class="ad-lookup-block">' +
            '<h4>配信実績と達成率</h4>' +
            '<div class="ad-total-row"><span>表示回数（2秒以上完全表示）<b>' + Number(order.impressions_total).toLocaleString('ja-JP') + '</b></span><span>クリック <b>' + Number(order.clicks_total).toLocaleString('ja-JP') + '</b></span></div>' +
            achievementHtml(achievement) +
          '</div>' +
        '</div>' +
        '<h4 class="ad-daily-title">日別実績</h4>' + dailyTableHtml(daily) +
      '</article>';
    wireBrokenImages(host);
  }

  function lookupOrderCommand() {
    var id = val('lookupOrderId').trim();
    var token = val('lookupToken').trim();
    if (!id || !token) { toast('注文IDと確認用コードを入力してください'); return; }
    api('/v1/orders/' + encodeURIComponent(id), { headers: { 'X-Order-Token': token } }).then(function (res) {
      if (!res.ok) {
        renderLookupResult(null);
        toast(errorMessage(res, '照会できませんでした。注文IDと確認用コードをご確認ください'));
        return;
      }
      STATE.currentOrder = { id: id, token: token };
      STATE.currentOrderData = res.json;
      try { window.localStorage.setItem('adservice.lastOrder', JSON.stringify(STATE.currentOrder)); } catch (e) { /* ignore */ }
      renderLookupResult(res.json, null);
      renderOrderResult();
      emitOrderState();
      return api('/v1/orders/' + encodeURIComponent(id) + '/stats', { headers: { 'X-Order-Token': token } }).then(function (statsRes) {
        if (statsRes.ok) renderLookupResult(res.json, statsRes.json);
      });
    });
  }

  /* ---------- overview (Google Ads style KPI strip / slots / recent) ------ */

  function renderOverviewKpi(summary) {
    var host = field('overviewKpiHost');
    if (!host) return;
    var has = !!summary;
    var c = (summary && summary.campaigns) || {};
    var r = (summary && summary.revenue) || {};
    var t = (summary && summary.today_stats) || {};
    var tot = (summary && summary.total_stats) || {};
    var ctr = Number(tot.impressions) > 0 ? ' ・ CTR ' + ((Number(tot.clicks || 0) / Number(tot.impressions)) * 100).toFixed(1) + '%' : '';
    function kpiSub(parts) {
      return parts.map(function (part) { return '<span class="ad-kpi-seg">' + esc(part) + '</span>'; }).join('');
    }
    var cards = [
      {
        label: '配信中',
        value: has ? String(c.active || 0) : '—',
        sub: has ? kpiSub(['審査待ち ' + (c.pending_review || 0), '決済待ち ' + (c.awaiting_payment || 0), '停止中 ' + (c.paused || 0)]) : kpiSub(['管理者接続で表示'])
      },
      {
        label: '表示回数',
        value: has ? Number(tot.impressions || 0).toLocaleString('ja-JP') : '—',
        sub: has ? kpiSub(['本日 +' + Number(t.impressions || 0).toLocaleString('ja-JP'), '2秒以上完全表示']) : kpiSub(['管理者接続で表示'])
      },
      {
        label: 'クリック数',
        value: has ? Number(tot.clicks || 0).toLocaleString('ja-JP') : '—',
        sub: has ? kpiSub(['本日 +' + Number(t.clicks || 0).toLocaleString('ja-JP') + ctr]) : kpiSub(['管理者接続で表示'])
      },
      {
        label: '売上（純額）',
        value: has ? yen(r.net_jpy) : '—',
        sub: has ? kpiSub(['支払済 ' + yen(r.gross_paid_jpy), '返金 ' + yen(r.refunded_jpy)]) : kpiSub(['管理者接続で表示'])
      }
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

  function renderOverviewSlots() {
    var host = field('overviewSlotsHost');
    if (!host) return;
    var slots = (STATE.slots || []).slice();
    if (!slots.length && STATE.plans.length) {
      var map = {};
      var order = [];
      STATE.plans.forEach(function (p) {
        var key = p.slot_id || 'other';
        if (!map[key]) {
          map[key] = { id: key, name: key === 'saetab_link' ? 'SaeTab リンク' : 'Sentaro系列 共通バナー', used: 0, capacity: 0, remaining: 0, plans: [] };
          order.push(key);
        }
        map[key].plans.push(p);
        map[key].used += Number(p.used || 0);
        map[key].capacity += Number(p.slot_cap || 0);
      });
      slots = order.map(function (k) {
        map[k].remaining = Math.max(0, map[k].capacity - map[k].used);
        return map[k];
      });
    }
    if (!slots.length) {
      host.innerHTML = STATE.plansFailed
        ? '<div class="ad-empty"><b>空き状況を読み込めませんでした</b><span>少し待ってから、もう一度お試しください。</span></div>'
        : '<div class="ad-empty">読み込み中…</div>';
      return;
    }
    host.innerHTML = '<div class="ad-slot-grid">' + slots.map(function (s) {
      var plans = (s.plans && s.plans.length) ? s.plans : STATE.plans.filter(function (p) { return p.slot_id === s.id; });
      var cap = Number(s.capacity || 0);
      var used = Number(s.used || 0);
      var remaining = s.remaining !== undefined ? Number(s.remaining) : Math.max(0, cap - used);
      var pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
      var plansHtml = plans.map(function (p) {
        var pcap = Number(p.slot_cap || 0);
        var pused = Number(p.used || 0);
        var ppct = pcap > 0 ? Math.min(100, Math.round((pused / pcap) * 100)) : 0;
        return '<div class="ad-slot-plan">' +
          '<div class="ad-slot-plan-row">' +
            '<span class="ad-slot-plan-name">' + esc(p.name) + '</span>' +
            '<span class="ad-slot-plan-usage">' + pused + ' / ' + pcap + '枠</span>' +
            '<span class="ad-slot-plan-price">' + yen(p.price_jpy) + '</span>' +
          '</div>' +
          '<div class="ad-meter" aria-hidden="true"><span style="width:' + ppct + '%"></span></div>' +
        '</div>';
      }).join('');
      return '<div class="ad-slot">' +
        '<div class="ad-slot-head">' +
          '<span class="ad-slot-name">' + esc(s.name) + '</span>' +
          (remaining <= 0 ? '<span class="ad-badge is-danger">満員</span>' : '') +
          '<span class="ad-slot-count"><b>' + used + '</b> / ' + cap + ' 枠 ・ 残り ' + remaining + '</span>' +
        '</div>' +
        '<div class="ad-meter ad-slot-meter" aria-hidden="true"><span style="width:' + pct + '%"></span></div>' +
        '<div class="ad-slot-plans">' + plansHtml + '</div>' +
      '</div>';
    }).join('') + '</div>';
  }

  function compareCampaigns(a, b) {
    var oa = STATUS_ORDER[a.status] !== undefined ? STATUS_ORDER[a.status] : 9;
    var ob = STATUS_ORDER[b.status] !== undefined ? STATUS_ORDER[b.status] : 9;
    if (oa !== ob) return oa - ob;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  }

  function recentRowHtml(c) {
    var a = c.achievement || {};
    var rate = Math.max(0, Math.min(100, Number(a.overall_rate || 0)));
    return '' +
      '<tr>' +
        '<td class="ad-td-status" data-label="ステータス">' + statusDotHtml(c.status) + '</td>' +
        '<td class="ad-td-camp"><div class="ad-camp-name">' + esc(c.advertiser_name) + '</div>' +
          '<div class="ad-camp-sub"><code>' + esc(c.id) + '</code> ・ ' + esc(fmtDateTime(c.created_at)) + '</div></td>' +
        '<td class="ad-td-plan" data-label="プラン"><div class="ad-plan-cell-name">' + esc(c.plan_name || c.plan_id) + '</div><div class="ad-cell-sub">' + yen(c.price_jpy) + '</div></td>' +
        '<td class="ad-td-prog" data-label="進捗"><div class="ad-prog"><div class="ad-prog-top"><b>' + rate + '%</b><span>達成</span></div><div class="ad-meter" aria-hidden="true"><span style="width:' + rate + '%"></span></div><div class="ad-row-meta">クリック ' + Number(c.clicks_total || 0).toLocaleString('ja-JP') + '</div></div></td>' +
        '<td class="ad-td-num ad-td-clicks num" data-label="クリック"><span class="ad-num-main">' + Number(c.clicks_total || 0).toLocaleString('ja-JP') + '</span></td>' +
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
          '<thead><tr><th>ステータス</th><th>キャンペーン</th><th>プラン</th><th class="num">進捗</th><th class="num">クリック</th></tr></thead>' +
          '<tbody>' + list.map(recentRowHtml).join('') + '</tbody>' +
        '</table>' +
      '</div></div>';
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
  }

  /* ---------- campaigns data table ------------------------------------------ */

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
    { key: 'plan', label: 'プラン' },
    { key: 'prog', label: '表示 / 目標' },
    { key: 'clicks', label: 'クリック' },
    { key: 'days', label: '日数' },
    { key: 'pay', label: '決済' }
  ];

  function campaignDays(c) {
    var a = c.achievement || {};
    var daysCurrent = a.days_current !== undefined && a.days_current !== null ? a.days_current : 0;
    var goalDays = a.goal_days || c.goal_days || 0;
    return { current: daysCurrent, goal: goalDays };
  }

  function campaignRowHtml(c) {
    var a = c.achievement || {};
    var p = c.payment;
    var imp = Number(c.impressions_total || 0);
    var clicks = Number(c.clicks_total || 0);
    var goalType = c.goal_type || a.goal_type || 'impression';
    var goalCount = Number(c.goal_count || a.goal_count || 0);
    var pct = Math.max(0, Math.min(100, Number(a.count_rate || 0)));
    var progTop;
    var progSub;
    if (goalType === 'click') {
      progTop = '<b>' + imp.toLocaleString('ja-JP') + '</b><span>表示</span>';
      progSub = '目標 クリック ' + goalCount.toLocaleString('ja-JP') + '回';
    } else {
      progTop = '<b>' + imp.toLocaleString('ja-JP') + '</b><span>/ ' + goalCount.toLocaleString('ja-JP') + '</span>';
      progSub = '2秒以上表示';
    }
    var days = campaignDays(c);
    var payText = p ? (PAYMENT_SHORT[p.status] || p.status) : 'なし';
    var payCls = !p ? 'is-muted' : (p.status === 'completed' ? 'is-ok' : ((p.status === 'failed' || p.status === 'refunded') ? 'is-danger' : 'is-muted'));
    var actions = adminActionsHtml(c);
    var selected = !!STATE.adminSelected[c.id];
    return '' +
      '<tr' + (selected ? ' class="is-selected"' : '') + '>' +
        '<td class="ad-td-check"><input type="checkbox" class="ad-check" data-select-row="' + esc(c.id) + '"' + (selected ? ' checked' : '') + ' aria-label="' + esc(c.advertiser_name) + ' を選択"></td>' +
        '<td class="ad-td-status" data-label="ステータス">' + statusDotHtml(c.status) + '</td>' +
        '<td class="ad-td-camp">' +
          '<div class="ad-camp-name">' + esc(c.advertiser_name) + '</div>' +
          '<div class="ad-camp-sub"><code>' + esc(c.id) + '</code> ・ ' + esc(fmtDateTime(c.created_at)) + '</div>' +
        '</td>' +
        '<td class="ad-td-plan" data-label="プラン">' +
          '<div class="ad-plan-cell-name">' + esc(c.plan_name || c.plan_id) + '</div>' +
          '<div class="ad-cell-sub">' + yen(c.price_jpy) + '</div>' +
        '</td>' +
        '<td class="ad-td-prog num" data-label="表示 / 目標">' +
          '<div class="ad-prog">' +
            '<div class="ad-prog-top">' + progTop + '</div>' +
            '<div class="ad-meter" aria-hidden="true"><span style="width:' + pct + '%"></span></div>' +
            '<div class="ad-prog-sub">' + esc(progSub) + '</div>' +
            '<div class="ad-row-meta">クリック ' + clicks.toLocaleString('ja-JP') + ' ・ ' + days.current + ' / ' + days.goal + '日</div>' +
          '</div>' +
        '</td>' +
        '<td class="ad-td-num ad-td-clicks num" data-label="クリック"><span class="ad-num-main">' + clicks.toLocaleString('ja-JP') + '</span></td>' +
        '<td class="ad-td-num ad-td-days num" data-label="日数"><span class="ad-num-main">' + days.current + ' / ' + days.goal + '日</span></td>' +
        '<td class="ad-td-pay" data-label="決済"><span class="ad-pay-tag ' + payCls + '">' + esc(payText) + '</span></td>' +
        '<td class="ad-td-actions">' + (actions ? '<div class="ad-row-actions">' + actions + '</div>' : '') + '</td>' +
      '</tr>';
  }

  function sortValue(c, key) {
    if (key === 'status') return STATUS_ORDER[c.status] !== undefined ? STATUS_ORDER[c.status] : 9;
    if (key === 'name') return String(c.advertiser_name || '').toLowerCase();
    if (key === 'plan') return String(c.plan_name || c.plan_id || '').toLowerCase();
    if (key === 'impressions') return Number(c.impressions_total || 0);
    if (key === 'clicks') return Number(c.clicks_total || 0);
    if (key === 'days') return Number(campaignDays(c).current || 0);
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
      var hay = [c.advertiser_name, c.id, c.plan_name, c.plan_id, c.advertiser_email].join(' ').toLowerCase();
      return hay.indexOf(q) !== -1;
    });
    return list.sort(adminSortComparator());
  }

  function hostAllSelected(list) {
    return list.length > 0 && list.every(function (c) { return !!STATE.adminSelected[c.id]; });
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
    var all = hostAllSelected(list);
    Array.prototype.forEach.call(document.querySelectorAll('#app-root [data-mb-id="adminListHost"] [data-select-all]'), function (box) {
      box.checked = list.length > 0 && all;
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
    COLUMN_DEFS.forEach(function (col) {
      host.classList.toggle('hide-col-' + col.key, !!STATE.columnsHidden[col.key]);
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
            sortTh('plan', 'プラン', 'ad-th-plan') +
            sortTh('impressions', '表示 / 目標', 'num ad-th-prog') +
            sortTh('clicks', 'クリック', 'num ad-th-clicks') +
            sortTh('days', '日数', 'num ad-th-days') +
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
      + '<p class="ad-embed-note">2秒以上の完全表示で impression、クリック時に click を自動計測します。配信中キャンペーンが無い・通信失敗時は枠を綺麗に非表示にします（<code>data-ad-fallback="placeholder"</code> で代替表示）。<br>任意属性: <code>data-ad-theme="light|dark|auto"</code>・<code>data-ad-target="_blank|_self"</code>・<code>data-ad-surface="site-home"</code></p>'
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

  /* ---------- plans loading / API connection ------------------------------- */

  function loadPlans(opts) {
    opts = opts || {};
    return api('/v1/plans').then(function (res) {
      if (!res.ok) {
        STATE.plans = [];
        STATE.plansFailed = true;
        renderPlans();
        renderOverviewSlots();
        return false;
      }
      STATE.plansFailed = false;
      STATE.plans = res.json.plans || [];
      STATE.slots = res.json.slots || [];
      renderPlans();
      renderOverviewSlots();
      var keep = opts.keepSelection && STATE.selectedPlanId
        ? STATE.plans.filter(function (p) { return p.id === STATE.selectedPlanId; })[0] : null;
      if (keep) {
        renderPreview();
      } else {
        var first = STATE.plans.filter(function (p) { return p.available; })[0];
        if (first) selectPlan(first.id);
        else { STATE.selectedPlanId = ''; emit('noselect'); renderPreview(); }
      }
      return true;
    });
  }

  function loadConfig() {
    return api('/v1/config').then(function (res) {
      if (res.ok && res.json) STATE.config = res.json;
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
      return loadPlans({ silent: true }).then(function (ok) {
        if (!ok && base !== DEFAULT_API_BASE) {
          // Stale saved endpoint: fall back to the production Worker once.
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
    else if (command === 'refreshOrder') refreshOrder({});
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

    var planBtn = target.closest('[data-plan-id]');
    if (planBtn) {
      var planId = planBtn.getAttribute('data-plan-id');
      if (planBtn.disabled) return;
      if (planId) selectPlan(planId);
      return;
    }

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
        STATE.adminSort.dir = (sortKey === 'impressions' || sortKey === 'clicks' || sortKey === 'days') ? 'desc' : 'asc';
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
    var plansHost = field('plansHost');
    var ticket = field('jobTicket');
    var pageEvent = field('pageEvent');
    var previewHost = field('creativePreviewHost');
    var resultHost = field('orderResultHost');
    var adminHost = field('adminListHost');
    var kpiHost = field('overviewKpiHost');
    if (!plansHost || !ticket || !pageEvent || !previewHost || !resultHost || !adminHost || !kpiHost) return false;

    els = { plansHost: plansHost, ticket: ticket, pageEvent: pageEvent, previewHost: previewHost, resultHost: resultHost, adminHost: adminHost };

    document.addEventListener('input', onInputCapture, true);
    document.addEventListener('click', onClickCapture, true);

    // API base
    STATE.apiBase = resolveApiBase();
    setState('apiBase', STATE.apiBase);
    var apiField = field('apiBase');
    if (apiField) apiField.value = STATE.apiBase;

    // Admin token (session only)
    try {
      var savedAdmin = ADMIN_MODE ? window.sessionStorage.getItem('adservice.adminToken') : null;
      if (savedAdmin) {
        STATE.adminToken = savedAdmin;
        var adminField = field('adminToken');
        if (adminField) adminField.value = savedAdmin;
      }
    } catch (e) { /* ignore */ }

    // Restore last order for this browser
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
    renderPreview();
    renderOverview();

    connectApiCommand();

    if (STATE.currentOrder) {
      refreshOrder({ silent: true }).then(function () {
        if (STATE.currentOrderData && STATE.currentOrderData.order) {
          renderLookupResult(STATE.currentOrderData, null);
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

  // read-only handle for local E2E checks
  window.__adsConsole = STATE;
})();
