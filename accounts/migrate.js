// Sentaro — 0F8 データの引き継ぎページ (https://search3958.github.io/accounts/migrate.html)
//
// Flow (no password re-entry):
//  1. Artichoke session: device credentials in this origin's localStorage, or else the central
//     single sign-on cookie (ArtichokeClient.trySilentSSO → POST /v1/sso/issue, nothing typed).
//  2. 0F8 session: the credentials client-service.js keeps for search3958.github.io
//     (__Host-of8_access_token / __Host-of8_access_signature cookies + the data access key in
//     localStorage). The 0F8 server (sentaro-0f8-accounts) decrypts the domain data with that
//     key and returns the plaintext payload { v: 1, items: {...} } for this origin.
//  3. The decrypted payload is sent to Artichoke's /v1/storage/put (artichoke_storage,
//     path = domains/https://search3958.github.io) through the Artichoke data API.
// The original 0F8 data (accounts.data) is never modified or deleted — the page only reads it.
// DOM is updated with textContent only (no innerHTML).

import { ArtichokeClient, ArtichokeError } from "./artichoke-client.js";

const WORKER_BASE_URL = "https://artichoke-account.artichoke-dg.workers.dev";
const ORIGIN = "https://search3958.github.io";
const DOMAIN_PATH = `domains/${ORIGIN}`;
const LEGACY_STORAGE_KEY = "artichoke.v1.sentaro.credentials";
const OF8_FALLBACK_CONFIG = {
  apiBase: "https://sentaro-0f8-accounts.takesen2278.workers.dev",
  cookieToken: "__Host-of8_access_token",
  cookieSignature: "__Host-of8_access_signature",
  legacyCookieToken: "of8_access_token",
  legacyCookieSignature: "of8_access_signature",
  storageKey: "__of8_data_access_key_v2__",
};

const client = new ArtichokeClient({ baseUrl: WORKER_BASE_URL, seriesId: null });

const $ = (id) => document.getElementById(id);
const VIEWS = ["checking", "done", "auto", "login", "error"];

function showView(name) {
  for (const view of VIEWS) {
    const node = $(`view-${view}`);
    if (node) node.hidden = view !== name;
  }
}

function showDone({ title, text, count, skipped }) {
  $("done-title").textContent = title;
  $("done-text").textContent = text;
  $("done-count").textContent = `${count} 件`;
  $("skipped-count").textContent = `${skipped} 件`;
  showView("done");
}

function showError(message) {
  $("error-text").textContent = message;
  showView("error");
}

function showLogin(message) {
  $("login-text").textContent = message;
  showView("login");
}

// ---------- Artichoke session ------------------------------------------------

// 以前の管理画面（series 固定）の保存先に残っているログイン状態があれば引き継ぐ。
function adoptLegacySession() {
  try {
    if (client.loadCredentials()) return;
    const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return;
    const creds = JSON.parse(raw);
    if (creds && typeof creds.id === "string" && typeof creds.token_id === "string" && typeof creds.decrypt_key === "string") {
      client.saveCredentials(creds);
    }
  } catch { /* localStorage unavailable */ }
}

async function ensureArtichokeSession() {
  if (client.isLoggedIn()) return true;
  // 中央 SSO Cookie（artichoke_sso）が有効なら追加入力なしでログインできる。
  const sso = await client.trySilentSSO();
  return !!(sso && sso.ok && client.isLoggedIn());
}

const AUTH_CODES = new Set(["token_revoked", "token_expired", "invalid_token", "token_rejected", "invalid_decrypt_key", "not_logged_in"]);
function isAuthError(err) {
  return !!(err && (err.needRelogin || (err instanceof ArtichokeError && AUTH_CODES.has(err.code))));
}

function friendlyError(err) {
  const code = err && err.code;
  if (code === "popup_blocked") return "ポップアップがブロックされました。ブラウザの設定で、このサイトのポップアップを許可してもう一度お試しください。";
  if (code === "login_ui_timeout") return "ログインの画面が閉じられました。もう一度お試しください。";
  return "ログインを完了できませんでした。時間をおいてもう一度お試しください。";
}

// ---------- 0F8 session (client-service.js storage) --------------------------

function of8Config() {
  const cfg = window.OF8Account && window.OF8Account.constants;
  return cfg || OF8_FALLBACK_CONFIG;
}

function readCookie(name) {
  const prefix = `${encodeURIComponent(name)}=`;
  const item = document.cookie.split(";").find((entry) => entry.trim().startsWith(prefix));
  if (!item) return "";
  try { return decodeURIComponent(item.trim().slice(prefix.length)); } catch { return ""; }
}

