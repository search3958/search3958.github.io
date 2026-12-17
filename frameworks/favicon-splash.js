/*!
 * favicon-splash.js — 1 本で使える「読み込み中のファビコン表示」オーバーレイ
 * ---------------------------------------------------------------------------
 * ページの <link rel="icon"> からファビコンを自動で取得し、読み込みが終わるまで
 * 画面中央に Gmail の読み込み画面のようなスピナー付きで表示する。準備ができると
 * 滑らかにフェードアウトして DOM から片付く。mosaicboard には依存しない。
 *
 * 使い方（<head> の <link rel="icon"> より後に、同期スクリプトとして置く）:
 *
 *   <link rel="icon" href="icon.svg">
 *   <script src="/frameworks/favicon-splash.js"></script>
 *
 * mosaicboard アプリのように非同期で描画するページ:
 *
 *   <script src="/frameworks/favicon-splash.js"
 *           data-root="#app-root"          ← 初回描画を待つ要素（既定 #app-root）
 *           data-bg="#F1F3F4"              ← オーバーレイの背景色（既定 #ffffff）
 *           data-event="mosaicboard:ready" ← 追加で待つカスタムイベント（空白区切り）
 *           data-timeout="12000"           ← 安全弁。この ms で必ず消える
 *           data-min="320"                 ← 最低表示時間（ちらつき防止）
 *           data-fade="300"                ← フェードアウトの長さ
 *           data-icon="icon.svg"           ← ファビコンの明示指定（省略時は自動取得）
 *           data-accent="#1a73e8"          ← スピナーの色
 *           data-label="読み込み中"        ← 読み上げ用ラベル
 *           data-lock="false"              ← 表示中のスクロール固定をやめる
 *           data-theme="dark"              ← ダーク背景用の色調整（dark / light / auto）
 *           ></script>
 *
 * 消えるきっかけ（最初に成立したもの）:
 *   - カスタムイベント（既定: mosaicboard:ready / page:ready / splash:ready）
 *   - data-root の要素に最初の子が描画されたこと（初回ウィンドウ描画の検知）
 *   - <body data-ready> が付いたこと
 *   - DOMContentLoaded / window の load
 *   - data-timeout の安全弁
 *
 * 手動で消す / 出し直す:
 *   window.FaviconSplash.finish();   // 即座にフェードアウト
 *   window.FaviconSplash.show();     // もう一度表示（SPA の画面遷移など）
 *   window.FaviconSplash.visible     // 表示中かどうか
 *
 * 消えたあと window に 'favicon-splash:done' イベントが飛ぶ。
 * 失敗してもページの表示は一切ブロックしない（オーバーレイを外して終わる）。
 * ---------------------------------------------------------------------------
 */
