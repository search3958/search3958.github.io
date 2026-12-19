// SK Hub ID — 上のバー（SK Hub Systems のヘッダー）の動き
//   sk-hub.jp の assets/site.js の「ヘッダーメニュー」から、このページに要るところだけを持ってきたもの（見た目・動きは SK Hub Systems と同じ）。
//   PC: 項目にマウスを乗せると白いパネルが下に開く。スマホ: 2 本線ボタン → 一覧 → 項目を選ぶとロゴが「戻る」になる。
//   このページは sk-hub.jp とは別のサイト（search3958.github.io/accounts/）なので、行き先はすべて https://sk-hub.jp/... の絶対 URL。
//   本家のメニューを変えたときは、下の MENUS も同じように直す。
(function () {
  "use strict";

  const SK = "https://sk-hub.jp";
  const SUPPORT = "https://support.sk-hub.jp";

  // ---------- メニューの中身（sk-hub.jp の assets/site.js の MENUS と同じ。本家を直したら、ここも同じように直す） ----------
  const MENUS = {
    products: {
      title: "プロダクト",
      groups: [
        {
          title: "プロダクト", href: SK + "/products/",
          items: [
            ["すべてのプロダクト", SK + "/products/"],
            ["SK+（有料プラン）", SK + "/plus/"],
            ["SK Hub Systems", SK + "/sk-hub-systems/"],
            ["早期アクセス（招待制）", SK + "/waiting/"]
          ]
        },
        {
          title: "SK のプロダクト", href: SK + "/products/",
          items: [
            ["Y-FILTER.", SK + "/products/y-filter/"],
            ["MALU", SK + "/products/malu/"],
            ["Nagi", SK + "/products/nagi/"],
            ["SK Study", SK + "/products/study/"],
            ["SK Hub Office", SK + "/products/office/"],
            ["SK's Toolbox", SK + "/toolbox/"],
            ["SK's Lab", SK + "/lab/"]
          ]
        },
        {
          title: "つかい方", href: "https://support.sk-hub.jp/",
          items: [
            ["サポート記事", "https://support.sk-hub.jp/"],
            ["システム稼働状況", "https://status.sk-hub.jp/"]
          ]
        }
      ],
      cards: [
        { label: "Y-FILTER. 早期アクセス", href: SK + "/waiting/?product=yfilter", icon: "shield" },
        { label: "SK+ のご案内", href: SK + "/plus/", icon: "spark" }
      ]
    },
    support: {
      title: "サポートと情報",
      groups: [
        {
          title: "サポート記事", href: "https://support.sk-hub.jp/",
          items: [
            ["すべての記事", "https://support.sk-hub.jp/"],
            ["アカウント", "https://support.sk-hub.jp/#account"],
            ["このサイト", "https://support.sk-hub.jp/#site"],
            ["情報と規約", "https://support.sk-hub.jp/#privacy"]
          ]
        },
        {
          title: "プロダクトごと", href: "https://support.sk-hub.jp/",
          items: [
            ["Y-FILTER.", "https://support.sk-hub.jp/#y-filter"],
            ["MALU", "https://support.sk-hub.jp/#malu"],
            ["Nagi", "https://support.sk-hub.jp/#nagi"],
            ["SK Hub Systems", "https://support.sk-hub.jp/#hub"],
            ["SK's Toolbox", "https://support.sk-hub.jp/#toolbox"],
            ["SK Hub Office", "https://support.sk-hub.jp/#office"],
            ["SK's Lab", "https://support.sk-hub.jp/#lab"]
          ]
        },
        {
          title: "お知らせ", href: "https://support.sk-hub.jp/?type=news",
          items: [
            ["すべてのお知らせ", "https://support.sk-hub.jp/?type=news"],
            ["アップデート", SK + "/updates/"],
            ["Newsroom", SK + "/newsroom/"]
          ]
        },
        {
          title: "お問い合わせ", href: "https://support.sk-hub.jp/contact/",
          items: [
            ["お問い合わせフォーム", "https://support.sk-hub.jp/contact/"],
            ["データの削除（アカウント）", SK + "/account/#privacy"]
          ]
        },
        {
          title: "規約と方針", href: SK + "/policies/",
          items: [
            ["利用規約とプライバシーポリシー", SK + "/policies/"]
          ]
        }
      ],
      cards: [
        { label: "システム稼働状況", href: "https://status.sk-hub.jp/", icon: "pulse" },
        { label: "お知らせを見る", href: "https://support.sk-hub.jp/?type=news", icon: "bell" }
      ]
    },
    // SK と SK+ をひとつの項目にまとめる（SK+ は、ヘッダーの独立した項目をやめた）
    sk: {
      title: "SK",
      groups: [
        {
          title: "SK", href: SK + "/about/",
          items: [
            ["私について", SK + "/about/"],
            ["Newsroom", SK + "/newsroom/"],
            ["SK's Brand", SK + "/brand/"],
            ["Link & Credit", SK + "/credits/"],
            ["私のGitHub", "https://github.com/sy9-k"]
          ]
        },
        {
          title: "SK+", href: SK + "/plus/",
          items: [
            ["SK+（有料プラン）", SK + "/plus/"],
            ["プラン（SK+）", SK + "/account/#plan"]
          ]
        }
      ],
      cards: [
        { label: "SK+ のご案内", href: SK + "/plus/", icon: "spark" }
      ]
    }
  };

  const MOBILE_BREAKPOINT = 680;
  const header = document.querySelector(".site-header");
  const menu = document.getElementById("hd-menu");
  const backdrop = document.getElementById("hd-backdrop");
  if (!header || !menu || !backdrop) return;

  const inner = menu.querySelector(".hd-menu-inner");
  const content = menu.querySelector(".hd-menu-content");
  const menuBtn = header.querySelector(".hd-menu-btn");
  const logo = header.querySelector(".hd-logo");
  const headerItems = Array.from(header.children);

  // スマホのヘッダーの「アカウント」は、大韓航空のモバイルと同じく「ログイン」（左の列では、アカウントのまま）
  const acctText = header.querySelector(".hd-account-text");
  if (acctText) {
    const mq = window.matchMedia("(max-width: 680px)");
    const paintAcct = () => { acctText.textContent = mq.matches ? "ログイン" : "アカウント"; };
    paintAcct();
    mq.addEventListener("change", paintAcct);
  }
  const navItems = headerItems.filter(el => el.matches("a.hd-item"));
  const triggers = navItems.filter(el => el.dataset.menu);

  let activeType = null;
  let mobileLevel = "root";
  let closeTimer = null;
  let switchTimer = null;

  const isMobile = () => window.innerWidth <= MOBILE_BREAKPOINT || document.documentElement.classList.contains("hd-compact");
  // スマホのメニューは、大韓航空のモバイルと同じ作り（全画面。assets/header.css の .hd-mobile-mode）
  const syncMobileMode = () => menu.classList.toggle("hd-mobile-mode", isMobile());
  syncMobileMode();
  const fitHeight = () => {
    if (menu.classList.contains("hd-mobile-mode")) { menu.style.height = ""; return; }
    menu.style.height = `${inner.scrollHeight + (header.offsetHeight || 52)}px`;
  };
  // ---- スマホのメニューの上の帯（ホーム・お知らせ・言語・閉じる）と、左の列（大項目） ----
  //   大韓航空のモバイルのドロワー（ホームのアイコン・地域と言語・閉じる／左の大項目の列と右の面）を元にしている
  const utilLinks = Array.from(header.querySelectorAll(".hd-util a"));
  const langSrc = header.querySelector("a[data-lang-link]");
  const mhead = document.createElement("div");
  mhead.className = "hd-menu-mhead";
  const mhome = document.createElement("a");
  mhome.className = "hd-mhome";
  mhome.href = (logo && logo.getAttribute("href")) || "/";
  mhome.setAttribute("aria-label", "ホーム");
  mhome.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11.5 12 4l9 7.5"/><path d="M5.5 10v9.5h13V10"/></svg>';
  const mtools = document.createElement("div");
  mtools.className = "hd-mtools";
  const newsSrc = utilLinks.find(a => a !== langSrc && a !== utilLinks[0]) || null;
  if (newsSrc) {
    const a = document.createElement("a");
    a.className = "hd-mnews";
    a.href = newsSrc.getAttribute("href");
    if (newsSrc.target) { a.target = newsSrc.target; a.rel = newsSrc.rel || "noopener"; }
    a.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21h4"/></svg><span></span>';
    a.querySelector("span").textContent = "お知らせ";
    mtools.appendChild(a);
  }
  const mlang = document.createElement("a");
  mlang.className = "hd-mlang";
  mlang.setAttribute("data-lang-link", "");
  mlang.href = (langSrc && langSrc.getAttribute("href")) || "/lang/";
  mlang.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"/></svg><span></span>';
  const LANG_NAMES = { ja: "日本語", en: "English", ko: "한국어", "zh-CN": "简体中文", "zh-TW": "繁體中文" };
  mlang.querySelector("span").textContent = "日本語";
  mtools.appendChild(mlang);
  const mclose = document.createElement("button");
  mclose.type = "button";
  mclose.className = "hd-mclose";
  mclose.setAttribute("aria-label", "閉じる");
  mclose.innerHTML = '<span></span><span></span>'; // 開くと、2 本線が × に変わる（assets/header.css）
  mclose.addEventListener("click", () => closeMenu());
  mtools.appendChild(mclose);
  mhead.append(mhome, mtools);
  const mnav = document.createElement("nav");
  mnav.className = "hd-menu-mnav";
  mnav.setAttribute("aria-label", "メニュー");
  inner.insertBefore(mhead, content);
  inner.insertBefore(mnav, content);

  const setExpanded = active => triggers.forEach(t => t.setAttribute("aria-expanded", String(t === active)));
  // sk-hub.jp の中のページはこのタブで開き、ほかのサイト（GitHub など）は新しいタブで開く（sk-hub.jp と同じ動き）
  const isSkHub = href => {
    try { return /(^|\.)sk-hub\.jp$/.test(new URL(href, location.href).hostname); } catch (e) { return false; }
  };

  // start … 順番に出てくる動きの何番目から始めるか（列に分けたとき、前の列の続きから）
  function makeList(entries, start = 0) {
    const list = document.createElement("ul");
    list.className = "hd-menu-list";
    entries.forEach(([label, href, onClick], i) => {
      const li = document.createElement("li");
      li.style.setProperty("--i", String(start + i));
      const a = document.createElement("a");
      a.className = "hd-menu-link";
      a.href = href;
      a.textContent = label;
      if (/^https?:/.test(href) && !isSkHub(href)) { a.target = "_blank"; a.rel = "noopener"; }
      if (onClick) a.addEventListener("click", onClick);
      li.appendChild(a);
      list.appendChild(li);
    });
    return list;
  }

  const menuTitle = (text, href) => {
    const title = document.createElement(href ? "a" : "div");
    title.className = "hd-menu-title";
    title.textContent = text;
    if (href) {
      title.href = href;
      title.classList.add("is-link");
      if (/^https?:/.test(href) && !isSkHub(href)) { title.target = "_blank"; title.rel = "noopener"; }
      title.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>');
    }
    return title;
  };
  // 右側のカードの絵（線だけ）
  const CARD_ICONS = {
    pulse: "M3 12h4l3-8 4 16 3-8h4",
    book: "M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM19 19v2H6",
    bell: "M6 17V11a6 6 0 0 1 12 0v6l1.5 2h-15zM10 21h4",
    mail: "M3 6h18v12H3zM3 7l9 7 9-7",
    spark: "M12 3l2.2 5.8L20 11l-5.8 2.2L12 19l-2.2-5.8L4 11l5.8-2.2z",
    shield: "M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z",
    download: "M12 4v11M7 11l5 5 5-5M5 20h14",
    user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-4 4.5-6 8-6s7 2 8 6"
  };

  function renderMenu(type) {
    const data = MENUS[type];
    if (!data) return;
    if (data.groups) {
      const groups = document.createElement("div");
      groups.className = "hd-menu-groups hd-menu-mega" + (data.cards ? " has-cards" : "");
      let count = 0;
      data.groups.forEach(group => {
        const col = document.createElement("div");
        col.className = "hd-menu-group";
        col.append(menuTitle(group.title, group.href), makeList(group.items, count));
        count += group.items.length;
        groups.appendChild(col);
      });
      if (data.cards && data.cards.length) {
        const box = document.createElement("div");
        box.className = "hd-menu-cards";
        data.cards.forEach(c => {
          const a = document.createElement("a");
          a.className = "hd-menu-card";
          a.href = c.href;
          if (/^https?:/.test(c.href) && !isSkHub(c.href)) { a.target = "_blank"; a.rel = "noopener"; }
          a.innerHTML = '<svg class="hd-menu-card-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + (CARD_ICONS[c.icon] || CARD_ICONS.book) + '"/></svg><span></span><svg class="hd-menu-card-go" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
          a.querySelector("span").textContent = c.label;
          box.appendChild(a);
        });
        groups.appendChild(box);
      }
      content.replaceChildren(groups);
      return;
    }
    content.replaceChildren(menuTitle(data.title), makeList(data.items));
  }

  // スマホの左の列（大項目）。言語は上の帯にあるので、ここには出さない（大韓航空のモバイルと同じ）
  function renderMobileNav() {
    mnav.replaceChildren();
    navItems.filter(item => !item.hidden && !item.classList.contains("hd-lang")).forEach(item => {
      const type = item.dataset.menu;
      // ヘッダーの「アカウント」はスマホでは「ログイン」と出るが、左の列では大項目の名前（アカウント）にする
      const label = type === "account" ? "アカウント" : item.textContent.trim();
      if (type && MENUS[type]) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "hd-mnav-item";
        b.dataset.menu = type;
        b.textContent = label;
        b.addEventListener("click", () => selectMobileCategory(type, b));
        mnav.appendChild(b);
      } else {
        const a = document.createElement("a");
        a.className = "hd-mnav-item";
        a.href = item.getAttribute("href") || "#";
        a.textContent = label;
        if (item.target) { a.target = item.target; a.rel = item.rel || "noopener"; }
        mnav.appendChild(a);
      }
    });
  }

  // 左の列で選んだ大項目を、右の面に出す
  function selectMobileCategory(type, btn, immediate) {
    if (!MENUS[type]) return;
    activeType = type;
    mnav.querySelectorAll(".hd-mnav-item").forEach(el => {
      const on = el === btn;
      el.classList.toggle("is-active", on);
      if (on) el.setAttribute("aria-current", "true"); else el.removeAttribute("aria-current");
    });
    const run = () => { renderMenu(type); content.scrollTop = 0; };
    if (immediate) { clearTimeout(switchTimer); content.classList.remove("is-fading"); run(); fitHeight(); }
    else swapContent(run);
  }

  // 中身を入れ替えるときは一度フェードしてから高さを合わせ直す
  function swapContent(render) {
    clearTimeout(switchTimer);
    content.classList.add("is-fading");
    switchTimer = setTimeout(() => {
      render();
      fitHeight();
      requestAnimationFrame(() => content.classList.remove("is-fading"));
    }, 180);
  }

  function showPanel() {
    menu.classList.add("is-open");
    backdrop.classList.add("is-open");
    fitHeight();
  }

  function setMobileState(open, submenu) {
    if (menuBtn) {
      menuBtn.classList.toggle("is-open", open);
      menuBtn.setAttribute("aria-expanded", String(open));
      menuBtn.setAttribute("aria-label", open ? "閉じる" : "メニュー");
    }
    logo.classList.toggle("is-back", submenu);
    logo.setAttribute("aria-label", submenu ? "戻る" : "ホーム");
  }

  function openMenu(type, trigger) {
    if (isMobile() || !MENUS[type]) return;
    clearTimeout(closeTimer);
    setExpanded(trigger);
    if (activeType === type) return;
    if (activeType === null) {
      renderMenu(type);
      activeType = type;
      showPanel();
    } else {
      activeType = type;
      swapContent(() => renderMenu(type));
    }
  }

  function closeMenu() {
    clearTimeout(closeTimer);
    clearTimeout(switchTimer);
    activeType = null;
    mobileLevel = "root";
    setExpanded(null);
    menu.classList.remove("is-open");
    backdrop.classList.remove("is-open");
      if (menu.classList.contains("hd-mobile-mode")) menu.style.height = "";
      else menu.style.height = "0px";
    content.classList.remove("is-fading");
      document.documentElement.classList.remove("hd-menu-open");
    setMobileState(false, false);
  }

  function scheduleClose() {
    if (isMobile()) return;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => {
      const hovering = headerItems.some(el => el.matches(":hover")) || menu.matches(":hover");
      if (!hovering) closeMenu();
    }, 80);
  }

    // スマホのメニューを開く（大韓航空のモバイルと同じく、左の列のいちばん上の大項目を選んだ状態で開く）
    function openMobileDrawer() {
      renderMobileNav();
    activeType = null;
    mobileLevel = "root";
    showPanel();
    setMobileState(true, false);
      document.documentElement.classList.add("hd-menu-open");
      const first = mnav.querySelector("button.hd-mnav-item");
      if (first) selectMobileCategory(first.dataset.menu, first, true);
  }

  headerItems.forEach(item => {
    item.addEventListener("pointerenter", () => {
      if (isMobile()) return;
      clearTimeout(closeTimer);
      if (item.dataset.menu) openMenu(item.dataset.menu, item);
      else closeMenu();
    });
    item.addEventListener("pointerleave", scheduleClose);
  });

  triggers.forEach(trigger => {
    trigger.setAttribute("aria-haspopup", "true");
    trigger.setAttribute("aria-controls", "hd-menu");
    // キーボード操作でも開けるように
    trigger.addEventListener("focus", () => openMenu(trigger.dataset.menu, trigger));
    if (trigger.dataset.noNavigation === "true") {
      trigger.addEventListener("click", e => {
        e.preventDefault();
        openMenu(trigger.dataset.menu, trigger);
      });
    }
  });

  // 何もないところにマウスが来たら閉じる
  header.addEventListener("pointermove", e => {
    if (!isMobile() && e.target === header) closeMenu();
  });
  menu.addEventListener("pointerenter", () => { if (!isMobile()) clearTimeout(closeTimer); });
  menu.addEventListener("pointerleave", scheduleClose);
  menu.addEventListener("focusout", e => {
    if (!isMobile() && !menu.contains(e.relatedTarget) && !header.contains(e.relatedTarget)) closeMenu();
  });
  backdrop.addEventListener("pointerenter", scheduleClose);
  backdrop.addEventListener("click", closeMenu);

  if (menuBtn) {
    menuBtn.addEventListener("click", e => {
      if (!isMobile()) return;
      e.preventDefault();
        syncMobileMode();
      if (menu.classList.contains("is-open")) closeMenu();
        else openMobileDrawer();
    });
  }

    // 捕まえて先に見る（言語のダイアログが Esc で閉じるとき、メニューまで続けて閉じないように）
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || !menu.classList.contains("is-open")) return;
      if (document.querySelector(".lg-back.on")) return;
    const focusBack = triggers.find(t => t.getAttribute("aria-expanded") === "true") || menuBtn;
    closeMenu();
    if (focusBack && !isMobile()) focusBack.focus({ preventScroll: true });
    }, true);

  let lastMobile = isMobile();
  window.addEventListener("resize", () => {
    if (isMobile() !== lastMobile) {
      lastMobile = isMobile();
        syncMobileMode();
      closeMenu();
    } else if (menu.classList.contains("is-open")) {
      fitHeight();
    }
  }, { passive: true });

  window.addEventListener("scroll", () => {
      if (!isMobile() && menu.classList.contains("is-open") && !menu.contains(document.activeElement)) closeMenu();
  }, { passive: true });

  setMobileState(false, false);
  // ---------- 検索（全画面のパネル）: 「検索」を押すと開く。最近の検索（この端末だけ）と、トップキーワード ----------
  //   行き先は SK Hub Support の検索（?q=）
  (function searchPanel() {
    const SUPPORT_URL = "https://support.sk-hub.jp/";
    const RECENT_KEY = "sk_recent_search";
    const KEYWORDS = ["ログイン", "パスワード", "招待", "SK+", "データの削除", "Y-FILTER."];
    const triggers = Array.from(document.querySelectorAll(".site-header .hd-util a:first-child, .site-header .hd-msearch"));
    if (!triggers.length) return;
    const readRecent = () => { try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(v) ? v.filter(x => typeof x === "string").slice(0, 5) : []; } catch (e) { return []; } };
    const writeRecent = list => { try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 5))); } catch (e) { /* 保存できないときは、残さない */ } };
    const go = q => { const url = new URL(SUPPORT_URL); url.searchParams.set("q", q); location.href = url.href; };
    let panel = null, lastFocus = null;

    function build() {
      panel = document.createElement("div");
      panel.className = "hd-search";
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      panel.setAttribute("aria-label", "検索");
      panel.hidden = true;
      panel.innerHTML =
        '<div class="hd-search-bar"><a class="hd-search-logo" href="https://sk-hub.jp/" aria-label="' + "ホーム" + '"><img src="https://sk-hub.jp/assets/logo.svg" alt="" width="36" height="36"><span>SK Hub</span></a>' +
        '<button class="hd-search-close" type="button" aria-label="' + "閉じる" + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg></button></div>' +
        '<div class="hd-search-body"><h2>' + "検索" + '</h2>' +
        '<form class="hd-search-form" role="search"><input type="search" name="q" autocomplete="off" maxlength="100" aria-label="' + "検索" + '" placeholder="' + "記事を検索（例: ログイン、招待）" + '"><button type="submit" aria-label="' + "検索" + '"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg></button></form>' +
        '<div class="hd-search-cols"><section><h3>' + "最近の検索" + '</h3><div class="hd-search-recent"></div></section>' +
        '<section><h3>' + "トップキーワード" + '</h3><div class="hd-search-chips"></div></section></div></div>';
      document.body.appendChild(panel);
      const input = panel.querySelector("input");
      panel.querySelector(".hd-search-close").addEventListener("click", close);
      panel.querySelector("form").addEventListener("submit", e => {
        e.preventDefault();
        const q = input.value.trim();
        if (!q) { input.focus(); return; }
        writeRecent([q, ...readRecent().filter(x => x !== q)]);
        go(q);
      });
      const chips = panel.querySelector(".hd-search-chips");
      KEYWORDS.forEach(k => {
        const a = document.createElement("a");
        a.className = "hd-search-chip";
        a.textContent = k;
        a.href = SUPPORT_URL + "?q=" + encodeURIComponent(k);
        a.addEventListener("click", () => writeRecent([k, ...readRecent().filter(x => x !== k)]));
        chips.appendChild(a);
      });
      panel.addEventListener("keydown", e => {
        if (e.key === "Escape") { e.preventDefault(); close(); }
        if (e.key === "Tab") { // パネルの中で、フォーカスを回す
          const f = Array.from(panel.querySelectorAll("a[href], button, input")).filter(x => !x.hidden && x.offsetParent !== null);
          if (!f.length) return;
          const first = f[0], last = f[f.length - 1];
          if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
          else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        }
      });
    }
    function renderRecent() {
      const box = panel.querySelector(".hd-search-recent");
      const list = readRecent();
      box.replaceChildren();
      if (!list.length) { const p = document.createElement("p"); p.className = "hd-search-none"; p.textContent = "最近の検索はありません。"; box.appendChild(p); return; }
      list.forEach(q => {
        const a = document.createElement("a");
        a.className = "hd-search-rec";
        a.href = SUPPORT_URL + "?q=" + encodeURIComponent(q);
        a.textContent = q;
        box.appendChild(a);
      });
      const clear = document.createElement("button");
      clear.type = "button";
      clear.className = "hd-search-clear";
      clear.textContent = "履歴を消す";
      clear.addEventListener("click", () => { writeRecent([]); renderRecent(); });
      box.appendChild(clear);
    }
    function open(e) {
      if (e) e.preventDefault();
      if (!panel) build();
      lastFocus = document.activeElement;
      renderRecent();
      panel.hidden = false;
      document.documentElement.classList.add("hd-search-open");
      requestAnimationFrame(() => { panel.classList.add("is-open"); panel.querySelector("input").focus(); });
    }
    function close() {
      if (!panel || panel.hidden) return;
      panel.classList.remove("is-open");
      document.documentElement.classList.remove("hd-search-open");
      setTimeout(() => { panel.hidden = true; }, 200);
      if (lastFocus && lastFocus.focus) lastFocus.focus();
    }
    triggers.forEach(a => a.addEventListener("click", open));
  })();


  // スクロールしたら、上の段をしまう（sk-hub.jp と同じ）
  (function () {
    const root = document.documentElement;
    const on = () => root.classList.toggle("hd-scrolled", window.scrollY > 8);
    on();
    window.addEventListener("scroll", on, { passive: true });
  })();
})();