function setCookie(name, value) {
  document.cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; Max-Age=259200; Path=/; Secure; SameSite=Strict`;
}

function readOf8Session() {
  const cfg = of8Config();
  const token = readCookie(cfg.cookieToken) || readCookie(cfg.legacyCookieToken);
  const signature = readCookie(cfg.cookieSignature) || readCookie(cfg.legacyCookieSignature);
  let dataAccessKey = "";
  try { dataAccessKey = localStorage.getItem(cfg.storageKey) || ""; } catch { /* ignore */ }
  const ready = !!(token && signature && /^[A-Za-z0-9_-]{43}$/.test(dataAccessKey));
  return { ready, token, signature, dataAccessKey, apiBase: String(cfg.apiBase || "").replace(/\/+$/, ""), cfg };
}

// 0F8 サーバーに暗号化データを要求する。復号は端末が持つデータアクセスキー
// （X-OF8-Data-Access-Key）を使って 0F8 サーバーが行い、平文の { v: 1, items } が返る。
async function fetchOf8Data(session) {
  let res;
  try {
    res = await fetch(`${session.apiBase}/v1/data`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${session.token}`,
        "X-OF8-Signature": session.signature,
        "X-OF8-Data-Access-Key": session.dataAccessKey,
      },
      cache: "no-store",
      credentials: "omit",
    });
  } catch {
    const err = new Error("0F8 サーバーに接続できませんでした。通信環境を確認してもう一度お試しください。");
    err.fromOf8 = true;
    throw err;
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!res.ok || !json || json.ok === false) {
    const err = new Error(res.status === 401 || res.status === 403
      ? "0F8 アカウントのログインの有効期限が切れています。0F8 にログインし直してから、このページをもう一度開いてください。"
      : "0F8 データを取得できませんでした。時間をおいてもう一度お試しください。");
    err.fromOf8 = true;
    throw err;
  }
  // client-service.js と同じく、応答で更新されたセッションを Cookie に反映する。
  if (json.token && json.signature) {
    try {
      setCookie(session.cfg.cookieToken, json.token);
      setCookie(session.cfg.cookieSignature, json.signature);
    } catch { /* ignore */ }
  }
  return json.data && typeof json.data === "object" ? json.data : { v: 1, items: {} };
}

// ---------- Artichoke storage ------------------------------------------------

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function sameJson(a, b) {
  try { return canonical(a) === canonical(b); } catch { return false; }
}

async function readStoredDomainValue() {
  const res = await client.request({ method: "GET", path: "/v1/storage/get", body: { path: DOMAIN_PATH } });
  const data = res && res.response && res.response.data;
  if (!data || data.ok !== true) return null;
  return typeof data.value === "string" ? data.value : null;
}

async function putStoredDomainValue(value) {
  const res = await client.request({ method: "PUT", path: "/v1/storage/put", body: { path: DOMAIN_PATH, value } });
  const data = res && res.response && res.response.data;
  if (!data || data.ok !== true || data.stored !== true) {
    const code = (data && data.error && data.error.code) || "put_failed";
    throw new ArtichokeError(code, (data && data.error && data.error.message) || "保存できませんでした。");
  }
}

async function migrateOnce(of8) {
  const payload = await fetchOf8Data(of8);
  const items = payload && payload.items && typeof payload.items === "object" ? Object.keys(payload.items).length : 0;
  const existing = await readStoredDomainValue();
  if (existing !== null) {
    let parsed = null;
    try { parsed = JSON.parse(existing); } catch { parsed = null; }
    if (parsed !== null && sameJson(parsed, payload)) {
      return { title: "すでに引き継ぎ済みです", text: "この 0F8 データはすでに Artichoke に引き継がれています。追加の操作は必要ありません。", count: 0, skipped: items };
    }
  }
  if (items === 0) {
    return { title: "引き継ぐデータはありません", text: "0F8 アカウントに保存されているデータが見つかりませんでした。", count: 0, skipped: 0 };
  }
  await putStoredDomainValue(JSON.stringify(payload));
  return { title: "引き継ぎが完了しました", text: "0F8 アカウントのデータを Artichoke へ引き継ぎました。元のデータはそのまま残っています。", count: items, skipped: 0 };
}

// ---------- main flow ---------------------------------------------------------

let running = false;

async function runFlow() {
  if (running) return;
  running = true;
  try {
    showView("checking");
    adoptLegacySession();

    for (let attempt = 0; attempt < 2; attempt++) {
      const loggedIn = await ensureArtichokeSession();
      const of8 = readOf8Session();

      if (loggedIn && of8.ready) {
        let outcome;
        try {
          outcome = await migrateOnce(of8);
        } catch (err) {
          if (isAuthError(err)) { client.clearCredentials(); continue; } // 端末の認証が無効 → SSO で取り直して一度だけやり直す
          if (err && err.fromOf8) { showError(err.message); return; }
          showError("引き継ぎを完了できませんでした。時間をおいてもう一度お試しください。");
          return;
        }
        showDone(outcome);
        return;
      }

      if (loggedIn && !of8.ready) {
        // Artichoke にはログイン済み。0F8 のログインがこの端末に残っていなければ、
        // ログイン時に自動移行が走っているので追加操作は不要。
        showView("auto");
        return;
      }

      showLogin(of8.ready
        ? "この端末の 0F8 データを引き継ぐには、Artichoke アカウントでログインしてください。ログインすると自動で引き継ぎます。"
        : "Artichoke アカウントでログインしてください。Sentaro で Artichoke を通してログインすると、0F8 のデータは自動で引き継がれます。");
      return;
    }

    showLogin("ログインの有効期限が切れました。もう一度ログインしてください。");
  } finally {
    running = false;
  }
}

async function onLoginClick() {
  if (running) return;
  const button = $("login-button");
  button.disabled = true;
  try {
    // Worker ホストの /login（ログイン / 新規作成・パスワード / パスキー）をポップアップで開く。
    // 中央 SSO Cookie が有効なら、開いた画面がそのまま自動ログインして閉じる。
    const res = await client.loginWithUI({ mode: "popup", loginMode: "password" });
    if (res && res.cancelled) return;
  } catch (err) {
    showError(friendlyError(err));
    return;
  } finally {
    button.disabled = false;
  }
  await runFlow();
}

$("login-button").addEventListener("click", onLoginClick);
$("retry-button").addEventListener("click", () => { runFlow(); });

runFlow();
