// Resource-based localisation: Android-style string resources for mosaicboard.
//
// An app declares its languages in manifest.json:
//   "defaultLocale": "en",
//   "locales": { "en": "locales/en.json", "ja": "locales/ja.json" }
// Each file is a flat JSON object of key -> string. UI markup refers to a
// string with `@string/key` (whole text, an attribute value, or embedded in a
// longer sentence). Wren calls the same catalog through I18n.t(key) /
// I18n.locale / I18n.setLocale(locale).
//
// The catalog is pure data and pure functions: the runtime owns loading the
// files and pushing changed strings into the mounted renderer.

const LOCALE_TAG = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;
const STRING_REF = /@string\/([A-Za-z0-9_.-]+)/g;

/** True when value is a well-formed BCP-47-like locale tag such as ja or ja-JP. */
export function isLocaleTag(value) {
  return typeof value === 'string' && LOCALE_TAG.test(value.trim());
}

/** Canonical form used for comparisons: lower-case, `-` separators. */
export function normalizeLocale(tag) {
  if (typeof tag !== 'string') return '';
  return tag.trim().replace(/_/g, '-').toLowerCase();
}

/**
 * Picks the best available locale for the user's preferred language list.
 * `preferred` is ordered (navigator.languages); an exact match wins over a
 * base-language match (ja-JP -> ja), then the fallback, then the first
 * available locale.
 */
export function detectLocale(available, preferred = [], fallback = null) {
  const list = Array.from(available ?? []);
  if (list.length === 0) return normalizeLocale(fallback) || 'en';
  const byNormalized = new Map(list.map((locale) => [normalizeLocale(locale), locale]));
  for (const tag of preferred ?? []) {
    const normalized = normalizeLocale(tag);
    if (!normalized) continue;
    if (byNormalized.has(normalized)) return byNormalized.get(normalized);
    const base = normalized.split('-')[0];
    if (byNormalized.has(base)) return byNormalized.get(base);
    for (const [key, original] of byNormalized) {
      if (key.split('-')[0] === base) return original;
    }
  }
  if (fallback) {
    const normalizedFallback = normalizeLocale(fallback);
    if (byNormalized.has(normalizedFallback)) return byNormalized.get(normalizedFallback);
  }
  return list[0];
}

/** True when any `@string/key` reference appears in the text. */
export function hasStringRefs(value) {
  if (typeof value !== 'string' || !value.includes('@string/')) return false;
  STRING_REF.lastIndex = 0;
  return STRING_REF.test(value);
}

/** Replaces every `@string/key` token in `text` using `lookup`. Unknown keys stay as written. */
export function resolveStringRefs(text, lookup) {
  if (typeof text !== 'string' || !text.includes('@string/')) return text;
  STRING_REF.lastIndex = 0;
  return text.replace(STRING_REF, (match, key) => {
    const value = lookup(key);
    return value === undefined || value === null ? match : String(value);
  });
}

export class I18nCatalog {
  /**
   * @param {object} options
   * @param {string} [options.defaultLocale]
   * @param {Record<string, Record<string, string>>} [options.resources]
   * @param {string[]} [options.preferred] ordered browser languages
   */
  constructor({ defaultLocale = 'en', resources = {}, preferred = [] } = {}) {
    this.resources = {};
    for (const [locale, messages] of Object.entries(resources ?? {})) {
      this.resources[locale] = { ...(messages ?? {}) };
    }
    this.available = Object.keys(this.resources);
    const requestedDefault = typeof defaultLocale === 'string' && defaultLocale.trim().length > 0
      ? defaultLocale.trim()
      : 'en';
    this.defaultLocale = this.available.includes(requestedDefault)
      ? requestedDefault
      : (this.available[0] ?? requestedDefault);
    this.locale = this.available.length > 0
      ? detectLocale(this.available, preferred, this.defaultLocale)
      : this.defaultLocale;
  }

  /** Normalises a requested locale to one this catalog actually owns. */
  _match(locale) {
    const normalized = normalizeLocale(locale);
    const exact = this.available.find((code) => normalizeLocale(code) === normalized);
    if (exact) return exact;
    const base = normalized.split('-')[0];
    const baseMatch = this.available.find((code) => normalizeLocale(code).split('-')[0] === base);
    return baseMatch ?? null;
  }

  /**
   * Switches the active language. Throws for a locale the app does not ship
   * so the Wren caller sees a clear error instead of silent English.
   */
  setLocale(locale) {
    if (this.available.length === 0) {
      this.locale = normalizeLocale(locale) || this.locale;
      return this.locale;
    }
    const matched = this._match(locale);
    if (!matched) {
      throw new Error(`unknown locale '${locale}' (available: ${this.available.join(', ')})`);
    }
    this.locale = matched;
    return this.locale;
  }

  messages(locale = this.locale) {
    return this.resources[locale] ?? {};
  }

  /** Looks up a key in the active locale, then the default locale. */
  t(key) {
    const name = String(key ?? '');
    if (name.length === 0) return '';
    const active = this.resources[this.locale] ?? {};
    if (Object.prototype.hasOwnProperty.call(active, name)) return active[name];
    const fallback = this.resources[this.defaultLocale] ?? {};
    if (Object.prototype.hasOwnProperty.call(fallback, name)) return fallback[name];
    return name;
  }

  has(key) {
    const name = String(key ?? '');
    return Object.prototype.hasOwnProperty.call(this.resources[this.locale] ?? {}, name)
      || Object.prototype.hasOwnProperty.call(this.resources[this.defaultLocale] ?? {}, name);
  }

  /** Expands `@string/key` references in a UI string with the active locale. */
  translate(text) {
    return resolveStringRefs(text, (key) => {
      const active = this.resources[this.locale] ?? {};
      if (Object.prototype.hasOwnProperty.call(active, key)) return active[key];
      const fallback = this.resources[this.defaultLocale] ?? {};
      if (Object.prototype.hasOwnProperty.call(fallback, key)) return fallback[key];
      return undefined;
    });
  }
}

/** Validates an app's locale JSON resource: flat object of string values. */
export function validateLocaleResource(data, { file = 'locales', locale = '' } = {}) {
  const where = locale ? `${file} (${locale})` : file;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`${where}: locale resource must be a flat JSON object of string values`);
  }
  for (const [key, value] of Object.entries(data)) {
    if (key.trim().length === 0) throw new Error(`${where}: locale keys must not be empty`);
    if (typeof value !== 'string') {
      throw new Error(`${where}: value for '${key}' must be a string`);
    }
  }
  return data;
}
