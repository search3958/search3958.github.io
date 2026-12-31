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
    if (origin === 'https://search3958.github.io') return 'https://test.ceephi.com';
    if (origin === 'https://test.ceephi.com' || origin === 'https://mirror.ceephi.com' ||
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
})();
