
/* 0F8 Account Client Service v3 (Sentaro — Artichoke Account linked)
 *
 * v2 の公開 API（window.OF8Account の関数名・戻り値の形）はそのまま維持し、
 * 裏で Artichoke Account（中央 Worker: https://artichoke-account.artichoke-dg.workers.dev,
 * seriesId: "sentaro"）と連携します。
 *
 *  - 両方ログイン済み（0F8 セッション ＋ Artichoke セッション／サイレント SSO）→ 自動で紐付け、
 *    0F8 の既存データを Artichoke の artichoke_storage（domains/<origin>）へ自動移行（元の 0F8
 *    accounts.data は書き換えない・移行済みはスキップ）。
 *  - 0F8 のみログイン済み・Artichoke 未ログイン → 現在のセッションは切らずに
 *    「次回ログイン時に Artichoke ログインを出す」フラグ（sentaro.artichoke.loginNext）を立てる。
 *  - 紐付け済み（sentaro.artichoke.linked）→ 片方（Artichoke か 0F8）でログインしていれば、
 *    もう片方も追加入力なしで自動的に有効になる。
 *  - ログアウト → Artichoke ごと一括ログアウト（中央 Worker の /v1/auth/logout で
 *    artichoke_sso Cookie 削除＋全系列トークン失効＋0F8 ローカルセッション破棄）。
 *  - Artichoke が使えない／失敗したときは従来の 0F8 に安全にフォールバックする。
 *
 * 機微情報（パスワード・トークン・復号キー）は localStorage の状態フラグには保存しません。
 */
