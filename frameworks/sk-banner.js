// SK Hub Systems アカウントを、上のバー（headerv2.js）の「アカウント」にする部品
//   headerv2.js が読み込む。「アカウント」のリンクと、ホバーで開く下のパネルは headerv2.js のものをそのまま使うので、
//   ほかのリンク（Sentaroについて など）と、ホバー・開き方・スマホのメニューまで同じ動きになる。ここでは、パネルの中身と、ログインの処理だけを持つ
//   ・未ログイン: パネルに「ログイン」→ SK Hub のアカウントのポップアップ（「アカウント」を押しても同じ）
//   ・ログイン中: 丸いアイコンが付き、パネルに「アカウント管理」「ログアウト」
//   ・認証は https://sk-hub.jp/assets/hub/sk-login.js（SK Hub Systems アカウント）。アプリ側の保存は変わらない
import { skLogin, skLogout, skOnUser } from "https://sk-hub.jp/assets/hub/sk-login.js";

const ACCOUNT_URL = "https://account.sk-hub.jp/";
const TEXT = {
  "ja": { title: "SK Hub Systems アカウント", login: "ログイン・アカウントを作成", about: "SK Hub Systems アカウントとは", plus: "SK+ について", waiting: "早期アクセス（招待制）", account: "アカウント", news: "お知らせ", plan: "プラン（SK+）", invites: "招待の状況", privacy: "データのダウンロード・削除", logout: "ログアウト" },
  "en": { title: "SK Hub Systems account", login: "Sign in / create account", about: "What is an SK Hub Systems account?", plus: "About SK+", waiting: "Early access (invite-only)", account: "Account", news: "News", plan: "Plan (SK+)", invites: "Invitation status", privacy: "Download or delete your data", logout: "Sign out" },
  "ko": { title: "SK Hub Systems 계정", login: "로그인·계정 만들기", about: "SK Hub Systems 계정이란", plus: "SK+ 소개", waiting: "얼리 액세스(초대제)", account: "계정", news: "공지사항", plan: "플랜(SK+)", invites: "초대 현황", privacy: "데이터 다운로드·삭제", logout: "로그아웃" },
  "zh": { title: "SK Hub Systems 账户", login: "登录、创建账户", about: "什么是 SK Hub Systems 账户", plus: "关于 SK+", waiting: "抢先体验（邀请制）", account: "账户", news: "公告", plan: "方案（SK+）", invites: "邀请状态", privacy: "下载或删除数据", logout: "退出登录" },
  "zh-tw": { title: "SK Hub Systems 帳戶", login: "登入、建立帳戶", about: "什麼是 SK Hub Systems 帳戶", plus: "關於 SK+", waiting: "搶先體驗（邀請制）", account: "帳戶", news: "公告", plan: "方案（SK+）", invites: "邀請狀態", privacy: "下載或刪除資料", logout: "登出" }
};
function words() {
  let lang = "ja";
  try { lang = localStorage.getItem("selectedLang") || "ja"; } catch (e) { /* 読めなければ日本語 */ }
  return TEXT[lang] || TEXT[lang === "ko-kp" ? "ko" : "en"];
}
// SK Hub のサイトの「アカウント」のメニューと同じ並び（SK のサイトの assets/site.js の accountMenu）
const SK = "https://sk-hub.jp";

const link = document.querySelector("header [data-headerv2-sk-account]");
if (link) {
  const style = document.createElement("style");
  // 「アカウント」はほかのリンクと違って href がないので、ポインターだけ合わせる。ログイン中の丸いアイコンは SK Hub のサイトと同じ大きさ
  style.textContent = `
header > a[data-headerv2-sk-account]{cursor:pointer}
@media (min-width:681px){header > a[data-headerv2-sk-account]{display:inline-flex;align-items:center;gap:7px}}
.skb-av{width:22px;height:22px;border-radius:50%;object-fit:cover;background:#3e82ff;color:#fff;display:inline-grid;place-items:center;font-weight:700;font-size:11.5px;overflow:hidden;margin:-4px 0}
.skb-me{display:flex;align-items:center;gap:12px;margin:0 0 12px}
.skb-me-av{width:40px;height:40px;border-radius:50%;object-fit:cover;background:#3e82ff;color:#fff;display:inline-grid;place-items:center;font-weight:700;font-size:17px;overflow:hidden;flex:none}
.skb-me-text{display:flex;flex-direction:column;gap:2px;min-width:0}
.skb-me-text b{font-size:15px}
.skb-me-text span{font-size:12px;opacity:.65;word-break:break-all}`;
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

  // headerv2.js のパネルの中身（タイトル + リンクの並び）。ほかのメニューと同じ作り。SK Hub のサイトの「アカウント」と同じ項目
  window.headerv2Account = {
    render(content) {
      const w = words();
      const title = el("div", "headerv2-menu-title", w.title);
      content.append(title);
      if (user) {
        const name = user.displayName || (user.email ? user.email.split("@")[0] : w.account);
        const me = el("div", "skb-me");
        me.append(avatar(user, name, "skb-me-av"), el("div", "skb-me-text"));
        me.lastChild.append(el("b", "", name));
        if (user.email) me.lastChild.append(el("span", "", user.email));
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
          { label: w.plus, href: SK + "/plus/" },
          { label: w.waiting, href: SK + "/waiting/" }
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

  function avatar(u, name, cls) {
    let av;
    if (u.photoURL) { av = el("img", cls); av.src = u.photoURL; av.alt = ""; av.referrerPolicy = "no-referrer"; }
    else av = el("span", cls, [...name][0].toUpperCase());
    return av;
  }

  function paint() {
    link.querySelector(".skb-av")?.remove();
    if (!user) return;
    const name = user.displayName || (user.email ? user.email.split("@")[0] : words().account);
    const av = avatar(user, name, "skb-av");
    link.prepend(av);
  }

  // 「アカウント」を押したとき: 未ログインならログイン（ログイン中は、ホバーで開くパネルを使う）
  link.addEventListener("click", (e) => { e.preventDefault(); if (!user) login(); });
  skOnUser((u) => { user = u; paint(); });
}
