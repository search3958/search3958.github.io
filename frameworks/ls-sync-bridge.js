/*!
 * ls-sync-bridge.js — 相手オリジンの localStorage を読み書きする hidden iframe 側 (v1)
 *
 * ・window.parent (許可オリジンの完全一致のみ) から届いた { ns:'ls-sync', v:1, type:'sync', snap } だけを処理する。
 * ・マージは ls-sync-core.js の非破壊マージのみ。相手がローカルに無いキーを消すことは絶対にない。
 * ・この文書自身はユーザー操作のない iframe なので、ここで起きた変更は「seed (既定値)」扱いにしない
 *   (この iframe のストレージ書き込みはすべて親から来たマージ結果)。
 * ・3rd-party storage partitioning 環境ではこの iframe の localStorage はトップレベルサイトごとに隔離される。
 *   その場合も害はない (隔離されたコピーが同期されるだけ)。document.hasStorageAccess() の結果を親へ返す。
 */
(function () {
  'use strict';

  var core = window.LSSyncCore;
  if (!core) return;

  var NS = 'ls-sync';
  var V = 1;
  var ORIGIN = location.origin;
  var OPTS = { allowTestOrigins: /[?&]ls_sync_test=1(?:&|$)/.test(location.search) };

  if (!core.isAllowedOrigin(ORIGIN, OPTS)) return;
  if (window.parent === window) return; // 埋め込まれた時だけ動く

  var storage;
  try {
    storage = window.localStorage;
    storage.getItem('__ls_sync_probe__');
  } catch (e) { return; }

  var parentOrigin = null; // 最初の正当な message の event.origin から学習する
  var applying = false;
  var stats = { sent: 0, received: 0, appliedRounds: 0, lastError: null };

  function sendSync(hop, ask) {
    if (!parentOrigin) return;
    try {
      var snap = core.readSnapshot(storage);
      window.parent.postMessage({ ns: NS, v: V, type: 'sync', hop: hop | 0, ask: ask ? 1 : 0, snap: snap }, parentOrigin);
      stats.sent++;
    } catch (e) { stats.lastError = String(e && e.message || e); }
  }

  window.addEventListener('message', function (ev) {
    try {
      var d = ev.data;
      if (!d || typeof d !== 'object' || d.ns !== NS || d.v !== V) return;
      if (ev.source !== window.parent) return;             // 親ウィンドウからのみ
      if (!core.isAllowedOrigin(ev.origin, OPTS)) return;   // 許可オリジンの完全一致のみ
      parentOrigin = ev.origin;
      if (d.type === 'hello') { sendSync(0, true); return; }
      if (d.type !== 'sync') return;

      stats.received++;
      var hop = d.hop | 0;
      if (hop > 12) return;

      var remote = core.sanitizeSnapshot(d.snap);
      var merged = core.mergeSnapshots(core.readSnapshot(storage), remote);
      var changed = merged.changes.length > 0 || merged.metaChanged;
      if (changed) {
        applying = true;
        try { core.applyMerged(storage, merged, Date.now()); } finally { applying = false; }
        stats.appliedRounds++;
      }
      if (changed || d.ask) sendSync(hop + 1, false);
    } catch (e) { stats.lastError = String(e && e.message || e); }
  });

  /* 同じオリジンのトップレベルページや別タブが localStorage を変えたら、親へ知らせる。
     書き込み側は「値 → メタ」の順で書くため、storage イベントは少し待ってから読む
     (別プロセスの iframe が書き込み途中の値だけを読んでしまう競合を避ける)。 */
  var storageTimer = null;
  try {
    window.addEventListener('storage', function (ev) {
      try {
        if (ev.storageArea && ev.storageArea !== storage) return;
        if (ev.key === core.META_KEY || ev.key === core.BACKUP_KEY) return;
        if (typeof ev.key === 'string' && core.isDeniedKey(ev.key)) return;
        if (storageTimer) clearTimeout(storageTimer);
        storageTimer = setTimeout(function () { storageTimer = null; sendSync(0, true); }, 90);
      } catch (e) {}
    });
  } catch (e) {}

  /* 挨拶: storage access の状態を返す。許可済みなら requestStorageAccess を一度だけ試す (失敗しても無害)。 */
  function hasAccess() {
    try {
      if (document.hasStorageAccess && typeof document.hasStorageAccess === 'function') {
        return Promise.resolve(document.hasStorageAccess()).then(function (v) { return !!v; }, function () { return null; });
      }
    } catch (e) {}
    return Promise.resolve(null);
  }
  function announce() {
    hasAccess().then(function (has) {
      if (has === false && typeof document.requestStorageAccess === 'function') {
        return Promise.resolve().then(function () { return document.requestStorageAccess(); })
          .then(function () { return hasAccess(); }, function () { return false; });
      }
      return has;
    }).then(function (access) {
      try { window.parent.postMessage({ ns: NS, v: V, type: 'ready', access: access === null ? null : !!access, origin: ORIGIN }, '*'); } catch (e) {}
    }, function () {
      try { window.parent.postMessage({ ns: NS, v: V, type: 'ready', access: null, origin: ORIGIN }, '*'); } catch (e) {}
    });
  }
  announce();

  window.LSSyncBridge = { origin: ORIGIN, stats: stats, snapshot: function () { return core.readSnapshot(storage); } };
})();
