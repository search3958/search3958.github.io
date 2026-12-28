/*!
 * Sentaro Ad Service — embed SDK v1.1.0
 *
 * 使い方（2行をコピペするだけ）:
 *   <div class="adservice-box" data-ad-slot="banner"></div>
 *   <script src="https://search3958.github.io/adservice/embed.js" defer></script>
 *
 * 広告枠:
 *   data-ad-slot="banner"       … 共通バナー（アイコン + タイトル + テキスト + リンク最大2件）
 *   data-ad-slot="saetab_link"  … SaeTab リンク（アイコン + タイトル + リンク）
 *
 * 任意属性（すべて省略可）:
 *   data-ad-theme="light|dark|auto"   配色（既定 auto = OS のダークモードに追従）
 *   data-ad-fallback="hide|placeholder"  配信が無い/通信失敗時（既定 hide）
 *   data-ad-target="_blank|_self"     リンクの開き方（既定 _blank）
 *   data-ad-limit="1"                 1ボックスに出す件数（1〜3、既定 1）
 *   (v8: API 接続先は本番 Worker 固定。data-ad-api / window.ADSERVICE_API_BASE による差し替えは廃止)
 *   data-ad-surface="site-home"       impression の surface 名（既定 host+path）
 *   data-ad-label="PR"                広告ラベルの文言（既定 PR）
 *   data-adsense-client="ca-pub-..."  自社/AdSense枠が AdSense のときの client 上書き
 *
 * 抽選で自社/AdSense枠（ハウス枠）が選ばれた場合:
 *   - house_kind = "self"    → Sentaro 自社広告カードを .adservice-box 内（Shadow DOM）に描画
 *   - house_kind = "adsense" → AdSense コンテナ（<ins class="adsbygoogle">）を .adservice-box の
 *                              light DOM に直接描画（AdSense は Shadow DOM 内の <ins> を広告として
 *                              認識しないため）。AdSense が filled ならそのまま、unfilled・
 *                              スクリプト読み込み失敗・応答なしのときは Sentaro 自社広告カードへ
 *                              自動フォールバックする（adservice:fallback イベント）。
 *
 * 計測:
 *   - 2秒以上の完全表示（IntersectionObserver）で POST /v1/events/impression
 *   - クリックは Worker の計測リダイレクト GET /v1/click/:id（ck で重複排除）経由
 *   - 各ボックスで CustomEvent を発火: adservice:load / impression / click / empty / error
 *   - 動的に追加された .adservice-box も MutationObserver で自動描画
 *
 * 埋め込み先の CSS とは Shadow DOM で完全に分離しています。
 */
