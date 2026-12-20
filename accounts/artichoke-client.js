// Artichoke Account — Web client SDK (zero dependencies, ES module).
//
// Responsibilities:
//  - login (mode: 'password' | 'passkey'; the backend still accepts legacy 'both'), passkey registration through WebAuthn
//  - device-local credential store: token_id + decrypt_key only (the key never leaves this device except to the Artichoke endpoint)
//  - silent single sign-on: when the central Worker's HttpOnly SSO cookie is valid, trySilentSSO() / ensureSession()
//    obtain a fresh token_id + decrypt_key for the same account without asking the user for anything
//  - automatic token renewal after 24h with the same renewal_request_id reused on retry (30s server grace)
//  - data requests with request_id deduplication, automatic recovery on token_reissue_required
//  - logout via the Artichoke logout UI (popup or iframe, strict postMessage origin + nonce checks)

export class ArtichokeError extends Error {
  constructor(code, message, status = 0, details = null) {
    super(message || code);
    this.name = "ArtichokeError";
    this.code = code;
    this.status = status;
    this.details = details || null;
  }
}

export function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

function defaultStorage() {
  try {
    if (typeof localStorage !== "undefined") return localStorage;
  } catch { /* access denied */ }
  return memoryStorage();
}

const enc = new TextEncoder();

// --- Safari / ITP-safe SSO redirect roundtrip ----------------------------------------
// sessionStorage record (per tab): { v:1, state, at, returnTo } while a redirect is in flight,
// then { v:1, at, result } after it returned (used as a short cooldown so we never loop).
// The logged-out suppression flag is per-tab as well (see isLoggedOutSuppressed).
const SSO_REDIRECT_KEY = "artichoke.sso.redirect.v1";
const LOGGED_OUT_KEY = "artichoke.v1.loggedOut";
const SSO_HANDOFF_CODE_RE = /^[A-Za-z0-9_-]{43}$/;
export const SSO_REDIRECT_DEFAULT_COOLDOWN_MS = 60 * 1000;
export const LOGGED_OUT_SUPPRESSION_MS = 10 * 60 * 1000;

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value) {
  const padded = value + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomToken(byteLength) {
  const bytes = new Uint8Array(byteLength);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < byteLength; i++) bytes[i] = Math.floor(Math.random() * 256);
  return bytesToBase64Url(bytes).replace(/[-_]/g, "x");
}

function credentialsFromResponse(res) {
  return {
    id: res.id,
    series_id: res.series_id,
    token_id: res.token_id,
    decrypt_key: res.decrypt_key,
    issued_at: res.issued_at,
    expires_at: res.expires_at,
    renew_after: res.renew_after,
    login_mode: res.login_mode || null,
    degraded: !!res.degraded,
    limited_to_series: res.limited_to_series || null,
    failed_series: (res.sync && res.sync.failed_series) || [],
  };
}

export class ArtichokeClient {
  constructor({
    baseUrl,
    seriesId = "sentaro",
    storage = null,
    fetchImpl = null,
    now = () => Date.now(),
    webAuthn = null,
    windowRef = null,
    fetchTimeoutMs = 15000,
    logoutTimeoutMs = 120000,
    loginUiUrl = null,
    loginTimeoutMs = 120000,
    requesterOrigin = null,
    sessionStorage: sessionStore = null,
    suppressLoggedOutMs = LOGGED_OUT_SUPPRESSION_MS,
  } = {}) {
    if (!baseUrl) throw new Error("baseUrl is required");
    this.baseUrl = String(baseUrl).replace(/\/+$/, "");
    this.origin = new URL(this.baseUrl).origin;
    // Origin of the page that embeds the SDK. The Worker's login/logout UI posts its
    // result back here, which is usually different from the API/Worker origin above.
    this.requesterOrigin = String(
      requesterOrigin
      || (windowRef && windowRef.location && windowRef.location.origin)
      || (typeof window !== "undefined" && window && window.location && window.location.origin)
      || this.origin,
    ).replace(/\/+$/, "");
    // seriesId: a series app (e.g. Sentaro) names its series. `null` / "" is the common
    // Artichoke client: no series is chosen or sent, and the Worker finds the account's
    // series automatically across every enabled series.
    this.seriesId = (seriesId === null || seriesId === undefined || seriesId === "") ? null : String(seriesId);
    this.storage = storage || defaultStorage();
    this.fetchImpl = fetchImpl || ((...args) => fetch(...args));
    this.now = now;
    this.webAuthn = webAuthn || (typeof navigator !== "undefined" ? navigator.credentials : null);
    this.windowRef = windowRef || (typeof window !== "undefined" ? window : null);
    this.fetchTimeoutMs = fetchTimeoutMs;
    this.logoutTimeoutMs = logoutTimeoutMs;
    // Login UI is hosted by the Artichoke Worker itself (/login, same origin as the API).
    this.loginUiUrl = String(loginUiUrl || `${this.baseUrl}/login`);
    this.loginTimeoutMs = loginTimeoutMs;
    this.storageKey = `artichoke.v1.${this.seriesId ?? "common"}.credentials`;
    // sessionStorage holds only the redirect state (CSRF state + cooldown); never credentials.
    let store = sessionStore || (this.windowRef && this.windowRef.sessionStorage) || null;
    if (!store) {
      try { if (typeof sessionStorage !== "undefined") store = sessionStorage; } catch { /* access denied */ }
    }
    this.sessionStorage = store || memoryStorage();
    this.suppressLoggedOutMs = Number.isFinite(Number(suppressLoggedOutMs)) && Number(suppressLoggedOutMs) >= 0
      ? Number(suppressLoggedOutMs)
      : LOGGED_OUT_SUPPRESSION_MS;
  }

