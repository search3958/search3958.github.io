/*!
 * ls-sync-core.js — Sentaro ⇄ Ceephi 非破壊 localStorage 同期エンジン (pure / dependency-free, v1)
 *
 * 絶対のルール: 既存のユーザーデータを消さない・上書きしない。
 *   - 欠けているキーは「削除」ではない (missing ≠ deleted) → 反対側に必ずコピーされる
 *   - 空・既定値 ("", "[]", "{}", "null", "undefined") は非空の値を上書きしない
 *   - 新しく自動生成された UUID / 既定値 (seed) は確立済みの値を上書きしない
 *   - 削除は tombstone として記録し、より新しい明示的な書き込みがあるときだけ勝つ
 *   - 配列は union (両側の要素を全部残す)、オブジェクトは leaf 単位で深いマージ
 *   - localStorage.clear() は絶対に伝播しない (tombstone を作らない)
 *   - 上書き前に必ずバックアップ (backup ring) へ退避する (ls-sync.js 側で実施)
 *
 * このファイルはブラウザ (window.LSSyncCore) と Node (module.exports) の両方で動く。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LSSyncCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PROTO = 1;
  var META_KEY = '__ls_sync_meta_v1';
  var BACKUP_KEY = '__ls_sync_backup_v1';
  var INTERNAL_PREFIX = '__ls_sync_';
  var BACKUP_MAX_ENTRIES = 40;
  var BACKUP_MAX_CHARS = 100000;

  /* 同期を許可するオリジン (完全一致のみ)。テスト時だけ opts.allowTestOrigins で localhost を足す。 */
  var ALLOWED_ORIGINS = [
    'https://search3958.github.io',
    'https://ceephi.com',
    'https://www.ceephi.com',
    'https://test.ceephi.com',
    'https://mirror.ceephi.com'
  ];

  function isAllowedOrigin(origin, opts) {
    if (typeof origin !== 'string' || !origin) return false;
    origin = origin.toLowerCase();
    if (ALLOWED_ORIGINS.indexOf(origin) !== -1) return true;
    if (opts && opts.allowTestOrigins) {
      return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
    }
    return false;
  }

  /* 同期しないキー (内部・認証・同意・拡張専用) */
  var DENY_EXACT = {
    termsAccepted: 1,                 // 同意はオリジンごとに完結させる (法的に別サイトの同意)
    RedCheck_terms_notice_shown: 1    // 上と同じ理由の通知フラグ
  };
  var DENY_RE = [
    /^__/,                 // __ls_sync_* (内部) / __of8_* (0F8 アカウントキャッシュ・アクセスキー)
    /^artichoke[._]/i,       // Artichoke Account の端末資格情報・状態
    /^sentaro\.artichoke\./i,
    /^zhibox-auth-kind$/i,
    /^ext:/i,              // SaeTab ブラウザ拡張の専用設定
    /(token|secret|passw|credential|cookie|session|oauth|csrf|pkce|api[_-]?key|access[_-]?key)/i
  ];

  function isDeniedKey(key) {
    if (typeof key !== 'string' || key === '') return true;
    if (key.indexOf(INTERNAL_PREFIX) === 0) return true;
    if (Object.prototype.hasOwnProperty.call(DENY_EXACT, key)) return true;
    for (var i = 0; i < DENY_RE.length; i++) {
      if (DENY_RE[i].test(key)) return true;
    }
    return false;
  }

  /* 自動生成されやすい identity キー (uuid / device id 等) */
  var IDENTITY_RE = /(uuid|guid|(device|client|user|anon|installation|visitor)[_-]?id)/i;
  function isIdentityKey(key) {
    return IDENTITY_RE.test(key);
  }

  /* ---------- 小道具 ---------- */

  function hasOwn(o, k) {
    return !!o && Object.prototype.hasOwnProperty.call(o, k);
  }
  function num(n) {
    n = Number(n);
    return isFinite(n) && n > 0 ? n : 0;
  }
  function cmpStr(a, b) {
    a = String(a); b = String(b);
    return a < b ? -1 : a > b ? 1 : 0;
  }
  function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
  }

  /* 空・既定値は上書きしない */
  function isBlankValue(v) {
    if (v === undefined || v === null) return true;
    var s = String(v).trim();
    return s === '' || s === '[]' || s === '{}' || s === 'null' || s === 'undefined' || s === '""';
  }

  function parseValue(v) {
    if (typeof v === 'string') {
      var s = v.trim();
      if (s.length >= 2 && (s.charAt(0) === '[' || s.charAt(0) === '{')) {
        try {
          var j = JSON.parse(s);
          if (Array.isArray(j)) return { kind: 'array', json: j };
          if (isPlainObject(j)) return { kind: 'object', json: j };
        } catch (e) { /* fallthrough */ }
      }
    }
    return { kind: 'primitive', json: null };
  }

  /* ---------- meta 正規化 ---------- */

  function leafStamp(s) {
    // {ts, seed?} or {ts, t?} -> canonical
    if (!s || typeof s !== 'object') return null;
    var o = { ts: num(s.ts) };
    if (s.t) o.t = 1;
    if (s.seed) o.seed = 1;
    return o;
  }
  function canonMap(m) {
    if (!m || typeof m !== 'object') return null;
    var out = {};
    Object.keys(m).sort().forEach(function (k) {
      var c = leafStamp(m[k]);
      if (c) out[k] = c;
    });
    return out;
  }
  function canonFd(m) {
    if (!m || typeof m !== 'object') return null;
    var out = {};
    Object.keys(m).sort().forEach(function (k) { if (num(m[k]) > 0) out[k] = num(m[k]); });
    return out;
  }

  /* KeyMeta を決まった順序・形へ。JSON.stringify 比較を安定させるため。 */
  function canonicalMeta(m) {
    if (!m || typeof m !== 'object') return null;
    var o = { ts: num(m.ts), by: typeof m.by === 'string' ? m.by : '' };
    if (m.seed) o.seed = 1;
    if (m.t) o.t = 1;
    var f = canonMap(m.f); if (f && Object.keys(f).length) o.f = f;
    var fd = canonFd(m.fd); if (fd && Object.keys(fd).length) o.fd = fd;
    var it = canonMap(m.it); if (it && Object.keys(it).length) o.it = it;
    return o;
  }

  /* ---------- 構造 (配列 / オブジェクト) の分解 ---------- */

  /* 配列 → [id, raw] の一覧。重複要素は出現順の連番で区別する。 */
  function itemIdOf(item) {
    if (isPlainObject(item)) {
      var fields = ['id', 'url', 'href', 'slug', 'key', 'value', 'name', 'text', 'q', 'title'];
      for (var i = 0; i < fields.length; i++) {
        var f = fields[i];
        if (hasOwn(item, f) && (typeof item[f] === 'string' || typeof item[f] === 'number')) {
          return 'o.' + f + ':' + String(item[f]);
        }
      }
      return 'j:' + JSON.stringify(item);
    }
    if (item === null || typeof item !== 'object') return 'v:' + String(item);
    return 'j:' + JSON.stringify(item);
  }

  function itemList(arr) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var raw = JSON.stringify(arr[i]);
      var base = itemIdOf(arr[i]);
      var n = seen[base] || 0;
      seen[base] = n + 1;
      out.push({ id: base + '#' + n, raw: raw, val: arr[i] });
    }
    return out;
  }

  function itemMap(arr) {
    var list = itemList(arr);
    var m = new Map();
    list.forEach(function (x) {
      if (!m.has(x.id)) m.set(x.id, x);
    });
    return m;
  }

  /* オブジェクト → path → raw(JSON) の Map と、元の順序の path 配列 */
  function escPath(part) {
    return String(part).replace(/~/g, '~0').replace(/\./g, '~1');
  }
  function unescPath(part) {
    return String(part).replace(/~1/g, '.').replace(/~0/g, '~');
  }
  function flattenObject(obj, prefix, out, order) {
    Object.keys(obj).forEach(function (k) {
      var v = obj[k];
      var p = prefix ? prefix + '.' + escPath(k) : escPath(k);
      if (isPlainObject(v) && Object.keys(v).length > 0) {
        flattenObject(v, p, out, order);
      } else {
        out.set(p, JSON.stringify(v));
        order.push(p);
      }
    });
  }
  function flatten(obj) {
    var out = new Map(), order = [];
    flattenObject(obj, '', out, order);
    return { map: out, order: order };
  }
  function setPath(root, path, rawJson) {
    var parts = path.split('.').map(unescPath);
    var cur = root;
    for (var i = 0; i < parts.length - 1; i++) {
      var k = parts[i];
      if (!isPlainObject(cur[k])) cur[k] = {};
      cur = cur[k];
    }
    cur[parts[parts.length - 1]] = JSON.parse(rawJson);
  }

  /* ---------- 競合の解決 (1 つの値・1 つの leaf・1 つの item 共通) ---------- */
  /*
   * a / b: {ts, by, seed, raw}
   * ルール:
   *   1) seed (読み込み時に自動生成された既定値) は非 seed に負ける
   *   2) identity キー: 確立済みは「古い方」(作成時刻が早い方) を残す
   *   3) 両方 seed: 古い方を残す (確立済みの既定値を優先)
   *   4) それ以外: 新しい ts が勝つ / 同 ts は by → raw の辞書順で決定的に
   */
  function resolveConflict(key, a, b) {
    if (a.raw === b.raw) return null; // 同じ
    if (a.seed && !b.seed) return b;
    if (b.seed && !a.seed) return a;
    if (a.seed && b.seed) {
      if (a.ts !== b.ts) return a.ts < b.ts ? a : b;
      return cmpStr(a.raw, b.raw) <= 0 ? a : b;
    }
    if (isIdentityKey(key)) {
      if (a.ts !== b.ts) return a.ts < b.ts ? a : b;
      if (a.by !== b.by) return cmpStr(a.by, b.by) >= 0 ? a : b;
      return cmpStr(a.raw, b.raw) >= 0 ? a : b;
    }
    if (a.ts !== b.ts) return a.ts > b.ts ? a : b;
    if (a.by !== b.by) return cmpStr(a.by, b.by) >= 0 ? a : b;
    return cmpStr(a.raw, b.raw) >= 0 ? a : b;
  }

  /* ---------- 配列の union マージ ---------- */

  function mergeArrays(key, aArr, bArr, am, bm, aMeta, bMeta) {
    // aMeta/bMeta: {ts, by} (キー全体のメタ)
    var aIt = (am && am.it) || {};
    var bIt = (bm && bm.it) || {};
    var aMap = itemMap(aArr);
    var bMap = itemMap(bArr);

    var ids = new Set();
    aMap.forEach(function (_, id) { ids.add(id); });
    bMap.forEach(function (_, id) { ids.add(id); });
    Object.keys(aIt).forEach(function (id) { ids.add(id); });
    Object.keys(bIt).forEach(function (id) { ids.add(id); });

    var kept = new Map();   // id -> {val, ts}
    var outIt = {};         // id -> {ts, seed?} | {ts, t:1}

    ids.forEach(function (id) {
      var a = aMap.get(id) || null;
      var b = bMap.get(id) || null;
      var ae = aIt[id] || null;
      var be = bIt[id] || null;
      var aDead = ae && ae.t ? num(ae.ts) : 0;
      var bDead = be && be.t ? num(be.ts) : 0;
      var deadTs = Math.max(aDead, bDead);

      var aInfo = a ? { ts: (ae && !ae.t) ? num(ae.ts) : 0, by: aMeta.by, seed: !!(ae && ae.seed && !ae.t), raw: a.raw } : null;
      var bInfo = b ? { ts: (be && !be.t) ? num(be.ts) : 0, by: bMeta.by, seed: !!(be && be.seed && !be.t), raw: b.raw } : null;

      var winTs, winSeed, src;
      if (aInfo && bInfo) {
        if (aInfo.raw === bInfo.raw) {
          // 同じ内容: ts は大きい方、seed は両方 seed のときだけ (決定的)
          winTs = Math.max(aInfo.ts, bInfo.ts);
          winSeed = aInfo.seed && bInfo.seed;
          src = a;
        } else {
          var w = resolveConflict(key, aInfo, bInfo);
          winTs = w.ts; winSeed = w.seed;
          src = (w === bInfo) ? b : a;
        }
      } else if (aInfo) {
        winTs = aInfo.ts; winSeed = aInfo.seed; src = a;
      } else if (bInfo) {
        winTs = bInfo.ts; winSeed = bInfo.seed; src = b;
      } else {
        // 値はどちらにも無い (tombstone のみ残っている)
        if (deadTs > 0) outIt[id] = { ts: deadTs, t: 1 };
        return;
      }

      if (deadTs > 0 && deadTs > winTs) {
        outIt[id] = { ts: deadTs, t: 1 };
        return;
      }
      kept.set(id, { val: src.val });

      var stamp = { ts: winTs };
      if (winSeed) stamp.seed = 1;
      outIt[id] = stamp;
    });

    // 順序: 新しく更新された側を主 (プライマリ) とし、その順序 → もう片方の残り
    var cmp = compareStamp(aMeta, bMeta);
    var primaryArr, otherArr, primaryMap, otherMap;
    if (cmp > 0) { primaryArr = aArr; otherArr = bArr; primaryMap = aMap; otherMap = bMap; }
    else if (cmp < 0) { primaryArr = bArr; otherArr = aArr; primaryMap = bMap; otherMap = aMap; }
    else {
      // 完全な同着: 内容の辞書順で決定的に
      if (cmpStr(JSON.stringify(aArr), JSON.stringify(bArr)) >= 0) {
        primaryArr = aArr; otherArr = bArr; primaryMap = aMap; otherMap = bMap;
      } else {
        primaryArr = bArr; otherArr = aArr; primaryMap = bMap; otherMap = aMap;
      }
    }
    var outIds = [], seenOut = new Set();
    itemList(primaryArr).forEach(function (x) { if (kept.has(x.id) && !seenOut.has(x.id)) { seenOut.add(x.id); outIds.push(x.id); } });
    itemList(otherArr).forEach(function (x) { if (kept.has(x.id) && !seenOut.has(x.id)) { seenOut.add(x.id); outIds.push(x.id); } });
    // 念のため: kept にあるが順序配列に無いもの (起きないはず) を追加
    kept.forEach(function (_, id) { if (!seenOut.has(id)) { seenOut.add(id); outIds.push(id); } });

    var outArr = outIds.map(function (id) { return kept.get(id).val; });

    var winMeta = cmp >= 0 ? aMeta : bMeta;
    var outMeta = { ts: winMeta.ts, by: winMeta.by, it: outIt };
    return { value: outArr, meta: outMeta };
  }

  /* ---------- オブジェクトの deep merge (leaf 単位 LWW) ---------- */

  function mergeObjects(key, aObj, bObj, am, bm, aMeta, bMeta) {
    var aF = flatten(aObj), bF = flatten(bObj);
    var af = (am && am.f) || {}, bf = (bm && bm.f) || {};
    var afd = (am && am.fd) || {}, bfd = (bm && bm.fd) || {};

    var paths = new Set();
    aF.order.forEach(function (p) { paths.add(p); });
    bF.order.forEach(function (p) { paths.add(p); });

    var kept = new Map(); // path -> {raw, ts, seed}
    var outF = {}, outFd = {};

    paths.forEach(function (p) {
      var aHas = aF.map.has(p), bHas = bF.map.has(p);
      var aStamp = aHas ? af[p] : null, bStamp = bHas ? bf[p] : null;
      var aDead = num(afd[p]), bDead = num(bfd[p]);
      var deadTs = Math.max(aDead, bDead);

      var aInfo = aHas ? { ts: num(aStamp && aStamp.ts), by: aMeta.by, seed: !!(aStamp && aStamp.seed), raw: aF.map.get(p) } : null;
      var bInfo = bHas ? { ts: num(bStamp && bStamp.ts), by: bMeta.by, seed: !!(bStamp && bStamp.seed), raw: bF.map.get(p) } : null;

      var wTs, wSeed, wRaw;
      if (aInfo && bInfo) {
        if (aInfo.raw === bInfo.raw) {
          wTs = Math.max(aInfo.ts, bInfo.ts);
          wSeed = aInfo.seed && bInfo.seed;
          wRaw = aInfo.raw;
        } else {
          var w = resolveConflict(key + '.' + p, aInfo, bInfo);
          wTs = w.ts; wSeed = w.seed; wRaw = w.raw;
        }
      } else if (aInfo) { wTs = aInfo.ts; wSeed = aInfo.seed; wRaw = aInfo.raw; }
      else if (bInfo) { wTs = bInfo.ts; wSeed = bInfo.seed; wRaw = bInfo.raw; }
      else { if (deadTs > 0) outFd[p] = deadTs; return; }

      if (deadTs > 0 && deadTs > wTs) { outFd[p] = deadTs; return; }
      kept.set(p, { raw: wRaw, ts: wTs, seed: wSeed });
    });

    // 順序: 新しく更新された側の順序を主にする
    var cmp = compareStamp(aMeta, bMeta);
    var primaryOrder, otherOrder;
    if (cmp > 0) { primaryOrder = aF.order; otherOrder = bF.order; }
    else if (cmp < 0) { primaryOrder = bF.order; otherOrder = aF.order; }
    else if (cmpStr(JSON.stringify(aObj), JSON.stringify(bObj)) >= 0) { primaryOrder = aF.order; otherOrder = bF.order; }
    else { primaryOrder = bF.order; otherOrder = aF.order; }

    var order = [], seen = new Set();
    primaryOrder.concat(otherOrder).forEach(function (p) {
      if (kept.has(p) && !seen.has(p)) { seen.add(p); order.push(p); }
    });

    // 再構築: 祖先が primitive leaf のときは子 path を無視
    var outObj = {};
    order.forEach(function (p) {
      var segs = p.split('.');
      var ancestorLeaf = false;
      for (var i = 1; i < segs.length; i++) {
        if (kept.has(segs.slice(0, i).join('.'))) { ancestorLeaf = true; break; }
      }
      if (ancestorLeaf) return;
      var k = kept.get(p);
      setPath(outObj, p, k.raw);
      outF[p] = k.seed ? { ts: k.ts, seed: 1 } : { ts: k.ts };
    });

    var winMeta = cmp >= 0 ? aMeta : bMeta;
    var outMeta = { ts: winMeta.ts, by: winMeta.by, f: outF };
    if (Object.keys(outFd).length) outMeta.fd = outFd;
    return { value: outObj, meta: outMeta };
  }

  /* compareStamp: >0 → a が新しい, <0 → b が新しい, 0 → 同着 */
  function compareStamp(a, b) {
    if (a.ts !== b.ts) return a.ts > b.ts ? 1 : -1;
    if (a.by !== b.by) return cmpStr(a.by, b.by) >= 0 ? 1 : -1;
    return 0;
  }

  /* ---------- 1 キーのマージ ---------- */

  function valueMetaFrom(m, ts, by) {
    var o = { ts: ts, by: by };
    if (m && m.seed) o.seed = 1;
    if (m && m.f) o.f = m.f;
    if (m && m.fd) o.fd = m.fd;
    if (m && m.it) o.it = m.it;
    return o;
  }

  function mergeEntry(key, av, am, bv, bm) {
    var aHas = av !== undefined, bHas = bv !== undefined;
    am = am || null; bm = bm || null;

    var aDeadTs = (am && am.t) ? num(am.ts) : 0;
    var bDeadTs = (bm && bm.t) ? num(bm.ts) : 0;
    var deadTs = Math.max(aDeadTs, bDeadTs);
    var deadBy = aDeadTs >= bDeadTs && aDeadTs > 0 ? (am.by || '') : (bDeadTs > 0 ? (bm.by || '') : '');

    var aTs = aHas ? ((am && !am.t) ? num(am.ts) : 0) : 0;
    var bTs = bHas ? ((bm && !bm.t) ? num(bm.ts) : 0) : 0;
    var aBy = (am && !am.t) ? (am.by || '') : '';
    var bBy = (bm && !bm.t) ? (bm.by || '') : '';

    if (!aHas && !bHas) {
      if (deadTs > 0) return { value: undefined, meta: { ts: deadTs, by: deadBy, t: 1 } };
      return { value: undefined, meta: null };
    }

    if (aHas !== bHas) {
      var v = aHas ? av : bv;
      var m = aHas ? am : bm;
      var vTs = aHas ? aTs : bTs;
      var vBy = aHas ? aBy : bBy;
      if (deadTs > 0 && deadTs > vTs) {
        return { value: undefined, meta: { ts: deadTs, by: deadBy, t: 1 } };
      }
      return { value: v, meta: canonicalMeta(valueMetaFrom(m, vTs, vBy)) };
    }

    // 両側に値がある
    if (deadTs > 0 && deadTs > Math.max(aTs, bTs)) {
      return { value: undefined, meta: { ts: deadTs, by: deadBy, t: 1 } };
    }

    var ka = parseValue(av), kb = parseValue(bv);

    if (ka.kind === 'array' && kb.kind === 'array') {
      var arr = mergeArrays(key, ka.json, kb.json, am, bm, { ts: aTs, by: aBy }, { ts: bTs, by: bBy });
      return { value: JSON.stringify(arr.value), meta: canonicalMeta(arr.meta) };
    }
    if (ka.kind === 'object' && kb.kind === 'object') {
      var obj = mergeObjects(key, ka.json, kb.json, am, bm, { ts: aTs, by: aBy }, { ts: bTs, by: bBy });
      return { value: JSON.stringify(obj.value), meta: canonicalMeta(obj.meta) };
    }

    // スカラー (または構造/非構造の混在)
    if (av === bv) {
      // 同じ値: meta を決定的にそろえる (ts, by が同じなら canonical JSON の大きい方)
      var ca = canonicalMeta(valueMetaFrom(am, aTs, aBy));
      var cb = canonicalMeta(valueMetaFrom(bm, bTs, bBy));
      var cm = compareStamp({ ts: aTs, by: aBy }, { ts: bTs, by: bBy });
      var chosen;
      if (cm > 0) chosen = ca; else if (cm < 0) chosen = cb;
      else chosen = cmpStr(JSON.stringify(ca), JSON.stringify(cb)) >= 0 ? ca : cb;
      return { value: av, meta: chosen };
    }

    var aBlank = isBlankValue(av), bBlank = isBlankValue(bv);
    if (aBlank && !bBlank) return { value: bv, meta: canonicalMeta(valueMetaFrom(bm, bTs, bBy)) };
    if (!aBlank && bBlank) return { value: av, meta: canonicalMeta(valueMetaFrom(am, aTs, aBy)) };

    var aInfo = { ts: aTs, by: aBy, seed: !!(am && am.seed), raw: av };
    var bInfo = { ts: bTs, by: bBy, seed: !!(bm && bm.seed), raw: bv };
    var win = resolveConflict(key, aInfo, bInfo) || aInfo;
    var wm = (win === bInfo) ? bm : am;
    return { value: win.raw, meta: canonicalMeta(valueMetaFrom(wm, win.ts, win.by)) };
  }

  /* ---------- スナップショット全体のマージ ---------- */

  /*
   * local / remote: { records: {key: string}, meta: {key: KeyMeta} }
   * 戻り値: { records, meta, changes:[{key, action:'set'|'remove', prev}], metaChanged:boolean }
   * どちらの順で呼んでも同じ records になる (対称・決定的)。
   */
  function mergeSnapshots(local, remote) {
    local = local || {}; remote = remote || {};
    var lr = local.records || {}, rr = remote.records || {};
    var lm = local.meta || {}, rm = remote.meta || {};

    var keys = Object.create(null);
    [lr, rr, lm, rm].forEach(function (o) {
      Object.keys(o).forEach(function (k) { keys[k] = 1; });
    });

    var out = { records: {}, meta: {}, changes: [], metaChanged: false };
    Object.keys(keys).sort().forEach(function (k) {
      if (isDeniedKey(k)) return;
      var lv = hasOwn(lr, k) ? lr[k] : undefined;
      var rv = hasOwn(rr, k) ? rr[k] : undefined;
      var lme = hasOwn(lm, k) ? canonicalMeta(lm[k]) : null;
      var rme = hasOwn(rm, k) ? canonicalMeta(rm[k]) : null;

      var res = mergeEntry(k, lv, lme, rv, rme);
      var mergedHas = res.value !== undefined;
      var localHas = lv !== undefined;

      if (mergedHas) out.records[k] = res.value;
      var outMe = res.meta ? canonicalMeta(res.meta) : null;
      if (outMe) out.meta[k] = outMe;

      var valueChanged = (localHas !== mergedHas) || (mergedHas && lv !== res.value);
      if (valueChanged) out.changes.push({ key: k, action: mergedHas ? 'set' : 'remove', prev: lv });

      var a = JSON.stringify(lme), b = JSON.stringify(outMe);
      if (a !== b) out.metaChanged = true;
    });

    return out;
  }

  /* ---------- ローカル書き込み → meta 更新 ---------- */

  /* 配列の item メタを差分更新 */
  function nextItemMeta(prevIt, oldArr, newArr, ts, seed) {
    var it = {};
    if (prevIt) Object.keys(prevIt).forEach(function (id) { it[id] = leafStamp(prevIt[id]); });
    var oldMap = oldArr ? itemMap(oldArr) : new Map();
    var newMap = itemMap(newArr);
    newMap.forEach(function (x, id) {
      var old = oldMap.get(id);
      if (old && old.raw === x.raw) return; // 変化なし → 前のスタンプのまま
      it[id] = seed ? { ts: ts, seed: 1 } : { ts: ts };
    });
    oldMap.forEach(function (x, id) {
      if (!newMap.has(id)) it[id] = { ts: ts, t: 1 };
    });
    return it;
  }

  function nextFieldMeta(prevF, prevFd, oldObj, newObj, ts, seed) {
    var f = {}, fd = {};
    if (prevF) Object.keys(prevF).forEach(function (p) { f[p] = leafStamp(prevF[p]); });
    if (prevFd) Object.keys(prevFd).forEach(function (p) { if (num(prevFd[p]) > 0) fd[p] = num(prevFd[p]); });
    var oldF = oldObj ? flatten(oldObj).map : new Map();
    var newF = flatten(newObj).map;
    newF.forEach(function (raw, p) {
      if (oldF.has(p) && oldF.get(p) === raw) {
        if (!f[p]) f[p] = { ts: 0 };
      } else {
        f[p] = seed ? { ts: ts, seed: 1 } : { ts: ts };
        delete fd[p];
      }
    });
    oldF.forEach(function (raw, p) {
      if (!newF.has(p)) { delete f[p]; fd[p] = ts; }
    });
    return { f: f, fd: fd };
  }

  /*
   * ローカルで setItem が起きたときの新しい KeyMeta。
   * oldRaw: 変更前の値 (無ければ null/undefined)
   */
  function nextMetaOnSet(prevMeta, key, oldRaw, newRaw, ts, origin, seed) {
    ts = num(ts) || Date.now();
    var base = { ts: ts, by: origin };
    if (seed) base.seed = 1;
    var newP = parseValue(newRaw);
    var oldP = oldRaw === undefined || oldRaw === null ? null : parseValue(oldRaw);

    if (newP.kind === 'array') {
      var oldArr = oldP && oldP.kind === 'array' ? oldP.json : null;
      base.it = nextItemMeta(prevMeta && prevMeta.it, oldArr, newP.json, ts, seed);
    } else if (newP.kind === 'object') {
      var oldObj = oldP && oldP.kind === 'object' ? oldP.json : null;
      var fm = nextFieldMeta(prevMeta && prevMeta.f, prevMeta && prevMeta.fd, oldObj, newP.json, ts, seed);
      base.f = fm.f;
      if (Object.keys(fm.fd).length) base.fd = fm.fd;
    }
    return canonicalMeta(base);
  }

  /* removeItem のときの新しい KeyMeta (明示的な tombstone) */
  function nextMetaOnRemove(ts, origin) {
    return { ts: num(ts) || Date.now(), by: origin, t: 1 };
  }

  /* 初回: いま localStorage にあるキーを「古い (ts=0)」として登録する */
  function initMeta(records, origin) {
    var meta = {};
    Object.keys(records).forEach(function (k) {
      if (isDeniedKey(k)) return;
      meta[k] = { ts: 0, by: origin };
    });
    return meta;
  }

  /* バックアップリングへ 1 件追加 (上限付き) */
  function pushBackup(backup, key, value, ts, reason) {
    backup = backup && typeof backup === 'object' ? backup : {};
    var items = Array.isArray(backup.items) ? backup.items.slice() : [];
    if (value === undefined || value === null) return backup;
    value = String(value);
    // 直近と同じ (key,value) の連続重複は積まない
    for (var i = items.length - 1; i >= 0; i--) {
      if (items[i].k === key && items[i].v === value) return backup;
    }
    items.push({ k: key, v: value, ts: ts, reason: reason || 'merge' });
    while (items.length > BACKUP_MAX_ENTRIES) items.shift();
    var total = 0;
    for (var j = items.length - 1; j >= 0; j--) {
      total += String(items[j].v).length;
      if (total > BACKUP_MAX_CHARS) { items = items.slice(j + 1); break; }
    }
    return { v: 1, items: items };
  }

  /* ---------- IO ヘルパ (実際の Storage でもモックでも動く) ---------- */

  function isDangerousKey(k) {
    return k === '__proto__' || k === 'constructor' || k === 'prototype';
  }

  /* localStorage にある同期対象キーを全部読む */
  function readRecords(storage) {
    var records = {};
    var n = 0;
    try { n = storage.length | 0; } catch (e) { return records; }
    for (var i = 0; i < n; i++) {
      var k = null;
      try { k = storage.key(i); } catch (e) { k = null; }
      if (typeof k !== 'string' || k === '') continue;
      if (isDangerousKey(k) || isDeniedKey(k)) continue;
      var v = null;
      try { v = storage.getItem(k); } catch (e) { v = null; }
      if (typeof v === 'string') records[k] = v;
    }
    return records;
  }

  function readMeta(storage) {
    var raw = null;
    try { raw = storage.getItem(META_KEY); } catch (e) { raw = null; }
    if (!raw) return {};
    var parsed;
    try { parsed = JSON.parse(raw); } catch (e) { return {}; }
    if (!parsed || typeof parsed !== 'object') return {};
    var meta = {};
    Object.keys(parsed).forEach(function (k) {
      if (isDangerousKey(k) || isDeniedKey(k)) return;
      var cm = canonicalMeta(parsed[k]);
      if (cm) meta[k] = cm;
    });
    return meta;
  }

  function writeMeta(storage, meta) {
    try { storage.setItem(META_KEY, JSON.stringify(meta || {})); return true; } catch (e) { return false; }
  }

  function readSnapshot(storage) {
    return { records: readRecords(storage), meta: readMeta(storage) };
  }

  function readBackup(storage) {
    var raw = null;
    try { raw = storage.getItem(BACKUP_KEY); } catch (e) { raw = null; }
    if (!raw) return { v: 1, items: [] };
    try {
      var b = JSON.parse(raw);
      if (b && Array.isArray(b.items)) return { v: 1, items: b.items };
    } catch (e) { /* ignore */ }
    return { v: 1, items: [] };
  }

  function writeBackup(storage, b) {
    try { storage.setItem(BACKUP_KEY, JSON.stringify(b)); return true; } catch (e) { return false; }
  }

  /* 上書き・削除の前に、いまのローカル値をバックアップリングへ退避する */
  function applyMerged(storage, merged, nowTs) {
    var res = { applied: 0, removed: 0, backedUp: 0, errors: [] };
    var changes = (merged && merged.changes) || [];
    var backup = null;
    var backupDirty = false;
    for (var i = 0; i < changes.length; i++) {
      var ch = changes[i];
      if (ch.action === 'set') {
        var next = merged.records[ch.key];
        if (typeof next !== 'string') continue;
        if (ch.prev !== undefined && ch.prev !== null && !isBlankValue(ch.prev)) {
          if (!backup) backup = readBackup(storage);
          var nb = pushBackup(backup, ch.key, ch.prev, nowTs || Date.now(), 'sync-overwrite');
          if (nb !== backup) { backup = nb; backupDirty = true; res.backedUp++; }
        }
        try { storage.setItem(ch.key, next); res.applied++; } catch (e) { res.errors.push(ch.key); }
      } else if (ch.action === 'remove') {
        if (ch.prev !== undefined && ch.prev !== null && !isBlankValue(ch.prev)) {
          if (!backup) backup = readBackup(storage);
          var nb2 = pushBackup(backup, ch.key, ch.prev, nowTs || Date.now(), 'sync-remove');
          if (nb2 !== backup) { backup = nb2; backupDirty = true; res.backedUp++; }
        }
        try { storage.removeItem(ch.key); res.removed++; } catch (e) { res.errors.push(ch.key); }
      }
    }
    if (backupDirty && backup) writeBackup(storage, backup);
    if (merged && merged.metaChanged) writeMeta(storage, merged.meta);
    return res;
  }

  /* 受信したスナップショットの形を検証する (不正・巨大すぎるものは捨てる) */
  function sanitizeSnapshot(s) {
    var out = { records: {}, meta: {} };
    if (!s || typeof s !== 'object') return out;
    var r = s.records;
    if (r && typeof r === 'object') {
      var ks = Object.keys(r);
      if (ks.length > 5000) ks = ks.slice(0, 5000);
      ks.forEach(function (k) {
        if (isDangerousKey(k) || isDeniedKey(k)) return;
        if (typeof r[k] === 'string') out.records[k] = r[k];
      });
    }
    var m = s.meta;
    if (m && typeof m === 'object') {
      Object.keys(m).forEach(function (k) {
        if (isDangerousKey(k) || isDeniedKey(k)) return;
        var cm = canonicalMeta(m[k]);
        if (cm) out.meta[k] = cm;
      });
    }
    return out;
  }

  return {
    PROTO: PROTO,
    META_KEY: META_KEY,
    BACKUP_KEY: BACKUP_KEY,
    INTERNAL_PREFIX: INTERNAL_PREFIX,
    ALLOWED_ORIGINS: ALLOWED_ORIGINS,
    isAllowedOrigin: isAllowedOrigin,
    isDeniedKey: isDeniedKey,
    isIdentityKey: isIdentityKey,
    isBlankValue: isBlankValue,
    parseValue: parseValue,
    canonicalMeta: canonicalMeta,
    resolveConflict: resolveConflict,
    mergeEntry: mergeEntry,
    mergeSnapshots: mergeSnapshots,
    nextMetaOnSet: nextMetaOnSet,
    nextMetaOnRemove: nextMetaOnRemove,
    initMeta: initMeta,
    pushBackup: pushBackup,
    readRecords: readRecords,
    readMeta: readMeta,
    writeMeta: writeMeta,
    readSnapshot: readSnapshot,
    readBackup: readBackup,
    writeBackup: writeBackup,
    applyMerged: applyMerged,
    sanitizeSnapshot: sanitizeSnapshot,
    _internal: {
      itemList: itemList, itemMap: itemMap, flatten: flatten,
      compareStamp: compareStamp, canonStr: function (m) { return JSON.stringify(canonicalMeta(m)); }
    }
  };
});