(function (global, document) {
  'use strict';

  var NS = 'favicon-splash';
  if (global.FaviconSplash && global.FaviconSplash.__ns === NS) return;

  /* --- 設定（<script data-*> から） ---------------------------------- */
  var script = document.currentScript || (function () {
    var tags = document.getElementsByTagName('script');
    for (var i = tags.length - 1; i >= 0; i -= 1) {
      if (/favicon-splash(\.min)?\.js(\?|$)/.test(tags[i].src || '')) return tags[i];
    }
    return null;
  })();

  function attr(name, fallback) {
    if (!script) return fallback;
    var value = script.getAttribute('data-' + name);
    return value === null || value === '' ? fallback : value;
  }
  function num(name, fallback) {
    var value = parseInt(attr(name, ''), 10);
    return isFinite(value) && value >= 0 ? value : fallback;
  }
  function bool(name, fallback) {
    var value = attr(name, '');
    if (!value) return fallback;
    return !/^(false|0|off|no)$/i.test(value);
  }

  var CONFIG = {
    bg: attr('bg', '#ffffff'),
    icon: attr('icon', ''),
    accent: attr('accent', '#1a73e8'),
    size: num('size', 48),
    ring: num('ring', 96),
    timeout: num('timeout', 12000),
    min: num('min', 320),
    fade: num('fade', 300),
    root: attr('root', '#app-root'),
    events: ('mosaicboard:ready page:ready splash:ready ' + attr('event', '')).trim(),
    label: attr('label', 'Loading'),
    lock: bool('lock', true),
    theme: attr('theme', '')
  };

  var reducedMotion = false;
  try {
    reducedMotion = !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (error) { /* ignore */ }

  var startedAt = Date.now();
  var finished = false;
  var overlay = null;
  var iconNode = null;
  var glyphNode = null;
  var fadeTimer = null;
  var minTimer = null;
  var rootObserver = null;
  var bodyObserver = null;
  var timeouts = [];

  /* --- ファビコンの取得 ---------------------------------------------- */
  // <svg> には hidden プロパティが無いので、属性で出し入れする。
  function setHidden(node, hidden) {
    if (!node) return;
    if (hidden) node.setAttribute('hidden', '');
    else node.removeAttribute('hidden');
  }

  function iconCandidates() {
    var list = [];
    if (CONFIG.icon) list.push(CONFIG.icon);
    try {
      var links = document.querySelectorAll('link[rel~="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"], link[rel="apple-touch-icon-precomposed"], link[rel="mask-icon"]');
      var scored = [];
      for (var i = 0; i < links.length; i += 1) {
        var link = links[i];
        var href = link.getAttribute('href');
        if (!href) continue;
        var rel = (link.getAttribute('rel') || '').toLowerCase();
        var type = (link.getAttribute('type') || '').toLowerCase();
        var sizes = link.getAttribute('sizes') || '';
        var area = 0;
        var match = /(\d+)x(\d+)/.exec(sizes);
        if (match) area = parseInt(match[1], 10) * parseInt(match[2], 10);
        var score = area;
        if (type.indexOf('svg') !== -1 || /\.svg(\?|#|$)/i.test(href)) score += 1000000;
        if (rel.indexOf('apple-touch-icon') !== -1) score += 500000;
        if (rel.indexOf('mask-icon') !== -1) score -= 100000;
        scored.push({ href: href, score: score, order: i });
      }
      scored.sort(function (a, b) { return b.score - a.score || a.order - b.order; });
      for (var j = 0; j < scored.length; j += 1) list.push(scored[j].href);
    } catch (error) { /* ignore */ }
    list.push('/favicon.ico');
    return list;
  }

  function loadIcon() {
    if (!iconNode) return;
    var candidates = iconCandidates();
    var index = 0;

    function showGlyph() {
      if (!iconNode) return;
      iconNode.removeAttribute('src');
      setHidden(iconNode, true);
      setHidden(glyphNode, false);
    }

    function attempt() {
      if (index >= candidates.length) return showGlyph();
      var candidate = candidates[index];
      index += 1;
      var resolved;
      try {
        resolved = new URL(candidate, document.baseURI).href;
      } catch (error) {
        return attempt();
      }
      iconNode.onload = function () {
        setHidden(iconNode, false);
        setHidden(glyphNode, true);
        iconNode.classList.add('is-loaded');
      };
      iconNode.onerror = function () { attempt(); };
      iconNode.src = resolved;
    }

    attempt();
  }

  /* --- オーバーレイの組み立て ---------------------------------------- */
  function injectStyle() {
    if (document.getElementById(NS + '-style')) return;
    var style = document.createElement('style');
    style.id = NS + '-style';
    style.textContent =
      '@keyframes fspl-rotate{to{transform:rotate(360deg)}}' +
      '@keyframes fspl-dash{0%{stroke-dasharray:26,150;stroke-dashoffset:0}50%{stroke-dasharray:96,150;stroke-dashoffset:-36}100%{stroke-dasharray:26,150;stroke-dashoffset:-132}}' +
      '@keyframes fspl-breathe{from{opacity:.55;transform:scale(.94)}to{opacity:1;transform:scale(1.06)}}' +
      '.fspl{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;' +
        'margin:0;padding:0;border:0;width:100%;height:100%;max-width:none;max-height:none;' +
        'background:var(--fspl-bg,#fff);opacity:1;transition:opacity var(--fspl-fade,300ms) cubic-bezier(.22,1,.36,1);' +
        '-webkit-tap-highlight-color:transparent;isolation:isolate;contain:layout style paint}' +
      '.fspl::backdrop{background:var(--fspl-bg,#fff)}' +
      '.fspl.is-done{opacity:0;pointer-events:none}' +
      '.fspl-mark{position:relative;display:grid;place-items:center;' +
        'width:var(--fspl-ring,92px);height:var(--fspl-ring,92px)}' +
      '.fspl-halo{position:absolute;width:82%;height:82%;border-radius:50%;' +
        'background:radial-gradient(circle,var(--fspl-halo,rgba(26,115,232,.13)) 0%,rgba(0,0,0,0) 70%);' +
        'animation:fspl-breathe 2.4s ease-in-out infinite alternate}' +
      '@supports (background:color-mix(in srgb,red 10%,transparent)){' +
        '.fspl-halo{background:radial-gradient(circle,var(--fspl-halo,color-mix(in srgb,var(--fspl-accent,#1a73e8) 16%,transparent)) 0%,rgba(0,0,0,0) 70%)}}' +
      '.fspl-ring{position:absolute;inset:0;width:100%;height:100%;display:block;' +
        'color:var(--fspl-accent,#1a73e8);transform-origin:50% 50%;' +
        'animation:fspl-rotate 1.6s linear infinite}' +
      '.fspl-ring .fspl-track{stroke:currentColor;opacity:.18}' +
      '.fspl-ring .fspl-arc{stroke:currentColor;animation:fspl-dash 1.35s ease-in-out infinite}' +
      '.fspl-icon,.fspl-glyph{grid-area:1/1;position:relative;z-index:1;display:block;' +
        'width:var(--fspl-icon,56px);height:var(--fspl-icon,56px)}' +
      '.fspl-icon{object-fit:contain;filter:drop-shadow(0 2px 8px rgba(0,0,0,.10));opacity:0;transition:opacity 200ms ease}' +
      '.fspl-icon.is-loaded{opacity:1}' +
      '.fspl-icon[hidden],.fspl-glyph[hidden]{display:none}' +
      '.fspl-glyph{color:var(--fspl-accent,#1a73e8);opacity:.45;animation:fspl-breathe 2.4s ease-in-out infinite alternate}' +
      '@media (prefers-reduced-motion:reduce){' +
        '.fspl-halo,.fspl-ring{animation:none}' +
        '.fspl-ring .fspl-arc{animation:none;stroke-dasharray:70,150;stroke-dashoffset:-30}' +
        '.fspl{transition-duration:1ms}}';
    (document.head || document.documentElement).appendChild(style);
  }

  function build() {
    if (overlay || !document.documentElement) return;
    injectStyle();

    // A <dialog> gives the overlay the top layer (above the safety checker's
    // consent card and anything else), without making the page behind it inert.
    var useDialog = typeof document.createElement('dialog').show === 'function';
    overlay = document.createElement(useDialog ? 'dialog' : 'div');
    overlay.className = 'fspl';

    overlay.setAttribute('role', 'status');
    overlay.setAttribute('aria-live', 'polite');
    overlay.setAttribute('aria-label', CONFIG.label);
    overlay.style.setProperty('--fspl-bg', CONFIG.bg);
    overlay.style.setProperty('--fspl-accent', CONFIG.accent);
    overlay.style.setProperty('--fspl-icon', CONFIG.size + 'px');
    overlay.style.setProperty('--fspl-ring', CONFIG.ring + 'px');
    overlay.style.setProperty('--fspl-fade', (reducedMotion ? 1 : CONFIG.fade) + 'ms');

    if (CONFIG.theme === 'dark') overlay.classList.add('fspl-dark');
    if (CONFIG.theme === 'auto' && global.matchMedia &&
        global.matchMedia('(prefers-color-scheme: dark)').matches) {
      overlay.classList.add('fspl-dark');
      overlay.style.setProperty('--fspl-accent', CONFIG.accent === '#1a73e8' ? '#8ab4f8' : CONFIG.accent);
    }

    var mark = document.createElement('div');
    mark.className = 'fspl-mark';

    var halo = document.createElement('span');
    halo.className = 'fspl-halo';
    halo.setAttribute('aria-hidden', 'true');

    var svgNs = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('class', 'fspl-ring');
    svg.setAttribute('viewBox', '0 0 50 50');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var track = document.createElementNS(svgNs, 'circle');
    track.setAttribute('class', 'fspl-track');
    track.setAttribute('cx', '25');
    track.setAttribute('cy', '25');
    track.setAttribute('r', '21');
    track.setAttribute('fill', 'none');
    track.setAttribute('stroke-width', '3.1');
    var arc = document.createElementNS(svgNs, 'circle');
    arc.setAttribute('class', 'fspl-arc');
    arc.setAttribute('cx', '25');
    arc.setAttribute('cy', '25');
    arc.setAttribute('r', '21');
    arc.setAttribute('fill', 'none');
    arc.setAttribute('stroke-width', '3.1');
    arc.setAttribute('stroke-linecap', 'round');
    svg.appendChild(track);
    svg.appendChild(arc);

    iconNode = document.createElement('img');
    iconNode.className = 'fspl-icon';
    iconNode.alt = '';
    iconNode.decoding = 'async';
    iconNode.width = CONFIG.size;
    iconNode.height = CONFIG.size;

    glyphNode = document.createElementNS(svgNs, 'svg');
    glyphNode.setAttribute('class', 'fspl-glyph');
    glyphNode.setAttribute('viewBox', '0 0 24 24');
    glyphNode.setAttribute('aria-hidden', 'true');
    setHidden(glyphNode, true);
    var glyphRect = document.createElementNS(svgNs, 'rect');
    glyphRect.setAttribute('x', '3.2');
    glyphRect.setAttribute('y', '3.2');
    glyphRect.setAttribute('width', '17.6');
    glyphRect.setAttribute('height', '17.6');
    glyphRect.setAttribute('rx', '5');
    glyphRect.setAttribute('fill', 'none');
    glyphRect.setAttribute('stroke', 'currentColor');
    glyphRect.setAttribute('stroke-width', '1.6');
    glyphRect.setAttribute('opacity', '.38');
    var glyphDot = document.createElementNS(svgNs, 'circle');
    glyphDot.setAttribute('cx', '12');
    glyphDot.setAttribute('cy', '12');
    glyphDot.setAttribute('r', '3.2');
    glyphDot.setAttribute('fill', 'currentColor');
    glyphDot.setAttribute('opacity', '.38');
    glyphNode.appendChild(glyphRect);
    glyphNode.appendChild(glyphDot);

    mark.appendChild(halo);
    mark.appendChild(svg);
    mark.appendChild(iconNode);
    mark.appendChild(glyphNode);
    overlay.appendChild(mark);

    var parent = document.body || document.documentElement;
    parent.appendChild(overlay);
    if (useDialog) {
      // showModal() is what actually puts the overlay in the top layer; the page
      // behind it is inert only while the loading screen is up.
      try {
        overlay.showModal();
      } catch (error) {
        try { overlay.show(); } catch (ignored) { /* keeps painting through CSS */ }
      }
    }

    if (CONFIG.lock) {
      try { document.documentElement.classList.add('fspl-lock'); } catch (error) { /* ignore */ }
      injectLockStyle();
    }
    document.documentElement.setAttribute('aria-busy', 'true');
    document.documentElement.setAttribute('data-favicon-splash', 'active');

    loadIcon();
  }

  function injectLockStyle() {
    if (document.getElementById(NS + '-lock')) return;
    var style = document.createElement('style');
    style.id = NS + '-lock';
    style.textContent = 'html.fspl-lock,html.fspl-lock body{overflow:hidden!important;overscroll-behavior:none}';
    (document.head || document.documentElement).appendChild(style);
  }

  /* --- 終了 ---------------------------------------------------------- */
  function remove() {
    if (overlay && typeof overlay.open === 'boolean' && overlay.open && typeof overlay.close === 'function') {
      try { overlay.close(); } catch (error) { /* ignore */ }
    }
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    overlay = null;
    iconNode = null;
    glyphNode = null;
    try {
      document.documentElement.classList.remove('fspl-lock');
      document.documentElement.removeAttribute('aria-busy');
      document.documentElement.setAttribute('data-favicon-splash', 'done');
    } catch (error) { /* ignore */ }
    try {
      global.dispatchEvent(new CustomEvent('favicon-splash:done'));
    } catch (error) { /* ignore */ }
  }

  function fadeOut() {
    if (!overlay) return remove();
    overlay.classList.add('is-done');
    overlay.setAttribute('aria-hidden', 'true');
    try { document.documentElement.classList.remove('fspl-lock'); } catch (error) { /* ignore */ }
    try { document.documentElement.removeAttribute('aria-busy'); } catch (error) { /* ignore */ }
    if (fadeTimer) global.clearTimeout(fadeTimer);
    fadeTimer = global.setTimeout(remove, (reducedMotion ? 1 : CONFIG.fade) + 80);
  }

  function finish() {
    if (finished) return;
    finished = true;
    teardown();
    var waited = Date.now() - startedAt;
    var remaining = Math.max(0, CONFIG.min - waited);
    if (minTimer) global.clearTimeout(minTimer);
    if (remaining > 0) minTimer = global.setTimeout(fadeOut, remaining);
    else fadeOut();
  }

  function teardown() {
    for (var i = 0; i < timeouts.length; i += 1) global.clearTimeout(timeouts[i]);
    timeouts = [];
    if (rootObserver) { try { rootObserver.disconnect(); } catch (error) { /* ignore */ } rootObserver = null; }
    if (bodyObserver) { try { bodyObserver.disconnect(); } catch (error) { /* ignore */ } bodyObserver = null; }
  }

  /* --- 消えるきっかけ ------------------------------------------------- */
  function later(fn, delay) {
    var id = global.setTimeout(fn, delay || 0);
    timeouts.push(id);
    return id;
  }

  /** 初回描画の直後まで待ってから消す（レイアウトのちらつき防止）。 */
  function finishAfterPaint() {
    if (finished) return;
    if (global.requestAnimationFrame) {
      global.requestAnimationFrame(function () {
        global.requestAnimationFrame(function () { later(finish, 60); });
      });
    } else {
      later(finish, 120);
    }
  }

  /** data-root の要素はあるが、まだ何も描画されていない（非同期レンダリング待ち）。 */
  function rootStillEmpty() {
    var selector = CONFIG.root.trim();
    if (!selector) return false;
    var root;
    try { root = document.querySelector(selector); } catch (error) { return false; }
    return !!root && root.childElementCount === 0;
  }

  function watchRoot() {
    var selector = CONFIG.root.trim();
    if (!selector || !global.MutationObserver) return;
    var root;
    try { root = document.querySelector(selector); } catch (error) { return; }
    if (!root) {
      // 要素がまだ無いページ: DOMContentLoaded でもう一度探す
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', watchRoot, { once: true });
      }
      return;
    }
    if (root.childElementCount > 0) return finishAfterPaint();
    rootObserver = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i += 1) {
        if (records[i].addedNodes && records[i].addedNodes.length > 0) return finishAfterPaint();
      }
    });
    rootObserver.observe(root, { childList: true });
  }

  function watchBodyReady() {
    if (!global.MutationObserver || !document.body) return;
    if (document.body.hasAttribute('data-ready')) return finishAfterPaint();
    bodyObserver = new MutationObserver(function () {
      if (document.body && document.body.hasAttribute('data-ready')) {
        if (bodyObserver) { bodyObserver.disconnect(); bodyObserver = null; }
        finishAfterPaint();
      }
    });
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ready'] });
  }

  function watchEvents() {
    var names = CONFIG.events ? CONFIG.events.split(/\s+/) : [];
    for (var i = 0; i < names.length; i += 1) {
      if (names[i]) global.addEventListener(names[i], finishAfterPaint, { once: true });
    }
  }

  /** 非同期レンダリング待ちの間は、DCL / load では消さず描画を待つ。 */
  function waitOrFinishFromDocument(delay) {
    if (rootStillEmpty()) {
      watchRoot();
      return; // data-root に描画された時点 / カスタムイベント / 安全弁で消す
    }
    if (global.requestAnimationFrame) later(finishAfterPaint, delay || 0);
    else later(finish, (delay || 0) + 120);
  }

  function watchDocument() {
    if (document.readyState === 'complete') {
      waitOrFinishFromDocument(40);
    } else {
      global.addEventListener('load', function () { waitOrFinishFromDocument(0); }, { once: true });
      document.addEventListener('DOMContentLoaded', function () {
        watchRoot();
        watchBodyReady();
        waitOrFinishFromDocument(160);
      }, { once: true });
    }
    // bfcache から戻ったときは読み込み済みなので即座に消す
    global.addEventListener('pageshow', function (event) {
      if (event && event.persisted) finish();
    });
    // 安全弁
    later(finish, CONFIG.timeout);
  }

  /* --- 公開 API ------------------------------------------------------ */
  function show() {
    if (overlay) return;
    finished = false;
    startedAt = Date.now();
    build();
    watchEvents();
    later(finish, CONFIG.timeout);
  }

  global.FaviconSplash = {
    __ns: NS,
    finish: finish,
    show: show,
    get visible() { return !!overlay && !finished; }
  };

  /* --- 起動 ---------------------------------------------------------- */
  try {
    build();
    watchEvents();
    watchDocument();
    // <link rel="icon"> がまだ解析されていない位置に置かれた場合に備えて、
    // DOMContentLoaded でアイコンを読み直す。
    if (!CONFIG.icon) {
      document.addEventListener('DOMContentLoaded', function () {
        if (iconNode && !iconNode.getAttribute('src')) loadIcon();
      }, { once: true });
    }
  } catch (error) {
    // 何かが失敗してもページをブロックしない
    try { remove(); } catch (ignored) { /* ignore */ }
  }
})(window, document);
