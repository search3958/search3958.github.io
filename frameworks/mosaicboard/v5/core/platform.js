// Platform services exposed to Wren: clipboard, downloads, device information,
// location navigation and Web notifications.
//
// This module holds the platform-independent policy (op codes, filename
// sanitising, URL validation, JSON result normalisation) and a safe headless
// implementation used in Node/tests. The browser implementation lives in
// renderer/web/web-platform.js and can be injected into MosaicRuntime. Tests
// can inject their own platform object with the same method names.

/** Operation codes shared with wren/bridge.c and core/wren-engine.js. */
export const WEB_OPS = Object.freeze({
  CLIPBOARD_WRITE: 0,
  CLIPBOARD_READ: 1,
  DOWNLOAD_TEXT: 2,
  DOWNLOAD_URL: 3,
  BATTERY: 4,
  NETWORK: 5,
  NETWORK_CHANGE: 6,
  DEVICE_INFO: 7,
  LOCATION_HREF: 8,
  LOCATION_PATHNAME: 9,
  LOCATION_SEARCH: 10,
  LOCATION_HASH: 11,
  LOCATION_ASSIGN: 12,
  LOCATION_REPLACE: 13,
  LOCATION_OPEN: 14,
  NOTIFY_PERMISSION: 15,
  NOTIFY_REQUEST_PERMISSION: 16,
  NOTIFY_SHOW: 17,

  DOM_CREATE: 20,
  DOM_CREATE_XML: 21,
  DOM_APPEND: 22,
  DOM_PREPEND: 23,
  DOM_INSERT_BEFORE: 24,
  DOM_REPLACE: 25,
  DOM_REMOVE: 26,
  DOM_CLEAR: 27,
  DOM_SET_CONTENT: 28,
  DOM_SET_ATTR: 29,
  DOM_GET_ATTR: 30,
  DOM_REMOVE_ATTR: 31,
  DOM_SET_TEXT: 32,
  DOM_GET_TEXT: 33,
  DOM_EXISTS: 34,
  DOM_CHILDREN: 35,
  DOM_PARENT: 36,
  DOM_ON: 37,
});

const MAX_FILENAME_LENGTH = 120;

/**
 * Makes a user-supplied filename safe for a browser download: strips directory
 * components and reserved characters, control characters and trailing dots,
 * limits the length and falls back to a default name when nothing usable is
 * left. The extension is preserved when present.
 */
export function sanitizeFilename(name, fallback = 'download') {
  let value = typeof name === 'string' ? name : '';
  // Some browsers send full Windows paths from <input type=file>.
  value = value.replace(/\\/g, '/');
  const slash = value.lastIndexOf('/');
  if (slash >= 0) value = value.slice(slash + 1);
  // Control characters and reserved filename characters.
  // eslint-disable-next-line no-control-regex
  value = value.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_');
  // Collapse whitespace runs and trim dots/spaces (Windows disallows trailing dots).
  value = value.replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').trim();
  if (value.length === 0) value = fallback;
  // Reserved device names on Windows.
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(value)) value = `_${value}`;
  if (value.length > MAX_FILENAME_LENGTH) {
    const dot = value.lastIndexOf('.');
    const ext = dot > 0 && value.length - dot <= 16 ? value.slice(dot) : '';
    const stem = ext ? value.slice(0, dot) : value;
    value = stem.slice(0, Math.max(1, MAX_FILENAME_LENGTH - ext.length)) + ext;
  }
  return value;
}

const MIME_BY_EXTENSION = {
  txt: 'text/plain;charset=utf-8',
  md: 'text/markdown;charset=utf-8',
  csv: 'text/csv;charset=utf-8',
  json: 'application/json;charset=utf-8',
  xml: 'application/xml;charset=utf-8',
  html: 'text/html;charset=utf-8',
  htm: 'text/html;charset=utf-8',
  css: 'text/css;charset=utf-8',
  js: 'text/javascript;charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  zip: 'application/zip',
};

/** Picks the mime type for Download.saveText: explicit value, else by extension. */
export function defaultMimeType(filename, explicit = null) {
  if (typeof explicit === 'string' && explicit.trim().length > 0) return explicit.trim();
  const match = /\.([A-Za-z0-9]+)$/.exec(String(filename ?? ''));
  if (match) {
    const mapped = MIME_BY_EXTENSION[match[1].toLowerCase()];
    if (mapped) return mapped;
  }
  return 'text/plain;charset=utf-8';
}

/** True when `value` is an http(s) URL or a relative reference (no scheme). */
export function isAllowedUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  // A scheme-like prefix that is not http(s) is rejected (javascript:, data:, file:, …).
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) return false;
  // Reject control characters used to smuggle schemes.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  return true;
}

