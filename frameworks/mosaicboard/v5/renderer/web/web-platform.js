// Browser implementation of the platform services used by Wren:
// Clipboard, Download, Device, Location and Notify (Web Notifications).
//
// All browser objects are injected through the constructor so tests and
// sandboxed pages can substitute them. Navigation calls go through an optional
// navigate hook first: when the hook returns something other than `true`, the
// request is only recorded by the hook and no real page change happens.
// That is how the Playwright suite verifies Location.assign / replace / open.

export class WebPlatform {
  constructor({
    window: win = typeof globalThis.window !== 'undefined' ? globalThis.window : null,
    navigator: nav = typeof globalThis.navigator !== 'undefined' ? globalThis.navigator : null,
    document: doc = typeof globalThis.document !== 'undefined' ? globalThis.document : null,
    navigateHook = null,
  } = {}) {
    this.window = win;
    this.navigator = nav;
    this.document = doc;
    this._navigateHook = typeof navigateHook === 'function' ? navigateHook : null;
    // Last permission resolved by requestPermission. Some headless browsers
    // resolve 'granted' while Notification.permission still lags behind.
    this._requestedPermission = null;
  }

  /** Installs (or clears with null) the Location navigation hook. */
  setNavigateHook(hook) {
    this._navigateHook = typeof hook === 'function' ? hook : null;
  }

  // --- Clipboard -------------------------------------------------------------------

