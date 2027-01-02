/*!
 * ls-sync.js — Sentaro ⇄ Ceephi 非破壊 localStorage 同期 (ページ側クライアント, v1)
 *
 * ・このページのオリジンの localStorage と、相手オリジンの bridge iframe (frameworks/ls-sync-bridge.html) を
 *   postMessage でつなぎ、双方向にほぼリアルタイム同期する。
 * ・マージは必ず ls-sync-core.js の非破壊マージ (missing ≠ deleted / union / leaf merge / tombstone) を通す。
 * ・相手は許可オリジンの完全一致のみ (ALLOWED_ORIGINS)。event.source も iframe.contentWindow を確認する。
 * ・相手がローカルに無ければ何もしない (エラーも出さない)。パーティション環境でも壊れない。
 *
 * 読み込み: check.js の末尾フック、または各ページの <script src="/frameworks/ls-sync-core.js"></script>
 *           <script src="/frameworks/ls-sync.js"></script> から。
 * テスト用: URL に ?ls_sync_test=1 を付けると localhost / 127.0.0.1 オリジンを許可する (本番では無効)。
 */
(function () {
  'use strict';

  if (window.__lsSyncClientLoaded) return;
  window.__lsSyncClientLoaded = true;

  var core = window.LSSyncCore;
  if (!core) return;

  var NS = 'ls-sync';
  var V = 1;
  var ORIGIN = location.origin;

  /* ---- テストフラグ (任意) ---- */
  var TEST_FLAG = false;
  try {
    if (window.__LS_SYNC_TEST__ === true) TEST_FLAG = true;
    if (/[?&]ls_sync_test=1(?:&|$)/.test(location.search)) TEST_FLAG = true;
    if (document.currentScript && document.currentScript.src && /[?&]ls_sync_test=1(?:&|$)/.test(document.currentScript.src)) TEST_FLAG = true;
  } catch (e) {}
  var OPTS = { allowTestOrigins: TEST_FLAG };

  if (!core.isAllowedOrigin(ORIGIN, OPTS)) return;   // 許可オリジン以外では動かない
  if (window.top !== window) return;                  // トップレベル文書のみ (入れ子の同期ループ防止)

  /* ---- 相手 (ペア) オリジン ---- */
  function peerFor(origin) {
    if (origin === 'https://search3958.github.io') return 'https://ceephi.com';
    if (origin === 'https://test.ceephi.com' ||
        origin === 'https://ceephi.com' || origin === 'https://www.ceephi.com') {
      return 'https://search3958.github.io';
    }
    if (TEST_FLAG) return window.__LS_SYNC_PEER__ && typeof window.__LS_SYNC_PEER__ === 'string' ? window.__LS_SYNC_PEER__ : null;
    return null;
  }
  var PEER = (function () {
    try {
      var forced = window.__LS_SYNC_PEER__;
      if (typeof forced === 'string' && forced !== ORIGIN && core.isAllowedOrigin(forced, OPTS)) return forced;
    } catch (e) {}
    return peerFor(ORIGIN);
  })();
  if (!PEER || PEER === ORIGIN) return;

  /* ---- localStorage アクセス確認 ---- */
  var storage;
  try {
    storage = window.localStorage;
    var probeKey = '__ls_sync_probe__';
    storage.setItem(probeKey, '1');
    storage.removeItem(probeKey);
  } catch (e) { return; }

  /* ---- Storage.prototype フック (check.js の早期フックが未設置ならここで設置) ---- */
  function installHookIfNeeded() {
    var S = window.Storage && window.Storage.prototype;
    if (!S || S.__lsSyncPatched) return;
    var oSet = S.setItem, oRem = S.removeItem, oClr = S.clear, oGet = S.getItem;
    S.__lsSyncPatched = 1;
    S.setItem = function (k, v) {
      var prev = null, isLS = false;
      try { isLS = (this === window.localStorage); if (isLS) prev = oGet.call(this, k); } catch (e) {}
      var r = oSet.call(this, k, v);
      try {
        if (isLS && !window.__lsSyncQuiet && String(k).indexOf('__ls_sync_') !== 0) {
          var h = window.__lsSyncHook;
          if (h) h.set(String(k), prev, String(v));
          else (window.__lsSyncEarlyLog || (window.__lsSyncEarlyLog = [])).push({ op: 'set', k: String(k), prev: prev, val: String(v), t: Date.now() });
        }
      } catch (e) {}
      return r;
    };
    S.removeItem = function (k) {
      var r = oRem.call(this, k);
      try {
        if (this === window.localStorage && !window.__lsSyncQuiet && String(k).indexOf('__ls_sync_') !== 0) {
          var h = window.__lsSyncHook;
          if (h) h.remove(String(k));
          else (window.__lsSyncEarlyLog || (window.__lsSyncEarlyLog = [])).push({ op: 'remove', k: String(k), t: Date.now() });
        }
      } catch (e) {}
      return r;
    };
    S.clear = function () {
      var r = oClr.call(this);
      try {
        if (this === window.localStorage && !window.__lsSyncQuiet) {
          var h = window.__lsSyncHook;
          if (h) h.clear();
          else (window.__lsSyncEarlyLog || (window.__lsSyncEarlyLog = [])).push({ op: 'clear', t: Date.now() });
        }
      } catch (e) {}
      return r;
    };
  }
  installHookIfNeeded();

  /* ---- 状態 ---- */
  var userActive = false;
  var applying = false;
  var iframe = null;
  var iframeReady = false;
  var syncTimer = null;
  var stats = {
    version: 1,
    origin: ORIGIN,
    peer: PEER,
    sent: 0,
    received: 0,
    appliedRounds: 0,
    readyAt: 0,
    lastSentAt: 0,
    lastAppliedAt: 0,
    lastError: null,
    bridgeAccess: null,
    testMode: TEST_FLAG
  };

  /* このページで実際にユーザーが触ったか (pointerdown / keydown 等を自分で観測したか)。
     navigator.userActivation.hasBeenActive は「リンクから新規タブで開いた」だけでも true になることがあり、
     読み込み時の既定値書き込みを seed と判定できなくなるため使わない。 */
  function isUserActive() {
    return userActive;
  }

  /* ---- 初期化: meta の用意 + 早期フックのログを反映 ---- */
  function initMetaState() {
    var metaRaw = null;
    try { metaRaw = storage.getItem(core.META_KEY); } catch (e) {}
    var meta;
    if (metaRaw === null) {
      // 初回: いまストレージにあるものを「古い (ts=0)」として登録
      meta = core.initMeta(core.readRecords(storage), ORIGIN);
    } else {
      meta = core.readMeta(storage);
    }
    var log = Array.isArray(window.__lsSyncEarlyLog) ? window.__lsSyncEarlyLog : [];
    window.__lsSyncEarlyLog = [];
    for (var i = 0; i < log.length; i++) {
      var e = log[i];
      if (!e || typeof e !== 'object') continue;
      try {
        if (e.op === 'set') {
          if (core.isDeniedKey(e.k)) continue;
          meta[e.k] = core.nextMetaOnSet(meta[e.k], e.k, e.prev === undefined ? null : e.prev, e.val, e.t, ORIGIN, true);
        } else if (e.op === 'remove') {
          if (core.isDeniedKey(e.k)) continue;
          meta[e.k] = core.nextMetaOnRemove(e.t, ORIGIN);
        } else if (e.op === 'clear') {
          meta = {}; // clear() は tombstone にしない
        }
      } catch (err) {}
    }
    if (metaRaw === null || log.length) core.writeMeta(storage, meta);
  }
  window.__lsSyncQuiet = true;
  try { initMetaState(); } catch (e) { stats.lastError = String(e && e.message || e); } finally { window.__lsSyncQuiet = false; }

  /* ---- ローカル書き込みのフック ---- */
  window.__lsSyncHook = {
    set: function (k, oldRaw, newRaw) {
      if (applying) return;
      try {
        if (core.isDeniedKey(k)) return;
        var meta = core.readMeta(storage);
        meta[k] = core.nextMetaOnSet(meta[k], k, oldRaw === undefined ? null : oldRaw, newRaw, Date.now(), ORIGIN, !isUserActive());
        core.writeMeta(storage, meta);
      } catch (e) { stats.lastError = String(e && e.message || e); }
      scheduleSync(150);
    },
    remove: function (k) {
      if (applying) return;
      try {
        if (core.isDeniedKey(k)) return;
        var meta = core.readMeta(storage);
        meta[k] = core.nextMetaOnRemove(Date.now(), ORIGIN);
        core.writeMeta(storage, meta);
      } catch (e) { stats.lastError = String(e && e.message || e); }
      scheduleSync(150);
    },
    clear: function () {
      if (applying) return;
      // localStorage.clear() は絶対に伝播しない。tombstone も作らず、相手から復元する。
      try { storage.removeItem(core.META_KEY); } catch (e) {}
      scheduleSync(60);
    }
  };

  /* ---- ユーザー操作の検出 (seed 判定用) ---- */
  function markUserActive() { userActive = true; }
  ['pointerdown', 'mousedown', 'touchstart', 'keydown'].forEach(function (evt) {
    try { window.addEventListener(evt, markUserActive, { capture: true, passive: true }); } catch (e) {}
  });

  /* ---- 送信 ---- */
  function scheduleSync(delay) {
    if (!iframeReady) return; // ready 時にまとめて同期する
    if (syncTimer) { clearTimeout(syncTimer); }
    syncTimer = setTimeout(function () {
      syncTimer = null;
      sendSync(0, true);
    }, typeof delay === 'number' ? delay : 150);
  }

  /* ask=1: たとえ相手側で変化が無くても、相手の現在のスナップショットを返してもらう
     (初回読み込み・clear() 後の復元・フォーカス復帰で「相手の分を引っ張る」ため) */
  function sendSync(hop, ask) {
    if (!iframe || !iframe.contentWindow) return;
    try {
      var snap = core.readSnapshot(storage);
      iframe.contentWindow.postMessage({ ns: NS, v: V, type: 'sync', hop: hop | 0, ask: ask ? 1 : 0, snap: snap }, PEER);
      stats.sent++;
      stats.lastSentAt = Date.now();
    } catch (e) { stats.lastError = String(e && e.message || e); }
  }

  /* ---- 受信 ---- */
  function onRemoteSync(d, hop) {
    if (hop > 12) return; // 無限ループ防御
    var remote = core.sanitizeSnapshot(d.snap);
    var merged = core.mergeSnapshots(core.readSnapshot(storage), remote);
    var changed = merged.changes.length > 0 || merged.metaChanged;
    if (changed) {
      applying = true;
      try { core.applyMerged(storage, merged, Date.now()); } finally { applying = false; }
      stats.appliedRounds++;
      stats.lastAppliedAt = Date.now();
    }
    if (changed || d.ask) sendSync(hop + 1, false);
  }

  window.addEventListener('message', function (ev) {
    try {
      var d = ev.data;
      if (!d || typeof d !== 'object' || d.ns !== NS || d.v !== V) return;
      if (ev.origin !== PEER) return;
      if (!iframe || ev.source !== iframe.contentWindow) return;
      if (d.type === 'ready') {
        if (typeof d.access === 'boolean' || d.access === null) stats.bridgeAccess = d.access;
        if (!iframeReady) { iframeReady = true; stats.readyAt = Date.now(); sendSync(0, true); }
        return;
      }
      if (d.type === 'sync') {
        stats.received++;
        onRemoteSync(d, d.hop | 0);
      }
    } catch (e) { stats.lastError = String(e && e.message || e); }
  });

  /* ---- 同一オリジンの他タブ・フォーカス復帰でも同期 ---- */
  try {
    window.addEventListener('storage', function (ev) {
      try {
        if (ev.storageArea && ev.storageArea !== storage) return;
        if (ev.key === core.META_KEY || ev.key === core.BACKUP_KEY) return;
        if (typeof ev.key === 'string' && core.isDeniedKey(ev.key)) return;
        scheduleSync(100);
      } catch (e) {}
    });
  } catch (e) {}
  try { window.addEventListener('focus', function () { scheduleSync(80); }); } catch (e) {}
  try { document.addEventListener('visibilitychange', function () { if (!document.hidden) scheduleSync(80); }); } catch (e) {}
  try { window.addEventListener('pageshow', function () { scheduleSync(80); }); } catch (e) {}

  /* ---- hidden iframe の設置 ---- */
  function mountBridge() {
    try {
      if (iframe) return;
      iframe = document.createElement('iframe');
      iframe.setAttribute('aria-hidden', 'true');
      iframe.setAttribute('tabindex', '-1');
      iframe.setAttribute('data-ls-sync-bridge', '1');
      iframe.title = 'ls-sync-bridge';
      iframe.style.cssText = 'position:absolute!important;left:-9999px!important;top:0!important;width:1px!important;height:1px!important;border:0!important;margin:0!important;padding:0!important;opacity:0!important;pointer-events:none!important;';
      iframe.addEventListener('load', function () { if (!iframeReady) { iframeReady = true; stats.readyAt = Date.now(); sendSync(0, true); } });
      iframe.src = PEER + '/frameworks/ls-sync-bridge.html?ls_sync_test=' + (TEST_FLAG ? '1' : '0');
      (document.body || document.documentElement).appendChild(iframe);
    } catch (e) { stats.lastError = String(e && e.message || e); }
  }
  if (document.body) mountBridge();
  else {
    try { document.addEventListener('DOMContentLoaded', mountBridge, { once: true }); } catch (e) { mountBridge(); }
  }

  /* ---- デバッグ・テスト用 API ---- */
  window.LSSync = {
    version: 1,
    origin: ORIGIN,
    peer: PEER,
    stats: stats,
    sync: function () { sendSync(0, true); },
    snapshot: function () { return core.readSnapshot(storage); },
    backup: function () { return core.readBackup(storage); },
    _core: core
  };

  /* =====================================================================
   * 旧ドメイン (search3958.github.io) → ceephi.com 設定移行 (localStorage のみ)
   *
   * third-party storage partitioning では隠し iframe の ls-sync が相手オリジンの
   * 本物の localStorage に届かないため、ユーザー操作を起点にした同一タブの
   * トップレベル遷移だけで移す:
   *   - search3958.github.io: 小さな「ceephi.com へ設定を移行」ボタン
   *       → window.name に載せて https://ceephi.com/migrate.html へ
   *   - ceephi.com: 初回だけ同意ポップアップ
   *       → 「移行する」で https://search3958.github.io/migrate-send.html へ
   *       (relay が旧ドメインの localStorage を集めて ceephi.com/migrate.html へ戻す)
   * データは window.name (同一タブ内) だけで運び、URL やサーバーには載せない。
   * フラグは __ls_sync_* なので isDeniedKey により同期・移行の対象外。
   * ===================================================================== */
  var MIGRATE = {
    HANDOFF: 'sentaro-ls-migrate-v1',
    GH_ORIGIN: 'https://search3958.github.io',
    CEEPHI_ORIGIN: 'https://ceephi.com',
    RECEIVER: 'https://ceephi.com/migrate.html',
    RELAY: 'https://search3958.github.io/migrate-send.html',
    MIGRATED_KEY: '__ls_sync_migrated_v1',
    PROMPTED_KEY: '__ls_sync_migrate_prompted',
    DISMISSED_KEY: '__ls_sync_migrate_dismissed',
    MAX_NAME_CHARS: 1500000
  };

  function migrateFlag(key) {
    try { return storage.getItem(key) === '1'; } catch (e) { return false; }
  }
  function migrateSetFlag(key) {
    try { storage.setItem(key, '1'); return true; } catch (e) { return false; }
  }

  /* localStorage の許可キーだけを集める (isDeniedKey: __ls_sync_* / artichoke* / token / secret / ext:* 等は除外) */
  function collectMigrateRecords() {
    var records = {}, skipped = 0, n = 0;
    try { n = storage.length | 0; } catch (e) { return { records: records, skipped: 0 }; }
    for (var i = 0; i < n; i++) {
      var k = null;
      try { k = storage.key(i); } catch (e) { k = null; }
      if (typeof k !== 'string' || k === '') continue;
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') { skipped++; continue; }
      if (core.isDeniedKey(k)) { skipped++; continue; }
      var v = null;
      try { v = storage.getItem(k); } catch (e) { v = null; }
      if (typeof v === 'string') records[k] = v; else skipped++;
    }
    return { records: records, skipped: skipped };
  }

  /* pathname+search をそのまま次ページへ渡す (検証は受け側で行う) */
  function migrateReturnPath() {
    try { return String(location.pathname + location.search); } catch (e) { return '/'; }
  }

  function handoffToReceiver(returnPath) {
    var got = collectMigrateRecords();
    var payload = {
      handoff: MIGRATE.HANDOFF,
      from: ORIGIN,
      at: Date.now(),
      returnPath: typeof returnPath === 'string' ? returnPath : '',
      hadConsent: (function () { try { return storage.getItem('termsAccepted') === 'true'; } catch (e) { return false; } })(),
      records: got.records,
      skipped: got.skipped
    };
    var json = null;
    try { json = JSON.stringify(payload); } catch (e) { json = null; }
    if (!json || json.length > MIGRATE.MAX_NAME_CHARS) {
      // window.name に載らない大きさのときは、設定を空にして「大きすぎた」ことだけ伝える (元データは触らない)
      payload.records = {};
      payload.error = 'too-large';
      try { json = JSON.stringify(payload); } catch (e2) { json = null; }
    }
    if (!json) return false;
    try {
      window.name = json;
      if (window.name !== json) return false;
    } catch (e) { return false; }
    window.location.assign(MIGRATE.RECEIVER);
    return true;
  }

  var MIGRATE_PILL_CSS = [
    '#ls-sync-migrate-pill{position:fixed;right:16px;bottom:calc(96px + env(safe-area-inset-bottom,0px));z-index:2147482000;display:flex;align-items:center;gap:2px;max-width:calc(100vw - 32px);box-sizing:border-box;padding:4px;border-radius:999px;background:rgba(255,255,255,.94);color:#101512;border:1px solid rgba(20,40,30,.12);box-shadow:0 6px 24px rgba(0,0,0,.16);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);font-family:"M PLUS 3","Hiragino Sans","Noto Sans JP",system-ui,-apple-system,sans-serif;font-size:13px;font-weight:400;line-height:1.2;letter-spacing:0;text-align:left;text-transform:none}',
    '#ls-sync-migrate-pill[hidden]{display:none!important}',
    '#ls-sync-migrate-pill .ls-sync-migrate-pill-go{appearance:none;-webkit-appearance:none;border:0;margin:0;padding:9px 14px;min-height:0;border-radius:999px;background:#008d55;color:#fff;font:inherit;font-weight:600;line-height:1.2;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#ls-sync-migrate-pill .ls-sync-migrate-pill-go:hover{background:#007a49}',
    '#ls-sync-migrate-pill .ls-sync-migrate-pill-close{appearance:none;-webkit-appearance:none;border:0;margin:0;padding:0;width:30px;height:30px;flex:0 0 30px;border-radius:50%;background:transparent;color:#55605a;font:inherit;font-size:18px;font-weight:400;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center}',
    '#ls-sync-migrate-pill .ls-sync-migrate-pill-close:hover{background:rgba(0,0,0,.07)}',
    '#ls-sync-migrate-pill button:focus-visible{outline:2px solid #008d55;outline-offset:2px}',
    '@media (prefers-color-scheme:dark){#ls-sync-migrate-pill{background:rgba(28,28,28,.94);color:#f2f5f3;border-color:rgba(255,255,255,.14);box-shadow:0 6px 24px rgba(0,0,0,.5)}#ls-sync-migrate-pill .ls-sync-migrate-pill-go{background:#2fb57e;color:#04160d}#ls-sync-migrate-pill .ls-sync-migrate-pill-go:hover{background:#3cc48c}#ls-sync-migrate-pill .ls-sync-migrate-pill-close{color:#c6cec9}#ls-sync-migrate-pill .ls-sync-migrate-pill-close:hover{background:rgba(255,255,255,.1)}}'
  ].join('\n');

  /* 同意カード (.RedCheck-consent-card) が画面に出ている間は、重なって邪魔にならないよう隠す。
     同意カードが答えられて消えたら自動で表示する。 */
  function watchRedCheckConsent(el) {
    function sync() {
      try {
        var card = document.querySelector('.RedCheck-consent-card');
        el.hidden = !!card;
      } catch (e) {}
    }
    sync();
    try {
      var mo = new MutationObserver(sync);
      mo.observe(document.documentElement || document.body, { childList: true, subtree: true });
    } catch (e) {}
    try { setTimeout(sync, 700); setTimeout(sync, 2000); setTimeout(sync, 4000); } catch (e) {}
  }

  /* search3958.github.io: 小さな移行ボタン (× で __ls_sync_migrate_dismissed に記憶) */
  function mountMigratePill() {
    if (ORIGIN !== MIGRATE.GH_ORIGIN) return;
    if (migrateFlag(MIGRATE.DISMISSED_KEY)) return;
    if (document.getElementById('ls-sync-migrate-pill')) return;
    var style = document.createElement('style');
    style.id = 'ls-sync-migrate-pill-style';
    style.textContent = MIGRATE_PILL_CSS;
    (document.head || document.documentElement).appendChild(style);
    var wrap = document.createElement('div');
    wrap.id = 'ls-sync-migrate-pill';
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', 'ceephi.com への設定移行');
    wrap.setAttribute('data-ls-sync-migrate-pill', '1');
    var go = document.createElement('button');
    go.type = 'button';
    go.id = 'ls-sync-migrate-pill-go';
    go.className = 'ls-sync-migrate-pill-go';
    go.textContent = 'ceephi.com へ設定を移行';
    var close = document.createElement('button');
    close.type = 'button';
    close.id = 'ls-sync-migrate-pill-close';
    close.className = 'ls-sync-migrate-pill-close';
    close.setAttribute('aria-label', '閉じる');
    close.textContent = '×';
    go.addEventListener('click', function () {
      if (!handoffToReceiver(migrateReturnPath())) go.textContent = '移行できませんでした';
    });
    close.addEventListener('click', function () {
      migrateSetFlag(MIGRATE.DISMISSED_KEY);
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
    });
    wrap.appendChild(go);
    wrap.appendChild(close);
    (document.body || document.documentElement).appendChild(wrap);
    watchRedCheckConsent(wrap);
  }

  var MIGRATE_PROMPT_CSS = [
    '#ls-sync-migrate-prompt{position:fixed;right:16px;bottom:calc(96px + env(safe-area-inset-bottom,0px));z-index:2147482000;width:min(360px,calc(100vw - 32px));box-sizing:border-box;margin:0;padding:0;font-family:"M PLUS 3","Hiragino Sans","Noto Sans JP",system-ui,-apple-system,sans-serif;font-size:13px;font-weight:400;line-height:1.6;letter-spacing:0;text-align:left;text-transform:none;color:#101512;animation:ls-sync-migrate-in .22s ease-out both}',
    '#ls-sync-migrate-prompt[hidden]{display:none!important}',
    '#ls-sync-migrate-prompt .ls-sync-migrate-prompt-card{box-sizing:border-box;padding:18px 18px 16px;border-radius:24px;background:#fff;border:1px solid rgba(20,40,30,.08);box-shadow:0 14px 48px rgba(0,0,0,.18)}',
    '#ls-sync-migrate-prompt .ls-sync-migrate-prompt-title{margin:0 0 8px;padding:0;font-size:16px;font-weight:700;line-height:1.45;letter-spacing:-.01em;color:#101512}',
    '#ls-sync-migrate-prompt .ls-sync-migrate-prompt-title code,#ls-sync-migrate-prompt .ls-sync-migrate-prompt-text code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;font-weight:500;padding:1px 5px;border-radius:6px;background:rgba(0,141,85,.08);color:#006f43;overflow-wrap:anywhere}',
    '#ls-sync-migrate-prompt .ls-sync-migrate-prompt-text{margin:0;padding:0;font-size:13px;line-height:1.65;color:#5b6560}',
    '#ls-sync-migrate-prompt .ls-sync-migrate-prompt-actions{display:flex;justify-content:flex-end;gap:8px;margin:14px 0 0;padding:0}',
    '#ls-sync-migrate-prompt button{appearance:none;-webkit-appearance:none;box-sizing:border-box;margin:0;min-height:36px;padding:0 16px;border-radius:999px;font:inherit;font-size:13px;font-weight:600;line-height:1;cursor:pointer;border:1px solid transparent;white-space:nowrap}',
    '#ls-sync-migrate-prompt .ls-sync-migrate-prompt-later{background:#eef1ef;color:#33403a;border-color:rgba(20,40,30,.08)}',
    '#ls-sync-migrate-prompt .ls-sync-migrate-prompt-later:hover{background:#e2e7e4}',
    '#ls-sync-migrate-prompt .ls-sync-migrate-prompt-start{background:#008d55;color:#fff}',
    '#ls-sync-migrate-prompt .ls-sync-migrate-prompt-start:hover{background:#007a49}',
    '#ls-sync-migrate-prompt button:focus-visible{outline:2px solid #008d55;outline-offset:2px}',
    '@media (max-width:520px){#ls-sync-migrate-prompt{left:10px;right:10px;bottom:calc(96px + env(safe-area-inset-bottom,0px));width:auto}}',
    '@media (prefers-color-scheme:dark){#ls-sync-migrate-prompt{color:#f2f5f3}#ls-sync-migrate-prompt .ls-sync-migrate-prompt-card{background:#1c1c1c;border-color:rgba(255,255,255,.12);box-shadow:0 14px 48px rgba(0,0,0,.5)}#ls-sync-migrate-prompt .ls-sync-migrate-prompt-title{color:#f2f5f3}#ls-sync-migrate-prompt .ls-sync-migrate-prompt-text{color:#b9c2bd}#ls-sync-migrate-prompt .ls-sync-migrate-prompt-title code,#ls-sync-migrate-prompt .ls-sync-migrate-prompt-text code{background:rgba(47,181,126,.16);color:#7fe0b4}#ls-sync-migrate-prompt .ls-sync-migrate-prompt-later{background:#2a2f2c;color:#e4e9e6;border-color:rgba(255,255,255,.1)}#ls-sync-migrate-prompt .ls-sync-migrate-prompt-later:hover{background:#343a36}#ls-sync-migrate-prompt .ls-sync-migrate-prompt-start{background:#2fb57e;color:#04160d}#ls-sync-migrate-prompt .ls-sync-migrate-prompt-start:hover{background:#3cc48c}#ls-sync-migrate-prompt button:focus-visible{outline-color:#2fb57e}}',
    '@media (prefers-reduced-motion:reduce){#ls-sync-migrate-prompt{animation:none}}',
    '@keyframes ls-sync-migrate-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}'
  ].join('\n');

  function migrateCodeEl(tag, text) {
    var c = document.createElement(tag);
    c.textContent = text;
    return c;
  }

  /* ceephi.com: 初回だけ「以前 search3958.github.io をご利用でしたか？」の同意ポップアップ */
  function mountMigratePrompt() {
    if (ORIGIN !== MIGRATE.CEEPHI_ORIGIN) return;
    if (migrateFlag(MIGRATE.MIGRATED_KEY) || migrateFlag(MIGRATE.PROMPTED_KEY)) return;
    if (document.getElementById('ls-sync-migrate-prompt')) return;
    var style = document.createElement('style');
    style.id = 'ls-sync-migrate-prompt-style';
    style.textContent = MIGRATE_PROMPT_CSS;
    (document.head || document.documentElement).appendChild(style);

    var wrap = document.createElement('div');
    wrap.id = 'ls-sync-migrate-prompt';
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-modal', 'false');
    wrap.setAttribute('aria-labelledby', 'ls-sync-migrate-prompt-title');
    wrap.setAttribute('aria-describedby', 'ls-sync-migrate-prompt-text');
    wrap.setAttribute('data-ls-sync-migrate-prompt', '1');
    var card = document.createElement('div');
    card.className = 'ls-sync-migrate-prompt-card';
    var title = document.createElement('p');
    title.id = 'ls-sync-migrate-prompt-title';
    title.className = 'ls-sync-migrate-prompt-title';
    title.appendChild(document.createTextNode('以前 '));
    title.appendChild(migrateCodeEl('code', 'search3958.github.io'));
    title.appendChild(document.createTextNode(' をご利用でしたか？'));
    var text = document.createElement('p');
    text.id = 'ls-sync-migrate-prompt-text';
    text.className = 'ls-sync-migrate-prompt-text';
    text.appendChild(document.createTextNode('設定やメモ（'));
    text.appendChild(migrateCodeEl('code', 'localStorage'));
    text.appendChild(document.createTextNode('）を '));
    text.appendChild(migrateCodeEl('code', 'ceephi.com'));
    text.appendChild(document.createTextNode(' に引き継げます。データはこの端末の中だけで移動し、サーバーには送信されません。'));
    var actions = document.createElement('div');
    actions.className = 'ls-sync-migrate-prompt-actions';
    var later = document.createElement('button');
    later.type = 'button';
    later.id = 'ls-sync-migrate-later';
    later.className = 'ls-sync-migrate-prompt-later';
    later.textContent = 'あとで';
    var start = document.createElement('button');
    start.type = 'button';
    start.id = 'ls-sync-migrate-start';
    start.className = 'ls-sync-migrate-prompt-start';
    start.textContent = '移行する';
    later.addEventListener('click', function () {
      migrateSetFlag(MIGRATE.PROMPTED_KEY);
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
    });
    start.addEventListener('click', function () {
      // relay (search3958.github.io/migrate-send.html) で旧ドメインの localStorage を集め、
      // ceephi.com/migrate.html へ戻す。同一タブ・トップレベル遷移のみ。
      window.location.assign(MIGRATE.RELAY + '?return=' + encodeURIComponent(migrateReturnPath()));
    });
    actions.appendChild(later);
    actions.appendChild(start);
    card.appendChild(title);
    card.appendChild(text);
    card.appendChild(actions);
    wrap.appendChild(card);
    (document.body || document.documentElement).appendChild(wrap);
    watchRedCheckConsent(wrap);
  }

  function mountMigrationUi() {
    try { mountMigratePill(); } catch (e) {}
    try { mountMigratePrompt(); } catch (e) {}
  }
  if (document.readyState === 'loading') {
    try { document.addEventListener('DOMContentLoaded', mountMigrationUi, { once: true }); } catch (e) { mountMigrationUi(); }
  } else {
    mountMigrationUi();
  }
})();
