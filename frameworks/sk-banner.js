// SK Hub Systems アカウントを、上のバー（headerv2.js）の「アカウント」にする部品
//   headerv2.js が読み込む。「アカウント」のリンクと、ホバーで開く下のパネルは headerv2.js のものをそのまま使うので、
//   ほかのリンク（Sentaroについて など）と、ホバー・開き方・スマホのメニューまで同じ動きになる。ここでは、パネルの中身と、ログインの処理だけを持つ
//   ・未ログイン: パネルに「ログイン」→ SK Hub のアカウントのポップアップ（「アカウント」を押しても同じ）
//   ・ログイン中: 丸いアイコンが付き、パネルに「アカウント管理」「ログアウト」
//   ・認証は https://sk-hub.jp/assets/hub/sk-login.js（SK Hub Systems アカウント）。アプリ側の保存は変わらない
import { skLogin, skLogout, skOnUser } from "https://sk-hub.jp/assets/hub/sk-login.js";

const ACCOUNT_URL = "https://account.sk-hub.jp/";
const TEXT = {
  ja: { account: "アカウント", login: "ログイン", manage: "アカウント管理", logout: "ログアウト" },
  en: { account: "Account", login: "Sign in", manage: "Manage account", logout: "Sign out" },
  ko: { account: "계정", login: "로그인", manage: "계정 관리", logout: "로그아웃" },
  zh: { account: "账户", login: "登录", manage: "管理账户", logout: "退出登录" },
  "zh-tw": { account: "帳戶", login: "登入", manage: "管理帳戶", logout: "登出" },
  ru: { account: "Аккаунт", login: "Войти", manage: "Управление аккаунтом", logout: "Выйти" }
};
function words() {
  let lang = "ja";
  try { lang = localStorage.getItem("selectedLang") || "ja"; } catch (e) { /* 読めなければ日本語 */ }
  return TEXT[lang] || TEXT[lang === "ko-kp" ? "ko" : "ja"];
}

const link = document.querySelector("header [data-headerv2-sk-account]");
if (link) {
  const style = document.createElement("style");
  // 「アカウント」はほかのリンクと違って href がないので、ポインターだけ合わせる。ログイン中の丸いアイコンは SK Hub のサイトと同じ大きさ
  style.textContent = `
header > a[data-headerv2-sk-account]{cursor:pointer}
@media (min-width:681px){header > a[data-headerv2-sk-account]{display:inline-flex;align-items:center;gap:7px}}
.skb-av{width:22px;height:22px;border-radius:50%;object-fit:cover;background:#3e82ff;color:#fff;display:inline-grid;place-items:center;font-weight:700;font-size:11.5px;overflow:hidden;margin:-4px 0}`;
  document.head.appendChild(style);

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let user = null;
  let busy = false;

  async function login() {
    if (busy) return;
    busy = true;
    try { await skLogin(); } catch (e) { if (e && e.code !== "sk/rp-cancelled") alert(e.message || "ログインできませんでした。"); }
    busy = false;
  }

  // headerv2.js のパネルの中身（タイトル + リンクの並び）。ほかのメニューと同じ作り
  window.headerv2Account = {
    render(content) {
      const w = words();
      const title = el("div", "headerv2-menu-title", user ? (user.displayName || (user.email ? user.email.split("@")[0] : w.account)) : w.account);
      const list = el("ul", "headerv2-menu-list");
      const items = user
        ? [{ label: w.manage, href: ACCOUNT_URL, blank: true }, { label: w.logout, run: () => skLogout() }]
        : [{ label: w.login, run: login }];
      items.forEach((item, index) => {
        const li = el("li");
        li.style.setProperty("--headerv2-item-index", String(index));
        const a = el("a", "headerv2-menu-link", item.label);
        a.href = item.href || "#";
        if (item.blank) { a.target = "_blank"; a.rel = "noopener"; }
        if (item.run) a.addEventListener("click", (e) => { e.preventDefault(); item.run(); });
        li.appendChild(a);
        list.appendChild(li);
      });
      content.append(title, list);
    }
  };

  function paint() {
    link.querySelector(".skb-av")?.remove();
    if (!user) return;
    const name = user.displayName || (user.email ? user.email.split("@")[0] : words().account);
    let av;
    if (user.photoURL) { av = el("img", "skb-av"); av.src = user.photoURL; av.alt = ""; av.referrerPolicy = "no-referrer"; }
    else av = el("span", "skb-av", [...name][0].toUpperCase());
    link.prepend(av);
  }

  // 「アカウント」を押したとき: 未ログインならログイン（ログイン中は、ホバーで開くパネルを使う）
  link.addEventListener("click", (e) => { e.preventDefault(); if (!user) login(); });
  skOnUser((u) => { user = u; paint(); });
}
