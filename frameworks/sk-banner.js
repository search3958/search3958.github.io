// SK Hub アカウント（旧名 SK Hub Systems アカウント）を、上のバー（headerv2.js）の「アカウント」にする部品
//   ・未ログイン: 「アカウント」は表示しない（ヘッダーにもスマホのメニューにも出ない）
//   ・ログイン中: 「アカウント」を表示し、丸いアイコンを付ける。パネルに「アカウント管理」「ログアウト」。sk-banner.js もこのときだけ読み込む
//   ・認証は https://sk-hub.jp/assets/hub/sk-login.js（SK Hub アカウント）
import { skLogin, skLogout, skOnUser } from "https://sk-hub.jp/assets/hub/sk-login.js";

const ACCOUNT_URL = "https://account.sk-hub.jp/";
const BANNER_URL = "https://search3958.github.io/frameworks/sk-banner.js";
const TEXT = {
  "ja": { title: "SK Hub アカウント", login: "ログイン・アカウントを作成", about: "SK Hub アカウントとは", plus: "SK+ について", account: "アカウント", news: "お知らせ", plan: "プラン（SK+）", invites: "招待の状況", privacy: "データのダウンロード・削除", logout: "ログアウト" },
  "en": { title: "SK Hub account", login: "Sign in / create account", about: "What is an SK Hub account?", plus: "About SK+", account: "Account", news: "News", plan: "Plan (SK+)", invites: "Invitation status", privacy: "Download or delete your data", logout: "Sign out" },
  "ko": { title: "SK Hub 계정", login: "로그인·계정 만들기", about: "SK Hub 계정이란", plus: "SK+ 소개", account: "계정", news: "공지사항", plan: "플랜(SK+)", invites: "초대 현황", privacy: "데이터 다운로드·삭제", logout: "로그아웃" },
  "zh": { title: "SK Hub 账户", login: "登录、创建账户", about: "什么是 SK Hub 账户", plus: "关于 SK+", account: "账户", news: "公告", plan: "方案（SK+）", invites: "邀请状态", privacy: "下载或删除数据", logout: "退出登录" },
  "zh-tw": { title: "SK Hub 帳戶", login: "登入、建立帳戶", about: "什麼是 SK Hub 帳戶", plus: "關於 SK+", account: "帳戶", news: "公告", plan: "方案（SK+）", invites: "邀請狀態", privacy: "下載或刪除資料", logout: "登出" },
  "ru": { title: "Аккаунт SK Hub", login: "Войти или создать аккаунт", about: "Что такое аккаунт SK Hub?", plus: "О SK+", account: "Аккаунт", news: "Новости", plan: "План (SK+)", invites: "Статус приглашений", privacy: "Скачать или удалить данные", logout: "Выйти" }
};
function words() {
  let lang = "ja";
  try { lang = localStorage.getItem("selectedLang") || "ja"; } catch (e) { /* 読めなければ日本語 */ }
  if (typeof lang !== "string") return TEXT.ja;
  const key = lang.trim().toLowerCase().replace(/_/g, "-");
  return TEXT[key] || TEXT[key.startsWith("ko") ? "ko" : key.startsWith("ja") ? "ja" : "en"];
}
const SK = "https://sk-hub.jp";

const link = document.querySelector("header [data-headerv2-sk-account]");
let user = null;
let busy = false;
let bannerLoaded = false;

// ログイン中だけ sk-banner.js を読み込む（一度だけ）
function loadBanner() {
  if (bannerLoaded) return;
  bannerLoaded = true;
  import(BANNER_URL).catch(() => { bannerLoaded = false; });
}

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

async function login() {
  if (busy) return;
  busy = true;
  try { await skLogin(); } catch (e) { if (e && e.code !== "sk/rp-cancelled") alert(e.message || "ログインできませんでした。"); }
  busy = false;
}

function avatar(u, name, cls) {
  let av;
  if (u.photoURL) { av = el("img", cls); av.src = u.photoURL; av.alt = ""; av.referrerPolicy = "no-referrer"; }
  else av = el("span", cls, [...name][0].toUpperCase());
  return av;
}