(function () {
  'use strict';

  if (window.AdServiceEmbed && window.AdServiceEmbed.version) return;

  var VERSION = '1.1.0';
  /* v8 security (2026-12-26): the SDK always calls the production Worker. */
  var API_BASE = 'https://adservice.takesen2278.workers.dev';
  var MIN_VISIBLE_FALLBACK_MS = 2000;
  /* v11 (2026-12-29): how long to wait for AdSense to set data-ad-status on the <ins>. */
  var ADSENSE_WAIT_MS = 12000;
  var ADSENSE_SCRIPT_MARK = 'pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';

  var STYLE = [
    ':host { all: initial; display: block; }',
    '.adsvc-root {',
    '  --bg: #ffffff; --bg-soft: #f1f4f8; --ink: #1b1f23; --ink-2: #48505a; --muted: #6e767e;',
    '  --line: #e1e6eb; --accent: #0b57d0; --accent-tint: rgba(11, 87, 208, .08); --badge-bg: #eef1f4;',
    '  --badge-ink: #5f6770; color-scheme: light;',
    '  font-family: system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", Roboto, sans-serif;',
    '  -webkit-font-smoothing: antialiased; text-align: left; line-height: 1.4;',
    '  color: var(--ink); box-sizing: border-box; width: 100%;',
    '}',
    '.adsvc-root *, .adsvc-root *::before, .adsvc-root *::after { box-sizing: border-box; }',
    '.adsvc-root.is-dark {',
    '  --bg: #1f2124; --bg-soft: #2a2d31; --ink: #e8eaed; --ink-2: #b9bec5; --muted: #9aa0a6;',
    '  --line: #3a3d42; --accent: #8ab4f8; --accent-tint: rgba(138, 180, 248, .14); --badge-bg: #2a2d31;',
    '  --badge-ink: #b9bec5; color-scheme: dark;',
    '}',
    '.adsvc-card {',
    '  position: relative; display: block; width: 100%; background: var(--bg); color: var(--ink);',
    '  border: 1px solid var(--line); border-radius: 16px; padding: 13px 14px;',
    '  animation: adsvcIn .22s ease-out both;',
    '}',
    '@keyframes adsvcIn { from { opacity: 0; transform: translateY(2px); } to { opacity: 1; transform: none; } }',
    '@media (prefers-reduced-motion: reduce) { .adsvc-card { animation: none; } }',
    '.adsvc-badge {',
    '  position: absolute; top: 7px; right: 9px; display: inline-block; padding: 1px 6px;',
    '  font-size: 9.5px; font-weight: 600; letter-spacing: .06em; line-height: 1.5; text-transform: uppercase;',
    '  color: var(--badge-ink); background: var(--badge-bg); border-radius: 6px; pointer-events: none;',
    '}',
    '.adsvc-row { display: flex; align-items: flex-start; gap: 12px; min-width: 0; }',
    '.adsvc-icon {',
    '  position: relative; flex: 0 0 auto; width: 44px; height: 44px; border-radius: 12px; overflow: hidden;',
    '  background: var(--bg-soft); display: inline-flex; align-items: center; justify-content: center;',
    '}',
    '.adsvc-icon img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; border: 0; }',
    '.adsvc-icon img.is-broken { display: none; }',
    '.adsvc-icon-letter { font-size: 17px; font-weight: 700; color: var(--accent); line-height: 1; }',
    '.adsvc-icon img:not(.is-broken) + .adsvc-icon-letter { display: none; }',
    '.adsvc-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; padding-right: 26px; }',
    '.adsvc-title {',
    '  margin: 0; font-size: 14px; font-weight: 600; line-height: 1.4; color: var(--ink);',
    '  text-decoration: none; overflow-wrap: anywhere; display: block;',
    '}',
    'a.adsvc-title:hover { text-decoration: underline; text-underline-offset: 2px; }',
    '.adsvc-text { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--ink-2); overflow-wrap: anywhere; white-space: pre-line; }',
    '.adsvc-links { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 5px; }',
    '.adsvc-link {',
    '  display: inline-flex; align-items: center; gap: 3px; padding: 5px 10px; border-radius: 999px;',
    '  background: var(--accent-tint); color: var(--accent); font-size: 12px; font-weight: 600; line-height: 1.3;',
    '  text-decoration: none; overflow-wrap: anywhere; max-width: 100%;',
    '}',
    '.adsvc-link:hover { text-decoration: underline; text-underline-offset: 2px; }',
    '.adsvc-link .adsvc-arrow { font-size: 11px; line-height: 1; }',
    '.adsvc-link:focus-visible, .adsvc-title:focus-visible, .adsvc-saetab:focus-visible {',
    '  outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 8px;',
    '}',
    '.adsvc-saetab {',
    '  display: flex; align-items: center; gap: 11px; width: 100%; padding: 10px 12px; min-height: 52px;',
    '  background: var(--bg); color: var(--ink); border: 1px solid var(--line); border-radius: 16px;',
    '  text-decoration: none; animation: adsvcIn .22s ease-out both;',
    '}',
    '@media (prefers-reduced-motion: reduce) { .adsvc-saetab { animation: none; } }',
    '.adsvc-saetab:hover { background: var(--bg-soft); }',
    '.adsvc-saetab .adsvc-icon { width: 36px; height: 36px; border-radius: 10px; }',
    '.adsvc-saetab .adsvc-icon-letter { font-size: 14px; }',
    '.adsvc-saetab-title {',
    '  flex: 1 1 auto; min-width: 0; font-size: 13.5px; font-weight: 600; line-height: 1.4; color: var(--ink);',
    '  overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;',
    '}',
    '.adsvc-saetab .adsvc-badge { position: static; flex: 0 0 auto; }',
    '.adsvc-saetab-arrow { flex: 0 0 auto; color: var(--muted); font-size: 14px; line-height: 1; }',
    '.adsvc-ph {',
    '  display: flex; align-items: center; justify-content: center; min-height: 48px; padding: 10px 14px;',
    '  background: var(--bg-soft); color: var(--muted); border-radius: 16px; font-size: 11.5px; letter-spacing: .04em;',
    '}',
  ].join('\n');

  function attr(el, name, fallback) {
    var v = el.getAttribute(name);
    return v === null || v === '' ? fallback : v;
  }

  function apiBaseFor() {
    return API_BASE;
  }

  function makeId() {
    try {
      if (window.crypto && typeof window.crypto.randomUUID === 'function') return 'v_' + window.crypto.randomUUID();
    } catch (e) { /* ignore */ }
    var chars = 'abcdef0123456789';
    var out = 'v_';
    for (var i = 0; i < 24; i += 1) out += chars[Math.floor(Math.random() * 16)];
    return out;
  }

  function isHttpUrl(value) {
    if (typeof value !== 'string' || !value) return false;
    try {
      var u = new URL(value, location.href);
      return u.protocol === 'https:' || u.protocol === 'http:';
    } catch (e) {
      return false;
    }
  }

  function withClickKey(url, ck) {
    try {
      var u = new URL(url, location.href);
      if (ck) u.searchParams.set('ck', String(ck).slice(0, 128));
      return u.href;
    } catch (e) {
      return url;
    }
  }

  function emitBox(el, type, detail) {
    try {
      el.dispatchEvent(new CustomEvent(type, { detail: detail || {}, bubbles: true, composed: true }));
    } catch (e) { /* ignore */ }
  }

  function resolveTheme(el) {
    var t = (el.getAttribute('data-ad-theme') || '').trim().toLowerCase();
    var docT = (document.documentElement.getAttribute('data-ad-theme') || '').trim().toLowerCase();
    // A box without a theme (or set to auto) follows the document-level data-ad-theme when it is explicit.
    if ((!t || t === 'auto') && (docT === 'light' || docT === 'dark')) t = docT;
    if (t !== 'light' && t !== 'dark') {
      t = (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    }
    return t;
  }

  function h(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function buildIcon(iconUrl, title) {
    var box = h('span', 'adsvc-icon');
    var letter = h('span', 'adsvc-icon-letter', (String(title || '?').trim().charAt(0) || '?').toUpperCase());
    box.appendChild(letter);
    if (isHttpUrl(iconUrl)) {
      var img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', function () { img.classList.add('is-broken'); });
      img.src = iconUrl;
      box.insertBefore(img, letter);
    }
    return box;
  }

  function hideBox(el, status, fallback, apiBase, slot) {
    el.setAttribute('data-ad-status', status);
    if (fallback === 'placeholder') {
      var shadow = ensureShadow(el);
      shadow.innerHTML = '';
      var style = document.createElement('style');
      style.textContent = STYLE;
      shadow.appendChild(style);
      var root = h('div', 'adsvc-root' + (resolveTheme(el) === 'dark' ? ' is-dark' : ''));
      root.appendChild(h('div', 'adsvc-ph', '広告'));
      shadow.appendChild(root);
      emitBox(el, 'adservice:empty', { slot: slot, status: status, api: apiBase });
      return;
    }
    el.style.setProperty('display', 'none', 'important');
    emitBox(el, 'adservice:empty', { slot: slot, status: status, api: apiBase });
  }

  function ensureShadow(el) {
    if (el.__adsvcShadow) return el.__adsvcShadow;
    var shadow;
    try {
      shadow = el.shadowRoot || el.attachShadow({ mode: 'open' });
    } catch (e) {
      shadow = el; // very old browsers: render in light DOM
    }
    el.__adsvcShadow = shadow;
    return shadow;
  }

  function findAdsenseScript() {
    var scripts = document.getElementsByTagName('script');
    for (var i = 0; i < scripts.length; i += 1) {
      var src = scripts[i].getAttribute('src') || '';
      if (src.indexOf(ADSENSE_SCRIPT_MARK) !== -1) return scripts[i];
    }
    return null;
  }

  // v11: load adsbygoogle.js once per page. Host pages on search3958.github.io
  // already include it in <head>, so detect any existing adsbygoogle.js script
  // (not only the one this SDK injected) and never append a duplicate.
  function loadAdsenseScript(client, onError) {
    var existing = findAdsenseScript();
    if (existing) {
      if (onError && !existing.__adsvcErrorBound) {
        existing.__adsvcErrorBound = true;
        existing.addEventListener('error', onError);
      }
      return existing;
    }
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://' + ADSENSE_SCRIPT_MARK + '?client=' + encodeURIComponent(client);
    s.crossOrigin = 'anonymous';
    // Note: no custom data-* attribute on the adsbygoogle.js tag — AdSense logs a
    // console warning ("AdSense head tag doesn't support data-... attribute") for it.
    // Duplicate detection uses the src match above instead.
    if (onError) s.addEventListener('error', onError);
    (document.head || document.documentElement).appendChild(s);
    return s;
  }

  function renderAdsense(el, ad, apiBase, slot, opts, viewId) {
    var ads = ad.adsense || {};
    var client = (el.getAttribute('data-adsense-client') || '').trim() || ads.client || '';
    var unitSlot = ads.slot || '';
    if (!client || !unitSlot) {
      hideBox(el, 'invalid_creative', opts.fallback, apiBase, slot);
      return false;
    }
    // v11 (2026-12-29): AdSense は Shadow DOM 内の <ins class="adsbygoogle"> を
    // 広告として認識しない（adsbygoogle.js が document から ins.adsbygoogle を探し、
    // 実寸も計測できないため）。AdSense 枠だけは Shadow DOM を使わず、.adservice-box の
    // light DOM に <ins> を直接置く。ホストページの CSS に負けないよう指定はインラインで行う。
    el.textContent = '';
    el.style.setProperty('display', 'block');
    el.style.setProperty('min-height', '60px');
    var ins = document.createElement('ins');
    ins.className = 'adsbygoogle adsvc-adsense';
    ins.style.display = 'block';
    ins.style.width = '100%';
    ins.style.minHeight = '60px';
    ins.setAttribute('data-ad-client', client);
    ins.setAttribute('data-ad-slot', unitSlot);
    ins.setAttribute('data-ad-format', 'auto');
    ins.setAttribute('data-full-width-responsive', 'true');
    el.appendChild(ins);
    el.__adsvcRoot = null;
    el.setAttribute('data-ad-status', 'served');
    el.setAttribute('data-adsense-status', 'pending');
    el.removeAttribute('data-ad-embed-error');

    var settled = false;
    var waitTimer = null;
    var observer = null;
    function cleanupWatchers() {
      if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; }
      if (observer) { try { observer.disconnect(); } catch (e) { /* ignore */ } observer = null; }
    }
    function onFilled() {
      if (settled) return;
      settled = true;
      cleanupWatchers();
      el.setAttribute('data-adsense-status', 'filled');
      el.style.removeProperty('min-height');
      emitBox(el, 'adservice:adsense', { slot: slot, campaign_id: ad.campaign_id, status: 'filled', adsense: { client: client, slot: unitSlot } });
    }
    // AdSense が unfilled / スクリプト失敗 / 無応答のときは <ins> を片付け、
    // Sentaro 自社広告カード（creative は houseServedCreative の自社データ）へ
    // 自動フォールバックする。空の枠や「広告」だけの空白を残さない。
    function fallbackToHouse(reason) {
      if (settled) return;
      settled = true;
      cleanupWatchers();
      el.setAttribute('data-adsense-status', reason);
      el.setAttribute('data-house-fallback', 'self');
      try { if (ins.parentNode === el) el.removeChild(ins); } catch (e) { /* ignore */ }
      el.style.removeProperty('min-height');
      var creative = ad.creative;
      if (!creative || typeof creative !== 'object') {
        hideBox(el, 'invalid_creative', opts.fallback, apiBase, slot);
        return;
      }
      var selfAd = {};
      for (var key in ad) {
        if (Object.prototype.hasOwnProperty.call(ad, key)) selfAd[key] = ad[key];
      }
      selfAd.house = true;
      selfAd.house_kind = 'self';
      renderAd(el, selfAd, apiBase, slot, opts, true);
      emitBox(el, 'adservice:fallback', {
        slot: slot, campaign_id: ad.campaign_id, reason: reason, type: creative.type || '', api: apiBase, view_id: viewId,
      });
    }
    function checkAdsenseStatus() {
      if (settled) return;
      var status = ins.getAttribute('data-ad-status');
      if (status === 'filled') onFilled();
      else if (status === 'unfilled') fallbackToHouse('unfilled');
    }
    if (window.MutationObserver) {
      try {
        observer = new MutationObserver(checkAdsenseStatus);
        observer.observe(ins, { attributes: true, attributeFilter: ['data-ad-status'] });
      } catch (e) { observer = null; }
    }
    waitTimer = setTimeout(function () {
      waitTimer = null;
      if (settled) return;
      var status = ins.getAttribute('data-ad-status');
      if (status === 'filled') onFilled();
      else if (status === 'unfilled') fallbackToHouse('unfilled');
      else fallbackToHouse('timeout');
    }, ADSENSE_WAIT_MS);

    try {
      loadAdsenseScript(client, function () { fallbackToHouse('script_error'); });
      (window.adsbygoogle = window.adsbygoogle || []).push({});
      setTimeout(checkAdsenseStatus, 0);
    } catch (e) {
      // adsbygoogle.js がブロックされ push が失敗した場合も自社カードへフォールバック
      fallbackToHouse('push_error');
    }
    emitBox(el, 'adservice:load', {
      slot: slot, campaign_id: ad.campaign_id, type: 'house_adsense', house: true, api: apiBase, view_id: viewId, adsense: { client: client, slot: unitSlot },
    });
    return true;
  }

  function renderAd(el, ad, apiBase, slot, opts, suppressLoad) {
    var creative = ad && ad.creative;
    if (!creative || typeof creative !== 'object') {
      hideBox(el, 'invalid_creative', opts.fallback, apiBase, slot);
      return false;
    }

    var viewIdForHouse = makeId();
    if (ad.house && ad.house_kind === 'adsense') {
      return renderAdsense(el, ad, apiBase, slot, opts, viewIdForHouse);
    }

    var shadow = ensureShadow(el);
    shadow.innerHTML = '';
    var style = document.createElement('style');
    style.textContent = STYLE;
    shadow.appendChild(style);

    var root = h('div', 'adsvc-root' + (resolveTheme(el) === 'dark' ? ' is-dark' : ''));
    root.setAttribute('data-theme', '');
    el.__adsvcRoot = root;
    el.__adsvcThemeAuto = !(el.getAttribute('data-ad-theme') || document.documentElement.getAttribute('data-ad-theme'));

    var viewId = makeId();
    var target = attr(el, 'data-ad-target', '_blank') === '_self' ? '_self' : '_blank';
    var rel = target === '_blank' ? 'sponsored noopener noreferrer' : 'sponsored noreferrer';
    var label = attr(el, 'data-ad-label', 'PR');
    var type = creative.type || (slot === 'saetab_link' ? 'saetab_link' : 'banner');

    function anchor(href, cls, text) {
      var a = h('a', cls, text);
      a.href = href;
      a.target = target;
      if (rel) a.rel = rel;
      a.addEventListener('click', function () {
        emitBox(el, 'adservice:click', { campaign_id: ad.campaign_id, slot: slot, view_id: viewId, href: href });
      });
      return a;
    }

    if (type === 'saetab_link') {
      var url = isHttpUrl(ad.click_url) ? withClickKey(ad.click_url, viewId + '-s') : null;
      if (!url) { hideBox(el, 'invalid_creative', opts.fallback, apiBase, slot); return false; }
      var card = anchor(url, 'adsvc-saetab', null);
      card.setAttribute('aria-label', (creative.title || '') + '（広告）');
      card.appendChild(buildIcon(creative.icon_url, creative.title));
      card.appendChild(h('span', 'adsvc-saetab-title', creative.title || ''));
      card.appendChild(h('span', 'adsvc-badge', label));
      card.appendChild(h('span', 'adsvc-saetab-arrow', '↗'));
      root.appendChild(card);
    } else {
      var wrap = h('div', 'adsvc-card');
      wrap.setAttribute('role', 'complementary');
      wrap.setAttribute('aria-label', '広告');
      wrap.appendChild(h('span', 'adsvc-badge', label));
      var row = h('div', 'adsvc-row');
      row.appendChild(buildIcon(creative.icon_url, creative.title));
      var body = h('div', 'adsvc-body');
      var links = Array.isArray(ad.links) && ad.links.length ? ad.links
        : (Array.isArray(creative.links) ? creative.links : []);
      var usable = [];
      for (var i = 0; i < links.length && usable.length < 2; i += 1) {
        var l = links[i];
        if (l && isHttpUrl(l.click_url) && l.label) usable.push(l);
      }
      // v10 (2026-12-27): リンク1 は任意。リンクが無い広告は空のリンクボタンを出さず、
      // タイトルもリンクにせず素のテキストで描画する（カード・アイコン・本文はそのまま）。
      // アイコン画像のURLが無い場合は buildIcon() が頭文字のフォールバックだけを出す。
      if (usable.length === 0) {
        body.appendChild(h('span', 'adsvc-title', creative.title || ''));
        if (creative.text) body.appendChild(h('div', 'adsvc-text', creative.text));
      } else {
        var titleHref = withClickKey(usable[0].click_url, viewId + '-l0');
        var title = anchor(titleHref, 'adsvc-title', creative.title || '');
        body.appendChild(title);
        if (creative.text) body.appendChild(h('div', 'adsvc-text', creative.text));
        var linksRow = h('div', 'adsvc-links');
        for (var j = 0; j < usable.length; j += 1) {
          var href = withClickKey(usable[j].click_url, viewId + '-l' + j);
          var linkNode = anchor(href, 'adsvc-link', null);
          linkNode.appendChild(h('span', '', usable[j].label));
          linkNode.appendChild(h('span', 'adsvc-arrow', '↗'));
          linksRow.appendChild(linkNode);
        }
        body.appendChild(linksRow);
      }
      row.appendChild(body);
      wrap.appendChild(row);
      root.appendChild(wrap);
    }

    shadow.appendChild(root);
    el.setAttribute('data-ad-status', 'served');
    el.removeAttribute('data-ad-embed-error');
    if (!suppressLoad) {
      emitBox(el, 'adservice:load', {
        slot: slot,
        campaign_id: ad.campaign_id,
        plan_id: ad.plan_id,
        type: type,
        house: !!ad.house,
        api: apiBase,
        view_id: viewId,
      });
    }

    // ---- impression: fully visible for >= min_visible_ms (2s) ----------------
    var minVisible = Number(ad.impression && ad.impression.min_visible_ms) || MIN_VISIBLE_FALLBACK_MS;
    if (minVisible < MIN_VISIBLE_FALLBACK_MS) minVisible = MIN_VISIBLE_FALLBACK_MS;
    var impressionEndpoint = (ad.impression && ad.impression.endpoint)
      || (apiBase + '/v1/events/impression');
    var surface = attr(el, 'data-ad-surface', (location.hostname + location.pathname).slice(0, 80));

    var visibleSince = null;
    var accumulated = 0;
    var timer = null;
    var sent = false;
    var inFlight = false;
    var lastEntry = null;

    function isFullyInViewport() {
      if (document.visibilityState !== 'visible') return false;
      var r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      var vw = window.innerWidth || document.documentElement.clientWidth;
      var vh = window.innerHeight || document.documentElement.clientHeight;
      var tol = 1.5;
      return r.top >= -tol && r.left >= -tol && r.bottom <= vh + tol && r.right <= vw + tol;
    }

    function qualified(entry) {
      if (!entry) return false;
      return !!entry.isIntersecting && entry.intersectionRatio >= 0.98 && isFullyInViewport();
    }

    function stopWatching() {
      if (timer) { clearTimeout(timer); timer = null; }
      try { io.disconnect(); } catch (e) { /* ignore */ }
      document.removeEventListener('visibilitychange', onVisibility);
    }

    function setVisible(next) {
      if (sent) return;
      var now = performance.now();
      if (next && visibleSince === null) {
        visibleSince = now;
        schedule();
      } else if (!next && visibleSince !== null) {
        accumulated += now - visibleSince;
        visibleSince = null;
        if (timer) { clearTimeout(timer); timer = null; }
      }
    }

    function schedule() {
      if (timer) clearTimeout(timer);
      var elapsed = accumulated + (visibleSince !== null ? performance.now() - visibleSince : 0);
      var remaining = Math.max(0, minVisible - elapsed) + 20;
      timer = setTimeout(function () {
        timer = null;
        if (sent) return;
        if (visibleSince !== null && qualified(lastEntry)) {
          attemptSend(0);
        } else {
          setVisible(false);
        }
      }, remaining);
    }

    function attemptSend(tryIndex) {
      if (sent || inFlight) return;
      inFlight = true;
      var now = performance.now();
      var visibleMs = Math.round(accumulated + (visibleSince !== null ? now - visibleSince : 0));
      if (visibleMs < minVisible) visibleMs = minVisible;
      var body = {
        campaign_id: ad.campaign_id,
        view_id: viewId,
        visible_ms: visibleMs,
        fully_visible: true,
        surface: surface,
      };
      var settle = function (result) {
        inFlight = false;
        if (result.ok) {
          sent = true;
          stopWatching();
          emitBox(el, 'adservice:impression', {
            campaign_id: ad.campaign_id,
            slot: slot,
            view_id: viewId,
            visible_ms: visibleMs,
            counted: !!(result.json && result.json.counted),
            result: result.json || null,
          });
          return;
        }
        var retriable = result.network || result.status >= 500 || result.status === 429;
        if (retriable && tryIndex < 2) {
          setTimeout(function () { attemptSend(tryIndex + 1); }, 2000 * (tryIndex + 1));
          return;
        }
        sent = true;
        stopWatching();
        emitBox(el, 'adservice:impression', {
          campaign_id: ad.campaign_id,
          slot: slot,
          view_id: viewId,
          visible_ms: visibleMs,
          counted: false,
          status: result.status || 0,
        });
      };
      try {
        fetch(impressionEndpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          keepalive: true,
          credentials: 'omit',
          mode: 'cors',
        }).then(function (res) {
          return res.json().catch(function () { return null; }).then(function (json) {
            settle({ ok: res.ok, status: res.status, json: json });
          });
        }).catch(function () {
          settle({ ok: false, network: true, status: 0 });
        });
      } catch (e) {
        settle({ ok: false, network: true, status: 0 });
      }
    }

    var io = null;
    try {
      io = new IntersectionObserver(function (entries) {
        lastEntry = entries[entries.length - 1] || null;
        setVisible(qualified(lastEntry));
      }, { threshold: [0, 0.25, 0.5, 0.75, 0.9, 0.98, 1] });
      io.observe(el);
    } catch (e) {
      // No IntersectionObserver (very old browsers): skip impression tracking.
      io = { disconnect: function () {} };
    }

    function onVisibility() {
      if (document.visibilityState === 'hidden') {
        setVisible(false);
      } else if (qualified(lastEntry)) {
        setVisible(true);
      }
    }
    document.addEventListener('visibilitychange', onVisibility);

    return true;
  }

  function applyThemeToBox(el) {
    var root = el.__adsvcRoot;
    if (!root) return;
    var theme = resolveTheme(el);
    if (theme === 'dark') root.classList.add('is-dark');
    else root.classList.remove('is-dark');
  }

  function renderBox(box) {
    if (!box || box.nodeType !== 1) return;
    if (box.__adsvcState === 'loading' || box.__adsvcState === 'done') return;
    if (!box.classList || !box.classList.contains('adservice-box')) return;
    box.__adsvcState = 'loading';

    var slot = (box.getAttribute('data-ad-slot') || '').trim();
    var apiBase = apiBaseFor(box);
    var fallback = attr(box, 'data-ad-fallback', 'hide') === 'placeholder' ? 'placeholder' : 'hide';
    var opts = { fallback: fallback };

    if (slot !== 'banner' && slot !== 'saetab_link') {
      box.__adsvcState = 'done';
      hideBox(box, 'invalid_slot', fallback, apiBase, slot);
      return;
    }
    var limitRaw = parseInt(attr(box, 'data-ad-limit', '1'), 10);
    var limit = limitRaw >= 1 && limitRaw <= 3 ? limitRaw : 1;

    var controller = null;
    var timeout = null;
    try { controller = new AbortController(); } catch (e) { controller = null; }
    if (controller) timeout = setTimeout(function () { try { controller.abort(); } catch (e) {} }, 8000);

    var url = apiBase + '/v1/serve?slot=' + encodeURIComponent(slot) + '&limit=' + encodeURIComponent(String(limit));
    fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      credentials: 'omit',
      mode: 'cors',
      signal: controller ? controller.signal : undefined,
    }).then(function (res) {
      if (timeout) { clearTimeout(timeout); timeout = null; }
      if (!res.ok) throw new Error('http_' + res.status);
      return res.json();
    }).then(function (json) {
      box.__adsvcState = 'done';
      var ads = json && Array.isArray(json.ads) ? json.ads : [];
      if (!ads.length) {
        hideBox(box, 'empty', fallback, apiBase, slot);
        return;
      }
      var ad = ads[0];
      var ok = renderAd(box, ad, apiBase, slot, opts);
      if (ok) {
        box.setAttribute('data-ad-campaign', ad.campaign_id || '');
        box.setAttribute('data-ad-plan', ad.plan_id || '');
        box.setAttribute('data-ad-house', ad.house ? '1' : '0');
      }
    }).catch(function (error) {
      if (timeout) { clearTimeout(timeout); timeout = null; }
      box.__adsvcState = 'done';
      box.setAttribute('data-ad-embed-error', String((error && error.message) || error).slice(0, 120));
      hideBox(box, 'error', fallback, apiBase, slot);
      emitBox(box, 'adservice:error', { slot: slot, message: String((error && error.message) || error), api: apiBase });
    });
  }

  function scan(root) {
    var scope = root && root.querySelectorAll ? root : document;
    if (scope.classList && scope.classList.contains('adservice-box')) renderBox(scope);
    var nodes = scope.querySelectorAll ? scope.querySelectorAll('.adservice-box') : [];
    for (var i = 0; i < nodes.length; i += 1) renderBox(nodes[i]);
    return nodes.length;
  }

  // Theme following: OS preference change + data-ad-theme attribute changes
  if (window.matchMedia) {
    try {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onMq = function () {
        var boxes = document.querySelectorAll('.adservice-box');
        for (var i = 0; i < boxes.length; i += 1) applyThemeToBox(boxes[i]);
      };
      if (mq.addEventListener) mq.addEventListener('change', onMq);
      else if (mq.addListener) mq.addListener(onMq);
    } catch (e) { /* ignore */ }
  }

  function watchDom() {
    if (!window.MutationObserver || !document.documentElement) return;
    var mo = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i += 1) {
        var m = mutations[i];
        if (m.type === 'attributes') {
          if (m.target === document.documentElement) {
            var allBoxes = document.querySelectorAll('.adservice-box');
            for (var b = 0; b < allBoxes.length; b += 1) applyThemeToBox(allBoxes[b]);
          } else if (m.target && m.target.classList && m.target.classList.contains('adservice-box')) {
            applyThemeToBox(m.target);
          }
          continue;
        }
        for (var j = 0; j < m.addedNodes.length; j += 1) {
          var node = m.addedNodes[j];
          if (node.nodeType !== 1) continue;
          if (node.classList && node.classList.contains('adservice-box')) renderBox(node);
          else if (node.querySelectorAll) scan(node);
        }
      }
    });
    mo.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-ad-theme'],
    });
  }

  function start() {
    scan(document);
    watchDom();
  }

  window.AdServiceEmbed = {
    version: VERSION,
    scan: scan,
    renderBox: renderBox,
    apiBase: API_BASE,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
