// SK Hub ID — 上のバー（SK Hub Systems のヘッダー）の動き
//   sk-hub.jp の assets/site.js の「ヘッダーメニュー」から、このページに要るところだけを持ってきたもの（見た目・動きは SK Hub Systems と同じ）。
//   PC: 項目にマウスを乗せると白いパネルが下に開く。スマホ: 2 本線ボタン → 一覧 → 項目を選ぶとロゴが「戻る」になる。
//   このページは sk-hub.jp とは別のサイト（search3958.github.io/accounts/）なので、行き先はすべて https://sk-hub.jp/... の絶対 URL。
//   本家のメニューを変えたときは、下の MENUS も同じように直す。
(function () {
  "use strict";

  const SK = "https://sk-hub.jp";
  const SUPPORT = "https://support.sk-hub.jp";

  // ---------- メニューの中身（assets/site.js の MENUS と同じ） ----------
  const MENUS = {
    // groups があると、見出しつきの列に分けて出す（スマホでは縦に並ぶ）
    products: {
      title: "プロダクト",
      groups: [
        {
          title: "プロダクト",
          items: [
            ["すべてのプロダクト", SK + "/products/"],
            ["SK+（有料プラン）", SK + "/plus/"],
            ["SK Hub Systems", SK + "/sk-hub-systems/"],
            ["SK's Brand", SK + "/brand/"],
            ["SK's Toolbox", SK + "/toolbox/"],
            ["早期アクセス（招待制）", SK + "/waiting/"]
          ]
        },
        {
          title: "SK のプロダクト",
          items: [
            ["Y-FILTER.", SK + "/products/y-filter/"],
            ["MALU", SK + "/products/malu/"],
            ["Nagi", SK + "/products/nagi/"],
            ["SK Study", SK + "/products/study/"],
            ["SK Hub Office", SK + "/products/office/"],
            ["SK's Lab", SK + "/lab/"]
          ]
        }
      ]
    },
    support: {
      title: "サポートと情報",
      groups: [
        {
          title: "困ったとき",
          items: [
            ["サポート記事", SUPPORT + "/"],
            ["お知らせ", SUPPORT + "/?type=news"],
            ["お問い合わせ", SUPPORT + "/contact/"],
            ["システム稼働状況", "https://status.sk-hub.jp/"]
          ]
        },
        {
          title: "情報",
          items: [
            ["アップデート", SK + "/updates/"],
            ["利用規約とプライバシーポリシー", SK + "/policies/"],
            ["Newsroom", SK + "/newsroom/"]
          ]
        }
      ]
    },
    sk: {
      title: "SK",
      items: [
        ["私について", SK + "/about/"],
        ["Newsroom", SK + "/newsroom/"],
        ["SK's Brand", SK + "/brand/"],
        ["Link & Credit", SK + "/credits/"],
        ["私のGitHub", "https://github.com/sy9-k"]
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
  const navItems = headerItems.filter(el => el.matches("a.hd-item"));
  const triggers = navItems.filter(el => el.dataset.menu);

  let activeType = null;
  let mobileLevel = "root";
  let closeTimer = null;
  let switchTimer = null;

  const isMobile = () => window.innerWidth <= MOBILE_BREAKPOINT;
  const fitHeight = () => { menu.style.height = `${inner.scrollHeight + (header.offsetHeight || 52)}px`; };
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

  const menuTitle = text => {
    const title = document.createElement("div");
    title.className = "hd-menu-title";
    title.textContent = text;
    return title;
  };

  function renderMenu(type) {
    const data = MENUS[type];
    if (!data) return;
    if (data.groups) {
      const groups = document.createElement("div");
      groups.className = "hd-menu-groups";
      let count = 0;
      data.groups.forEach(group => {
        const col = document.createElement("div");
        col.className = "hd-menu-group";
        col.append(menuTitle(group.title), makeList(group.items, count));
        count += group.items.length;
        groups.appendChild(col);
      });
      content.replaceChildren(groups);
      return;
    }
    content.replaceChildren(menuTitle(data.title), makeList(data.items));
  }

  function renderMobileRoot() {
    content.replaceChildren(makeList(navItems.filter(item => !item.hidden).map(item => {
      const type = item.dataset.menu;
      if (!type) return [item.textContent.trim(), item.getAttribute("href")];
      return [item.textContent.trim(), "#", e => { e.preventDefault(); openMobileSubmenu(type); }];
    })));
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
    menu.style.height = "0px";
    content.classList.remove("is-fading");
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

  function openMobileRoot() {
    renderMobileRoot();
    activeType = null;
    mobileLevel = "root";
    showPanel();
    setMobileState(true, false);
  }

  function openMobileSubmenu(type) {
    mobileLevel = "submenu";
    activeType = type;
    swapContent(() => renderMenu(type));
    setMobileState(true, true);
  }

  function backToMobileRoot() {
    mobileLevel = "root";
    activeType = null;
    swapContent(renderMobileRoot);
    setMobileState(true, false);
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
      if (menu.classList.contains("is-open")) closeMenu();
      else openMobileRoot();
    });
  }

  logo.addEventListener("click", e => {
    if (!isMobile() || mobileLevel !== "submenu" || !menu.classList.contains("is-open")) return;
    e.preventDefault();
    backToMobileRoot();
  });

  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || !menu.classList.contains("is-open")) return;
    const focusBack = triggers.find(t => t.getAttribute("aria-expanded") === "true") || menuBtn;
    closeMenu();
    if (focusBack && !isMobile()) focusBack.focus({ preventScroll: true });
  });

  let lastMobile = isMobile();
  window.addEventListener("resize", () => {
    if (isMobile() !== lastMobile) {
      lastMobile = isMobile();
      closeMenu();
    } else if (menu.classList.contains("is-open")) {
      fitHeight();
    }
  }, { passive: true });

  window.addEventListener("scroll", () => {
    if (menu.classList.contains("is-open") && !menu.contains(document.activeElement)) closeMenu();
  }, { passive: true });

  setMobileState(false, false);
})();