  _legacyCopy(text) {
    const doc = this.document;
    if (!doc || !doc.body || typeof doc.execCommand !== 'function') return false;
    const area = doc.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    doc.body.appendChild(area);
    try {
      area.select();
      area.setSelectionRange?.(0, area.value.length);
      return doc.execCommand('copy') === true;
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }

  async clipboardWriteText(text) {
    const clipboard = this.navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(text);
        return;
      } catch (err) {
        // Permission denied or a non-secure context can still allow the
        // legacy selection-based copy path; if it fails report the original.
        if (this._legacyCopy(text)) return;
        throw err;
      }
    }
    if (this._legacyCopy(text)) return;
    throw new Error('Clipboard API is unavailable (requires a secure context and clipboard permission)');
  }

  async clipboardReadText() {
    const clipboard = this.navigator?.clipboard;
    if (clipboard && typeof clipboard.readText === 'function') {
      return await clipboard.readText();
    }
    throw new Error('Clipboard read is unavailable (requires a secure context and clipboard permission)');
  }

  // --- Downloads -------------------------------------------------------------------

  _clickDownload(url, filename) {
    const doc = this.document;
    if (!doc || !doc.body) throw new Error('Document is not available');
    const anchor = doc.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    doc.body.appendChild(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
    }
  }

  saveText({ filename, content, mimeType }) {
    const win = this.window;
    if (!win || typeof win.Blob === 'undefined' || !win.URL?.createObjectURL) {
      throw new Error('File download is not available in this environment');
    }
    const blob = new win.Blob([content], { type: mimeType });
    const url = win.URL.createObjectURL(blob);
    try {
      this._clickDownload(url, filename);
    } finally {
      win.setTimeout(() => {
        try { win.URL.revokeObjectURL(url); } catch { /* ignore */ }
      }, 1000);
    }
  }

  saveUrl({ url, filename }) {
    this._clickDownload(url, filename);
  }

  // --- Device ----------------------------------------------------------------------

  async battery() {
    const nav = this.navigator;
    if (!nav || typeof nav.getBattery !== 'function') {
      return { supported: false, level: null, charging: null, chargingTime: null, dischargingTime: null };
    }
    try {
      const manager = await nav.getBattery();
      return {
        supported: true,
        level: manager.level,
        charging: manager.charging,
        chargingTime: manager.chargingTime,
        dischargingTime: manager.dischargingTime,
      };
    } catch {
      return { supported: false, level: null, charging: null, chargingTime: null, dischargingTime: null };
    }
  }

  _connection() {
    const nav = this.navigator;
    if (!nav) return null;
    return nav.connection ?? nav.mozConnection ?? nav.webkitConnection ?? null;
  }

  network() {
    const nav = this.navigator;
    const conn = this._connection();
    return {
      online: nav ? Boolean(nav.onLine) : true,
      effectiveType: typeof conn?.effectiveType === 'string' ? conn.effectiveType : null,
      downlink: typeof conn?.downlink === 'number' ? conn.downlink : null,
      rtt: typeof conn?.rtt === 'number' ? conn.rtt : null,
      saveData: typeof conn?.saveData === 'boolean' ? conn.saveData : null,
      type: typeof conn?.type === 'string' ? conn.type : null,
    };
  }

  onNetworkChange(listener) {
    const win = this.window;
    const conn = this._connection();
    const cleanups = [];
    const add = (target, type, handler) => {
      if (!target || typeof target.addEventListener !== 'function') return;
      target.addEventListener(type, handler);
      cleanups.push({ target, type, handler });
    };
    const emit = (event) => {
      const payload = { event, ...this.network() };
      try { listener(payload); } catch { /* runtime reports callback failures */ }
    };
    add(win, 'online', () => emit('online'));
    add(win, 'offline', () => emit('offline'));
    add(conn, 'change', () => emit('connectionchange'));
    return () => {
      for (const { target, type, handler } of cleanups) {
        try { target.removeEventListener(type, handler); } catch { /* ignore */ }
      }
      cleanups.length = 0;
    };
  }

  deviceInfo() {
    const nav = this.navigator;
    const win = this.window;
    const screen = win?.screen ?? null;
    let timezone = '';
    try { timezone = Intl.DateTimeFormat().resolvedOptions().timeZone ?? ''; } catch { timezone = ''; }
    return {
      userAgent: typeof nav?.userAgent === 'string' ? nav.userAgent : '',
      platform: typeof nav?.platform === 'string' && nav.platform.length > 0
        ? nav.platform
        : (typeof nav?.userAgentData?.platform === 'string' ? nav.userAgentData.platform : ''),
      language: typeof nav?.language === 'string' ? nav.language : '',
      screenWidth: typeof screen?.width === 'number' ? screen.width : 0,
      screenHeight: typeof screen?.height === 'number' ? screen.height : 0,
      viewportWidth: typeof win?.innerWidth === 'number' ? win.innerWidth : 0,
      viewportHeight: typeof win?.innerHeight === 'number' ? win.innerHeight : 0,
      devicePixelRatio: typeof win?.devicePixelRatio === 'number' ? win.devicePixelRatio : 1,
      timezone,
    };
  }

  // --- Location --------------------------------------------------------------------

  location() {
    const loc = this.window?.location;
    if (!loc) return { href: '', pathname: '', search: '', hash: '' };
    return {
      href: String(loc.href ?? ''),
      pathname: String(loc.pathname ?? ''),
      search: String(loc.search ?? ''),
      hash: String(loc.hash ?? ''),
    };
  }

  _navigate(action, url, newTab = false) {
    const request = { action, url, newTab: Boolean(newTab) };
    if (this._navigateHook) {
      let proceed = false;
      try { proceed = this._navigateHook(request) === true; } catch { proceed = false; }
      if (!proceed) return;
    }
    const win = this.window;
    if (!win) throw new Error('Window is not available');
    if (action === 'assign') {
      win.location.assign(url);
    } else if (action === 'replace') {
      win.location.replace(url);
    } else if (request.newTab) {
      win.open(url, '_blank', 'noopener');
    } else {
      win.location.assign(url);
    }
  }

  locationAssign(url) { this._navigate('assign', url, false); }

  locationReplace(url) { this._navigate('replace', url, false); }

  locationOpen(url, newTab) { this._navigate('open', url, Boolean(newTab)); }

  // --- Web Notifications -------------------------------------------------------------

  notificationPermission() {
    const win = this.window;
    if (!win || typeof win.Notification === 'undefined') return 'unsupported';
    const permission = win.Notification.permission;
    if (this._requestedPermission === 'granted' && permission === 'denied') return 'granted';
    if (permission === 'granted' || permission === 'denied' || permission === 'default') return permission;
    return 'default';
  }

  requestNotificationPermission() {
    const win = this.window;
    if (!win || typeof win.Notification === 'undefined') return Promise.resolve('unsupported');
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        let result;
        if (value === 'granted' || value === 'denied' || value === 'default') result = value;
        else {
          const current = this.notificationPermission();
          result = current === 'unsupported' ? 'denied' : current;
        }
        if (result === 'granted' || result === 'denied') this._requestedPermission = result;
        resolve(result);
      };
      try {
        const result = win.Notification.requestPermission(done);
        if (result && typeof result.then === 'function') {
          result.then(done, () => done(this.notificationPermission()));
        } else if (typeof result === 'string') {
          done(result);
        }
      } catch {
        done(this.notificationPermission() === 'unsupported' ? 'unsupported' : 'denied');
      }
    });
  }

  showNotification({ title, body, icon }) {
    const win = this.window;
    if (!win || typeof win.Notification === 'undefined') {
      throw new Error('Notifications are not supported in this environment');
    }
    const permission = this.notificationPermission();
    if (permission !== 'granted') {
      throw new Error(`Notification permission is ${permission}`);
    }
    const options = { body: body ?? '' };
    if (icon) options.icon = icon;
    const notification = new win.Notification(title, options);
    void notification;
  }
}

export function createWebPlatform(options = {}) {
  return new WebPlatform(options);
}
