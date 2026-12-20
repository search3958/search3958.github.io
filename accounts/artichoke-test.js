import { ArtichokeClient, ArtichokeError } from "./artichoke-client.js";

const BASE_URL = "https://artichoke-account.artichoke-dg.workers.dev";
const SERIES_ID = "sentaro";

const client = new ArtichokeClient({ baseUrl: BASE_URL, seriesId: SERIES_ID });

let loginMode = "password";
let migrateMode = "password";

const $ = (id) => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element: #${id}`);
  return node;
};

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clear(node) {
  node.replaceChildren();
}

function setStatus(node, message, kind = "") {
  node.textContent = message || "";
  node.className = "status" + (kind ? " " + kind : "");
}

function fmtDateTime(ms) {
  if (!Number.isFinite(ms)) return "—";
  try {
    return new Intl.DateTimeFormat("ja-JP", {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString("ja-JP");
  }
}

function fmtDuration(ms) {
  const total = Math.floor(Math.abs(ms) / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}日 ${hours}時間`;
  if (hours > 0) return `${hours}時間 ${minutes}分`;
  if (minutes > 0) return `${minutes}分 ${seconds}秒`;
  return `${seconds}秒`;
}

function maskKey(key) {
  if (typeof key !== "string" || !key) return "—";
  return `${key.slice(0, 4)}${"•".repeat(12)}（${key.length}文字）`;
}

function describeError(err) {
  if (err instanceof ArtichokeError) {
    const parts = [err.code];
    if (err.status) parts.push(`HTTP ${err.status}`);
    return `${err.message || err.code} [${parts.join(", ")}]`;
  }
  if (err && err.name && err.message) return `${err.message} [${err.name}]`;
  if (err && err.message) return String(err.message);
  return String(err);
}

function setError(node, err, prefix = "") {
  setStatus(node, `${prefix}${describeError(err)}`, "error");
}

/* ---- section locking ---------------------------------------------------- */

function lockSection(root) {
  root.dataset.busy = "1";
  const controls = [...root.querySelectorAll("button, input, textarea, select")];
  const previous = controls.map((el) => el.disabled);
  controls.forEach((el) => { el.disabled = true; });
  return () => {
    delete root.dataset.busy;
    controls.forEach((el, i) => { el.disabled = previous[i]; });
    syncControlDisabled();
  };
}

const ACTIVE_ONLY = [
  "btn-renew", "btn-reissue",
  "migrate-submit", "btn-storage-put", "btn-storage-get", "btn-storage-list",
  "btn-passkey-register", "btn-passkey-list",
];
const CREDENTIALS_REQUIRED = ["btn-logout-popup", "btn-logout-iframe"];

function syncControlDisabled() {
  const creds = client.loadCredentials();
  const now = Date.now();
  const hasCredentials = !!(creds && creds.token_id && creds.decrypt_key);
  const active = hasCredentials && creds.expires_at > now;

  for (const id of ACTIVE_ONLY) {
    const node = $(id);
    if (node.closest('[data-busy="1"]')) continue;
    node.disabled = !active;
  }
  for (const id of CREDENTIALS_REQUIRED) {
    const node = $(id);
    if (node.closest('[data-busy="1"]')) continue;
    node.disabled = !hasCredentials;
  }
}

/* ---- session display ---------------------------------------------------- */

function renderSession() {
  const creds = client.loadCredentials();
  const now = Date.now();
  const badge = $("session-badge");
  const empty = $("session-empty");
  const grid = $("session-grid");

  if (!creds) {
    badge.className = "badge idle";
    badge.textContent = "未ログイン";
    empty.hidden = false;
    grid.hidden = true;
    syncControlDisabled();
    return;
  }

  const active = creds.expires_at > now;
  badge.className = "badge " + (active ? "ok" : "warn");
  badge.textContent = active ? "ログイン中" : "期限切れ";
  empty.hidden = true;
  grid.hidden = false;

  $("s-series").textContent = creds.series_id || SERIES_ID;
  $("s-id").textContent = creds.id || "—";
  $("s-token").textContent = creds.token_id || "—";

  if (creds.degraded) {
    const failed = Array.isArray(creds.failed_series) && creds.failed_series.length
      ? creds.failed_series.join(", ")
      : "—";
    $("s-sync").textContent = `degraded / partial（利用可能: ${creds.limited_to_series || creds.series_id || SERIES_ID}、失敗: ${failed}）`;
  } else {
    $("s-sync").textContent = "full";
  }

  const expiresIn = creds.expires_at - now;
  $("s-expires").textContent = Number.isFinite(creds.expires_at)
    ? `${fmtDateTime(creds.expires_at)}（${expiresIn > 0 ? "あと " + fmtDuration(expiresIn) : fmtDuration(expiresIn) + " 経過"}）`
    : "—";

  if (Number.isFinite(creds.renew_after)) {
    const untilRenew = creds.renew_after - now;
    $("s-renew").textContent = untilRenew > 0
      ? `${fmtDateTime(creds.renew_after)}（あと ${fmtDuration(untilRenew)}）`
      : `${fmtDateTime(creds.renew_after)}（更新可能）`;
  } else {
    $("s-renew").textContent = "—";
  }

  $("s-mode").textContent = creds.login_mode || "—";
  $("s-key").textContent = `${maskKey(creds.decrypt_key)} / 端末のみ保存`;
  syncControlDisabled();
}

function clearDataOutputs() {
  $("migrate-result").replaceChildren();
  $("migrate-result").hidden = true;
  $("storage-list").replaceChildren();
  $("storage-list").hidden = true;
  $("storage-value").value = "";
  $("passkey-list").replaceChildren();
  $("passkey-list").hidden = true;
}

/* ---- login / logout ----------------------------------------------------- */

async function doLogin(presentation) {
  const status = $("login-status");
  const root = $("section-login");
  const unlock = lockSection(root);
  setStatus(status, presentation === "popup"
    ? "ポップアップで Worker の /login を開いています…"
    : "iframe で Worker の /login を表示しています…", "info");
  try {
    const res = await client.loginWithUI({ mode: presentation, loginMode });
    if (res.cancelled) {
      setStatus(status, "ログインをキャンセルしました。", "info");
      return;
    }
    setStatus(status, `ログインしました: id=${res.id} / mode=${res.login_mode || loginMode} / token_id=${res.token_id}`, "ok");
  } catch (err) {
    if (err instanceof ArtichokeError && err.code === "popup_blocked") {
      setStatus(status, "ポップアップがブロックされました。ブラウザのポップアップ許可を確認するか、iframe でお試しください。", "error");
    } else {
      setError(status, err, "ログインに失敗しました: ");
    }
  } finally {
    unlock();
    renderSession();
  }
}

async function doLogout(presentation) {
  const status = $("logout-status");
  const root = $("section-logout");
  const unlock = lockSection(root);
  setStatus(status, presentation === "popup"
    ? "ポップアップで Worker の /logout.html を開いています…"
    : "iframe で Worker の /logout.html を表示しています…", "info");
  try {
    const res = await client.logout({ mode: presentation });
    if (res.cancelled) {
      setStatus(status, "ログアウトをキャンセルしました。", "info");
      return;
    }
    if (res.already_invalid || res.client_only) {
      setStatus(status, "サーバー上はすでに無効でした。端末の資格情報を削除しました。", "ok");
    } else {
      const revoked = res.all_series_revoked ? "全系列で失効を確認" : "一部系列の失効を確認できませんでした";
      setStatus(status, `ログアウトしました（${revoked}）。端末の資格情報を削除しました。`, res.all_series_revoked ? "ok" : "info");
    }
    clearDataOutputs();
  } catch (err) {
    setError(status, err, "ログアウトに失敗しました: ");
  } finally {
    unlock();
    renderSession();
  }
}

/* ---- token operations --------------------------------------------------- */

async function doRenew() {
  const status = $("token-status");
  const root = $("section-session");
  const unlock = lockSection(root);
  setStatus(status, "POST /v1/token/renew を実行しています…", "info");
  try {
    const res = await client.renewWithRetry();
    const sync = res.sync?.status || (res.degraded ? "partial" : "full");
    setStatus(status, `更新しました: token_id=${res.token_id} / 有効期限 ${fmtDateTime(res.expires_at)} / 同期 ${sync}`, "ok");
  } catch (err) {
    if (err instanceof ArtichokeError && err.code === "renewal_not_due") {
      const next = Number.isFinite(err.details?.renew_after) ? `（更新可能: ${fmtDateTime(err.details.renew_after)}）` : "";
      setStatus(status, `更新はまだ必要ありません [renewal_not_due]${next}。24 時間経過後に再度お試しください。`, "info");
    } else if (err instanceof ArtichokeError && err.code === "renewal_retry_window_expired") {
      setStatus(status, "再送の 30 秒猶予を過ぎました [renewal_retry_window_expired]。ログインし直してください。", "error");
    } else {
      setError(status, err, "更新に失敗しました: ");
    }
  } finally {
    unlock();
    renderSession();
  }
}

async function doReissue() {
  const status = $("token-status");
  const root = $("section-session");
  const unlock = lockSection(root);
  setStatus(status, "POST /v1/token/reissue を実行しています…", "info");
  try {
    const res = await client.reissue();
    const sync = res.sync?.status || (res.degraded ? "partial" : "full");
    setStatus(status, `再発行しました: token_id=${res.token_id} / 有効期限 ${fmtDateTime(res.expires_at)} / 同期 ${sync} / 復帰完了 ${res.recovery_completed ? "yes" : "no"}`, "ok");
  } catch (err) {
    setError(status, err, "再発行に失敗しました: ");
  } finally {
    unlock();
    renderSession();
  }
}

/* ---- migration ---------------------------------------------------------- */

function renderMigration(data) {
  const box = $("migrate-result");
  clear(box);

  const stats = make("div", "stat-grid");
  const copied = data.new_storage?.copied_paths || [];
  const skipped = data.skipped_legacy_keys || [];
  const failed = data.failed_keys || [];
  for (const [label, value] of [
    ["復号・複製", data.domains_count ?? 0],
    ["新ストレージ複製", copied.length],
    ["スキップ (legacy)", skipped.length],
    ["失敗", failed.length],
  ]) {
    const stat = make("div", "stat");
    stat.append(make("span", "k", label), make("span", "v", String(value)));
    stats.append(stat);
  }
  box.append(stats);

  box.append(make("div", "result-line", `migrated_at: ${fmtDateTime(data.migrated_at)} / ok: ${data.ok === true ? "true" : "false"}`));

  const domains = data.domains && typeof data.domains === "object" ? Object.keys(data.domains) : [];
  if (domains.length) box.append(kvBlock("複製元のドメイン", domains.join("\n")));
  if (copied.length) box.append(kvBlock("新ストレージに複製したパス", copied.join("\n")));
  if (skipped.length) box.append(kvBlock("skipped_legacy_keys", skipped.join("\n"), "warn"));
  if (failed.length) {
    box.append(kvBlock("failed_keys", failed.map((f) => `${f.key}: ${f.error}`).join("\n"), "warn"));
  }
  if (!domains.length && !skipped.length && !failed.length) {
    box.append(make("div", "empty-line", "移行対象の暗号化ドメインはありませんでした。"));
  }
  box.hidden = false;
}

function kvBlock(title, text, extraClass = "") {
  const wrap = make("div", "kv" + (extraClass ? " " + extraClass : ""));
  wrap.append(make("div", "kv-title", title), make("div", "kv-body", text));
  return wrap;
}

async function doMigrate(ev) {
  ev.preventDefault();
  const status = $("migrate-status");
  const input = $("migrate-secret");
  const secret = input.value;
  input.value = "";

  if (!secret) {
    setStatus(status, "パスワードまたは data_access_key を入力してください。", "error");
    input.focus();
    return;
  }
  if (!client.isLoggedIn()) {
    setStatus(status, "先にログインしてください。", "error");
    return;
  }

  const body = migrateMode === "password" ? { password: secret } : { data_access_key: secret };
  const root = $("section-migrate");
  const unlock = lockSection(root);
  setStatus(status, "POST /v1/migrate を実行しています…", "info");
  try {
    const res = await client.request({ method: "POST", path: "/v1/migrate", body });
    const data = res.response?.data || {};
    renderMigration(data);
    setStatus(status, `移行リクエスト完了: request_id=${res.request_id} / domains_count=${data.domains_count ?? 0}`, "ok");
  } catch (err) {
    if (err instanceof ArtichokeError && err.code === "invalid_password") {
      setStatus(status, "パスワードが違います [invalid_password]。", "error");
    } else {
      setError(status, err, "移行に失敗しました: ");
    }
  } finally {
    unlock();
    renderSession();
  }
}

/* ---- storage ------------------------------------------------------------ */

function renderStorageList(prefix, items) {
  const box = $("storage-list");
  clear(box);
  box.append(make("div", "result-line", `prefix: "${prefix}" / ${items.length} 件`));

  if (!items.length) {
    box.append(make("div", "empty-line", "該当するパスはありません。"));
    box.hidden = false;
    return;
  }

  const table = make("table", "list");
  const thead = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const label of ["path", "文字数", "更新日時"]) headRow.append(make("th", "", label));
  thead.append(headRow);
  table.append(thead);

  const tbody = document.createElement("tbody");
  for (const item of items) {
    const tr = document.createElement("tr");

    const pathTd = document.createElement("td");
    const pathBtn = make("button", "path-link", String(item.path ?? ""));
    pathBtn.type = "button";
    pathBtn.title = "このパスを入力欄にセット";
    pathBtn.addEventListener("click", () => {
      $("storage-path").value = String(item.path ?? "");
      setStatus($("storage-status"), `パスを入力欄にセットしました: ${item.path}`, "info");
    });
    pathTd.append(pathBtn);

    const charsTd = make("td", "num", String(item.value_chars ?? "—"));
    charsTd.dataset.label = "文字数";
    const updatedTd = make("td", "num", fmtDateTime(item.updated_at));
    updatedTd.dataset.label = "更新日時";

    tr.append(pathTd, charsTd, updatedTd);
    tbody.append(tr);
  }
  table.append(tbody);
  box.append(table);
  box.hidden = false;
}

async function doStorage(action) {
  const status = $("storage-status");
  if (!client.isLoggedIn()) {
    setStatus(status, "先にログインしてください。", "error");
    return;
  }

  const path = $("storage-path").value.trim();
  const root = $("section-storage");
  const unlock = lockSection(root);

  try {
    if (action === "put") {
      if (!path) { setStatus(status, "パスを入力してください。", "error"); return; }
      const value = $("storage-value").value;
      setStatus(status, "PUT /v1/storage/put を実行しています…", "info");
      const res = await client.request({ method: "PUT", path: "/v1/storage/put", body: { path, value } });
      const data = res.response?.data || {};
      setStatus(status, `保存しました: ${data.path} / updated_at ${fmtDateTime(data.updated_at)} / request_id=${res.request_id}`, "ok");
    } else if (action === "get") {
      if (!path) { setStatus(status, "パスを入力してください。", "error"); return; }
      setStatus(status, "GET /v1/storage/get を実行しています…", "info");
      const res = await client.request({ method: "GET", path: "/v1/storage/get", body: { path } });
      const data = res.response?.data || {};
      $("storage-value").value = data.value ?? "";
      setStatus(status, `取得しました: ${data.path} (${data.value_chars ?? String(data.value ?? "").length}文字) / updated_at ${fmtDateTime(data.updated_at)} / request_id=${res.request_id}`, "ok");
    } else if (action === "list") {
      const prefix = $("list-prefix").value;
      setStatus(status, "GET /v1/storage/list を実行しています…", "info");
      const res = await client.request({ method: "GET", path: "/v1/storage/list", body: { prefix } });
      const data = res.response?.data || {};
      const items = Array.isArray(data.items) ? data.items : [];
      renderStorageList(data.prefix ?? prefix, items);
      setStatus(status, `一覧を取得しました: ${items.length} 件 / request_id=${res.request_id}`, "ok");
    }
  } catch (err) {
    if (err instanceof ArtichokeError && err.code === "not_found") {
      setStatus(status, `パスが見つかりません [not_found]: ${path}`, "error");
    } else {
      setError(status, err, `${action.toUpperCase()} に失敗しました: `);
    }
  } finally {
    unlock();
    renderSession();
  }
}

/* ---- passkeys ----------------------------------------------------------- */

function passkeyHint(err) {
  const name = err && err.name ? String(err.name) : "";
  const message = err && err.message ? String(err.message).toLowerCase() : "";
  if (name === "SecurityError" || message.includes("rp id") || message.includes("relying party")) {
    return "\nヒント: このページのオリジンは WebAuthn の RP ID（artichoke-d-g.github.io）と一致しません。正規オリジン https://artichoke-d-g.github.io でお試しください。";
  }
  if (name === "NotAllowedError") {
    return "\nヒント: 認証器の操作がキャンセルされたか、このブラウザ／オリジンではパスキーが許可されていません。";
  }
  return "";
}

function renderPasskeyList(passkeys) {
  const box = $("passkey-list");
  clear(box);
  box.append(make("div", "result-line", `登録済みパスキー: ${passkeys.length} 件`));

  if (!passkeys.length) {
    box.append(make("div", "empty-line", "登録済みのパスキーはありません。"));
    box.hidden = false;
    return;
  }

  for (const pk of passkeys) {
    const item = make("div", "passkey-item");
    const head = make("div", "passkey-head");
    head.append(
      make("span", "passkey-label", pk.label || "（ラベルなし）"),
      make("span", "badge idle", `alg ${pk.algorithm ?? "—"}`),
    );
    item.append(head);
    item.append(kvBlock("credential_id", String(pk.credential_id ?? "—")));
    item.append(make(
      "div",
      "passkey-meta",
      `登録: ${fmtDateTime(pk.created_at)} / 最終使用: ${pk.last_used_at ? fmtDateTime(pk.last_used_at) : "未使用"} / sign_count: ${pk.sign_count ?? "—"}`,
    ));
    box.append(item);
  }
  box.hidden = false;
}

async function doPasskeyList(root, status, silent = false) {
  const passkeys = await client.listPasskeys();
  renderPasskeyList(passkeys);
  if (!silent) setStatus(status, `パスキー一覧を取得しました: ${passkeys.length} 件`, "ok");
  return passkeys;
}

async function onPasskeyList() {
  const status = $("passkey-status");
  const root = $("section-passkey");
  const unlock = lockSection(root);
  setStatus(status, "POST /v1/passkeys/list を実行しています…", "info");
  try {
    await doPasskeyList(root, status);
  } catch (err) {
    setError(status, err, "パスキー一覧の取得に失敗しました: ");
  } finally {
    unlock();
  }
}

async function onPasskeyRegister() {
  const status = $("passkey-status");
  const root = $("section-passkey");
  const label = $("passkey-label").value.trim();
  const unlock = lockSection(root);
  setStatus(status, "パスキー登録（WebAuthn）を開始しています…", "info");
  try {
    const res = await client.registerPasskey({ label: label || undefined });
    setStatus(status, `パスキーを登録しました: ${res.credential_id}（alg ${res.algorithm}）`, "ok");
    $("passkey-label").value = "";
    try {
      await doPasskeyList(root, status, true);
    } catch {
      /* registration succeeded; list refresh is best-effort */
    }
  } catch (err) {
    const prefix = err instanceof ArtichokeError ? "パスキー登録に失敗しました: " : "パスキーを作成できませんでした: ";
    setStatus(status, `${prefix}${describeError(err)}${passkeyHint(err)}`, "error");
  } finally {
    unlock();
  }
}

/* ---- wiring ------------------------------------------------------------- */

function init() {
  document.querySelectorAll("[data-login-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      loginMode = btn.dataset.loginMode;
      document.querySelectorAll("[data-login-mode]").forEach((other) => {
        other.setAttribute("aria-pressed", String(other === btn));
      });
      const note = $("login-mode-note");
      if (loginMode === "password") note.textContent = "ID とパスワードでログインします。";
      else note.textContent = "登録済みのパスキーでログインします（ポップアップ推奨）。";
      setStatus($("login-status"), "", "");
    });
  });

  document.querySelectorAll("[data-migrate-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      migrateMode = btn.dataset.migrateMode;
      document.querySelectorAll("[data-migrate-mode]").forEach((other) => {
        other.setAttribute("aria-pressed", String(other === btn));
      });
      const label = $("migrate-secret-label");
      const input = $("migrate-secret");
      input.value = "";
      if (migrateMode === "password") {
        label.textContent = "パスワード";
        input.placeholder = "";
        input.autocomplete = "off";
      } else {
        label.textContent = "data_access_key（43 文字）";
        input.placeholder = "43 文字の data_access_key";
        input.autocomplete = "off";
      }
      setStatus($("migrate-status"), "", "");
    });
  });

  $("login-popup").addEventListener("click", () => doLogin("popup"));
  $("login-iframe").addEventListener("click", () => doLogin("iframe"));
  $("btn-renew").addEventListener("click", doRenew);
  $("btn-reissue").addEventListener("click", doReissue);
  $("btn-logout-popup").addEventListener("click", () => doLogout("popup"));
  $("btn-logout-iframe").addEventListener("click", () => doLogout("iframe"));

  $("migrate-form").addEventListener("submit", doMigrate);

  $("btn-storage-put").addEventListener("click", () => doStorage("put"));
  $("btn-storage-get").addEventListener("click", () => doStorage("get"));
  $("btn-storage-list").addEventListener("click", () => doStorage("list"));

  $("btn-passkey-list").addEventListener("click", onPasskeyList);
  $("btn-passkey-register").addEventListener("click", onPasskeyRegister);

  renderSession();
  // Central SSO: with no credentials in this origin's localStorage, a valid Artichoke single
  // sign-on cookie signs in silently (no extra input).
  if (!client.isLoggedIn()) {
    client.trySilentSSO().then((res) => {
      if (res && res.ok) {
        setStatus($("login-status"), "Artichoke の中央 SSO セッションで自動ログインしました（追加入力なし）。", "info");
        renderSession();
      }
    }).catch(() => {});
  }
  setInterval(renderSession, 15000);
}

init();
