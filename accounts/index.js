// Sentaro — アカウントの案内ページ（Artichoke Account に統一）。
// ログイン状態の確認と、この端末からのログアウトだけを担当する（管理機能は Artichoke Account 側）。
(() => {
  "use strict";

  const api = window.OF8Account;
  const sessionEl = document.getElementById("accounts-session");
  const nameEl = document.getElementById("accounts-session-name");
  const logoutBtn = document.getElementById("accounts-logout");
  const messageEl = document.getElementById("accounts-message");
  if (!api || !sessionEl || !nameEl || !logoutBtn) return;

  let busy = false;

  function showMessage(text) {
    if (!messageEl) return;
    messageEl.textContent = text || "";
    messageEl.hidden = !text;
  }

  async function refresh() {
    let loggedIn = false;
    let name = "";
    try {
      const state = await api.authState();
      loggedIn = !!state && state.backend !== "none";
      if (loggedIn) {
        try {
          const info = await api.accountInfo();
          name = (info && info.account && (info.account.name || info.account.id)) || "";
        } catch (error) {
          name = "";
        }
      }
    } catch (error) {
      loggedIn = false;
    }
    sessionEl.hidden = !loggedIn;
    nameEl.textContent = loggedIn && name ? name : "";
  }

  logoutBtn.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    logoutBtn.disabled = true;
    const label = logoutBtn.textContent;
    logoutBtn.textContent = "ログアウト中…";
    try {
      await api.logout();
      sessionEl.hidden = true;
      showMessage("ログアウトしました。");
    } catch (error) {
      showMessage("ログアウトできませんでした。もう一度お試しください。");
    } finally {
      logoutBtn.disabled = false;
      logoutBtn.textContent = label;
      busy = false;
    }
  });

  window.addEventListener(api.stateEvent || "of8-account-state-changed", () => {
    refresh();
  });

  refresh();
})();
