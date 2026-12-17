// Persistent key/value storage for mosaicboard apps.
//
// The web renderer keeps values in the browser's localStorage, separated per
// app by a namespace prefix so two mosaicboard apps on the same origin never
// see each other's keys. Node (tests, CLI tooling) falls back to an in-memory
// backend with the same semantics, so runtime behaviour is identical except
// that it does not survive a process restart.
//
// Values are typed: a kind ('string' | 'number' | 'bool') is stored with the
// value, so `Storage.get` can hand a faithful string back to Wren while the
// host keeps the original type for tooling and future APIs.

import { MosaicError, ErrorCodes } from './errors.js';

export const STORAGE_PREFIX = 'mosaicboard';

const MAX_KEY_LENGTH = 128;

/** Derives the per-app namespace from the manifest (name, else entry path). */
export function storageNamespace(manifest = {}, fallback = 'app') {
  const source = typeof manifest.name === 'string' && manifest.name.trim().length > 0
    ? manifest.name
    : fallback;
  const slug = source
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug.slice(0, 64) : fallback;
}

function invalidKey(api) {
  return new MosaicError(
    ErrorCodes.UI_API_ERROR,
    `Storage.${api}: key must be a non-empty string without control characters (max ${MAX_KEY_LENGTH})`,
  );
}

export function normalizeKey(key, api = 'get') {
  if (typeof key !== 'string') throw invalidKey(api);
  const trimmed = key;
  if (trimmed.length === 0 || trimmed.length > MAX_KEY_LENGTH) throw invalidKey(api);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) throw invalidKey(api);
  return trimmed;
}

export function coerceStorageValue(rawValue, kind) {
  if (kind === 'string') return String(rawValue);
  if (kind === 'number') {
    const number = typeof rawValue === 'number' ? rawValue : Number(rawValue);
    if (!Number.isFinite(number)) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `Storage.set: invalid number value '${rawValue}'`);
    }
    return number;
  }
  if (kind === 'bool') {
    if (typeof rawValue === 'boolean') return rawValue;
    return rawValue === 'true' || rawValue === 1 || rawValue === '1';
  }
  throw new MosaicError(ErrorCodes.UI_API_ERROR, `Storage.set: unsupported value kind '${kind}'`);
}

/** String form handed back to Wren (which has no variant type in this bridge). */
export function storageString({ kind, value }) {
  if (kind === 'bool') return value ? 'true' : 'false';
  return String(value);
}

function encodeEntry(entry) {
  return JSON.stringify({ k: entry.kind, v: entry.value });
}

function decodeEntry(text) {
  if (typeof text !== 'string') return null;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return null;
    const kind = parsed.k;
    if (kind !== 'string' && kind !== 'number' && kind !== 'bool') return null;
    return { kind, value: parsed.v };
  } catch {
    return null;
  }
}

/** Backend backed by the browser's localStorage (or any Storage-like object). */
export function createWebStorageBackend(storage = globalThis.localStorage) {
  if (!storage) return null;
  return {
    kind: 'localStorage',
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => storage.removeItem(key),
    keys: () => {
      const out = [];
      for (let index = 0; index < storage.length; index += 1) {
        const key = storage.key(index);
        if (typeof key === 'string') out.push(key);
      }
      return out;
    },
  };
}

/** In-memory backend: same semantics as localStorage, nothing persisted. */
export function createMemoryStorageBackend(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    kind: 'memory',
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    keys: () => [...map.keys()],
  };
}

/** Picks localStorage in a browser, memory everywhere else. */
export function defaultStorageBackend() {
  try {
    return createWebStorageBackend(globalThis.localStorage) ?? createMemoryStorageBackend();
  } catch {
    // Access to localStorage can throw (private mode, blocked cookies).
    return createMemoryStorageBackend();
  }
}

export class StorageStore {
  /**
   * @param {{backend?: object, namespace?: string}} [options]
   */
  constructor({ backend = null, namespace = 'app' } = {}) {
    this.backend = backend ?? defaultStorageBackend();
    this.namespace = namespace;
    this.prefix = `${STORAGE_PREFIX}:${namespace}:`;
  }

  /** Full localStorage key for a logical key (exposed for tests and tooling). */
  physicalKey(key) {
    return `${this.prefix}${key}`;
  }

  _guard(api, fn) {
    try {
      return fn();
    } catch (err) {
      if (err instanceof MosaicError) throw err;
      const reason = err?.name === 'QuotaExceededError'
        ? 'the browser storage quota is full'
        : (err?.message ?? String(err));
      throw new MosaicError(
        ErrorCodes.UI_API_ERROR,
        `Storage.${api} failed: ${reason}`,
        { cause: err },
      );
    }
  }

  has(key) {
    return this.backend.getItem(this.physicalKey(normalizeKey(key, 'get'))) !== null;
  }

  /** Returns {kind, value} or null when the key was never stored. */
  read(key) {
    const physical = this.physicalKey(normalizeKey(key, 'get'));
    const text = this._guard('get', () => this.backend.getItem(physical));
    if (text === null || text === undefined) return null;
    const entry = decodeEntry(text);
    if (entry === null) {
      // A value written by an older version (or by hand): treat it as a string.
      return { kind: 'string', value: text };
    }
    return entry;
  }

  /** Returns the string form, or null when the key is absent. */
  get(key) {
    const entry = this.read(key);
    return entry === null ? null : storageString(entry);
  }

  set(key, rawValue, kind = 'string') {
    const logical = normalizeKey(key, 'set');
    const value = coerceStorageValue(rawValue, kind);
    this._guard('set', () => this.backend.setItem(this.physicalKey(logical), encodeEntry({ kind, value })));
    return value;
  }

  remove(key) {
    const logical = normalizeKey(key, 'remove');
    this._guard('remove', () => this.backend.removeItem(this.physicalKey(logical)));
    return true;
  }

  /** Removes only this app's keys, never another app's or another site's. */
  clear() {
    const keys = this._guard('clear', () => this.backend.keys()).filter((key) => key.startsWith(this.prefix));
    for (const key of keys) {
      this._guard('clear', () => this.backend.removeItem(key));
    }
    return keys.length;
  }

  /** Logical keys of this app, without the namespace prefix. */
  keys() {
    return this._guard('keys', () => this.backend.keys())
      .filter((key) => key.startsWith(this.prefix))
      .map((key) => key.slice(this.prefix.length));
  }
}