(() => {
  "use strict";

  const OF8_CLIENT_CONFIG = Object.freeze({
    apiBase: "https://sentaro-0f8-accounts.takesen2278.workers.dev",
    popupUrl: "https://search3958.github.io/support/accounts/account-login.html",
    cookieToken: "__Host-of8_access_token",
    cookieSignature: "__Host-of8_access_signature",
    legacyCookieToken: "of8_access_token",
    legacyCookieSignature: "of8_access_signature",
    storageKey: "__of8_data_access_key_v2__",
    storageDataKey: "__of8_data_cache_v2__",
    popupWidth: 460,
    popupHeight: 720,
  });

  // Artichoke Account（中央 Worker）連携の設定。
  const ARTICHOKE_CONFIG = Object.freeze({
    apiBase: "https://artichoke-account.artichoke-dg.workers.dev",
    seriesId: "sentaro",
    // 公開済みの Artichoke Web クライアント SDK（ES module）を動的 import する。
    sdkUrl: "https://search3958.github.io/accounts/artichoke-client.js",
  });

  // localStorage に置く状態フラグ（どれも機微情報ではない）。値は JSON 文字列。
  const ARTICHOKE_STATE_KEYS = Object.freeze({
    linked: "sentaro.artichoke.linked",
    loginNext: "sentaro.artichoke.loginNext",
    loggedOut: "sentaro.artichoke.loggedOut",
  });

  // このオリジンに残っている Artichoke の端末資格情報キー（ログアウト時に掃除する）。
  const ARTICHOKE_CREDENTIAL_KEYS = Object.freeze([
    "artichoke.v1.sentaro.credentials",
    "artichoke.v1.common.credentials",
  ]);

  // 同一オリジンでのログインを許可する管理サイト。
  // この例外は完全一致で判定し、他のドメインには適用しません。
  const ALLOWED_SAME_ORIGIN = "https://search3958.github.io";

  // 2026-12-31: ceephi.com 系4オリジンは search3958.github.io と同一サイトの別ドメイン。
  // ログイン（同一オリジンポップアップ）と Artichoke アカウント同期の保存先を「同一オリジン」として
  // 扱う5オリジンのリスト（Artichoke Worker の ALLOWED_ORIGINS / 0F8 Worker の管理オリジンと同じ顔ぶれ）。
  const SAME_SITE_ORIGINS = Object.freeze([
    "https://search3958.github.io",
    "https://ceephi.com",
    "https://www.ceephi.com",
    "https://mirror.ceephi.com",
    "https://test.ceephi.com",
  ]);
  const SAME_SITE_CANONICAL_ORIGIN = "https://search3958.github.io";

  function isSameSiteOrigin(origin) {
    return SAME_SITE_ORIGINS.indexOf(String(origin || "").toLowerCase()) !== -1;
  }


  // アカウント状態が変わった（ログイン・ログアウト・他オリジンでの失効同期）ことを画面へ知らせるイベント。
  const ACCOUNT_STATE_EVENT = "of8-account-state-changed";

  const td = new TextDecoder();

  let artichokeSdkPromise = null;
  let artichokeClient = null;
  let reconcileCache = null;
  let reconcileInFlight = null;
  let lastKnownBackend = null;
  const RECONCILE_TTL_MS = 30 * 1000;

  // ボタン不要の即時 SSO（Safari/ITP 対応）: 裏 fetch で SSO Cookie が届かないときだけ
  // /v1/sso/check をトップレベルで 1 往復する。1 タブ 60 秒に 1 回まで（SDK の sessionStorage
  // クールダウン）＋ このページ読み込みでは 1 回だけ。往復前に元の URL の #... を控えて戻す。
  const SSO_REDIRECT_COOLDOWN_MS = 60 * 1000;
  const SSO_RETURN_STORAGE_KEY = "sentaro.artichoke.ssoReturn.v1";
  const SSO_RETURN_TTL_MS = 2 * 60 * 1000;
  let autoRedirectAttempted = false;
  let pageStartedLoggedIn = false;

  const ARTICHOKE_AUTH_ERROR_CODES = new Set([
    "token_revoked",
    "token_expired",
    "invalid_token",
    "token_rejected",
    "invalid_decrypt_key",
    "not_logged_in",
    "sso_session_invalid",
  ]);

  function clientLog(event, details = {}) {
    console.log("[0f8-client]", event, details);
  }

  function clientError(event, error, details = {}) {
    console.error(
      "[0f8-client]",
      event,
      error instanceof Error ? error.message : String(error),
      details,
    );
  }

  function errorMessageOf(error) {
    return error instanceof Error ? error.message : String(error);
  }

  function errorCodeOf(error) {
    return error && typeof error.code === "string" ? error.code : "";
  }

  function isArtichokeAuthError(error) {
    return !!error && (ARTICHOKE_AUTH_ERROR_CODES.has(error.code) || error.needRelogin === true);
  }

  function getOrigin() {
    const origin = location.origin.toLowerCase();

    if (
      !/^https:\/\//.test(origin) &&
      location.hostname !== "localhost" &&
      location.hostname !== "127.0.0.1"
    ) {
      throw new Error("0F8 requires an HTTPS origin.");
    }

    return origin;
  }

  function base64UrlBytes(value) {
    if (
      typeof value !== "string" ||
      !/^[A-Za-z0-9_-]*$/.test(value)
    ) {
      throw new Error("Invalid access-key encoding.");
    }

    const padded =
      value + "=".repeat((4 - (value.length % 4)) % 4);

    let binary;

    try {
      binary = atob(
        padded.replace(/-/g, "+").replace(/_/g, "/"),
      );
    } catch {
      throw new Error("Invalid access-key encoding.");
    }

    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    if (bytes.length !== 32) {
      throw new Error("Invalid data access key length.");
    }

    return bytes;
  }

  function getCookie(name) {
    const prefix = `${encodeURIComponent(name)}=`;

    const item = document.cookie
      .split(";")
      .find((entry) => entry.trim().startsWith(prefix));

    if (!item) return "";

    try {
      return decodeURIComponent(
        item.trim().slice(prefix.length),
      );
    } catch (error) {
      clientError("cookie_decode_failed", error, { name });
      return "";
    }
  }

  function getSessionCookie(name, legacyName) {
    return getCookie(name) || getCookie(legacyName);
  }

  function setCookie(name, value, maxAgeSeconds = 259200) {
    document.cookie =
      `${encodeURIComponent(name)}=${encodeURIComponent(value)}; ` +
      `Max-Age=${maxAgeSeconds}; Path=/; Secure; SameSite=Strict`;

    clientLog("cookie_saved", { name });
  }

  function deleteCookie(name) {
    document.cookie =
      `${encodeURIComponent(name)}=; ` +
      "Max-Age=0; Path=/; Secure; SameSite=Strict";

    clientLog("cookie_deleted", { name });
  }

  function saveAccessKey(value) {
    base64UrlBytes(value);

    localStorage.setItem(
      OF8_CLIENT_CONFIG.storageKey,
      value,
    );

    clientLog("data_access_key_saved");
  }

  function getAccessKey() {
    const value =
      localStorage.getItem(OF8_CLIENT_CONFIG.storageKey) || "";

    if (!value) {
      throw new Error(
        "データアクセスキーがありません。もう一度ログインしてください。",
      );
    }

    base64UrlBytes(value);

    return value;
  }

  function clearLocalSession() {
    deleteCookie(OF8_CLIENT_CONFIG.cookieToken);
    deleteCookie(OF8_CLIENT_CONFIG.cookieSignature);
    deleteCookie(OF8_CLIENT_CONFIG.legacyCookieToken);
    deleteCookie(OF8_CLIENT_CONFIG.legacyCookieSignature);

    localStorage.removeItem(OF8_CLIENT_CONFIG.storageKey);

    localStorage.removeItem(
      `${OF8_CLIENT_CONFIG.storageDataKey}:${getOrigin()}`,
    );

    for (const key of ARTICHOKE_CREDENTIAL_KEYS) {
      try {
        localStorage.removeItem(key);
      } catch { /* localStorage unavailable */ }
    }

    try {
      sessionStorage.removeItem("__of8_login_state_v2__");
    } catch { /* sessionStorage unavailable */ }

    clientLog("local_session_cleared");
  }

  function decodeTokenId(token) {
    const parts = String(token).split(".");

    if (parts.length !== 6 || parts[0] !== "v1") {
      throw new Error("Invalid access token.");
    }

    const padded =
      parts[3] + "=".repeat((4 - (parts[3].length % 4)) % 4);

    return td.decode(base64UrlBytesForToken(padded));
  }

  function base64UrlBytesForToken(value) {
    const binary = atob(
      value.replace(/-/g, "+").replace(/_/g, "/"),
    );

    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    return bytes;
  }

  function createLoginState() {
    const stateBytes = crypto.getRandomValues(
      new Uint8Array(24),
    );

    let binary = "";

    for (let i = 0; i < stateBytes.length; i++) {
      binary += String.fromCharCode(stateBytes[i]);
    }

    return btoa(binary)
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }

  function buildLoginUrl(state) {
    const origin = getOrigin();
    const url = new URL(OF8_CLIENT_CONFIG.popupUrl);

    url.searchParams.set("origin", origin);
    url.searchParams.set("state", state);

    // 修正:
    // search3958.github.io だけは、ログイン画面と
    // 呼び出し元が同じオリジンでも許可します。
    //
    // その他のサイトでは、同一オリジンを引き続き拒否します。
    if (
      url.origin === origin &&
      !isSameSiteOrigin(origin)
    ) {
      console.error("[0f8-client] login_popup_invalid_origin", {
        popupOrigin: url.origin,
        returnOrigin: origin,
        allowedSameOrigin: ALLOWED_SAME_ORIGIN,
      });

      throw new Error(
        "ログイン画面の配信元がアカウントサービスと一致していません。",
      );
    }

    clientLog("login_popup_origin_valid", {
      popupOrigin: url.origin,
      returnOrigin: origin,
      sameOriginAllowed: url.origin === origin,
      allowlisted: isSameSiteOrigin(origin),
    });

    return url;
  }

  function openPopup() {
    const state = createLoginState();
    const url = buildLoginUrl(state);
    const origin = getOrigin();

    sessionStorage.setItem(
      "__of8_login_state_v2__",
      state,
    );

    const left = Math.max(
      0,
      Math.round(
        (screen.width - OF8_CLIENT_CONFIG.popupWidth) / 2,
      ),
    );

    const top = Math.max(
      0,
      Math.round(
        (screen.height - OF8_CLIENT_CONFIG.popupHeight) / 2,
      ),
    );

    const features =
      `popup=yes,width=${OF8_CLIENT_CONFIG.popupWidth},` +
      `height=${OF8_CLIENT_CONFIG.popupHeight},` +
      `left=${left},top=${top}`;

    const windowName = `of8-account-login-${state}`;

    // 先に同一オリジンの空ウィンドウを作り、
    // 受信監視を開始してからログイン画面へ遷移します。
    // これにより postMessage の受信競合を防ぎます。
    const popup = window.open(
      "about:blank",
      windowName,
      features,
    );

    if (!popup) {
      sessionStorage.removeItem("__of8_login_state_v2__");

      console.error("[0f8-client] login_popup_blocked");

      throw new Error(
        "Login popup was blocked by the browser.",
      );
    }

    clientLog("login_popup_opened", {
      origin,
      popupOrigin: url.origin,
    });

    return { popup, state, url };
  }

  function waitForAuthResult(popup, state) {
    return new Promise((resolve, reject) => {
      const expectedOrigin =
        new URL(OF8_CLIENT_CONFIG.popupUrl).origin;

      if (!popup || typeof popup.closed !== "boolean") {
        reject(new Error("Login popup handle is invalid."));
        return;
      }

      let settled = false;
      let closeTimer = null;
      let timeout = null;

      function cleanup(removeState = true) {
        if (closeTimer !== null) {
          window.clearInterval(closeTimer);
        }

        if (timeout !== null) {
          window.clearTimeout(timeout);
        }

        window.removeEventListener("message", onMessage);

        if (removeState) {
          sessionStorage.removeItem(
            "__of8_login_state_v2__",
          );
        }
      }

      function fail(message, details = {}) {
        if (settled) return;

        settled = true;
        cleanup();

        clientError(
          "login_popup_failed",
          new Error(message),
          details,
        );

        reject(new Error(message));
      }

      function succeed(message) {
        if (settled) return;

        settled = true;
        cleanup();

        try {
          popup.close();
          clientLog("login_popup_closed_after_result");
        } catch (error) {
          clientError("login_popup_close_failed", error);
        }

        setCookie(
          OF8_CLIENT_CONFIG.cookieToken,
          message.accessToken,
        );

        setCookie(
          OF8_CLIENT_CONFIG.cookieSignature,
          message.signature,
        );

        saveAccessKey(message.dataAccessKey);

        const savedToken = getSessionCookie(
          OF8_CLIENT_CONFIG.cookieToken,
          OF8_CLIENT_CONFIG.legacyCookieToken,
        );

        const savedSignature = getSessionCookie(
          OF8_CLIENT_CONFIG.cookieSignature,
          OF8_CLIENT_CONFIG.legacyCookieSignature,
        );

        if (
          savedToken !== message.accessToken ||
          savedSignature !== message.signature
        ) {
          console.error(
            "[0f8-client] login_cookie_persist_failed",
            {
              tokenSaved: Boolean(savedToken),
              signatureSaved: Boolean(savedSignature),
            },
          );

          reject(
            new Error(
              "認証情報をこのサービスに保存できませんでした。Cookie設定を確認してください。",
            ),
          );

          return;
        }

        clientLog("login_completed", {
          id: decodeTokenId(message.accessToken),
          cookieSaved: true,
        });

        resolve({
          accessToken: message.accessToken,
          signature: message.signature,
          account: message.account,
        });
      }

      function onMessage(event) {
        // 同一オリジンを許可しても、
        // メッセージの送信元と state の検証は維持します。
        if (
          event.origin !== expectedOrigin ||
          event.source !== popup
        ) {
          return;
        }

        const message = event.data;

        if (
          !message ||
          message.type !== "OF8_AUTH_RESULT" ||
          message.version !== 2
        ) {
          return;
        }

        if (message.state !== state) return;

        if (
          typeof message.accessToken !== "string" ||
          typeof message.signature !== "string" ||
          typeof message.dataAccessKey !== "string"
        ) {
          fail("Authentication response is malformed.");
          return;
        }

        try {
          base64UrlBytes(message.dataAccessKey);
          decodeTokenId(message.accessToken);
        } catch (error) {
          fail(
            error instanceof Error
              ? error.message
              : "認証結果が不正です。",
          );

          return;
        }

        clientLog("auth_result_received", {
          origin: event.origin,
        });

        succeed(message);
      }

      window.addEventListener("message", onMessage);

      closeTimer = window.setInterval(() => {
        if (!popup.closed) return;

        fail(
          "ログイン画面が閉じられました。",
          { popupClosed: true },
        );
      }, 100);

      timeout = window.setTimeout(() => {
        try {
          popup.close();
        } catch (error) {
          clientError("login_popup_close_failed", error);
        }

        fail(
          "ログインウィンドウがタイムアウトしました。",
          { timeout: true },
        );
      }, 5 * 60 * 1000);

      clientLog("login_popup_monitoring_started");
    });
  }

  async function request(path, options = {}) {
    const method = options.method || "GET";
    const headers = new Headers(options.headers || {});

    headers.set("Accept", "application/json");

    if (options.body !== undefined) {
      headers.set("Content-Type", "application/json");
    }

    const token = getSessionCookie(
      OF8_CLIENT_CONFIG.cookieToken,
      OF8_CLIENT_CONFIG.legacyCookieToken,
    );

    const signature = getSessionCookie(
      OF8_CLIENT_CONFIG.cookieSignature,
      OF8_CLIENT_CONFIG.legacyCookieSignature,
    );

    if (token) {
      headers.set("Authorization", `Bearer ${token}`);
    }

    if (signature) {
      headers.set("X-OF8-Signature", signature);
    }

    if (options.dataAccess === true) {
      headers.set(
        "X-OF8-Data-Access-Key",
        getAccessKey(),
      );
    }

    const response = await fetch(
      `${OF8_CLIENT_CONFIG.apiBase}${path}`,
      {
        method,
        headers,
        body:
          options.body === undefined
            ? undefined
            : JSON.stringify(options.body),
        cache: "no-store",
        credentials: "omit",
      },
    );

    const text = await response.text();

    let data;

    try {
      data = text ? JSON.parse(text) : {};
    } catch (error) {
      clientError(
        "response_parse_failed",
        error,
        { path, status: response.status },
      );

      throw new Error(
        `Account service returned invalid JSON (${response.status}).`,
      );
    }

    if (!response.ok || data.ok === false) {
      const message =
        data?.error?.message ||
        `Account service error (${response.status}).`;

      clientError(
        "request_failed",
        new Error(message),
        {
          path,
          status: response.status,
          code: data?.error?.code,
        },
      );

      throw new Error(message);
    }

    if (data.token && data.signature) {
      setCookie(
        OF8_CLIENT_CONFIG.cookieToken,
        data.token,
      );

      setCookie(
        OF8_CLIENT_CONFIG.cookieSignature,
        data.signature,
      );

      clientLog("token_rotated", { path });
    }

    return data;
  }

  function domainDataCacheKey() {
    return `${OF8_CLIENT_CONFIG.storageDataKey}:${getOrigin()}`;
  }

  function readCache() {
    const raw = localStorage.getItem(domainDataCacheKey());

    if (!raw) {
      return { v: 1, items: {} };
    }

    try {
      const parsed = JSON.parse(raw);

      if (
        parsed?.v === 1 &&
        parsed.items &&
        typeof parsed.items === "object" &&
        !Array.isArray(parsed.items)
      ) {
        return parsed;
      }
    } catch (error) {
      clientError("cache_parse_failed", error);
    }

    return { v: 1, items: {} };
  }

  function writeCache(data) {
    localStorage.setItem(
      domainDataCacheKey(),
      JSON.stringify(data),
    );
  }

  // -------------------------------------------------------------------------
  // Artichoke Account integration (v3)
  // -------------------------------------------------------------------------

  function readStoredJson(key) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  function writeStoredJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      clientLog("state_store_failed", { key, message: errorMessageOf(error) });
    }
  }

  function removeStored(key) {
    try {
      localStorage.removeItem(key);
    } catch { /* ignore */ }
  }

  function getLinkedState() {
    const s = readStoredJson(ARTICHOKE_STATE_KEYS.linked);
    if (s && s.v === 1 && s.linked === true && typeof s.id === "string" && s.id) return s;
    return null;
  }

  function saveLinkedState(id, patch = {}) {
    const prev = getLinkedState();
    const sameAccount = !!(prev && prev.id === id);
    const next = {
      v: 1,
      id,
      linked: true,
      linkedAt: sameAccount && prev.linkedAt ? prev.linkedAt : Date.now(),
      ...patch,
    };
    if (next.migratedAt === undefined) delete next.migratedAt;
    writeStoredJson(ARTICHOKE_STATE_KEYS.linked, next);
    return next;
  }

  function setLoginNextFlag(id, reason) {
    const prev = readStoredJson(ARTICHOKE_STATE_KEYS.loginNext);
    const next = {
      v: 1,
      id: id || null,
      at: Date.now(),
      reason: reason || "of8_only",
    };
    if (prev && prev.id === next.id && prev.at && Date.now() - prev.at < 60 * 1000) return; // avoid noisy rewrites
    writeStoredJson(ARTICHOKE_STATE_KEYS.loginNext, next);
  }

  function clearLoginNextFlag() {
    removeStored(ARTICHOKE_STATE_KEYS.loginNext);
  }

  function getLoginNextFlag() {
    return readStoredJson(ARTICHOKE_STATE_KEYS.loginNext);
  }

  function setLoggedOutFlag(id) {
    writeStoredJson(ARTICHOKE_STATE_KEYS.loggedOut, { v: 1, id: id || null, at: Date.now() });
  }

  function clearLoggedOutFlag() {
    removeStored(ARTICHOKE_STATE_KEYS.loggedOut);
  }

  function isLoggedOutSuppressed() {
    return !!readStoredJson(ARTICHOKE_STATE_KEYS.loggedOut);
  }

  function loadArtichokeSdk() {
    if (!artichokeSdkPromise) {
      artichokeSdkPromise = import(ARTICHOKE_CONFIG.sdkUrl).catch((error) => {
        artichokeSdkPromise = null;
        clientLog("artichoke_sdk_unavailable", { message: errorMessageOf(error) });
        throw error;
      });
    }
    return artichokeSdkPromise;
  }

  async function getArtichokeClient() {
    if (artichokeClient) return artichokeClient;
    const mod = await loadArtichokeSdk();
    artichokeClient = new mod.ArtichokeClient({
      baseUrl: ARTICHOKE_CONFIG.apiBase,
      seriesId: ARTICHOKE_CONFIG.seriesId,
    });
    return artichokeClient;
  }

  // 0F8 のセッション（Cookie のトークンと署名）を通信なしで確認する。
  function readOf8SessionCookies() {
    const token = getSessionCookie(
      OF8_CLIENT_CONFIG.cookieToken,
      OF8_CLIENT_CONFIG.legacyCookieToken,
    );
    const signature = getSessionCookie(
      OF8_CLIENT_CONFIG.cookieSignature,
      OF8_CLIENT_CONFIG.legacyCookieSignature,
    );
    return { token: token || "", signature: signature || "" };
  }

  // 0F8 セッションの有効性を問い合わせる（期待される 401 でも console.error は出さない）。
  async function of8Introspect(token, signature) {
    try {
      const response = await fetch(`${OF8_CLIENT_CONFIG.apiBase}/v1/auth/introspect`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ token, signature }),
        cache: "no-store",
        credentials: "omit",
      });
      const data = await response.json().catch(() => null);
      return !!(response.ok && data && data.valid === true);
    } catch (error) {
      clientLog("of8_introspect_unavailable", { message: errorMessageOf(error) });
      return false;
    }
  }

  // 中央 SSO Cookie（artichoke_sso）が有効かの確認（読み取りのみ・200 を返す）。
  // あわせて Artichoke 側の同意記録（利用規約・プライバシーポリシー）を consent として返す。
  async function ssoSessionInfo() {
    try {
      const response = await fetch(`${ARTICHOKE_CONFIG.apiBase}/v1/sso/session`, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        credentials: "include",
      });
      const data = await response.json().catch(() => null);
      return {
        ok: response.ok,
        authenticated: !!(data && data.authenticated === true),
        id: data && typeof data.id === "string" ? data.id : null,
        series_id: data && typeof data.series_id === "string" ? data.series_id : null,
        expires_at: data && Number.isFinite(data.expires_at) ? data.expires_at : null,
        consent: consentInfoOf(data && data.consent),
      };
    } catch (error) {
      clientLog("sso_session_check_unavailable", { message: errorMessageOf(error) });
      return { ok: false, authenticated: false, consent: { agreed: false, policy_version: null } };
    }
  }

  // Artichoke の同意記録（{ agreed, policy_version }）。未記録・規約更新後・不明は agreed:false。
  function consentInfoOf(raw) {
    return {
      agreed: !!(raw && raw.agreed === true),
      policy_version: raw && typeof raw.policy_version === "string" ? raw.policy_version : null,
    };
  }

  function consentAgreedOf(sso) {
    return !!(sso && sso.consent && sso.consent.agreed === true);
  }

  // 端末の Artichoke 資格情報で現在の同意記録を読む（記録はしない・確認のみ）。
  // 通信失敗や未記録は agreed:false として扱い、自動同期（サイレント SSO・自動連携）を止める。
  async function fetchArtichokeConsent(creds) {
    if (!creds || typeof creds.id !== "string" || typeof creds.token_id !== "string" || typeof creds.decrypt_key !== "string") {
      return { agreed: false, policy_version: null, available: false };
    }
    try {
      const response = await fetch(`${ARTICHOKE_CONFIG.apiBase}/v1/account/consent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ id: creds.id, token_id: creds.token_id, decrypt_key: creds.decrypt_key }),
        cache: "no-store",
        credentials: "omit",
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || data.ok !== true) return { agreed: false, policy_version: null, available: false };
      return { ...consentInfoOf(data.consent), available: true };
    } catch (error) {
      clientLog("artichoke_consent_check_unavailable", { message: errorMessageOf(error) });
      return { agreed: false, policy_version: null, available: false };
    }
  }

  function notifyAccountStateChanged(detail) {
    try {
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function" && typeof CustomEvent === "function") {
        window.dispatchEvent(new CustomEvent(ACCOUNT_STATE_EVENT, { detail }));
      }
    } catch { /* ignore */ }
  }

  // 端末の Artichoke 資格情報がまだ有効かを読み取り専用 API（パスキー一覧）で確認し、あわせて
  // 利用規約・プライバシーポリシーへの同意記録を読む。
  // 認証エラー（他オリジンでのログアウト等で失効）→ status:"invalid"、通信・サーバー障害 → "unavailable"
  // （通信エラーでは誤ってログアウトしない）。consent は確認できるまで agreed:false。
  async function verifyArtichokeCreds(art) {
    const creds = art && typeof art.loadCredentials === "function" ? art.loadCredentials() : null;
    try {
      await art.listPasskeys();
    } catch (error) {
      if (isArtichokeAuthError(error)) return { status: "invalid", consent: null };
      const status = error && typeof error.status === "number" ? error.status : 0;
      if (status === 401 || status === 403) return { status: "invalid", consent: null };
      clientLog("artichoke_verify_unavailable", { code: errorCodeOf(error), message: errorMessageOf(error) });
      return { status: "unavailable", consent: null };
    }
    return { status: "valid", consent: creds ? await fetchArtichokeConsent(creds) : null };
  }

  // 他オリジン（Artichoke 管理画面等）でのログアウト・失効をこのオリジンにも同期する。
  // Artichoke 端末資格情報・0F8 Cookie・データキャッシュを破棄して未ログイン状態に戻す。
  function discardArtichokeSessionLocally(art, { id = null, reason = "session_invalid" } = {}) {
    try { if (art && typeof art.clearCredentials === "function") art.clearCredentials(); } catch { /* ignore */ }
    // このタブでも自動リダイレクト SSO を一時抑止する（タブ単位・10 分）。
    try { if (art && typeof art._setLoggedOutFlag === "function") art._setLoggedOutFlag(); } catch { /* ignore */ }
    clearLocalSession();
    clearLoginNextFlag();
    setLoggedOutFlag(id);
    invalidateState();
    clientLog("remote_logout_synced", { id, reason });
    notifyAccountStateChanged({
      loggedIn: false,
      reason,
      id: id || null,
      message: "別のページでログアウトしたか、ログインの有効期限が切れました。もう一度ログインしてください。",
    });
  }

  // 2026-12-31: Artichoke のアカウント同期データはサーバー上で domains/<origin> に
  // オリジン別保存される。ceephi.com 系4オリジンは search3958.github.io と同一サイトなので、
  // 同一オリジン扱いとして同じ保存先（canonical = domains/https://search3958.github.io）を共有する。
  // 既存の search3958.github.io のデータはそのまま読め、移行は不要。未知のオリジンは従来どおり。
  function artDomainPath() {
    const origin = getOrigin();
    const key = isSameSiteOrigin(origin) ? SAME_SITE_CANONICAL_ORIGIN : origin;
    return `domains/${key}`;
  }

  // Artichoke のデータ API は、series 側の内部ステータス（例: GET の 404 not_found）を
  // HTTP 200 の { ok: true, response: { ok: true, status: 404, data: { ok: false, error } } }
  // に包んで返すことがある。外側の ok だけを見ず、内側の data / status / error まで確認する。
  function artStorageFailure(res, fallbackMessage) {
    const inner = res && res.response;
    const d = inner && inner.data;
    const err = (d && d.error) || (inner && inner.error) || {};
    const e = new Error(typeof err.message === "string" && err.message ? err.message : fallbackMessage);
    if (typeof err.code === "string" && err.code) {
      e.code = err.code;
      if (ARTICHOKE_AUTH_ERROR_CODES.has(err.code)) e.needRelogin = true;
    }
    if (inner && Number.isFinite(inner.status)) e.status = inner.status;
    return e;
  }

  // Artichoke ストレージの domains/<origin> を読む（未保存なら null）。
  async function artStorageGet(art, path) {
    let res;
    try {
      res = await art.request({
        method: "GET",
        path: "/v1/storage/get",
        body: { path },
      });
    } catch (error) {
      if (error && (error.code === "not_found" || error.status === 404)) return null;
      throw error;
    }
    const inner = res && res.response;
    const d = inner && inner.data;
    if (d && d.ok === true) {
      return typeof d.value === "string" ? d.value : null;
    }
    const err = (d && d.error) || (inner && inner.error) || {};
    // 未保存のパス（初回利用のドメインなど）は「空」として扱い、エラーにしない。
    if (err.code === "not_found" || (inner && inner.status === 404)) return null;
    throw artStorageFailure(res, "storage_get_failed");
  }

  async function artStoragePut(art, path, value) {
    const res = await art.request({
      method: "PUT",
      path: "/v1/storage/put",
      body: { path, value },
    });
    const inner = res && res.response;
    const d = inner && inner.data;
    if (!d || d.ok !== true || d.stored !== true) {
      throw artStorageFailure(res, "Storage write failed.");
    }
    return true;
  }

  function parseDomainPayload(raw) {
    if (typeof raw !== "string") return { v: 1, items: {} };
    let parsed;
    try { parsed = JSON.parse(raw); } catch { parsed = null; }
    if (parsed && parsed.v === 1 && parsed.items && typeof parsed.items === "object" && !Array.isArray(parsed.items)) {
      return parsed;
    }
    return { v: 1, items: {} };
  }

  async function artReadDomain(art) {
    const raw = await artStorageGet(art, artDomainPath());
    if (raw === null) return { v: 1, items: {} };
    return parseDomainPayload(raw);
  }

  async function artWriteDomain(art, next) {
    await artStoragePut(art, artDomainPath(), JSON.stringify(next));
    return next;
  }

  // 従来の 0F8 /v1/data 読み書き（フォールバックおよび未移行セッション用）。
  async function syncFromServerLegacy() {
    const result = await request(
      "/v1/data",
      { dataAccess: true },
    );

    const data =
      result.data && result.data.v === 1
        ? result.data
        : { v: 1, items: {} };

    writeCache(data);

    clientLog("server_data_synced", {
      keys: Object.keys(data.items).length,
      empty: result.empty === true,
    });

    return data;
  }

  async function saveWholeObjectLegacy(next) {
    const confirmed = await request(
      "/v1/data",
      {
        method: "PUT",
        body: { data: next },
        dataAccess: true,
      },
    );

    const data =
      confirmed.data && confirmed.data.v === 1
        ? confirmed.data
        : next;

    writeCache(data);

    clientLog("data_saved_and_confirmed", {
      keys: Object.keys(data.items).length,
    });

    return data;
  }

  async function clearLegacy() {
    const result = await request(
      "/v1/data",
      {
        method: "DELETE",
        dataAccess: true,
      },
    );

    localStorage.removeItem(domainDataCacheKey());

    clientLog("current_domain_data_deleted", {
      deleted: result.deleted === true,
    });

    return { v: 1, items: {} };
  }

  // 0F8 の既存データを Artichoke の artichoke_storage へ移行する（元の 0F8 データは読み取りのみ）。
  //  - 中央 Worker の /v1/artichoke/migrate（data_access_key）で全ドメインを移行（移行済みは already）
  //  - このオリジンの domains/<origin> がまだ無ければ、0F8 /v1/data の内容をクライアント側で複製
  // 既に Artichoke 側にデータがあれば上書きしない（後から書いた Artichoke 側のデータを守る）。
  async function migrate0F8ToArtichoke(art, id) {
    let accessKey = "";
    try { accessKey = localStorage.getItem(OF8_CLIENT_CONFIG.storageKey) || ""; } catch { accessKey = ""; }
    if (!/^[A-Za-z0-9_-]{43}$/.test(accessKey)) {
      return { ok: false, reason: "no_data_access_key" };
    }

    let serverStatus = "unknown";
    try {
      const creds = art.loadCredentials();
      if (creds && creds.token_id) {
        const res = await art._post("/v1/artichoke/migrate", {
          id,
          token_id: creds.token_id,
          decrypt_key: creds.decrypt_key,
          data_access_key: accessKey,
        });
        if (res && res.migrated === true) serverStatus = "migrated";
        else if (res && res.already === true) serverStatus = "already";
        else if (res && res.empty === true) serverStatus = "empty";
        clientLog("artichoke_migrate_api", {
          id,
          status: serverStatus,
          domains_count: res && res.domains_count,
          items_count: res && res.items_count,
        });
      }
    } catch (error) {
      serverStatus = "api_failed";
      clientLog("artichoke_migrate_api_failed", { id, code: errorCodeOf(error), message: errorMessageOf(error) });
    }

    const path = artDomainPath();
    let existing = null;
    try {
      existing = await artStorageGet(art, path);
    } catch (error) {
      clientLog("artichoke_migration_storage_check_failed", { code: errorCodeOf(error) });
      return { ok: false, reason: "storage_check_failed" };
    }

    if (existing !== null) {
      // artichoke_storage に既にある → 移行済みとして扱う（上書きしない）。
      return { ok: true, status: serverStatus === "migrated" ? "migrated" : "already" };
    }

    let payload = null;
    try {
      payload = await syncFromServerLegacy();
    } catch (error) {
      clientLog("artichoke_migration_source_read_failed", { message: errorMessageOf(error) });
      return { ok: false, reason: "source_read_failed" };
    }
    const items = payload && payload.items ? Object.keys(payload.items).length : 0;
    if (items === 0) {
      // 0F8 側にこのオリジンのデータが無い。サーバー移行の結果（empty / already / migrated）で判断する。
      if (serverStatus === "empty" || serverStatus === "already" || serverStatus === "migrated") {
        return { ok: true, status: serverStatus };
      }
      return { ok: true, status: "empty" };
    }

    try {
      await artStoragePut(art, path, JSON.stringify(payload));
      writeCache(payload);
      clientLog("artichoke_migration_client_copied", { id, items });
      return { ok: true, status: "client-copied", items };
    } catch (error) {
      clientLog("artichoke_migration_client_copy_failed", { code: errorCodeOf(error), message: errorMessageOf(error) });
      return { ok: false, reason: "put_failed" };
    }
  }

  // -------------------------------------------------------------------------
  // ボタン不要の即時 SSO（Safari/ITP 対応のトップレベル往復）
  // -------------------------------------------------------------------------

  function isTopLevelWindow() {
    try {
      return typeof window !== "undefined" && window.top === window.self;
    } catch {
      return false;
    }
  }

  function readSsoReturnRecord() {
    try {
      const raw = sessionStorage.getItem(SSO_RETURN_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  function clearSsoReturnRecord() {
    try { sessionStorage.removeItem(SSO_RETURN_STORAGE_KEY); } catch { /* ignore */ }
  }

  // /v1/sso/check へ送る前に、往復後も残す「クエリ付きパス」と元のフラグメント（#...）を控える。
  // クエリは return_to がそのまま運び、フラグメントは completeSSORedirect が消した直後に戻す。
  function rememberReturnTarget() {
    const path = location.pathname + location.search;
    try {
      sessionStorage.setItem(SSO_RETURN_STORAGE_KEY, JSON.stringify({
        v: 1,
        at: Date.now(),
        path,
        hash: location.hash || "",
      }));
    } catch { /* ignore */ }
    return path;
  }

  function restoreReturnTarget() {
    const rec = readSsoReturnRecord();
    if (!rec || rec.v !== 1) return;
    const here = location.pathname + location.search;
    const at = Number(rec.at);
    const fresh = Number.isFinite(at) && Date.now() - at < SSO_RETURN_TTL_MS;
    if (!fresh || rec.path !== here) {
      clearSsoReturnRecord();
      return;
    }
    clearSsoReturnRecord();
    const hash = typeof rec.hash === "string" ? rec.hash : "";
    if (!hash || hash.length < 2 || location.hash) return;
    try {
      history.replaceState(history.state, "", here + hash);
    } catch {
      try { location.hash = hash; } catch { /* ignore */ }
    }
  }

  // 招待リンクのフラグメント（Winetime の #invite=...）のように、ページ自身が URL の # を
  // 状態として読むものは往復で失われやすいので、自動リダイレクトの対象から外してその場の URL を守る。
  function hasProtectedFragment() {
    try {
      return /^#(?:.*&)?invite=/.test(location.hash || "");
    } catch {
      return true;
    }
  }

  // このページ読み込みで、トップレベルの /v1/sso/check 往復を試してよいか。
  function canAutoRedirectSSO(art) {
    if (!art || typeof art.checkSSOViaRedirect !== "function") return false;
    if (autoRedirectAttempted || pageStartedLoggedIn) return false;
    if (!isTopLevelWindow()) return false; // iframe 内では遷移しない
    if (hasProtectedFragment()) return false;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
    return true;
  }

  async function tryRedirectSSO(art) {
    if (!canAutoRedirectSSO(art)) return { ok: false, skipped: true, reason: "not_allowed" };
    autoRedirectAttempted = true;
    rememberReturnTarget();
    let res = null;
    try {
      res = await art.checkSSOViaRedirect({
        returnTo: location.href.split("#")[0],
        cooldownMs: SSO_REDIRECT_COOLDOWN_MS,
      });
    } catch (error) {
      clientLog("sso_redirect_failed", { message: errorMessageOf(error) });
      res = { ok: false, reason: "navigation_failed" };
    }
    if (res && res.ok && res.redirecting) {
      clientLog("sso_redirect_started", { cooldownMs: SSO_REDIRECT_COOLDOWN_MS });
      return res;
    }
    // リダイレクトしなかった（クールダウン中等）→ 控えたフラグメントは使わない
    clearSsoReturnRecord();
    clientLog("sso_redirect_skipped", { reason: res && res.reason });
    return res || { ok: false, reason: "unavailable" };
  }

  async function computeState() {
    let art = null;
    try { art = await getArtichokeClient(); } catch { art = null; }

    // Safari/ITP 対応: このページが /v1/sso/check から #artichoke_sso_code=... で戻ってきた場合は、
    // 何より先にフラグメントを消してワンタイムコードを交換する（資格情報は端末に保存される）。
    // completeSSORedirect は最初の await より前に同期的に #artichoke_sso_* を消すので、
    // その直後に往復前の元のフラグメント（#...）を戻す（ページのスクリプトが走る前に元の URL 状態へ）。
    let ssoCompletion = null;
    if (art && typeof art.completeSSORedirect === "function") {
      try { ssoCompletion = art.completeSSORedirect(); } catch { ssoCompletion = null; }
    }
    restoreReturnTarget();
    if (ssoCompletion) {
      try { await ssoCompletion; } catch { /* ignore */ }
    }

    let artCreds = art && art.isLoggedIn() ? art.loadCredentials() : null;
    if (artCreds) {
      // このページ読み込み時点でログイン済みだった → このページでは自動リダイレクト SSO を始めない
      // （タブ復帰・他ページでのログアウト後の再計算で勝手に画面を遷移させない）。
      pageStartedLoggedIn = true;
    }
    let artViaSso = false;
    let remoteInvalidated = false;
    // 利用規約・プライバシーポリシーへの同意が Artichoke 側の記録で確認できたときだけ true。
    // false のあいだは自動同期（サイレント SSO・リダイレクト SSO・自動連携・自動移行）を行わない。
    let syncConsentOk = false;
    if (art && !artCreds && art.loadCredentials()) {
      // 期限切れ・壊れた端末資格情報は掃除する
      try { art.clearCredentials(); } catch { /* ignore */ }
    }

    // 端末の Artichoke 資格情報が他オリジンでのログアウト等で失効していないか確認する
    // （起動時・タブ復帰時の同期）。通信エラー時は "unavailable" で現状維持。
    // あわせて同意記録を読み、同意が確認できたアカウントだけ同期を許可する。
    if (art && artCreds) {
      const check = await verifyArtichokeCreds(art);
      if (check.status === "invalid") {
        discardArtichokeSessionLocally(art, { id: artCreds.id || null, reason: "session_invalid" });
        artCreds = null;
        remoteInvalidated = true;
      } else if (check.status === "valid" && check.consent && check.consent.agreed === true) {
        syncConsentOk = true;
      }
    }

    const cookies = readOf8SessionCookies();
    let of8Id = null;
    let of8Valid = false;
    const of8Present = !!(cookies.token && cookies.signature);
    if (of8Present) {
      try { of8Id = decodeTokenId(cookies.token); } catch { of8Id = null; }
      of8Valid = await of8Introspect(cookies.token, cookies.signature);
      if (!of8Valid) clientLog("of8_session_invalid");
    }

    const linkedState = getLinkedState();
    const suppressed = remoteInvalidated || isLoggedOutSuppressed();

    // 中央 SSO Cookie（artichoke_sso）は必要なときだけ確認する。
    //  - ログアウト直後の抑止中 → 再ログインしない（サーバー側の失効完了が確認できたらローカル抑止を解除）。
    //  - 0F8 のみログイン済み → いまのセッションは壊さず、裏 fetch で見えるときだけ Artichoke にも自動ログイン。
    //  - 0F8 も Artichoke も未ログイン → ボタン不要の即時 SSO。まず高速な裏 fetch（trySilentSSO）、
    //    失敗（Safari/ITP 等）したときだけ /v1/sso/check をトップレベルで 1 往復する。
    let ssoRedirect = null;
    if (art && !artCreds) {
      const tabLoggedOut = !suppressed
        && typeof art.isLoggedOutSuppressed === "function"
        && art.isLoggedOutSuppressed();
      if (suppressed) {
        const sso = await ssoSessionInfo();
        if (sso.ok && sso.authenticated === false) {
          // ログアウトはサーバー側でも完了している → 抑制フラグを解除（以後の新しいログインは自動で同期する）
          clearLoggedOutFlag();
        }
      } else if (tabLoggedOut) {
        // このタブでログアウトした直後（タブ単位・10 分）は自動リダイレクト SSO を抑止する。
        clientLog("sso_redirect_suppressed_tab_logout");
      } else if (of8Valid) {
        // 0F8 のみログイン済み: 現在のセッションは維持し、次回ログインのフラグを立てる。
        // 画面を勝手にリダイレクトして作業を中断しない（SSO Cookie が裏 fetch で見えるときだけ静かに Artichoke にもログイン）。
        // 同意が記録されていないアカウントは この自動ログイン（サイレント SSO）をしない。
        const sso = await ssoSessionInfo();
        if (sso.authenticated === true && !consentAgreedOf(sso)) {
          clientLog("silent_sso_skipped_consent_required", { id: sso.id || null });
        } else if (sso.authenticated === true) {
          try {
            const issued = await art.trySilentSSO();
            if (issued && issued.ok) {
              artCreds = art.loadCredentials();
              artViaSso = true;
              syncConsentOk = true;
              clientLog("silent_sso_completed", { id: artCreds && artCreds.id, series_id: artCreds && artCreds.series_id });
            }
          } catch (error) {
            clientLog("silent_sso_failed", { code: errorCodeOf(error) });
          }
        }
      } else {
        // 0F8 も Artichoke も未ログイン: ログインボタンを押さずに即時 SSO を試す。
        // ただし同意が記録されていないアカウントは自動同期をしない（同意は /v1/sso/session の
        // consent で判定する。未同意なら /v1/sso/issue も /v1/sso/check 往復も行わない）。
        let silent = null;
        try {
          const sso = await ssoSessionInfo();
          if (sso.authenticated === true && !consentAgreedOf(sso)) {
            silent = { ok: false, reason: "consent_required" };
            clientLog("sso_skipped_consent_required", { id: sso.id || null });
          } else {
            silent = await art.trySilentSSO();
          }
        } catch (error) {
          silent = { ok: false, reason: "unavailable" };
          clientLog("silent_sso_failed", { code: errorCodeOf(error), message: errorMessageOf(error) });
        }
        if (silent && silent.ok) {
          artCreds = art.loadCredentials();
          artViaSso = true;
          syncConsentOk = true;
          clientLog("silent_sso_completed", { id: artCreds && artCreds.id, series_id: artCreds && artCreds.series_id });
        } else {
          const reason = silent && typeof silent.reason === "string" ? silent.reason : "unavailable";
          // Safari/ITP では裏 fetch に Cookie が届かず 401（sso_session_invalid）になる。
          // 通信断（unavailable）やサーバー障害（http_5xx・invalid_response）ではページを巻き込んで遷移しない。
          // consent_required も対象外（同意が記録されるまでトップレベル遷移しない）。
          const canRedirect = reason === "sso_session_invalid" || reason === "not_logged_in"
            || reason === "http_401" || reason === "http_403" || reason === "forbidden";
          if (canRedirect) {
            ssoRedirect = await tryRedirectSSO(art);
          } else {
            clientLog("sso_redirect_not_needed", { reason });
          }
        }
      }
    }

    const artValid = !!(artCreds && artCreds.token_id && artCreds.decrypt_key && artCreds.expires_at > Date.now());
    const artId = artValid ? artCreds.id : null;

    let link = getLinkedState();
    let migration = null;

    if (artValid && of8Valid && artId && of8Id && artId === of8Id) {
      // ① 両方ログイン済み（同一アカウント）→ 自動で紐付け、未移行なら自動移行
      //    同意が確認できないアカウントは自動連携（紐付け・自動移行）をしない。
      if (!syncConsentOk) {
        clientLog("auto_link_skipped_consent_required", { id: artId });
      } else {
        if (!link || !link.linked || link.id !== artId) {
          link = saveLinkedState(artId, { migrated: false, source: "auto-detect", linkedAt: Date.now() });
          clientLog("auto_linked", { id: artId });
        }
        clearLoginNextFlag();
        if (!link.migrated && !link.dataFallback) {
          migration = await migrate0F8ToArtichoke(art, artId);
          if (migration && migration.ok) {
            link = saveLinkedState(artId, {
              migrated: true,
              migratedAt: Date.now(),
              migrationStatus: migration.status,
              migratedItems: migration.items === undefined ? null : migration.items,
            });
            clientLog("auto_migration_done", { id: artId, status: migration.status });
          } else {
            clientLog("auto_migration_pending", { id: artId, reason: migration && migration.reason });
          }
        }
      }
    } else if (artValid && !of8Valid) {
      // ② Artichoke にのみログイン済み（Artichoke 管理画面からの即時 SSO 交換・ログインを含む）→
      // この端末では 0F8 Cookie が無くても Artichoke セッションだけでログイン状態として使えるようにする。
      if (!link || !link.linked || link.id !== artId) {
        link = saveLinkedState(artId, { migrated: false, source: "artichoke-sso", linkedAt: Date.now() });
        clientLog("auto_linked_artichoke_only", { id: artId });
      }
      clearLoginNextFlag();
    } else if (of8Valid && !artValid) {
      // ③ 0F8 のみログイン済み・Artichoke 未ログイン → セッションは維持し、次回ログインのフラグを立てる
      setLoginNextFlag(of8Id, "of8_only");
      clientLog("login_next_flag_ready", { id: of8Id });
    } else if (of8Valid && artValid && artId && of8Id && artId !== of8Id) {
      clientLog("account_mismatch", { of8_id: of8Id, artichoke_id: artId });
    }

    // データの読み書き先を決める。
    let backend = "none";
    let accountId = null;
    const linkedWithArt = !!(link && link.linked) && artValid && artId === link.id;
    if (linkedWithArt) {
      const fallbackToOf8 = !!(link.dataFallback && of8Valid && of8Id === artId);
      if (!fallbackToOf8 && (link.migrated || !of8Valid || of8Id !== artId)) {
        backend = "artichoke";
        accountId = artId;
      } else {
        backend = "of8";
        accountId = of8Id;
      }
    } else if (of8Valid) {
      backend = "of8";
      accountId = of8Id;
    }

    const nextState = {
      of8: { present: of8Present, valid: of8Valid, id: of8Id },
      artichoke: { available: !!art, valid: artValid, id: artId, viaSSO: artViaSso, creds: artValid ? artCreds : null },
      linked: link,
      loginNext: getLoginNextFlag(),
      suppressed,
      migration,
      backend,
      accountId,
      ssoRedirect,
    };

    // 別タブ・別ページでのログアウト等でセッションが失われた（ログイン済み → 未ログイン）ときは、
    // 画面側（アカウント管理・記録メモ等）へ通知して表示を同期させる。
    if (lastKnownBackend && lastKnownBackend !== "none" && backend === "none" && !remoteInvalidated) {
      clientLog("session_lost_synced", { previous_backend: lastKnownBackend });
      notifyAccountStateChanged({
        loggedIn: false,
        reason: "session_lost",
        message: "別のページでログアウトしたか、ログインの有効期限が切れました。もう一度ログインしてください。",
      });
    }
    // 逆に、このページでは未ログインだった状態からログイン状態になった（タブ復帰での SSO 成立・戻る操作等）
    // ときも通知する。
    if (lastKnownBackend === "none" && backend !== "none" && !remoteInvalidated) {
      clientLog("session_restored_synced", { backend });
      notifyAccountStateChanged({ loggedIn: true, reason: "session_restored", id: accountId, message: "" });
    }
    lastKnownBackend = backend;
    return nextState;
  }

  function ensureState({ force = false } = {}) {
    if (!force && reconcileCache && Date.now() - reconcileCache.at < RECONCILE_TTL_MS) {
      return Promise.resolve(reconcileCache.state);
    }
    if (!force && reconcileInFlight) return reconcileInFlight;
    const run = (async () => {
      try {
        const state = await computeState();
        reconcileCache = { at: Date.now(), state };
        return state;
      } finally {
        if (reconcileInFlight === run) reconcileInFlight = null;
      }
    })();
    reconcileInFlight = run;
    return run;
  }

  function invalidateState() {
    reconcileCache = null;
  }

  async function tryRecoverArtichokeAuth() {
    try {
      const art = await getArtichokeClient();
      try { art.clearCredentials(); } catch { /* ignore */ }
      if (isLoggedOutSuppressed()) return false;
      const sso = await ssoSessionInfo();
      if (!sso.authenticated) return false;
      // 同意が記録されていないアカウントは自動リカバリ（サイレント SSO）をしない。
      if (!consentAgreedOf(sso)) {
        clientLog("artichoke_recover_skipped_consent_required", { id: sso.id || null });
        return false;
      }
      const issued = await art.trySilentSSO();
      if (issued && issued.ok) {
        invalidateState();
        clientLog("artichoke_session_recovered");
        return true;
      }
    } catch (error) {
      clientLog("artichoke_recover_failed", { code: errorCodeOf(error), message: errorMessageOf(error) });
    }
    return false;
  }

  async function canFallbackToOf8() {
    const cookies = readOf8SessionCookies();
    if (!cookies.token || !cookies.signature) return false;
    return of8Introspect(cookies.token, cookies.signature);
  }

  async function buildArtichokeAccountInfo(art) {
    const creds = art.loadCredentials();
    if (!creds || !creds.id) {
      const error = new Error("ログインしていません。もう一度ログインしてください。");
      error.code = "not_logged_in";
      throw error;
    }
    let account = { id: creds.id, name: creds.id, icon: null, iconMimeType: null };
    try {
      const res = await fetch(`${OF8_CLIENT_CONFIG.apiBase}/v1/public/accounts/${encodeURIComponent(creds.id)}`, {
        headers: { Accept: "application/json" },
        cache: "no-store",
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.ok === true && data.account && typeof data.account === "object") {
          account = { ...account, ...data.account };
        }
      }
    } catch (error) {
      clientLog("artichoke_public_profile_unavailable", { message: errorMessageOf(error) });
    }
    return {
      ok: true,
      account,
      permissions: { read: true, write: true },
      expiresAt: creds.expires_at,
      provider: "artichoke",
    };
  }

  async function buildArtichokeUsage(art) {
    const res = await art.request({
      method: "GET",
      path: "/v1/storage/list",
      body: { prefix: "" },
    });
    const d = res && res.response && res.response.data;
    if (!d || d.ok !== true || !Array.isArray(d.items)) {
      const e = new Error("容量情報を取得できませんでした。");
      e.code = "usage_unavailable";
      throw e;
    }
    let dataChars = 0;
    let dataBytes = 0;
    const domainMap = new Map();
    for (const item of d.items) {
      if (!item || typeof item.path !== "string") continue;
      const chars = Number(item.value_chars) || 0;
      dataChars += chars;
      dataBytes += chars;
      if (item.path.startsWith("domains/")) {
        const domain = item.path.slice("domains/".length);
        const row = domainMap.get(domain) || { domain, encryptedChars: 0, encryptedBytes: 0 };
        row.encryptedChars += chars;
        row.encryptedBytes += chars;
        domainMap.set(domain, row);
      }
    }
    return {
      ok: true,
      usage: {
        version: 2,
        dataChars,
        dataBytes,
        iconBytes: 0,
        accountInfoBytes: 0,
        tokenBytes: 0,
        accountStorageBytes: dataBytes,
        maxDataChars: 200000,
        domains: [...domainMap.values()].sort((a, b) => b.encryptedBytes - a.encryptedBytes),
      },
      provider: "artichoke",
    };
  }

  // -------------------------------------------------------------------------
  // Data API (backend: Artichoke when linked, 0F8 fallback)
  // -------------------------------------------------------------------------

  async function syncFromServer() {
    const state = await ensureState();
    if (state.backend === "artichoke") {
      let lastError = null;
      try {
        const art = await getArtichokeClient();
        const data = await artReadDomain(art);
        writeCache(data);
        clientLog("artichoke_data_synced", { keys: Object.keys(data.items).length });
        return data;
      } catch (error) {
        lastError = error;
        if (isArtichokeAuthError(error)) {
          const recovered = await tryRecoverArtichokeAuth();
          if (recovered) {
            try {
              const art = await getArtichokeClient();
              const data = await artReadDomain(art);
              writeCache(data);
              return data;
            } catch (retryError) {
              lastError = retryError;
            }
          }
        }
        if (await canFallbackToOf8()) {
          clientLog("artichoke_read_failed_fallback_of8", { code: errorCodeOf(lastError) });
          return syncFromServerLegacy();
        }
        throw lastError;
      }
    }
    if (state.backend === "of8") {
      return syncFromServerLegacy();
    }
    throw new Error("ログインしていません。もう一度ログインしてください。");
  }

  async function saveWholeObject(next) {
    if (
      !next ||
      next.v !== 1 ||
      !next.items ||
      typeof next.items !== "object" ||
      Array.isArray(next.items)
    ) {
      throw new Error("Invalid client data object.");
    }

    const state = await ensureState();
    if (state.backend === "artichoke") {
      let lastError = null;
      try {
        const art = await getArtichokeClient();
        const confirmed = await artWriteDomain(art, next);
        writeCache(confirmed);
        clientLog("artichoke_data_saved", { keys: Object.keys(confirmed.items).length });
        return confirmed;
      } catch (error) {
        lastError = error;
        if (isArtichokeAuthError(error)) {
          const recovered = await tryRecoverArtichokeAuth();
          if (recovered) {
            try {
              const art = await getArtichokeClient();
              const confirmed = await artWriteDomain(art, next);
              writeCache(confirmed);
              return confirmed;
            } catch (retryError) {
              lastError = retryError;
            }
          }
        }
        if (await canFallbackToOf8()) {
          clientLog("artichoke_write_failed_fallback_of8", { code: errorCodeOf(lastError) });
          const confirmed = await saveWholeObjectLegacy(next);
          // Artichoke 側に書けなかったので、この端末は当面 0F8 側を正とする（データを取りこぼさない）。
          try {
            const link = getLinkedState();
            if (link && state.artichoke && state.artichoke.id === link.id) {
              saveLinkedState(link.id, { dataFallback: true, dataFallbackAt: Date.now(), dataFallbackCode: errorCodeOf(lastError) });
              invalidateState();
            }
          } catch { /* ignore */ }
          return confirmed;
        }
        throw lastError;
      }
    }
    if (state.backend === "of8") {
      return saveWholeObjectLegacy(next);
    }
    throw new Error("ログインしていません。もう一度ログインしてください。");
  }

  // -------------------------------------------------------------------------
  // Login / Logout
  // -------------------------------------------------------------------------

  // 従来の 0F8 ログインポップアップ（Artichoke が使えないときの互換フォールバック）。
  async function loginLegacy() {
    const { popup, state, url } = openPopup();

    // メッセージの受信監視を開始してから、
    // ポップアップをログイン画面へ遷移させます。
    const resultPromise = waitForAuthResult(popup, state);

    try {
      popup.location.replace(url.toString());

      clientLog("login_popup_navigated", {
        popupOrigin: url.origin,
      });
    } catch (error) {
      try {
        popup.close();
      } catch (closeError) {
        clientError(
          "login_popup_close_failed",
          closeError,
        );
      }

      sessionStorage.removeItem(
        "__of8_login_state_v2__",
      );

      clientError(
        "login_popup_navigation_failed",
        error,
        { url: url.toString() },
      );

      throw new Error("ログイン画面を開けませんでした。");
    }

    const result = await resultPromise;

    try {
      const id = decodeTokenId(result.accessToken);
      // 0F8 のみのログインになったので、次回ログイン時に Artichoke ログインを出すフラグを立てる。
      setLoginNextFlag(id, "legacy_of8_login");
    } catch { /* ignore */ }
    clearLoggedOutFlag();
    invalidateState();
    try { await ensureState({ force: true }); } catch { /* ignore */ }

    return result;
  }

  async function login() {
    // ユーザーが明示的にログイン操作をした → ログアウト直後の自動 SSO 抑制を解除する。
    clearLoggedOutFlag();

    let art = null;
    try { art = await getArtichokeClient(); } catch { art = null; }

    if (art) {
      let cancelled = false;
      try {
        const res = await art.loginWithUI({
          mode: "popup",
          loginMode: "password",
        });
        if (!res || res.cancelled) {
          cancelled = true;
          throw new Error("ログイン画面が閉じられました。");
        }
        const creds = art.loadCredentials();
        const id = (creds && creds.id) || res.id;
        const prev = getLinkedState();
        const sameAccount = !!(prev && prev.id === id);
        let alreadyMigrated = sameAccount && prev.migrated === true;
        if (!alreadyMigrated) {
          // パスワードログインでは中央 Worker がログイン時に 0F8 → Artichoke へ自動移行する。
          // このオリジンの保存先ができていれば移行済みとして記録する（無ければ未移行のまま）。
          try {
            const existing = await artStorageGet(art, artDomainPath());
            if (existing !== null) alreadyMigrated = true;
          } catch { /* ignore */ }
        }
        saveLinkedState(id, {
          migrated: alreadyMigrated,
          migratedAt: alreadyMigrated ? (sameAccount && prev.migratedAt ? prev.migratedAt : Date.now()) : undefined,
          dataFallback: sameAccount && prev.dataFallback === true ? true : undefined,
          via: "artichoke-login",
        });
        clearLoginNextFlag();
        invalidateState();
        clientLog("artichoke_login_completed", { id });
        notifyAccountStateChanged({ loggedIn: true, id, reason: "login" });
        try { await ensureState({ force: true }); } catch { /* ignore */ }
        let account = { id };
        try { account = (await buildArtichokeAccountInfo(art)).account; } catch { /* ignore */ }
        return {
          ok: true,
          provider: "artichoke",
          account,
          linked: true,
          id,
        };
      } catch (error) {
        if (cancelled || errorMessageOf(error) === "ログイン画面が閉じられました。") {
          throw error;
        }
        clientLog("artichoke_login_failed_fallback_of8", {
          code: errorCodeOf(error),
          message: errorMessageOf(error),
        });
        // 以下で従来の 0F8 ログインへフォールバックする
      }
    }

    return loginLegacy();
  }

  async function logout() {
    const art = await getArtichokeClient().catch(() => null);
    const cookies = readOf8SessionCookies();
    const token = cookies.token;

    let id = null;
    const linked = getLinkedState();
    if (linked && linked.id) id = linked.id;
    if (token) {
      try { id = decodeTokenId(token) || id; } catch { /* ignore */ }
    }
    const artCreds = art ? art.loadCredentials() : null;
    if (artCreds && artCreds.id) id = artCreds.id;

    // 1) 中央 Artichoke の /v1/auth/logout（artichoke_sso Cookie 削除＋SSO セッション失効＋
    //    SSO 経由で発行した全トークン・全系列トークンの失効）。端末資格情報が無くても、
    //    分かっている id だけで Cookie セッションの失効と Cookie 削除を行う。
    if (art) {
      if (artCreds && artCreds.token_id && artCreds.decrypt_key) {
        try {
          await art._post("/v1/auth/logout", {
            id: artCreds.id,
            token_id: artCreds.token_id,
            decrypt_key: artCreds.decrypt_key,
          });
          clientLog("artichoke_logout_completed", { id: artCreds.id });
        } catch (error) {
          clientLog("artichoke_logout_primary_failed", { code: errorCodeOf(error) });
          if (id) {
            try {
              await art._post("/v1/auth/logout", { id });
              clientLog("artichoke_logout_cookie_session_completed", { id });
            } catch (fallbackError) {
              clientLog("artichoke_logout_failed", { code: errorCodeOf(fallbackError) });
            }
          }
        }
      } else if (id) {
        try {
          await art._post("/v1/auth/logout", { id });
          clientLog("artichoke_logout_cookie_session_completed", { id });
        } catch (error) {
          clientLog("artichoke_logout_failed", { code: errorCodeOf(error) });
        }
      }
      try { art.clearCredentials(); } catch { /* ignore */ }
    }

    // 2) 従来の 0F8 セッションのログアウト（サーバー側トークン失効）
    if (token) {
      try {
        await request(
          "/v1/auth/logout",
          { method: "POST", body: {} },
        );
      } catch (error) {
        clientError("logout_request_failed", error);
      }
    }

    // 3) ローカルのセッション・Cookie・資格情報・キャッシュを破棄
    clearLocalSession();
    clearLoginNextFlag();
    // ログアウト直後は、このタブでも自動リダイレクト SSO を抑止する（SDK のタブ単位フラグ・10 分）。
    try { if (art && typeof art._setLoggedOutFlag === "function") art._setLoggedOutFlag(); } catch { /* ignore */ }
    // ログアウト直後にサイレント SSO で再ログインしないよう、サーバー側の失効を確認するまで抑制する。
    setLoggedOutFlag(id || null);
    invalidateState();

    clientLog("logout_completed", { artichoke: !!art });
    notifyAccountStateChanged({ loggedIn: false, reason: "logout", id: id || null, message: "" });
  }

  async function getItem(key) {
    const data = await syncFromServer();
    const normalizedKey = String(key);

    return Object.prototype.hasOwnProperty.call(
      data.items,
      normalizedKey,
    )
      ? data.items[normalizedKey]
      : null;
  }

  async function setItem(key, value) {
    const data = await syncFromServer();

    data.items[String(key)] = String(value);

    return saveWholeObject(data);
  }

  async function removeItem(key) {
    const data = await syncFromServer();
    const normalizedKey = String(key);

    const existed = Object.prototype.hasOwnProperty.call(
      data.items,
      normalizedKey,
    );

    delete data.items[normalizedKey];

    await saveWholeObject(data);

    clientLog("item_removed", {
      key: normalizedKey,
      existed,
    });
  }

  // ---------------------------------------------------------------------------
  // 一括更新: 複数キーの追加・更新・削除を「読み込み 1 回 + 書き込み 1 回」で保存する。
  // 既存の setItem / removeItem は 1 キーごとに読み込み→書き込みを行うため、
  // 多数のキーをまとめて変えると往復回数が増える。setItems / batch は全変更を
  // メモリ上で適用してから domains/<origin> を 1 回だけ書き戻す。
  //   updates : { key: value } または [[key, value], ...]（値は setItem と同じく String 化）
  //   removals: 削除するキーの配列、または (items) => キー配列 の関数。
  //             関数は読み込んだ最新の items（コピー）を受け取る。副作用の無い関数にすること。
  //   removals を適用したあとに updates を適用する（同じキーなら updates が勝つ）。
  // ---------------------------------------------------------------------------
  function normalizeBatchUpdates(updates) {
    const out = {};
    if (!updates) return out;
    if (Array.isArray(updates)) {
      for (const pair of updates) {
        if (Array.isArray(pair) && pair.length >= 2) out[String(pair[0])] = String(pair[1]);
      }
      return out;
    }
    if (typeof updates === "object") {
      for (const [k, v] of Object.entries(updates)) out[String(k)] = String(v);
    }
    return out;
  }

  function applyItemChanges(data, setMap, removals) {
    const items = { ...(data && data.items && typeof data.items === "object" ? data.items : {}) };
    if (removals !== undefined && removals !== null) {
      const removeKeys = typeof removals === "function" ? removals({ ...items }) : removals;
      if (Array.isArray(removeKeys)) {
        for (const k of removeKeys) delete items[String(k)];
      }
    }
    for (const [k, v] of Object.entries(setMap)) items[k] = v;
    return { v: 1, items };
  }

  // 一括書き込みの同時実行を直列化する（読み込み→書き込みの間に別の一括書き込みが割り込むと更新が消えるため）。
  let batchWriteQueue = Promise.resolve();
  function queueBatchWrite(task) {
    const run = batchWriteQueue.then(task, task);
    batchWriteQueue = run.then(() => {}, () => {});
    return run;
  }

  function setItems(updates, removals) {
    const setMap = normalizeBatchUpdates(updates);
    return queueBatchWrite(async () => {
      const state = await ensureState();
      if (state.backend === "artichoke") {
        let lastError = null;
        try {
          const art = await getArtichokeClient();
          const current = await artReadDomain(art);
          const next = applyItemChanges(current, setMap, removals);
          const confirmed = await artWriteDomain(art, next);
          writeCache(confirmed);
          clientLog("artichoke_data_saved_batch", {
            keys: Object.keys(confirmed.items).length,
            updated: Object.keys(setMap).length,
          });
          return confirmed;
        } catch (error) {
          lastError = error;
          if (isArtichokeAuthError(error)) {
            const recovered = await tryRecoverArtichokeAuth();
            if (recovered) {
              try {
                const art = await getArtichokeClient();
                const current = await artReadDomain(art);
                const next = applyItemChanges(current, setMap, removals);
                const confirmed = await artWriteDomain(art, next);
                writeCache(confirmed);
                return confirmed;
              } catch (retryError) {
                lastError = retryError;
              }
            }
          }
          if (await canFallbackToOf8()) {
            clientLog("artichoke_write_failed_fallback_of8", { code: errorCodeOf(lastError) });
            const current = await syncFromServerLegacy();
            const next = applyItemChanges(current, setMap, removals);
            const confirmed = await saveWholeObjectLegacy(next);
            // saveWholeObject と同じく、Artichoke 側に書けなかったのでこの端末は当面 0F8 側を正とする。
            try {
              const link = getLinkedState();
              if (link && state.artichoke && state.artichoke.id === link.id) {
                saveLinkedState(link.id, { dataFallback: true, dataFallbackAt: Date.now(), dataFallbackCode: errorCodeOf(lastError) });
                invalidateState();
              }
            } catch { /* ignore */ }
            return confirmed;
          }
          throw lastError;
        }
      }
      if (state.backend === "of8") {
        const current = await syncFromServerLegacy();
        const next = applyItemChanges(current, setMap, removals);
        return saveWholeObjectLegacy(next);
      }
      throw new Error("ログインしていません。もう一度ログインしてください。");
    });
  }

  // ops: [{ type: "set", key, value }, { type: "remove", key }, ...]（type の別名 op も可）
  function batch(ops) {
    const updates = {};
    const removals = [];
    for (const item of Array.isArray(ops) ? ops : []) {
      if (!item || typeof item !== "object") continue;
      const type = item.type || item.op;
      if (type === "set" || type === "put") {
        updates[String(item.key)] = String(item.value);
      } else if (type === "remove" || type === "delete") {
        removals.push(String(item.key));
      }
    }
    return setItems(updates, removals);
  }

  async function clear() {
    const state = await ensureState();
    if (state.backend === "artichoke") {
      let lastError = null;
      try {
        const art = await getArtichokeClient();
        await art.request({ method: "DELETE", path: "/v1/storage/delete", body: { path: artDomainPath() } });
        localStorage.removeItem(domainDataCacheKey());
        clientLog("artichoke_domain_data_deleted");
        return { v: 1, items: {} };
      } catch (error) {
        lastError = error;
        if (isArtichokeAuthError(error)) {
          const recovered = await tryRecoverArtichokeAuth();
          if (recovered) {
            try {
              const art = await getArtichokeClient();
              await art.request({ method: "DELETE", path: "/v1/storage/delete", body: { path: artDomainPath() } });
              localStorage.removeItem(domainDataCacheKey());
              return { v: 1, items: {} };
            } catch (retryError) { lastError = retryError; }
          }
        }
        if (await canFallbackToOf8()) return clearLegacy();
        throw lastError;
      }
    }
    if (state.backend === "of8") return clearLegacy();
    throw new Error("ログインしていません。もう一度ログインしてください。");
  }

  async function deleteDomainData() {
    return clear();
  }

  async function keys() {
    return Object.keys(
      await syncFromServer().then((data) => data.items),
    );
  }

  async function length() {
    return (await keys()).length;
  }

  async function key(index) {
    return (await keys())[index] ?? null;
  }

  async function accountInfo() {
    const state = await ensureState();
    if (state.backend === "artichoke") {
      try {
        const art = await getArtichokeClient();
        return await buildArtichokeAccountInfo(art);
      } catch (error) {
        if (await canFallbackToOf8()) {
          clientLog("artichoke_account_info_fallback_of8", { code: errorCodeOf(error) });
          return request("/v1/account/info");
        }
        throw error;
      }
    }
    return request("/v1/account/info");
  }

  async function getAccountInfo() {
    return accountInfo();
  }

  async function usage() {
    const state = await ensureState();
    if (state.backend === "artichoke") {
      try {
        const art = await getArtichokeClient();
        return await buildArtichokeUsage(art);
      } catch (error) {
        if (await canFallbackToOf8()) {
          clientLog("artichoke_usage_fallback_of8", { code: errorCodeOf(error) });
          return request("/v1/account/usage");
        }
        throw error;
      }
    }
    return request("/v1/account/usage");
  }

  async function getUsage() {
    return usage();
  }

  async function isLoggedIn() {
    try {
      const state = await ensureState();
      return state.backend !== "none";
    } catch (error) {
      clientLog("session_check_failed", { message: errorMessageOf(error) });
      return false;
    }
  }

  // 画面・テスト向けの読み取り専用ステータス（資格情報は含めない）。
  async function authState() {
    const state = await ensureState();
    return {
      backend: state.backend,
      accountId: state.accountId,
      linked: !!(state.linked && state.linked.linked),
      linkedId: state.linked ? state.linked.id : null,
      migrated: !!(state.linked && state.linked.migrated === true),
      loginNext: !!state.loginNext,
      of8Valid: state.of8.valid,
      artichokeValid: state.artichoke.valid,
      artichokeViaSSO: state.artichoke.viaSSO,
      ssoRedirecting: !!(state.ssoRedirect && state.ssoRedirect.redirecting),
    };
  }

  window.OF8Account = Object.freeze({
    login,
    logout,
    getItem,
    setItem,
    removeItem,
    setItems,
    batch,
    clear,
    deleteDomainData,
    keys,
    length,
    key,
    accountInfo,
    getAccountInfo,
    usage,
    getUsage,
    isLoggedIn,
    sync: syncFromServer,
    constants: OF8_CLIENT_CONFIG,
    readCache,
    // v3 additions (non-breaking)
    authState,
    artichokeConfig: ARTICHOKE_CONFIG,
    stateKeys: ARTICHOKE_STATE_KEYS,
    stateEvent: ACCOUNT_STATE_EVENT,
  });

  clientLog("client_service_ready", {
    version: 3,
    origin: location.origin,
    artichoke: ARTICHOKE_CONFIG.apiBase,
    series: ARTICHOKE_CONFIG.seriesId,
  });

  // ページ読み込み直後に一度だけ状態確認を走らせる（両方ログイン済みなら操作なしで自動紐付け）。
  try {
    setTimeout(() => {
      ensureState().catch(() => { /* ignore */ });
    }, 0);
  } catch { /* ignore */ }

  // タブ復帰時: 他オリジン（Artichoke 管理画面等）でのログアウトを同期し、ログイン中の
  // Artichoke 資格情報を失効チェックする（通信エラーでは誤ログアウトしない）。
  // 同じオリジンの別タブで既に資格情報が消えている場合も、強制再計算して「ログイン済み → 未ログイン」
  // の変化をログアウト画面へ通知する（computeState 内の session_lost_synced）。
  try {
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", () => {
        if (typeof document.visibilityState === "string" && document.visibilityState !== "visible") return;
        invalidateState();
        ensureState({ force: true }).catch(() => { /* ignore */ });
      });
    }
  } catch { /* ignore */ }
})();