/**
 * Validates and resolves a Location target. Only http:, https: and relative
 * paths are accepted; `javascript:`, `data:`, `file:` and other schemes are
 * rejected. Relative targets resolve against `baseHref` when it is a valid URL.
 */
export function resolveNavigationUrl(raw, baseHref = '') {
  if (!isAllowedUrl(raw)) return null;
  const trimmed = raw.trim();
  if (baseHref) {
    try {
      return new URL(trimmed, baseHref).href;
    } catch { /* keep the trimmed target */ }
  }
  return trimmed;
}

/** Normalises a BatteryManager-like object into the JSON shape Wren receives. */
export function normalizeBattery(raw) {
  if (!raw || typeof raw !== 'object') {
    return { supported: false, level: null, charging: null, chargingTime: null, dischargingTime: null };
  }
  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  const supported = raw.supported === undefined ? true : Boolean(raw.supported);
  return {
    supported,
    level: supported ? num(raw.level) : null,
    charging: supported && typeof raw.charging === 'boolean' ? raw.charging : null,
    chargingTime: supported ? num(raw.chargingTime) : null,
    dischargingTime: supported ? num(raw.dischargingTime) : null,
  };
}

/** Normalises a network status object (navigator.connection & navigator.onLine). */
export function normalizeNetwork(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
  return {
    online: typeof source.online === 'boolean' ? source.online : Boolean(source.online ?? true),
    effectiveType: typeof source.effectiveType === 'string' ? source.effectiveType : null,
    downlink: num(source.downlink),
    rtt: num(source.rtt),
    saveData: typeof source.saveData === 'boolean' ? source.saveData : null,
    type: typeof source.type === 'string' ? source.type : null,
  };
}

/** Normalises the device information object into the documented fields. */
export function normalizeDeviceInfo(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const num = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
  return {
    userAgent: typeof source.userAgent === 'string' ? source.userAgent : '',
    platform: typeof source.platform === 'string' ? source.platform : '',
    language: typeof source.language === 'string' ? source.language : '',
    screenWidth: num(source.screenWidth, 0),
    screenHeight: num(source.screenHeight, 0),
    viewportWidth: num(source.viewportWidth, 0),
    viewportHeight: num(source.viewportHeight, 0),
    devicePixelRatio: num(source.devicePixelRatio, 1),
    timezone: typeof source.timezone === 'string' ? source.timezone : '',
  };
}

/** Normalises a notification permission result. */
export function normalizePermission(value) {
  if (value === 'granted' || value === 'denied' || value === 'default' || value === 'unsupported') return value;
  return 'unsupported';
}

/**
 * Safe platform for Node and environments without browser APIs. Every method
 * keeps the same contract as the browser implementation; unsupported features
 * reject or report "unsupported"/supported:false instead of throwing
 * unexpected errors.
 */
export function createHeadlessPlatform() {
  return {
    async clipboardWriteText() {
      throw new Error('Clipboard API is not available in this environment');
    },
    async clipboardReadText() {
      throw new Error('Clipboard API is not available in this environment');
    },
    saveText() {
      throw new Error('File downloads are not available in this environment');
    },
    saveUrl() {
      throw new Error('File downloads are not available in this environment');
    },
    async battery() {
      return { supported: false, level: null, charging: null, chargingTime: null, dischargingTime: null };
    },
    network() {
      return { online: true, effectiveType: null, downlink: null, rtt: null, saveData: null, type: null };
    },
    onNetworkChange() {
      return () => {};
    },
    deviceInfo() {
      return {
        userAgent: '',
        platform: '',
        language: 'en',
        screenWidth: 0,
        screenHeight: 0,
        viewportWidth: 0,
        viewportHeight: 0,
        devicePixelRatio: 1,
        timezone: 'UTC',
      };
    },
    location() {
      const loc = globalThis.location ?? null;
      if (!loc) return { href: '', pathname: '', search: '', hash: '' };
      return {
        href: String(loc.href ?? ''),
        pathname: String(loc.pathname ?? ''),
        search: String(loc.search ?? ''),
        hash: String(loc.hash ?? ''),
      };
    },
    locationAssign() {
      throw new Error('Location navigation is not available in this environment');
    },
    locationReplace() {
      throw new Error('Location navigation is not available in this environment');
    },
    locationOpen() {
      throw new Error('Location navigation is not available in this environment');
    },
    notificationPermission() {
      return 'unsupported';
    },
    async requestNotificationPermission() {
      return 'unsupported';
    },
    async showNotification() {
      throw new Error('Notifications are not supported in this environment');
    },
  };
}