  // ---- device-local credential management -----------------------------------

  // ---- Safari / ITP-safe SSO redirect roundtrip -----------------------------

  _readSsoRedirectRecord() {
    try {
      const raw = this.sessionStorage.getItem(SSO_REDIRECT_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch { return null; }
  }

  _writeSsoRedirectRecord(value) {
    try { this.sessionStorage.setItem(SSO_REDIRECT_KEY, JSON.stringify(value)); } catch { /* ignore */ }
  }

  _setLoggedOutFlag() {
    try { this.sessionStorage.setItem(LOGGED_OUT_KEY, JSON.stringify({ v: 1, at: this.now() })); } catch { /* ignore */ }
  }

  _clearLoggedOutFlag() {
    try { this.sessionStorage.removeItem(LOGGED_OUT_KEY); } catch { /* ignore */ }
  }

  // True for a short while after a logout in THIS tab: automatic redirect SSO stays off so the
  // page does not bounce straight back through /v1/sso/check. Kept in sessionStorage on purpose:
  // a NEW tab (e.g. opened after logging in again on another origin) is not suppressed and can
  // pick up the fresh central SSO session with one redirect.
  isLoggedOutSuppressed() {
    try {
      const raw = this.sessionStorage.getItem(LOGGED_OUT_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      const at = Number(parsed && parsed.at);
      if (!Number.isFinite(at)) return false;
      return this.now() - at < this.suppressLoggedOutMs;
    } catch { return false; }
  }

  _stripUrlHash(value) {
    const s = String(value || "");
    const i = s.indexOf("#");
    return i >= 0 ? s.slice(0, i) : s;
  }

  // Removes the result fragment from the address bar/history immediately (history.replaceState).
  _replaceLocationWithoutHash() {
    const win = this.windowRef;
    const loc = win && win.location;
    if (!loc) return;
    let target = null;
    try {
      const pathname = typeof loc.pathname === "string" && loc.pathname ? loc.pathname : "/";
      const search = typeof loc.search === "string" ? loc.search : "";
      target = pathname + search;
    } catch { target = null; }
    try {
      const hist = (win && win.history) || (typeof history !== "undefined" ? history : null);
      if (hist && typeof hist.replaceState === "function" && target) {
        hist.replaceState(null, "", target);
        return;
      }
    } catch { /* fall through */ }
    try { if (loc && typeof loc.hash === "string" && loc.hash) loc.hash = ""; } catch { /* ignore */ }
  }

  // Called at page start. If the URL carries #artichoke_sso_code=... (or #artichoke_sso_none=1)
  // from /v1/sso/check, strip the fragment first, verify the CSRF state against the value saved
  // by checkSSOViaRedirect(), then exchange the single-use code for this device's credentials.
  // Never throws: returns { ok, handled, reason? } so callers can simply continue to the gate.
  async completeSSORedirect() {
    const win = this.windowRef;
    const loc = win && win.location;
    const rawHash = loc && typeof loc.hash === "string" ? loc.hash : "";
    if (!rawHash || rawHash.indexOf("artichoke_sso_") < 0) {
      return { ok: false, handled: false, reason: "no_redirect" };
    }
    let params;
    try { params = new URLSearchParams(rawHash.replace(/^#/, "")); } catch { return { ok: false, handled: false, reason: "invalid_fragment" }; }
    const code = params.get("artichoke_sso_code") || "";
    const none = params.get("artichoke_sso_none");
    const state = params.get("state") || "";
    if (!code && none === null) return { ok: false, handled: false, reason: "no_redirect" };

    // Always remove the fragment before doing anything else — the code must not stay in the URL.
    this._replaceLocationWithoutHash();

    const now = this.now();
    const finish = (patch) => this._writeSsoRedirectRecord({ v: 1, at: now, ...patch });
    const record = this._readSsoRedirectRecord();
    const expected = record && typeof record.state === "string" ? record.state : "";
    if (!expected || !state || state !== expected) {
      finish({ result: "state_mismatch" });
      return { ok: false, handled: true, reason: "state_mismatch" };
    }
    if (none !== null) {
      finish({ result: "none" });
      return { ok: false, handled: true, reason: "none" };
    }
    if (!SSO_HANDOFF_CODE_RE.test(code)) {
      finish({ result: "invalid_code" });
      return { ok: false, handled: true, reason: "invalid_code" };
    }
    if (this.isLoggedIn()) {
      const creds = this.loadCredentials();
      this._clearLoggedOutFlag();
      finish({ result: "cached" });
      return { ok: true, handled: true, cached: true, ...creds };
    }
    try {
      const res = await this._post("/v1/sso/exchange", { code });
      if (!res || typeof res.token_id !== "string" || typeof res.decrypt_key !== "string" || !Number.isFinite(res.expires_at)) {
        finish({ result: "invalid_response" });
        return { ok: false, handled: true, reason: "invalid_response" };
      }
      const stored = credentialsFromResponse(res);
      this.saveCredentials(stored);
      this._clearLoggedOutFlag();
      finish({ result: "ok" });
      return { ok: true, handled: true, ...stored };
    } catch (err) {
      const reason = err instanceof ArtichokeError ? (err.code || `http_${err.status}`) : "unavailable";
      finish({ result: "error", reason });
      return { ok: false, handled: true, reason };
    }
  }

  // Top-level redirect to the Worker's /v1/sso/check. On the Worker origin the artichoke_sso
  // cookie is first-party, so it reaches the Worker even in Safari/ITP where a background fetch
  // from this page gets no cookie. Loop guard: a recent attempt (within cooldownMs, including the
  // result of a completed roundtrip) stops another redirect until the cooldown passes.
  async checkSSOViaRedirect({ returnTo = null, cooldownMs = SSO_REDIRECT_DEFAULT_COOLDOWN_MS } = {}) {
    if (this.isLoggedIn()) return { ok: false, skipped: true, reason: "already_logged_in" };
    const win = this.windowRef;
    const loc = win && win.location;
    if (!loc) return { ok: false, reason: "navigation_unavailable" };
    const now = this.now();
    const record = this._readSsoRedirectRecord();
    const lastAt = record ? Number(record.at) : NaN;
    if (Number.isFinite(lastAt) && now - lastAt < cooldownMs) {
      return { ok: false, skipped: true, reason: "cooldown" };
    }
    const target = this._stripUrlHash(returnTo || loc.href || "");
    if (!target) return { ok: false, reason: "return_to_unavailable" };
    const state = randomToken(18);
    this._writeSsoRedirectRecord({ v: 1, state, at: now, returnTo: target });
    const url = `${this.baseUrl}/v1/sso/check?return_to=${encodeURIComponent(target)}&state=${encodeURIComponent(state)}`;
    try {
      if (typeof loc.assign === "function") loc.assign(url);
      else loc.href = url;
    } catch {
      return { ok: false, reason: "navigation_failed" };
    }
    return { ok: true, redirecting: true, state };
  }

  // First the fast background fetch (trySilentSSO); only when that fails (Safari/ITP drops the
  // third-party cookie) fall back to the top-level /v1/sso/check roundtrip. Redirect is off right
  // after a logout and whenever a recent attempt is still in its cooldown.
  async ensureSilentSSO({ returnTo = null, cooldownMs = SSO_REDIRECT_DEFAULT_COOLDOWN_MS, redirect = true } = {}) {
    if (this.isLoggedIn()) return { ok: true, cached: true, ...this.loadCredentials() };
    const silent = await this.trySilentSSO();
    if (silent && silent.ok) return silent;
    if (!redirect) return silent;
    if (this.isLoggedOutSuppressed()) return { ok: false, reason: "logged_out", silent };
    const redirected = await this.checkSSOViaRedirect({ returnTo, cooldownMs });
    if (redirected && redirected.ok) {
      return { ok: false, redirecting: true, state: redirected.state, reason: silent.reason || "sso_unavailable" };
    }
    return { ok: false, reason: (redirected && redirected.reason) || (silent && silent.reason) || "sso_unavailable", redirect: redirected };
  }

  // ---- device-local credential management -----------------------------------

  loadCredentials() {
    const raw = this.storage.getItem(this.storageKey);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return null; }
  }

  saveCredentials(creds) {
    this.storage.setItem(this.storageKey, JSON.stringify(creds));
  }

  clearCredentials() {
    this.storage.removeItem(this.storageKey);
  }

  isLoggedIn() {
    const c = this.loadCredentials();
    return !!(c && c.token_id && c.decrypt_key && c.expires_at > this.now());
  }

  // ---- central single sign-on (no extra input) --------------------------------

  // Asks the central Worker for a fresh token using the HttpOnly single sign-on cookie
  // (artichoke_sso) that a previous login on this browser set on the Worker origin. The cookie
  // never carries a decrypt key or raw token: the Worker confirms the anchor token is still
  // active and mints a new token for the same account/series; the decrypt key is returned once
  // and kept on this device only, exactly like a normal login. Never throws for "no SSO
  // session": returns { ok: false, reason } so callers can fall back to the login UI.
  async trySilentSSO() {
    if (this.isLoggedIn()) return { ok: true, cached: true, ...this.loadCredentials() };
    let res;
    try {
      res = await this._post("/v1/sso/issue", {}, { credentials: "include" });
    } catch (err) {
      if (err instanceof ArtichokeError) return { ok: false, reason: err.code || `http_${err.status}` };
      return { ok: false, reason: "unavailable" };
    }
    if (!res || typeof res.token_id !== "string" || typeof res.decrypt_key !== "string" || !Number.isFinite(res.expires_at)) {
      return { ok: false, reason: "invalid_response" };
    }
    const stored = credentialsFromResponse(res);
    this.saveCredentials(stored);
    this._clearLoggedOutFlag();
    return { ok: true, ...stored };
  }

  // Returns the current device session, or obtains one from the central SSO session without
  // asking the user for anything. { ok: false } means the user has to sign in through the UI.
  async ensureSession() {
    if (this.isLoggedIn()) return { ok: true, ...this.loadCredentials() };
    if (this.loadCredentials()) this.clearCredentials(); // expired / stale local credentials
    return this.trySilentSSO();
  }

  _newRequestId(prefix) {
    return `${prefix}-${randomToken(18)}`.slice(0, 60);
  }

  async _post(path, body, { timeoutMs = this.fetchTimeoutMs, credentials = "include" } = {}) {
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => { if (controller) controller.abort(); reject(new TypeError("request_timeout")); }, timeoutMs);
    });
    let res;
    try {
      res = await Promise.race([
        this.fetchImpl(this.baseUrl + path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          // "include" so the central SSO cookie is sent/stored (the Worker allows credentials only
          // for the origins listed in ALLOWED_ORIGINS).
          credentials,
          cache: "no-store",
          ...(controller ? { signal: controller.signal } : {}),
        }),
        timeout,
      ]);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    if (!res.ok || (json && json.ok === false)) {
      const err = json && json.error ? json.error : {};
      throw new ArtichokeError(err.code || `http_${res.status}`, err.message || res.statusText || "Request failed.", res.status, err);
    }
    return json;
  }

  // ---- login (6-step flow on the server) ------------------------------------

  async _getAssertion(id) {
    if (!this.webAuthn || !this.webAuthn.get) throw new ArtichokeError("webauthn_unavailable", "Passkeys are not available in this browser.");
    const opt = await this._post("/v1/auth/passkey/options", { ...(this.seriesId ? { series_id: this.seriesId } : {}), id });
    const pk = opt.options;
    const publicKey = {
      ...pk,
      challenge: base64UrlToBytes(pk.challenge),
      allowCredentials: (pk.allowCredentials || []).map((c) => ({ ...c, id: base64UrlToBytes(c.id) })),
    };
    const cred = await this.webAuthn.get({ publicKey });
    const response = cred.response;
    return {
      challenge_id: opt.challenge_id,
      credentialId: bytesToBase64Url(new Uint8Array(cred.rawId)),
      authenticatorData: bytesToBase64Url(new Uint8Array(response.authenticatorData)),
      clientDataJSON: bytesToBase64Url(new Uint8Array(response.clientDataJSON)),
      signature: bytesToBase64Url(new Uint8Array(response.signature)),
      ...(response.userHandle ? { userHandle: bytesToBase64Url(new Uint8Array(response.userHandle)) } : {}),
    };
  }

  async login({ id, mode = "password", password, passkey } = {}) {
    if (!id) throw new ArtichokeError("invalid_id", "ID is required.");
    let assertion = passkey || null;
    if ((mode === "passkey" || mode === "both") && !assertion) assertion = await this._getAssertion(id);
    const body = { ...(this.seriesId ? { series_id: this.seriesId } : {}), id, mode };
    if (password !== undefined) body.password = password;
    if (assertion) body.passkey = assertion;
    const res = await this._post("/v1/auth/login", body);
    this.saveCredentials(credentialsFromResponse(res));
    this._clearLoggedOutFlag();
    return res;
  }

  // Create a new account on the series (POST /v1/auth/register) and complete the 6-step login in one call.
  // The returned credentials (token_id + decrypt_key) are stored on this device just like login().
  async register({ id, password, name, seriesId = this.seriesId } = {}) {
    if (!id) throw new ArtichokeError("invalid_id", "ID is required.");
    if (typeof password !== "string" || Array.from(password).length < 8 || Array.from(password).length > 128) {
      throw new ArtichokeError("invalid_password", "Password must be 8-128 characters.");
    }
    const body = { ...(seriesId ? { series_id: seriesId } : {}), id, password };
    if (name) body.name = name;
    const res = await this._post("/v1/auth/register", body);
    this.saveCredentials(credentialsFromResponse(res));
    this._clearLoggedOutFlag();
    return res;
  }

  async registerPasskey({ label, credential } = {}) {
    const c = this.loadCredentials();
    if (!c) throw new ArtichokeError("not_logged_in", "Login first to register a passkey.");
    const auth = { id: c.id, token_id: c.token_id, decrypt_key: c.decrypt_key };
    const opt = await this._post("/v1/passkeys/register/options", auth);
    let cred = credential;
    if (!cred) {
      if (!this.webAuthn || !this.webAuthn.create) throw new ArtichokeError("webauthn_unavailable", "Passkeys are not available in this browser.");
      const pk = opt.options;
      const publicKey = {
        ...pk,
        challenge: base64UrlToBytes(pk.challenge),
        user: { ...pk.user, id: base64UrlToBytes(pk.user.id) },
        excludeCredentials: (pk.excludeCredentials || []).map((e) => ({ ...e, id: base64UrlToBytes(e.id) })),
      };
      const created = await this.webAuthn.create({ publicKey });
      cred = {
        id: created.id,
        rawId: bytesToBase64Url(new Uint8Array(created.rawId)),
        type: created.type,
        response: {
          clientDataJSON: bytesToBase64Url(new Uint8Array(created.response.clientDataJSON)),
          attestationObject: bytesToBase64Url(new Uint8Array(created.response.attestationObject)),
          transports: typeof created.response.getTransports === "function" ? created.response.getTransports() : undefined,
        },
      };
    }
    return this._post("/v1/passkeys/register", { ...auth, challenge_id: opt.challenge_id, credential: cred, ...(label ? { label } : {}) });
  }

  async listPasskeys() {
    const c = this.loadCredentials();
    if (!c) throw new ArtichokeError("not_logged_in", "Login required.");
    const res = await this._post("/v1/passkeys/list", { id: c.id, token_id: c.token_id, decrypt_key: c.decrypt_key });
    return res.passkeys || [];
  }

  // ---- login via the Worker-hosted login screen (/login) ---------------------

  _presentLoginUI(nonce, presentation, seriesId, loginMode, timeoutMs, tab = "login") {
    const win = this.windowRef;
    if (!win || !win.document) return Promise.reject(new ArtichokeError("window_unavailable", "Login UI needs a browser window."));
    // The series is never picked on the login screen: a series app passes it silently in the URL,
    // the common Artichoke client leaves it out so the Worker auto-detects the series.
    const query = `origin=${encodeURIComponent(this.requesterOrigin)}&nonce=${encodeURIComponent(nonce)}${seriesId ? `&series=${encodeURIComponent(seriesId)}` : ""}&mode=${encodeURIComponent(loginMode)}${tab === "register" ? "&tab=register" : ""}`;
    const url = `${this.loginUiUrl}?${query}`;
    let popup = null;
    let iframe = null;
    let targetWindow;
    if (presentation === "popup") {
      popup = win.open(url, "artichoke-login", "width=420,height=640");
      if (!popup) return Promise.reject(new ArtichokeError("popup_blocked", "Login popup was blocked."));
      targetWindow = popup;
    } else {
      iframe = win.document.createElement("iframe");
      iframe.src = url;
      // allow-forms is required: the login screen submits its <form> to /v1/auth/login.
      // Without it, Chromium blocks the submit event itself inside a sandboxed frame.
      iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
      iframe.setAttribute("allow", "publickey-credentials-get; publickey-credentials-create");
      iframe.setAttribute("title", "Artichoke login");
      iframe.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483647;background:rgba(0,0,0,.35)";
      win.document.body.appendChild(iframe);
      targetWindow = iframe.contentWindow;
    }
    const waitMs = timeoutMs || this.loginTimeoutMs;
    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        win.removeEventListener("message", onMessage);
        if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe);
        if (popup && typeof popup.close === "function") { try { popup.close(); } catch { /* ignore */ } }
      };
      const onMessage = (event) => {
        if (done) return;
        // Strict checks: only the Artichoke origin, only our window, only our nonce.
        if (!event || event.origin !== this.origin) return;
        if (targetWindow && event.source !== targetWindow) return;
        const data = event.data;
        if (!data || data.source !== "artichoke-login" || data.nonce !== nonce) return;
        if (data.type === "artichoke-login-success") {
          done = true;
          cleanup();
          resolve(data.credentials || null);
        } else if (data.type === "artichoke-login-cancelled") {
          done = true;
          cleanup();
          resolve(null);
        }
      };
      win.addEventListener("message", onMessage);
      timer = setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        reject(new ArtichokeError("login_ui_timeout", "Login was not completed in time."));
      }, waitMs);
      if (timer && typeof timer.unref === "function") timer.unref();
    });
  }

  // Opens the Worker-hosted login screen (/login) as an iframe or popup.
  // The screen posts credentials (token_id + decrypt_key; never the password) back to this
  // window with postMessage(targetOrigin = this.requesterOrigin) and a nonce; origin/source/nonce are verified.
  // mode: "iframe" | "popup" (how the login screen is presented)
  // loginMode: "password" | "passkey" (how the user authenticates on that screen; 2 choices)
  // tab: "login" | "register" (which tab of the login screen opens first; both tabs stay reachable)
  async loginWithUI({ mode = "iframe", loginMode = "password", seriesId = this.seriesId, timeoutMs = null, tab = "login" } = {}) {
    if (!["password", "passkey"].includes(loginMode)) {
      throw new ArtichokeError("invalid_mode", "loginMode must be password or passkey.");
    }
    if (!["login", "register"].includes(tab)) {
      throw new ArtichokeError("invalid_tab", "tab must be login or register.");
    }
    const nonce = randomToken(18);
    const credentials = await this._presentLoginUI(nonce, mode, seriesId, loginMode, timeoutMs, tab);
    if (!credentials) return { ok: false, cancelled: true };
    if (
      typeof credentials !== "object" ||
      typeof credentials.id !== "string" || !credentials.id ||
      typeof credentials.token_id !== "string" || !credentials.token_id ||
      typeof credentials.decrypt_key !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(credentials.decrypt_key) ||
      !Number.isFinite(credentials.expires_at)
    ) {
      throw new ArtichokeError("invalid_login_response", "The login page returned an invalid response.");
    }
    const stored = {
      id: credentials.id,
      series_id: credentials.series_id || seriesId || null,
      token_id: credentials.token_id,
      decrypt_key: credentials.decrypt_key,
      issued_at: credentials.issued_at,
      expires_at: credentials.expires_at,
      renew_after: credentials.renew_after,
      login_mode: credentials.login_mode || null,
      degraded: !!credentials.degraded,
      limited_to_series: credentials.limited_to_series || null,
      failed_series: Array.isArray(credentials.failed_series) ? credentials.failed_series : [],
    };
    this.saveCredentials(stored);
    this._clearLoggedOutFlag();
    return { ok: true, ...stored };
  }

  // ---- renewal (24h) --------------------------------------------------------

  // One renewal attempt. On network failure the same renewal_request_id stays stored,
  // so a retry within the server's 30-second grace window reuses it.
  async renew() {
    const c = this.loadCredentials();
    if (!c) throw new ArtichokeError("not_logged_in", "No credentials stored on this device.");
    if (!c.pending_renewal_request_id) {
      c.pending_renewal_request_id = this._newRequestId("ren");
      this.saveCredentials(c);
    }
    const renewalRequestId = c.pending_renewal_request_id;
    let res;
    try {
      res = await this._post("/v1/token/renew", {
        id: c.id, token_id: c.token_id, decrypt_key: c.decrypt_key, renewal_request_id: renewalRequestId,
      });
    } catch (err) {
      if (err instanceof ArtichokeError && (err.code === "token_revoked" || err.code === "token_expired" || err.code === "renewal_retry_window_expired")) {
        this.clearCredentials();
        err.needRelogin = true;
      }
      throw err;
    }
    const next = credentialsFromResponse(res);
    if (res.degraded) {
      next.degraded = true;
      next.limited_to_series = res.limited_to_series;
      next.failed_series = (res.sync && res.sync.failed_series) || [];
    }
    this.saveCredentials(next);
    return res;
  }

  async renewWithRetry({ attempts = 2, retryDelayMs = 400 } = {}) {
    let lastErr;
    for (let i = 0; i < attempts; i++) {
      try {
        return await this.renew();
      } catch (err) {
        lastErr = err;
        // Deterministic 4xx (e.g. renewal_not_due) are not retried; network errors / 5xx are.
        if (err instanceof ArtichokeError && err.status > 0 && err.status < 500) throw err;
        if (i < attempts - 1) await new Promise((r) => setTimeout(r, retryDelayMs));
      }
    }
    throw lastErr;
  }

  async reissue() {
    const c = this.loadCredentials();
    if (!c) throw new ArtichokeError("not_logged_in", "No credentials stored on this device.");
    const res = await this._post("/v1/token/reissue", { id: c.id, token_id: c.token_id, decrypt_key: c.decrypt_key });
    this.saveCredentials(credentialsFromResponse(res));
    return res;
  }

  // ---- data access (4-step flow on the server) ------------------------------

  // Sends `request` = { method, path, body?, query? } with a request_id.
  // Automatically renews when renew_after has passed, reissues when the administrator
  // requested recovery, and retries network failures with the same request_id (dedup-safe).
  async request(request, { requestId, seriesId, autoRenew = true } = {}) {
    let c = this.loadCredentials();
    if (!c) throw new ArtichokeError("not_logged_in", "No credentials stored on this device.");
    const now = this.now();
    if (now >= c.expires_at) {
      this.clearCredentials();
      throw new ArtichokeError("token_expired", "Token has expired; login again.");
    }
    if (autoRenew && now >= c.renew_after) {
      try {
        await this.renewWithRetry();
        c = this.loadCredentials();
      } catch (err) {
        if (err && err.needRelogin) throw err;
        // renewal_not_due etc. → continue with the still-valid token
      }
    }
    const id = requestId || this._newRequestId("req");
    const send = (creds, reqId) => this._post("/v1/data", {
      id: creds.id, token_id: creds.token_id, decrypt_key: creds.decrypt_key, request_id: reqId, request,
      ...(seriesId ? { series_id: seriesId } : {}),
    });
    try {
      return await send(c, id);
    } catch (err) {
      if (err instanceof ArtichokeError && err.code === "token_reissue_required") {
        await this.reissue();
        const fresh = this.loadCredentials();
        return send(fresh, this._newRequestId("req"));
      }
      if (err instanceof ArtichokeError && ["token_revoked", "token_expired", "invalid_token", "token_rejected"].includes(err.code)) {
        this.clearCredentials();
        err.needRelogin = true;
        throw err;
      }
      if (!(err instanceof ArtichokeError) || err.status >= 500) {
        // Network error / 5xx: retry once with the same request_id — the series dedups by request_id.
        try { return await send(c, id); }
        catch (retryErr) {
          if (retryErr instanceof ArtichokeError && retryErr.code === "token_reissue_required") {
            await this.reissue();
            return send(this.loadCredentials(), this._newRequestId("req"));
          }
          throw retryErr;
        }
      }
      throw err;
    }
  }

  // ---- logout (steps 0-4) ---------------------------------------------------

  _presentLogoutUI(nonce, mode) {
    const win = this.windowRef;
    if (!win || !win.document) return Promise.reject(new ArtichokeError("window_unavailable", "Logout UI needs a browser window."));
    const url = `${this.baseUrl}/logout.html?origin=${encodeURIComponent(this.requesterOrigin)}&nonce=${encodeURIComponent(nonce)}`;
    let popup = null;
    let iframe = null;
    let targetWindow;
    if (mode === "popup") {
      popup = win.open(url, "artichoke-logout", "width=420,height=440");
      if (!popup) return Promise.reject(new ArtichokeError("popup_blocked", "Logout popup was blocked."));
      targetWindow = popup;
    } else {
      iframe = win.document.createElement("iframe");
      iframe.src = url;
      iframe.setAttribute("sandbox", "allow-scripts allow-same-origin");
      iframe.setAttribute("title", "Artichoke logout");
      iframe.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;z-index:2147483647;background:rgba(0,0,0,.35)";
      win.document.body.appendChild(iframe);
      targetWindow = iframe.contentWindow;
    }
    return new Promise((resolve, reject) => {
      let done = false;
      let timer = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        win.removeEventListener("message", onMessage);
        if (iframe && iframe.parentNode) iframe.parentNode.removeChild(iframe);
        if (popup && typeof popup.close === "function") { try { popup.close(); } catch { /* ignore */ } }
      };
      const onMessage = (event) => {
        if (done) return;
        // Strict origin check: only the Artichoke origin may answer, and only from our window.
        if (!event || event.origin !== this.origin) return;
        if (targetWindow && event.source !== targetWindow) return;
        const data = event.data;
        if (!data || data.source !== "artichoke-logout" || data.nonce !== nonce) return;
        done = true;
        cleanup();
        if (data.type === "artichoke-logout-confirmed") resolve(true);
        else if (data.type === "artichoke-logout-cancelled") resolve(false);
      };
      win.addEventListener("message", onMessage);
      timer = setTimeout(() => {
        if (done) return;
        done = true;
        cleanup();
        reject(new ArtichokeError("logout_ui_timeout", "Logout was not confirmed in time."));
      }, this.logoutTimeoutMs);
      if (timer && typeof timer.unref === "function") timer.unref();
    });
  }

  // Step 0: show logout UI (popup or iframe). Step 1-4: server revokes on all series and notifies client.
  // If the token is already expired/revoked the server answers already_invalid → we only clear local state.
  async logout({ mode = "iframe" } = {}) {
    const c = this.loadCredentials();
    if (!c) return { ok: true, logged_out: true, already_invalid: true, client_only: true };
    const nonce = randomToken(18);
    const confirmed = await this._presentLogoutUI(nonce, mode);
    if (!confirmed) return { ok: false, cancelled: true };
    let res;
    try {
      res = await this._post("/v1/auth/logout", { id: c.id, token_id: c.token_id, decrypt_key: c.decrypt_key });
    } catch (err) {
      if (err instanceof ArtichokeError && (err.code === "invalid_decrypt_key" || err.code === "invalid_token")) {
        // Token belongs to something else / was already purged — treat as already invalid on server.
        res = { ok: true, logged_out: true, already_invalid: true, client_only: true };
      } else {
        throw err;
      }
    }
    this.clearCredentials();
    // Right after a logout, automatic redirect SSO stays off for a while (no bounce back in).
    this._setLoggedOutFlag();
    return res;
  }
}

export default ArtichokeClient;