// headerv2.js のパネルの中身（タイトル + リンクの並び）
window.headerv2Account = {
  render(content) {
    const w = words();
    content.append(el("div", "headerv2-menu-title", w.title));
    if (user) {
      const name = user.displayName || (user.email ? user.email.split("@")[0] : w.account);
      const me = el("div", "skb-me");
      const text = el("div", "skb-me-text");
      text.append(el("b", "", name));
      if (user.email) text.append(el("span", "", user.email));
      me.append(avatar(user, name, "skb-me-av"), text);
      content.append(me);
    }
    const list = el("ul", "headerv2-menu-list");
    const items = user
      ? [
        { label: w.account, href: ACCOUNT_URL },
        { label: w.news, href: ACCOUNT_URL + "#notices" },
        { label: w.plan, href: ACCOUNT_URL + "#plan" },
        { label: w.invites, href: ACCOUNT_URL + "invites/" },
        { label: w.privacy, href: ACCOUNT_URL + "#privacy" },
        { label: w.logout, run: () => skLogout() }
      ]
      : [
        { label: w.login, run: login },
        { label: w.about, href: "https://support.sk-hub.jp/?a=account-about" },
        { label: w.plus, href: SK + "/plus/" }
      ];
    items.forEach((item, index) => {
      const li = el("li");
      li.style.setProperty("--headerv2-item-index", String(index));
      const a = el("a", "headerv2-menu-link", item.label);
      a.href = item.href || "#";
      if (item.href) { a.target = "_blank"; a.rel = "noopener"; }
      if (item.run) a.addEventListener("click", (e) => { e.preventDefault(); item.run(); });
      li.appendChild(a);
      list.appendChild(li);
    });
    content.append(list);
  }
};

// SK のサイトのヘッダーと同じ、全幅の白いアカウントのメニュー（sk-hub.jp の assets/hub/hub-menu.js）を、ポインタを置いたときに出す（広い画面。スマホは今までのメニュー）
const MENU_JS = SK + "/assets/hub/hub-menu.js";
const wide = () => window.matchMedia("(min-width: 681px)").matches;
const accountMenu = window.headerv2Account;
let menu = null;

function hint() {
  if (!user) return null;
  const name = user.displayName || (user.email ? user.email.split("@")[0] : words().account);
  return { name, email: user.email || "", photo: user.photoURL || "", letter: [...name][0].toUpperCase(), color: "#051766", unread: 0, services: [] };
}

function paint() {
  if (!link) return;
  link.querySelector(".skb-av")?.remove();
  link.classList.toggle("is-on", !!user);
  if (!user) { window.headerv2Account = accountMenu; menu?.close(); return; }
  const name = user.displayName || (user.email ? user.email.split("@")[0] : words().account);
  link.prepend(avatar(user, name, "skb-av"));
  if (wide()) {
    window.headerv2Account = undefined; // 上から開く今までのメニューは、広い画面では使わない
    if (!menu) {
      menu = false;
      import(MENU_JS).then((m) => { menu = m.hubMenu({ anchor: link, getHint: hint, login, logout: () => skLogout(), extra: { title: "0F8 のデータを引き継ぐ", sub: "SK Hub ID のデータを、SK Hub アカウントへ", href: "https://search3958.github.io/accounts/migrate/", logo: "https://search3958.github.io/favicon.svg" } }); }).catch(() => { menu = null; window.headerv2Account = accountMenu; });
    } else if (menu) menu.refresh();
  } else {
    // 狭い画面では、今までの上から開くメニュー（広い画面のメニューは閉じる）
    window.headerv2Account = accountMenu;
    if (menu) menu.close();
  }
}
// 画面の幅が変わったとき（スマホ ⇔ PC）にも、メニューを選び直す。両方が同時に開く（二重になる）のを防ぐ
window.matchMedia("(min-width: 681px)").addEventListener("change", () => { if (user) paint(); });

if (link) {
  const style = document.createElement("style");
  // 未ログイン（is-on なし）のときは、デスクトップでも表示しない
  style.textContent = `
header > a[data-headerv2-sk-account]:not(.is-on){display:none!important}
header > a[data-headerv2-sk-account].is-on{cursor:pointer}
@media (min-width:681px){header > a[data-headerv2-sk-account].is-on{display:inline-flex;align-items:center;gap:7px}}
.skb-av{width:22px;height:22px;border-radius:50%;object-fit:cover;background:#fff;color:#051766;display:inline-grid;place-items:center;font-weight:700;font-size:11.5px;overflow:hidden;margin:-4px 0}
.skb-me{display:flex;align-items:center;gap:12px;margin:0 0 12px;padding:12px 14px;border-radius:22px;background:color-mix(in srgb,currentColor 10%,transparent)}
.skb-me-av{width:48px;height:48px;border-radius:22.4%;object-fit:cover;background:#fff;color:#051766;box-shadow:inset 0 0 0 1px rgba(5,23,102,.12);display:inline-grid;place-items:center;font-weight:500;font-size:20px;overflow:hidden;flex:none}
.skb-me-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.skb-me-text b{font-size:16px;font-weight:500}
.skb-me-text span{font-size:12px;opacity:.65;word-break:break-all}`;
  document.head.appendChild(style);

  // ログイン中の「アカウント」を押したら、ホバーで開くパネルを使う。未ログインなら何もしない（ログインはパネルの中から）
  link.addEventListener("click", (e) => { e.preventDefault(); if (!user) login(); else if (menu && wide()) menu.open(); });
}

// ログイン状態の購読はリンクの有無に関係なく行う
skOnUser((u) => {
  user = u;
  paint();
  if (u) loadBanner();
});