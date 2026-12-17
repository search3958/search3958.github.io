// Platform-independent runtime: loads an app, parses and validates the UI tree,
// owns state, binds events, drives the Wren VM and asks the renderer for
// targeted updates. Renderers never parse UI files; the runtime never touches
// the DOM.

import { MosaicError, ErrorCodes, asMosaicError } from './errors.js';
import { Logger, isLogLevel } from './logger.js';
import { parseUi, parseUiFragment } from './parser.js';
import {
  validateUiTree,
  validateUiFragment,
  validateInsertion,
  validateParentChildren,
  validateAttrChange,
  validateAttrRemoval,
  subtreeText,
  COMPONENTS,
  walkElements,
  textContent,
  elementLabel,
  listOrderKeys,
  BIND_TYPES,
  VALUE_BEARING,
  COLLAPSIBLE,
  DEFAULT_TRANSITION,
} from './validator.js';
import {
  WEB_OPS,
  createHeadlessPlatform,
  sanitizeFilename,
  defaultMimeType,
  resolveNavigationUrl,
  normalizeBattery,
  normalizeNetwork,
  normalizeDeviceInfo,
  normalizePermission,
} from './platform.js';
import { StateStore } from './state.js';
import { EventManager } from './events.js';
import { UI_PRELUDE } from './wren-engine.js';
import { createFetchHttpClient } from './http.js';
import { StorageStore, storageNamespace } from './storage.js';
import { I18nCatalog, isLocaleTag, hasStringRefs, validateLocaleResource } from './i18n.js';

const MANIFEST_FIELDS = new Set(['name', 'version', 'description', 'entry', 'runtime', 'screens', 'theme', 'transition', 'defaultLocale', 'locales']);
const MAX_EMBED_DEPTH = 5;
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const TRANSITION_MODES = new Set(['smooth', 'fullscreen', 'instant']);
// Components whose visible text starts from text content and can be localised.
const TEXT_LOCALIZABLE = new Set(['text', 'badge', 'button', 'chip', 'list-item', 'chat-bubble']);
// Tags whose runtime value is derived from their text content.
const TEXT_VALUE_TAGS = new Set(['text', 'badge', 'button', 'chip', 'textarea', 'list-item', 'chat-bubble']);
// Containers whose DOM children map 1:1 to the tree, so the DOM API can insert
// and remove directly instead of rebuilding the parent widget.
const TARGETED_SIMPLE_PARENT = new Set(['column', 'row', 'scroll', 'frame', 'grid', 'list', 'accordion', 'button-group']);
// Child components rendered by a host widget (refreshing one rebuilds the host).
const COMPOSITE_HOST_TAGS = Object.freeze({
  radio: 'radio-group',
  tab: 'tabs',
  option: 'select',
  'bottom-nav-item': 'bottom-nav',
  'fab-action': 'fab',
});

/**
 * Validates manifest.json. It only carries app metadata, entry points and
 * runtime settings — never UI structure or program logic.
 */
export function validateManifest(manifest, { file = 'manifest.json' } = {}) {
  const fail = (message) => { throw new MosaicError(ErrorCodes.MANIFEST_INVALID, message, { file }); };
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    fail('manifest.json must contain a JSON object');
  }
  for (const key of Object.keys(manifest)) {
    if (!MANIFEST_FIELDS.has(key)) fail(`Unknown manifest field '${key}'`);
  }
  if (typeof manifest.name !== 'string' || manifest.name.trim().length === 0) {
    fail(`Manifest field 'name' must be a non-empty string`);
  }
  if (manifest.version !== undefined && typeof manifest.version !== 'string') {
    fail(`Manifest field 'version' must be a string`);
  }
  if (manifest.description !== undefined && typeof manifest.description !== 'string') {
    fail(`Manifest field 'description' must be a string`);
  }
  if (!manifest.entry || typeof manifest.entry !== 'object' || Array.isArray(manifest.entry)) {
    fail(`Manifest field 'entry' must be an object with 'ui' and 'wren' paths`);
  }
  for (const key of Object.keys(manifest.entry)) {
    if (key !== 'ui' && key !== 'wren') fail(`Unknown field 'entry.${key}' in manifest.json`);
  }
  for (const key of ['ui', 'wren']) {
    if (typeof manifest.entry[key] !== 'string' || manifest.entry[key].trim().length === 0) {
      fail(`Manifest field 'entry.${key}' must be a non-empty string`);
    }
  }
  if (manifest.screens !== undefined) {
    if (!manifest.screens || typeof manifest.screens !== 'object' || Array.isArray(manifest.screens)) {
      fail(`Manifest field 'screens' must be an object mapping screen names to UI paths`);
    }
    for (const [name, path] of Object.entries(manifest.screens)) {
      if (name === 'main') fail(`Manifest field 'screens' must not redefine the default screen 'main'`);
      if (typeof path !== 'string' || path.trim().length === 0) {
        fail(`Manifest field 'screens.${name}' must be a non-empty string path`);
      }
    }
  }
  if (manifest.runtime !== undefined) {
    if (!manifest.runtime || typeof manifest.runtime !== 'object' || Array.isArray(manifest.runtime)) {
      fail(`Manifest field 'runtime' must be an object`);
    }
    for (const key of Object.keys(manifest.runtime)) {
      if (key !== 'logLevel' && key !== 'appClass') fail(`Unknown field 'runtime.${key}' in manifest.json`);
    }
    if (manifest.runtime.logLevel !== undefined && !isLogLevel(manifest.runtime.logLevel)) {
      fail(`Manifest field 'runtime.logLevel' must be one of debug, info, warn, error`);
    }
    if (manifest.runtime.appClass !== undefined && (typeof manifest.runtime.appClass !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(manifest.runtime.appClass))) {
      fail(`Manifest field 'runtime.appClass' must be a valid Wren class name`);
    }
  }
  if (manifest.theme !== undefined) {
    if (!manifest.theme || typeof manifest.theme !== 'object' || Array.isArray(manifest.theme)) {
      fail(`Manifest field 'theme' must be an object`);
    }
    for (const key of Object.keys(manifest.theme)) {
      if (key !== 'primary') fail(`Unknown field 'theme.${key}' in manifest.json`);
    }
    if (manifest.theme.primary !== undefined && (typeof manifest.theme.primary !== 'string' || !HEX_COLOR.test(manifest.theme.primary))) {
      fail(`Manifest field 'theme.primary' must be a hex colour (#RGB or #RRGGBB)`);
    }
  }
  if (manifest.transition !== undefined) {
    if (typeof manifest.transition !== 'string' || !TRANSITION_MODES.has(manifest.transition)) {
      fail(`Manifest field 'transition' must be "smooth", "fullscreen" or "instant"`);
    }
  }
  if (manifest.defaultLocale !== undefined && !isLocaleTag(manifest.defaultLocale)) {
    fail(`Manifest field 'defaultLocale' must be a locale tag such as "en" or "ja-JP"`);
  }
  if (manifest.locales !== undefined) {
    if (!manifest.locales || typeof manifest.locales !== 'object' || Array.isArray(manifest.locales)) {
      fail(`Manifest field 'locales' must be an object mapping locale tags to JSON paths`);
    }
    const entries = Object.entries(manifest.locales);
    if (entries.length === 0) fail(`Manifest field 'locales' must list at least one locale`);
    for (const [locale, path] of entries) {
      if (!isLocaleTag(locale)) {
        fail(`Manifest field 'locales' has an invalid locale tag '${locale}'`);
      }
      if (typeof path !== 'string' || path.trim().length === 0) {
        fail(`Manifest field 'locales.${locale}' must be a non-empty string path`);
      }
    }
    if (manifest.defaultLocale !== undefined && !Object.prototype.hasOwnProperty.call(manifest.locales, manifest.defaultLocale)) {
      fail(`Manifest field 'defaultLocale' ('${manifest.defaultLocale}') must be one of the locales`);
    }
  }
  return manifest;
}

function eventAttribute(type) {
  return type === 'click' ? 'on-click' : `on-${type}`;
}

export class MosaicRuntime {
  /**
   * @param {object} options
   * @param {{resolve: Function, loadText: Function}} options.loader
   * @param {object} options.renderer Renderer implementation (e.g. WebRenderer)
   * @param {import('./wren-engine.js').WrenEngine} options.engine
   * @param {Logger} [options.logger]
   * @param {(error: MosaicError) => void} [options.onError]
   * @param {{get: (url: string) => Promise<string>}} [options.httpClient]
   */
  constructor({ loader, renderer, engine, logger = null, onError = null, httpClient = null, storage = null, storageBackend = null, preferredLanguages = null, platform = null }) {
    if (!loader) throw new TypeError('MosaicRuntime requires a loader');
    if (!engine) throw new TypeError('MosaicRuntime requires a WrenEngine');
    this.loader = loader;
    this.renderer = renderer ?? null;
    this.engine = engine;
    this.logger = logger ?? new Logger({ scope: 'mosaicboard' });
    this.onError = onError;
    this.httpClient = httpClient ?? createFetchHttpClient();
    this.storageBackend = storageBackend;
    this.storage = storage;
    this.preferredLanguages = preferredLanguages;
    this.platform = platform ?? createHeadlessPlatform();
    this.i18n = new I18nCatalog();

    this.state = new StateStore();
    this.events = new EventManager();
    this.errors = [];
    this.history = [];
    // Parallel to `history`: { screen, transition, scroll } for each entry so
    // going back can replay the same mode and restore the scroll position.
    this._historyEntries = [];

    this.manifest = null;
    this.manifestUrl = null;
    this.manifestFile = 'manifest.json';
    this.appClass = 'App';
    this.uiFile = null;
    this.wrenFile = null;
    this.uiUrl = null;
    this.wrenUrl = null;
    this.currentScreen = 'main';

    this.tree = null;
    this.idIndex = new Map();
    this.bindings = new Map();
    this._unsubscribers = [];
    this._mounted = false;
    this._started = false;
    this._pendingAction = null;
    // Dynamic DOM state: detached nodes created by DOM.create / createFromXml
    // live in `_detachedIds` until attached; `_dynamicEvents` remembers DOM.on
    // bindings so a later attach can wire the renderer listeners.
    this._detachedIds = new Map();
    this._dynamicEvents = new Map();
    this._domUidCounter = 0;
    this._platformUnsubscribers = [];

    this._uiApi = {
      set: (id, value, kind) => this._uiSet(id, value, kind),
      get: (id) => this._uiGet(id),
      show: (id) => this._uiSetVisible(id, true),
      hide: (id) => this._uiSetVisible(id, false),
      navigate: (screen) => this._uiNavigate(screen),
      alert: (message) => this._uiAlert(message),
      toast: (message, action) => this._uiToast(message, action),
      log: (message) => this._uiLog(message),
      back: () => this._uiBack(),
      canBack: () => this._uiCanBack(),
      http: (url, onSuccess, onError) => this._uiHttp(url, onSuccess, onError),
      storage: {
        set: (key, value, kind) => this.storage.set(key, value, kind),
        get: (key) => this.storage.get(key),
        remove: (key) => this.storage.remove(key),
        clear: () => this.storage.clear(),
      },
      i18n: {
        locale: () => this.i18n.locale,
        setLocale: (locale) => this.setLocale(locale),
        t: (key) => this.i18n.t(key),
        has: (key) => this.i18n.has(key),
      },
      web: (op, a, b, c, d, e) => this._handleWeb(op, a, b, c, d, e),
    };
  }

  get started() {
    return this._started;
  }

  /** Loads manifest.json and boots the application. Throws MosaicError on failure. */
  async start(manifestUrl) {
    this.manifestUrl = manifestUrl;
    this.history = [];
    this._historyEntries = [];
    this._pendingAction = null;
    const manifestText = await this._loadText(
      manifestUrl,
      ErrorCodes.MANIFEST_NOT_FOUND,
      `Manifest file not found: ${this.manifestFile}`,
      { file: this.manifestFile },
    );
    let manifest;
    try {
      manifest = JSON.parse(manifestText);
    } catch (err) {
      throw new MosaicError(ErrorCodes.MANIFEST_INVALID, `manifest.json is not valid JSON: ${err.message}`, {
        file: this.manifestFile,
        cause: err,
      });
    }
    validateManifest(manifest, { file: this.manifestFile });
    this.manifest = manifest;
    if (manifest.runtime?.logLevel) this.logger.setLevel(manifest.runtime.logLevel);
    if (manifest.runtime?.appClass) this.appClass = manifest.runtime.appClass;

    this.uiFile = manifest.entry.ui;
    this.wrenFile = manifest.entry.wren;
    this.uiUrl = this.loader.resolve(manifestUrl, this.uiFile);
    this.wrenUrl = this.loader.resolve(manifestUrl, this.wrenFile);
    this.currentScreen = 'main';

    if (!this.storage) {
      this.storage = new StorageStore({
        namespace: storageNamespace(manifest),
        backend: this.storageBackend,
      });
    }

    // The UI, the Wren program and every locale file are independent: start
    // them together so the app waits for one round trip, not for a chain.
    const [, uiSource, wrenSource] = await Promise.all([
      this._loadLocales(manifest),
      this._loadText(this.uiUrl, ErrorCodes.UI_FILE_NOT_FOUND, `UI file not found: ${this.uiFile}`, { file: this.uiFile }),
      this._loadText(this.wrenUrl, ErrorCodes.WREN_FILE_NOT_FOUND, `Wren file not found: ${this.wrenFile}`, { file: this.wrenFile }),
    ]);
    await this._boot(uiSource, wrenSource);
  }

  async _loadText(url, missingCode, message, details = {}) {
    try {
      return await this.loader.loadText(url);
    } catch (err) {
      if (err instanceof MosaicError) throw err;
      throw new MosaicError(missingCode, message, { ...details, cause: err?.message ?? String(err) });
    }
  }

  _preferredLanguages() {
    if (Array.isArray(this.preferredLanguages)) return this.preferredLanguages;
    if (typeof this.preferredLanguages === 'string') return [this.preferredLanguages];
    if (typeof navigator !== 'undefined') {
      if (Array.isArray(navigator.languages) && navigator.languages.length > 0) return [...navigator.languages];
      if (typeof navigator.language === 'string' && navigator.language.length > 0) return [navigator.language];
    }
    return [];
  }

  /** Loads every locale JSON declared in manifest.json and selects the first match. */
  async _loadLocales(manifest) {
    const resources = {};
    const declared = manifest.locales ?? {};
    const entries = Object.entries(declared);
    // All locale files are fetched at the same time; validation keeps the
    // manifest order so error messages stay predictable.
    const sources = await Promise.all(entries.map(([, rel]) =>
      this._loadText(
        this.loader.resolve(this.manifestUrl, rel),
        ErrorCodes.LOCALE_NOT_FOUND,
        `Locale file not found: ${rel}`,
        { file: rel },
      )));
    entries.forEach(([locale, rel], index) => {
      const source = sources[index];
      let data;
      try {
        data = JSON.parse(source);
      } catch (err) {
        throw new MosaicError(ErrorCodes.LOCALE_INVALID, `Locale file ${rel} is not valid JSON: ${err.message}`, {
          file: rel,
          cause: err,
        });
      }
      try {
        resources[locale] = validateLocaleResource(data, { file: rel, locale });
      } catch (err) {
        throw new MosaicError(ErrorCodes.LOCALE_INVALID, err.message, { file: rel, cause: err });
      }
    });
    this.i18n = new I18nCatalog({
      defaultLocale: manifest.defaultLocale ?? 'en',
      resources,
      preferred: this._preferredLanguages(),
    });
  }

  /**
   * Switches the active language, updates every localized string in the
   * mounted screen and refreshes the renderer. Called from I18n.setLocale in Wren.
   */
  setLocale(locale) {
    let next;
    try {
      next = this.i18n.setLocale(locale);
    } catch (err) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `I18n.setLocale: ${err?.message ?? err}`, {
        file: this.wrenFile,
      });
    }
    if (this.tree) this._relocalizeTree(this.tree);
    return next;
  }

  /**
   * Walks the tree once, remembers strings that contain `@string/key` and
   * writes the current translation in their place (both text and attributes).
   */
  _localizeTree(root) {
    walkElements(root, (node) => {
      const origin = { attrs: {}, text: [] };
      let hasAny = false;
      for (const [name, value] of Object.entries(node.attrs ?? {})) {
        if (hasStringRefs(value)) {
          origin.attrs[name] = value;
          node.attrs[name] = this.i18n.translate(value);
          hasAny = true;
        }
      }
      for (const child of node.children ?? []) {
        if (child.type === 'text' && hasStringRefs(child.value)) {
          origin.text.push({ child, raw: child.value });
          child.value = this.i18n.translate(child.value);
          hasAny = true;
        }
      }
      node._i18nOrigin = hasAny ? origin : null;
    });
  }

  /** Re-translates a tree that was already localized (locale switch). */
  _relocalizeTree(root) {
    walkElements(root, (node) => {
      const origin = node._i18nOrigin;
      if (!origin) return;
      for (const [name, raw] of Object.entries(origin.attrs)) {
        node.attrs[name] = this.i18n.translate(raw);
      }
      for (const entry of origin.text) {
        entry.child.value = this.i18n.translate(entry.raw);
      }
      // Unbound text-like components hold their label in node.value.
      if (node.bind === null && TEXT_LOCALIZABLE.has(node.tag)) {
        node.value = textContent(node);
      }
    });
    // Composite widgets (select, tabs, bottom-nav, radio-group, …) render
    // their children's labels themselves, so every node is offered to the
    // renderer; it refreshes only what it owns.
    if (this._mounted && this.renderer && typeof this.renderer.updateLocale === 'function') {
      walkElements(root, (node) => {
        try {
          this.renderer.updateLocale(node);
        } catch (err) {
          this.logger.error(`Renderer failed to update locale for <${node.tag}>: ${err?.message ?? err}`);
        }
      });
    }
  }

  async _boot(uiSource, wrenSource) {
    const root = parseUi(uiSource, { file: this.uiFile });
    validateUiTree(root, { file: this.uiFile });
    await this._loadEmbeds(root, ['main']);
    this._validateRuntimeTree(root, this.uiFile);
    this._localizeTree(root);

    // Install the tree and state bindings first so UI API calls made from the
    // App constructor already see elements and state.
    this._installTree(root);

    this.engine.init();
    this.engine.attachUi(this._uiApi);
    this.engine.interpret('main', UI_PRELUDE, 'UI prelude');
    this.engine.interpret('main', wrenSource, this.wrenFile);

    if (!this.engine.hasVariable('main', this.appClass)) {
      throw new MosaicError(
        ErrorCodes.WREN_APP_NOT_FOUND,
        `${this.wrenFile} must define class '${this.appClass}'`,
        { file: this.wrenFile },
      );
    }

    this._validateHandlers(root, this.uiFile);

    if (!this.engine.hasMethod(this.appClass, 'new()', true)) {
      throw new MosaicError(
        ErrorCodes.WREN_APP_INSTANTIATION_ERROR,
        `Class '${this.appClass}' must define a constructor 'construct new()'`,
        { file: this.wrenFile },
      );
    }
    this.engine.instantiate(this.appClass, this.wrenFile);

    this._bindEvents(root);
    this._mountRenderer();
    this._started = true;

    let elementCount = 0;
    walkElements(root, () => { elementCount += 1; });
    this.logger.info(
      `Loaded app "${this.manifest.name}": ${elementCount} elements, ${this.events.size} event handlers, ${this.state.keys().length} state keys (${this.uiFile}, ${this.wrenFile})`,
    );

    if (this._pendingAction) {
      const action = this._pendingAction;
      this._pendingAction = null;
      await this._runAction(action);
    }
  }

  // --- tree, state bindings and events ---------------------------------------------

  _initialValue(node) {
    switch (node.tag) {
      case 'text':
      case 'button':
      case 'badge':
      case 'chip':
      case 'textarea':
      case 'list-item':
      case 'chat-bubble':
        return textContent(node);
      case 'input':
        return '';
      case 'checkbox':
      case 'switch':
        return node.attrs.checked === 'true';
      case 'accordion-item':
      case 'sidebar':
      case 'bottom-sheet':
        return node.attrs.open === 'true';
      case 'bottom-nav': {
        const items = (node.children ?? []).filter((c) => c.type === 'element' && c.tag === 'bottom-nav-item');
        return items[0]?.attrs.value ?? '';
      }
      case 'list':
        return listOrderKeys(node).join(',');
      case 'tabs': {
        const tabs = (node.children ?? []).filter((c) => c.type === 'element' && c.tag === 'tab');
        return tabs[0]?.attrs.value ?? '';
      }
      case 'radio-group': {
        const radios = (node.children ?? []).filter((c) => c.type === 'element' && c.tag === 'radio');
        const checked = radios.find((r) => r.attrs.checked === 'true');
        return checked ? checked.attrs.value : (radios[0]?.attrs.value ?? '');
      }
      case 'select': {
        const options = (node.children ?? []).filter((c) => c.type === 'element' && c.tag === 'option');
        const selected = options.find((o) => o.attrs.selected === 'true');
        return selected ? selected.attrs.value : (options[0]?.attrs.value ?? '');
      }
      case 'slider': {
        if (node.attrs.value !== undefined) return Number(node.attrs.value);
        return node.attrs.min !== undefined ? Number(node.attrs.min) : 0;
      }
      case 'progress':
        return node.attrs.value !== undefined ? Number(node.attrs.value) : 0;
      default:
        return '';
    }
  }

  /**
   * Checks runtime-level constraints across the whole tree (including
   * embedded screens): globally unique ids and bind types compatible with
   * existing state. Runs before any teardown so a failure keeps the old screen.
   */
  _validateRuntimeTree(root, fileLabel) {
    const seen = new Map();
    walkElements(root, (node) => {
      if (node.id !== null) {
        if (seen.has(node.id)) {
          const loc = node.attrLocations?.id ?? node.location ?? {};
          const prev = seen.get(node.id);
          throw new MosaicError(
            ErrorCodes.UI_DUPLICATE_ID,
            `Duplicate id '${node.id}': already used by <${prev.tag}>${prev.location?.file && prev.location.file !== (loc.file ?? fileLabel) ? ` in ${prev.location.file}` : ''} at line ${prev.location?.line ?? '?'}, column ${prev.location?.column ?? '?'}`,
            {
              file: loc.file ?? fileLabel,
              line: loc.line ?? null,
              column: loc.column ?? null,
              element: elementLabel(node),
              attribute: 'id',
            },
          );
        }
        seen.set(node.id, node);
      }
      if (node.bind === null) return;
      const expected = BIND_TYPES[node.tag] ?? 'string';
      if (this.state.has(node.bind) && this.state.typeOf(node.bind) !== expected) {
        const loc = node.attrLocations?.bind ?? node.location ?? {};
        throw new MosaicError(
          ErrorCodes.UI_STATE_TYPE_MISMATCH,
          `State '${node.bind}' is ${this.state.typeOf(node.bind)} and cannot be bound to <${node.tag}> (expects ${expected})`,
          {
            file: loc.file ?? fileLabel,
            line: loc.line ?? null,
            column: loc.column ?? null,
            element: elementLabel(node),
            attribute: 'bind',
          },
        );
      }
    });
  }

  _installTree(root) {
    this._clearBindings();
    this.tree = root;
    this.idIndex = new Map();
    this.bindings = new Map();
    this._detachedIds.clear();
    this._dynamicEvents.clear();

    walkElements(root, (node) => {
      node._active = true;
      node._attached = true;
      if (node.id !== null) this.idIndex.set(node.id, node);
      node.value = this._initialValue(node);
      if (COLLAPSIBLE.has(node.tag)) node.visible = Boolean(node.value);

      if (node.bind === null) return;

      const expectedType = BIND_TYPES[node.tag] ?? 'string';
      if (!this.state.has(node.bind)) {
        this.state.define(node.bind, node.value);
      } else if (this.state.typeOf(node.bind) !== expectedType) {
        const loc = node.attrLocations.bind ?? node.location;
        throw new MosaicError(
          ErrorCodes.UI_STATE_TYPE_MISMATCH,
          `State '${node.bind}' is ${this.state.typeOf(node.bind)} and cannot be bound to <${node.tag}> (expects ${expectedType})`,
          {
            file: loc.file ?? this.uiFile,
            line: loc.line ?? null,
            column: loc.column ?? null,
            element: elementLabel(node),
            attribute: 'bind',
          },
        );
      }
      node.value = this.state.get(node.bind);
      if (COLLAPSIBLE.has(node.tag)) node.visible = Boolean(node.value);
      const unsubscribe = this.state.subscribe(node.bind, (value) => this._onStateChange(node, value));
      node._unsubscribe = unsubscribe;
      this._unsubscribers.push(unsubscribe);
      if (!this.bindings.has(node.bind)) this.bindings.set(node.bind, []);
      this.bindings.get(node.bind).push(node);
    });
  }

  _clearBindings() {
    for (const unsubscribe of this._unsubscribers) unsubscribe();
    this._unsubscribers = [];
  }

  _validateHandlers(root, fileLabel) {
    const missing = [];
    walkElements(root, (node) => {
      const candidates = [
        ['on-click', node.handler],
        ['on-change', node.changeHandler],
      ];
      for (const [attr, handler] of candidates) {
        if (!handler) continue;
        if (!this.engine.hasMethod(this.appClass, `${handler}()`, false)) {
          const loc = node.attrLocations?.[attr] ?? node.location;
          missing.push({ handler, node, loc, attr, file: loc.file ?? fileLabel });
        }
      }
    });
    if (missing.length === 0) return;
    const list = missing
      .map((m) => `'${m.handler}' (${m.file}:${m.loc.line}:${m.loc.column})`)
      .join(', ');
    const first = missing[0];
    throw new MosaicError(
      ErrorCodes.UI_EVENT_HANDLER_NOT_FOUND,
      `Event handler${missing.length > 1 ? 's' : ''} not defined in class ${this.appClass}: ${list}`,
      {
        file: first.file,
        line: first.loc.line,
        column: first.loc.column,
        element: elementLabel(first.node),
        attribute: first.attr,
        details: {
          missing: missing.map((m) => ({
            handler: m.handler,
            line: m.loc.line,
            column: m.loc.column,
            element: elementLabel(m.node),
            attribute: m.attr,
          })),
        },
      },
    );
  }

  _bindEvents(root) {
    walkElements(root, (node) => {
      if (node.handler !== null) this.events.register(node, 'click', node.handler);
      if (node.changeHandler !== null) this.events.register(node, 'change', node.changeHandler);
    });
  }

  _mountRenderer(transition = {}) {
    if (!this.renderer) return;
    const mode = transition.mode
      ?? this.tree?.attrs?.transition
      ?? this.manifest?.transition
      ?? DEFAULT_TRANSITION;
    try {
      this.renderer.mount(this.tree, {
        onEvent: (node, type) => { void this.dispatch(node, type); },
        onInput: (node, value) => this.handleInput(node, value),
        onChange: (node, value) => { void this.handleChange(node, value); },
        onBack: () => {
          void this.back().catch((err) => {
            this._report(asMosaicError(err, ErrorCodes.UI_NAVIGATE_FAILED, 'Back navigation failed', {
              file: this.uiFile,
            }));
          });
        },
        resolveAsset: (src) => this.loader.resolve(this.uiUrl, src),
        appName: this.manifest?.name ?? '',
        appVersion: this.manifest?.version ?? null,
        direction: transition.direction ?? 'initial',
        transition: mode,
        canBack: this.history.length > 0,
        themePrimary: this.manifest?.theme?.primary ?? null,
      });
      this._mounted = true;
    } catch (err) {
      this._mounted = false;
      throw new MosaicError(
        ErrorCodes.RENDER_ERROR,
        `Renderer failed to render <${this.tree?.tag ?? '?'}>: ${err?.message ?? err}`,
        { cause: err, file: this.uiFile },
      );
    }
  }

  // --- state and input -------------------------------------------------------------

  _onStateChange(node, value) {
    if (Object.is(node.value, value)) return;
    node.value = value;
    if (COLLAPSIBLE.has(node.tag)) {
      node.visible = Boolean(value);
      this._renderUpdate(node, { value, visible: node.visible });
      return;
    }
    this._renderUpdate(node, { value });
  }

  _renderUpdate(node, patch) {
    if (!this._mounted || !this.renderer || typeof this.renderer.updateElement !== 'function') return;
    try {
      this.renderer.updateElement(node, patch);
    } catch (err) {
      this._report(new MosaicError(
        ErrorCodes.RENDER_ERROR,
        `Renderer failed to update <${node.tag}>: ${err?.message ?? err}`,
        {
          file: this.uiFile,
          line: node.location?.line ?? null,
          column: node.location?.column ?? null,
          element: elementLabel(node),
          cause: err,
        },
      ));
    }
  }

  _coerceControlValue(node, rawValue) {
    switch (node.tag) {
      case 'checkbox':
      case 'switch':
      case 'accordion-item':
      case 'sidebar':
      case 'bottom-sheet':
        if (typeof rawValue === 'boolean') return rawValue;
        return rawValue === 'true' || rawValue === 1 || rawValue === '1';
      case 'slider':
      case 'progress': {
        const number = typeof rawValue === 'number' ? rawValue : Number(rawValue);
        return Number.isFinite(number) ? number : (typeof node.value === 'number' ? node.value : 0);
      }
      default:
        return String(rawValue);
    }
  }

  _syncInput(node, rawValue) {
    const value = this._coerceControlValue(node, rawValue);
    if (COLLAPSIBLE.has(node.tag)) node.visible = Boolean(value);
    if (node.bind !== null) {
      try {
        this.state.set(node.bind, value);
      } catch (err) {
        this._report(asMosaicError(err, ErrorCodes.UI_STATE_TYPE_MISMATCH, `Input on ${elementLabel(node)} failed`, {
          file: this.uiFile,
          line: node.location?.line ?? null,
          column: node.location?.column ?? null,
          element: elementLabel(node),
          attribute: 'bind',
        }));
        return false;
      }
      return true;
    }
    if (!Object.is(node.value, value)) node.value = value;
    return true;
  }

  /** Called by the renderer when an input-like control changes its value. */
  handleInput(node, rawValue) {
    const synced = this._syncInput(node, rawValue);
    if (synced && this.events.has(node, 'input')) {
      // DOM.on(id, 'input', ...) is delivered after the state value is synced.
      void this.dispatch(node, 'input').catch(() => {});
    }
    return synced;
  }

  /** Syncs the value and invokes the element's on-change handler, if any. */
  async handleChange(node, rawValue) {
    if (!this._syncInput(node, rawValue)) return false;
    // Static on-change handlers and dynamic DOM.on(id, 'change', ...) both
    // land in the event table.
    if (!this.events.has(node, 'change')) return true;
    return this.dispatch(node, 'change');
  }

  // --- events ----------------------------------------------------------------------

  _reportActionFailure(err, action, node) {
    const base = asMosaicError(err, ErrorCodes.UI_NAVIGATE_FAILED, `Navigation failed`, {
      file: this.uiFile,
    });
    const label = action.type === 'back' ? 'UI.back()' : `UI.navigate('${action.screen}')`;
    this._report(new MosaicError(base.code, base.message, {
      file: base.file ?? this.uiFile,
      line: base.line,
      column: base.column,
      element: elementLabel(node),
      attribute: node.changeHandler !== null && action.fromEventType === 'change' ? 'on-change' : 'on-click',
      cause: base.cause ?? `${label} failed`,
      related: base.related,
      uiError: base.uiError,
      details: base.details,
    }));
  }

  /**
   * Invokes the Wren handler bound to (node, type). Runtime errors are reported
   * (logged and shown by the renderer) and never silently swallowed.
   * Elements carrying `to="screen"` or `toggle="id"` act without a handler.
   */
  async dispatch(node, type = 'click') {
    if (!this._started) {
      this._report(new MosaicError(ErrorCodes.RUNTIME_NOT_STARTED, `Cannot dispatch '${type}': runtime is not started`, {
        element: elementLabel(node),
      }));
      return false;
    }
    const binding = this.events.get(node, type);
    if (!binding) {
      if (type === 'click' && node.to !== null && node.to !== undefined) return this._activateNavigation(node);
      if (type === 'click' && node.toggle !== null && node.toggle !== undefined) return this._activateToggle(node);
      const loc = node.location ?? {};
      this._report(new MosaicError(ErrorCodes.UI_EVENT_HANDLER_NOT_FOUND, `No '${type}' event is registered on ${elementLabel(node)}`, {
        file: loc.file ?? this.uiFile,
        line: loc.line ?? null,
        column: loc.column ?? null,
        element: elementLabel(node),
      }));
      return false;
    }
    // Capture the pressed element's geometry before Wren can navigate away:
    // the container transform starts from that rectangle.
    this._captureOrigin(node, type);
    try {
      this.engine.callApp(binding.handler, this.wrenFile);
    } catch (err) {
      const base = asMosaicError(err, ErrorCodes.WREN_RUNTIME_ERROR, `Event handler '${binding.handler}' failed`, {
        file: this.wrenFile,
      });
      this._report(new MosaicError(base.code, base.message, {
        file: base.file ?? this.wrenFile,
        line: base.line,
        column: base.column,
        element: elementLabel(node),
        attribute: eventAttribute(type),
        cause: base.cause ?? null,
        related: base.related,
        uiError: base.uiError,
        details: base.details,
      }));
      this._clearOrigin();
      return false;
    }
    if (this._pendingAction) {
      const action = this._pendingAction;
      action.fromEventType = type;
      this._pendingAction = null;
      try {
        await this._runAction(action);
      } catch (err) {
        this._reportActionFailure(err, action, node);
        return false;
      }
    } else {
      this._clearOrigin();
    }
    return true;
  }

  _captureOrigin(node, type = 'click') {
    if (type !== 'click' || !node) return;
    if (this.renderer && typeof this.renderer.captureOrigin === 'function') {
      try {
        this.renderer.captureOrigin(node);
      } catch { /* geometry capture is best effort */ }
    }
  }

  _clearOrigin() {
    if (this.renderer && typeof this.renderer.clearOrigin === 'function') {
      try {
        this.renderer.clearOrigin();
      } catch { /* ignore */ }
    }
  }

  async _activateNavigation(node) {
    this._captureOrigin(node);
    try {
      await this.navigate(node.to);
    } catch (err) {
      this._reportActionFailure(err, { type: 'navigate', screen: node.to, fromEventType: 'click' }, node);
      return false;
    }
    return true;
  }

  async _activateToggle(node) {
    const target = this.idIndex.get(node.toggle);
    if (!target) {
      const loc = node.attrLocations?.toggle ?? node.location ?? {};
      this._report(new MosaicError(
        ErrorCodes.UI_ELEMENT_NOT_FOUND,
        `toggle="${node.toggle}": no element with that id`,
        {
          file: loc.file ?? this.uiFile,
          line: loc.line ?? null,
          column: loc.column ?? null,
          element: elementLabel(node),
          attribute: 'toggle',
        },
      ));
      return false;
    }
    if (!COLLAPSIBLE.has(target.tag)) {
      this._report(new MosaicError(
        ErrorCodes.UI_API_ERROR,
        `toggle="${node.toggle}": <${target.tag}> cannot be toggled (expected <sidebar> or <accordion-item>)`,
        { file: this.uiFile, element: elementLabel(node), attribute: 'toggle' },
      ));
      return false;
    }
    try {
      this._uiSetVisible(node.toggle, !target.visible);
    } catch (err) {
      this._report(asMosaicError(err, ErrorCodes.UI_API_ERROR, `toggle="${node.toggle}" failed`, {
        file: this.uiFile,
        element: elementLabel(node),
        attribute: 'toggle',
      }));
      return false;
    }
    // The widget reports its own state change, like a control the user touched.
    if (target.changeHandler !== null) await this.dispatch(target, 'change');
    return true;
  }

  // --- navigation and history -------------------------------------------------------

  _resolveScreen(screen, apiLabel = 'UI.navigate') {
    if (typeof screen !== 'string' || screen.length === 0) {
      throw new MosaicError(ErrorCodes.UI_SCREEN_NOT_FOUND, `${apiLabel}: screen name must be a non-empty string`, {
        file: this.uiFile,
      });
    }
    if (screen === 'main') return this.manifest.entry.ui;
    if (this.manifest.screens && Object.prototype.hasOwnProperty.call(this.manifest.screens, screen)) {
      return this.manifest.screens[screen];
    }
    const available = ['main', ...Object.keys(this.manifest.screens ?? {})].join(', ');
    throw new MosaicError(
      ErrorCodes.UI_SCREEN_NOT_FOUND,
      `${apiLabel}: unknown screen '${screen}' (available: ${available})`,
      { file: this.uiFile },
    );
  }

  /**
   * Loads embedded screens recursively and attaches their trees as children of
   * each <embed> node. Cycle and depth checks guard against runaway nesting.
   */
  async _loadEmbeds(root, stack) {
    const embeds = [];
    walkElements(root, (node) => {
      if (node.tag === 'embed' && !(node.children && node.children.length > 0)) embeds.push(node);
    });
    for (const node of embeds) {
      const screen = node.attrs.screen;
      const loc = node.attrLocations?.screen ?? node.location ?? {};
      if (stack.includes(screen)) {
        throw new MosaicError(
          ErrorCodes.UI_EMBED_CYCLE,
          `Embed cycle detected: ${[...stack, screen].join(' -> ')}`,
          {
            file: loc.file ?? this.uiFile,
            line: loc.line ?? null,
            column: loc.column ?? null,
            element: elementLabel(node),
            attribute: 'screen',
          },
        );
      }
      if (stack.length > MAX_EMBED_DEPTH) {
        throw new MosaicError(
          ErrorCodes.UI_EMBED_DEPTH,
          `Embed nesting is too deep (maximum ${MAX_EMBED_DEPTH} levels): ${[...stack, screen].join(' -> ')}`,
          {
            file: loc.file ?? this.uiFile,
            line: loc.line ?? null,
            column: loc.column ?? null,
            element: elementLabel(node),
            attribute: 'screen',
          },
        );
      }
      let rel;
      try {
        rel = this._resolveScreen(screen, 'UI.embed');
      } catch (err) {
        if (err instanceof MosaicError && !err.element) {
          err.element = elementLabel(node);
          err.attribute = 'screen';
          err.file = err.file ?? loc.file ?? this.uiFile;
          if (err.line == null) err.line = loc.line ?? null;
          if (err.column == null) err.column = loc.column ?? null;
        }
        throw err;
      }
      const url = this.loader.resolve(this.manifestUrl, rel);
      const source = await this._loadText(url, ErrorCodes.UI_FILE_NOT_FOUND, `UI file not found: ${rel}`, { file: rel });
      let embeddedRoot;
      try {
        embeddedRoot = parseUi(source, { file: rel });
        validateUiTree(embeddedRoot, { file: rel });
      } catch (err) {
        if (err instanceof MosaicError) {
          err.element = err.element ?? elementLabel(node);
          err.details = { ...err.details, embeddedScreen: screen, embeddedFile: rel };
        }
        throw err;
      }
      await this._loadEmbeds(embeddedRoot, [...stack, screen]);
      node.embeddedScreen = screen;
      node.embeddedFile = rel;
      node.children = [embeddedRoot];
    }
  }

  async _loadScreen(screen, stack = [screen]) {
    const rel = this._resolveScreen(screen);
    const url = this.loader.resolve(this.manifestUrl, rel);
    const source = await this._loadText(url, ErrorCodes.UI_FILE_NOT_FOUND, `UI file not found: ${rel}`, { file: rel });
    const root = parseUi(source, { file: rel });
    validateUiTree(root, { file: rel });
    await this._loadEmbeds(root, stack);
    this._validateRuntimeTree(root, rel);
    this._validateHandlers(root, rel);
    this._localizeTree(root);
    return { rel, url, root };
  }

  _defaultTransition(root) {
    return root?.attrs?.transition
      ?? this.manifest?.transition
      ?? DEFAULT_TRANSITION;
  }

  _captureScroll() {
    if (this.renderer && typeof this.renderer.captureScroll === 'function') {
      try {
        return this.renderer.captureScroll();
      } catch {
        return null;
      }
    }
    return null;
  }

  _pendingOriginTransition() {
    if (this.renderer && typeof this.renderer.pendingTransition === 'function') {
      try {
        return this.renderer.pendingTransition();
      } catch {
        return null;
      }
    }
    return null;
  }

  async _swapScreen(screen, { rel, url, root }, direction = 'forward', options = {}) {
    const transition = options.mode ?? this._defaultTransition(root);
    // A screen change with a transition keeps the outgoing screen on screen
    // for the duration of the animation: the renderer takes ownership of that
    // DOM (and drops its listeners) instead of tearing it down.
    let retained = false;
    if (this._mounted && this.renderer) {
      if (typeof this.renderer.prepareSwap === 'function') {
        try {
          retained = this.renderer.prepareSwap(direction, transition) === true;
        } catch (err) {
          this.logger.error(`Renderer transition preparation failed: ${err?.message ?? err}`);
          retained = false;
        }
      } else if (direction === 'back' && typeof this.renderer.leaveScreen === 'function') {
        try {
          await this.renderer.leaveScreen('back');
        } catch (err) {
          this.logger.error(`Renderer transition failed: ${err?.message ?? err}`);
        }
      }
    }
    // Tear down the whole screen: DOM, DOM listeners, event bindings and state
    // subscriptions. Navigation is a screen swap, not an incremental update.
    if (!retained && this._mounted && this.renderer && typeof this.renderer.destroy === 'function') {
      try {
        this.renderer.destroy();
      } catch (err) {
        throw new MosaicError(ErrorCodes.RENDER_ERROR, `Renderer failed while removing the previous screen: ${err?.message ?? err}`, {
          cause: err,
          file: rel,
        });
      }
    }
    this._mounted = false;
    this.events.clear();

    this.uiFile = rel;
    this.uiUrl = url;
    this.currentScreen = screen;
    this._installTree(root);
    this._bindEvents(root);
    this._mountRenderer({ direction, mode: transition });
    if (direction === 'back' && options.restoreScroll && this.renderer && typeof this.renderer.restoreScroll === 'function') {
      try {
        this.renderer.restoreScroll(options.restoreScroll);
      } catch (err) {
        this.logger.error(`Renderer failed to restore scroll position: ${err?.message ?? err}`);
      }
    }
    this.logger.info(`Navigated to screen '${screen}' (${rel}): ${this.events.size} event handlers`);
  }

  async navigate(screen) {
    const loaded = await this._loadScreen(screen);
    if (screen !== this.currentScreen) {
      const scroll = this._captureScroll();
      // A `transition` on the pressed element wins over the destination's own
      // default; record the mode used so going back can replay it in reverse.
      const mode = this._pendingOriginTransition() ?? this._defaultTransition(loaded.root);
      this.history.push(this.currentScreen);
      this._historyEntries.push({ screen: this.currentScreen, transition: mode, scroll });
      await this._swapScreen(screen, loaded, 'forward', { mode });
      return;
    }
    await this._swapScreen(screen, loaded, 'forward', { mode: this._pendingOriginTransition() ?? undefined });
  }

  async back() {
    if (this.history.length === 0) {
      throw new MosaicError(ErrorCodes.UI_HISTORY_EMPTY, 'UI.back: no previous screen in history', {
        file: this.uiFile,
      });
    }
    const target = this.history[this.history.length - 1];
    // Load first: a broken target must leave history untouched.
    const loaded = await this._loadScreen(target);
    const entry = this._historyEntries[this._historyEntries.length - 1] ?? null;
    this.history.pop();
    if (entry) this._historyEntries.pop();
    const mode = entry?.transition ?? this._defaultTransition(loaded.root);
    await this._swapScreen(target, loaded, 'back', {
      mode,
      restoreScroll: entry?.scroll ?? null,
    });
  }

  async _runAction(action) {
    if (action.type === 'navigate') await this.navigate(action.screen);
    else if (action.type === 'back') {
      this._clearOrigin();
      await this.back();
    }
  }

  // --- UI API host implementation (called from Wren through wasm) -------------------

  _decodeUiValue(rawValue, kind) {
    if (kind === 'string') return rawValue;
    if (kind === 'number') {
      const number = Number(rawValue);
      if (!Number.isFinite(number)) {
        throw new MosaicError(ErrorCodes.UI_STATE_TYPE_MISMATCH, `UI.set: invalid number value '${rawValue}'`);
      }
      return number;
    }
    if (kind === 'bool') return rawValue === 'true';
    throw new MosaicError(ErrorCodes.UI_API_ERROR, `UI.set: unsupported value kind '${kind}'`);
  }

  _uiSet(id, rawValue, kind) {
    const value = this._decodeUiValue(rawValue, kind);
    const node = this.idIndex.get(id);
    if (node) {
      if (node.bind !== null) {
        try {
          this.state.set(node.bind, value);
        } catch (err) {
          if (err instanceof MosaicError) {
            err.file = err.file ?? this.uiFile;
            err.details = { ...err.details, element: elementLabel(node) };
          }
          throw err;
        }
        return;
      }
      if (!VALUE_BEARING.has(node.tag)) {
        throw new MosaicError(
          ErrorCodes.UI_ELEMENT_NOT_VALUE_BEARING,
          `UI.set: element '${id}' (<${node.tag}>) does not hold a value`,
          { file: this.uiFile, element: elementLabel(node) },
        );
      }
      const expected = BIND_TYPES[node.tag] ?? 'string';
      if (typeof value !== expected) {
        throw new MosaicError(
          ErrorCodes.UI_STATE_TYPE_MISMATCH,
          `UI.set: element '${id}' (<${node.tag}>) expects a ${expected} value, got ${typeof value}`,
          { file: this.uiFile, element: elementLabel(node) },
        );
      }
      if (!Object.is(node.value, value)) {
        node.value = value;
        if (COLLAPSIBLE.has(node.tag)) {
          node.visible = Boolean(value);
          this._renderUpdate(node, { value, visible: node.visible });
          return;
        }
        this._renderUpdate(node, { value });
      }
      return;
    }
    if (this.state.has(id)) {
      try {
        this.state.set(id, value);
      } catch (err) {
        if (err instanceof MosaicError) err.file = err.file ?? this.uiFile;
        throw err;
      }
      return;
    }
    throw new MosaicError(ErrorCodes.UI_ELEMENT_NOT_FOUND, `UI.set: no element or state named '${id}'`, {
      file: this.uiFile,
    });
  }

  _uiGet(id) {
    const node = this.idIndex.get(id);
    if (node) {
      if (node.bind !== null) return String(this.state.get(node.bind));
      if (!VALUE_BEARING.has(node.tag)) {
        throw new MosaicError(
          ErrorCodes.UI_ELEMENT_NOT_VALUE_BEARING,
          `UI.get: element '${id}' (<${node.tag}>) does not hold a value`,
          { file: this.uiFile, element: elementLabel(node) },
        );
      }
      return String(node.value ?? '');
    }
    if (this.state.has(id)) return String(this.state.get(id));
    throw new MosaicError(
      ErrorCodes.UI_ELEMENT_NOT_FOUND,
      `UI.get: no element or state named '${id}'`,
      { file: this.uiFile },
    );
  }

  _uiSetVisible(id, visible) {
    const node = this.idIndex.get(id);
    if (!node) {
      throw new MosaicError(
        ErrorCodes.UI_ELEMENT_NOT_FOUND,
        `UI.${visible ? 'show' : 'hide'}: element '${id}' not found`,
        { file: this.uiFile },
      );
    }
    if (COLLAPSIBLE.has(node.tag) && node.bind !== null) {
      // Bound widgets keep their open state in the state store so every bound
      // element (a toggle switch, the sidebar itself) stays in sync.
      this.state.set(node.bind, visible);
      return;
    }
    if (node.visible === visible) return;
    node.visible = visible;
    if (COLLAPSIBLE.has(node.tag)) {
      node.value = visible;
      this._renderUpdate(node, { visible, value: visible });
      return;
    }
    this._renderUpdate(node, { visible });
  }

  _uiNavigate(screen) {
    // Validate now so an unknown screen surfaces as a Wren runtime error at the
    // call site; the actual async screen load happens after the handler returns.
    this._resolveScreen(screen);
    this._pendingAction = { type: 'navigate', screen };
  }

  _uiBack() {
    if (this.history.length === 0) {
      throw new MosaicError(ErrorCodes.UI_HISTORY_EMPTY, 'UI.back: no previous screen in history', {
        file: this.uiFile,
      });
    }
    this._pendingAction = { type: 'back' };
  }

  _uiCanBack() {
    return this.history.length > 0;
  }

  _resolveHttpUrl(url) {
    if (typeof url !== 'string' || url.trim().length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, 'HTTP.get: url must be a non-empty string', {
        file: this.wrenFile,
      });
    }
    const trimmed = url.trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `HTTP.get: unsupported URL scheme in '${trimmed}' (only http and https are allowed)`, {
        file: this.wrenFile,
      });
    }
    return this.loader.resolve(this.manifestUrl, trimmed);
  }

  _checkCallbackHandler(name, role) {
    if (typeof name !== 'string' || name.length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `HTTP.get: ${role} callback name must be a non-empty string`, {
        file: this.wrenFile,
      });
    }
    // Runs inside a Wren foreign call: use the stack-safe hasAppMethod check.
    const exists = typeof this.engine.hasAppMethod === 'function'
      ? this.engine.hasAppMethod(`${name}(_)`)
      : this.engine.hasMethod(this.appClass, `${name}(_)`, false);
    if (!exists) {
      throw new MosaicError(
        ErrorCodes.UI_EVENT_HANDLER_NOT_FOUND,
        `HTTP.get: ${role} callback '${name}' is not defined in class ${this.appClass}`,
        { file: this.wrenFile },
      );
    }
  }

  _uiHttp(url, onSuccess, onError) {
    const resolved = this._resolveHttpUrl(url);
    this._checkCallbackHandler(onSuccess, 'success');
    const hasErrorHandler = typeof onError === 'string' && onError.length > 0;
    if (hasErrorHandler) this._checkCallbackHandler(onError, 'error');

    let pending;
    try {
      pending = Promise.resolve(this.httpClient.get(resolved));
    } catch (err) {
      pending = Promise.reject(err);
    }
    pending.then(
      (body) => this._deliverHttp(onSuccess, body === undefined || body === null ? '' : String(body), resolved),
      (err) => {
        if (!this._started) return;
        const reason = err?.message ? err.message : String(err);
        if (hasErrorHandler) {
          return this._deliverHttp(onError, reason, resolved, true);
        }
        this._report(new MosaicError(ErrorCodes.HTTP_ERROR, `HTTP.get failed for ${resolved}: ${reason}`, {
          file: this.wrenFile,
        }));
      },
    ).catch((err) => {
      this.logger.error(`HTTP callback handling failed: ${err?.message ?? err}`);
    });
  }

  async _deliverHttp(handler, payload, url, isError = false) {
    if (!this._started) return;
    try {
      this.engine.callAppWithString(handler, payload, this.wrenFile);
    } catch (err) {
      const base = asMosaicError(err, ErrorCodes.WREN_RUNTIME_ERROR, `HTTP callback '${handler}' failed`, {
        file: this.wrenFile,
      });
      this._report(new MosaicError(base.code, base.message, {
        file: base.file ?? this.wrenFile,
        line: base.line,
        column: base.column,
        cause: base.cause ?? `${isError ? 'HTTP error' : 'HTTP response'} callback '${handler}' for ${url} failed`,
        related: base.related,
        uiError: base.uiError,
        details: base.details,
      }));
      return;
    }
    if (this._pendingAction) {
      const action = this._pendingAction;
      this._pendingAction = null;
      try {
        await this._runAction(action);
      } catch (err) {
        this._report(asMosaicError(err, ErrorCodes.UI_NAVIGATE_FAILED, `Navigation failed after HTTP callback '${handler}'`, {
          file: this.uiFile,
        }));
      }
    }
  }

  _uiAlert(message) {
    if (!this.renderer || typeof this.renderer.showAlert !== 'function') {
      throw new MosaicError(ErrorCodes.RENDER_ERROR, 'UI.alert: the renderer does not implement showAlert(message)', {
        file: this.uiFile,
      });
    }
    try {
      this.renderer.showAlert(String(message));
    } catch (err) {
      throw new MosaicError(ErrorCodes.RENDER_ERROR, `UI.alert failed: ${err?.message ?? err}`, {
        file: this.uiFile,
        cause: err,
      });
    }
  }

  /** Turns a Wren method name into a snackbar action label: `markRead` -> "Mark read". */
  _actionLabel(handler) {
    const spaced = String(handler)
      .replace(/[_-]+/g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/\s+/g, ' ')
      .trim();
    if (spaced.length === 0) return 'Action';
    return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
  }

  _uiToast(message, action = '') {
    if (!this.renderer || typeof this.renderer.showToast !== 'function') {
      throw new MosaicError(ErrorCodes.RENDER_ERROR, 'UI.toast: the renderer does not implement showToast(message)', {
        file: this.uiFile,
      });
    }
    if (typeof message !== 'string' || message.trim().length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, 'UI.toast: message must be a non-empty string', {
        file: this.wrenFile,
      });
    }
    const handler = typeof action === 'string' ? action.trim() : '';
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(message)) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, 'UI.toast: message contains control characters', {
        file: this.wrenFile,
      });
    }
    if (handler.length > 0) {
      const exists = typeof this.engine.hasAppMethod === 'function'
        ? this.engine.hasAppMethod(`${handler}()`)
        : this.engine.hasMethod(this.appClass, `${handler}()`, false);
      if (!exists) {
        throw new MosaicError(
          ErrorCodes.UI_EVENT_HANDLER_NOT_FOUND,
          `UI.toast: action '${handler}' is not defined in class ${this.appClass}`,
          { file: this.wrenFile },
        );
      }
    }
    try {
      return this.renderer.showToast(message, {
        action: handler.length > 0 ? this._actionLabel(handler) : null,
        onAction: handler.length > 0 ? () => this._runToastAction(handler) : null,
      });
    } catch (err) {
      throw new MosaicError(ErrorCodes.RENDER_ERROR, `UI.toast failed: ${err?.message ?? err}`, {
        file: this.uiFile,
        cause: err,
      });
    }
  }

  _runToastAction(handler) {
    try {
      this.engine.callApp(handler, this.wrenFile);
    } catch (err) {
      const base = asMosaicError(err, ErrorCodes.WREN_RUNTIME_ERROR, `Toast action '${handler}' failed`, {
        file: this.wrenFile,
      });
      this._report(new MosaicError(base.code, base.message, {
        file: base.file ?? this.wrenFile,
        line: base.line,
        column: base.column,
        cause: base.cause ?? null,
        related: base.related,
        uiError: base.uiError,
        details: base.details,
      }));
      return;
    }
    if (this._pendingAction) {
      const action = this._pendingAction;
      this._pendingAction = null;
      void this._runAction(action).catch((err) => {
        this._report(asMosaicError(err, ErrorCodes.UI_NAVIGATE_FAILED, `Navigation failed after toast action '${handler}'`, {
          file: this.uiFile,
        }));
      });
    }
  }

  _uiLog(message) {
    this.logger.info(`[UI] ${message}`);
  }

  // --- Web / platform API (Clipboard, Download, Device, Location, Notify) ----------

  _handleWeb(op, a, b, c, d, e) {
    if (op >= WEB_OPS.DOM_CREATE) return this._handleDom(op, a, b, c, d, e);
    return this._handlePlatform(op, a, b, c, d, e);
  }

  _handleDom(op, a, b, c, d, e) {
    switch (op) {
      case WEB_OPS.DOM_CREATE: return this._domCreate(a, b);
      case WEB_OPS.DOM_CREATE_XML: return this._domCreateFromXml(a);
      case WEB_OPS.DOM_APPEND: return this._domInsert('append', a, b, null);
      case WEB_OPS.DOM_PREPEND: return this._domInsert('prepend', a, b, null);
      case WEB_OPS.DOM_INSERT_BEFORE: return this._domInsert('before', a, c, b);
      case WEB_OPS.DOM_REPLACE: return this._domReplace(a, b);
      case WEB_OPS.DOM_REMOVE: return this._domRemove(a);
      case WEB_OPS.DOM_CLEAR: return this._domClear(a);
      case WEB_OPS.DOM_SET_CONTENT: return this._domSetContent(a, b);
      case WEB_OPS.DOM_SET_ATTR: return this._domSetAttr(a, b, c);
      case WEB_OPS.DOM_GET_ATTR: {
        const node = this._requireNode(a, 'DOM.getAttr');
        return node.attrs[b] ?? '';
      }
      case WEB_OPS.DOM_REMOVE_ATTR: return this._domRemoveAttr(a, b);
      case WEB_OPS.DOM_SET_TEXT: return this._domSetText(a, b);
      case WEB_OPS.DOM_GET_TEXT: {
        const node = this._requireNode(a, 'DOM.getText');
        return subtreeText(node);
      }
      case WEB_OPS.DOM_EXISTS: return Boolean(this._lookupNode(a));
      case WEB_OPS.DOM_CHILDREN: {
        const node = this._requireNode(a, 'DOM.children');
        const ids = (node.children ?? [])
          .filter((child) => child.type === 'element' && child.id !== null && child.id !== undefined)
          .map((child) => child.id);
        return JSON.stringify(ids);
      }
      case WEB_OPS.DOM_PARENT: {
        const node = this._requireNode(a, 'DOM.parent');
        const parent = node.parent;
        return parent && parent.id !== null && parent.id !== undefined ? parent.id : '';
      }
      case WEB_OPS.DOM_ON: return this._domOn(a, b, c);
      default:
        throw new MosaicError(ErrorCodes.UI_API_ERROR, `Unknown web API operation: ${op}`, { file: this.wrenFile });
    }
  }

  _platformFailure(api, err) {
    const reason = err && err.message ? err.message : String(err);
    return new MosaicError(ErrorCodes.UI_API_ERROR, `${api} failed: ${reason}`, {
      file: this.wrenFile,
      cause: reason,
    });
  }

  _platformCall(api, fn) {
    try {
      return fn();
    } catch (err) {
      throw this._platformFailure(api, err);
    }
  }

  _checkPlatformCallback(name, role, api) {
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: ${role} callback name must be a non-empty string`, {
        file: this.wrenFile,
      });
    }
    const handler = name.trim();
    const exists = typeof this.engine.hasAppMethod === 'function'
      ? (this.engine.hasAppMethod(`${handler}(_)`) || this.engine.hasAppMethod(`${handler}()`))
      : (this.engine.hasMethod(this.appClass, `${handler}(_)`, false)
        || this.engine.hasMethod(this.appClass, `${handler}()`, false));
    if (!exists) {
      throw new MosaicError(
        ErrorCodes.UI_EVENT_HANDLER_NOT_FOUND,
        `${api}: ${role} callback '${handler}' is not defined in class ${this.appClass}`,
        { file: this.wrenFile },
      );
    }
    return handler;
  }

  _requiredCallback(name, role, api) {
    return this._checkPlatformCallback(name, role, api);
  }

  _optionalCallback(name, role, api) {
    if (typeof name !== 'string' || name.trim().length === 0) return '';
    return this._checkPlatformCallback(name, role, api);
  }

  /** Delivers an asynchronous platform result to an App callback (0- or 1-arg). */
  _deliverPlatform(handler, payload, api, role, isError = false) {
    if (!this._started || !this.engine) return;
    const text = payload === undefined || payload === null ? '' : String(payload);
    try {
      let called = false;
      if (this.engine.hasMethod(this.appClass, `${handler}(_)`, false)) {
        this.engine.callAppWithString(handler, text, this.wrenFile);
        called = true;
      } else if (this.engine.hasMethod(this.appClass, `${handler}()`, false)) {
        this.engine.callApp(handler, this.wrenFile);
        called = true;
      }
      if (!called) {
        this._report(new MosaicError(
          ErrorCodes.UI_EVENT_HANDLER_NOT_FOUND,
          `${api}: ${role} callback '${handler}' is not defined in class ${this.appClass}`,
          { file: this.wrenFile },
        ));
        return;
      }
    } catch (err) {
      const base = asMosaicError(err, ErrorCodes.WREN_RUNTIME_ERROR, `${api} ${role} callback '${handler}' failed`, {
        file: this.wrenFile,
      });
      this._report(new MosaicError(base.code, base.message, {
        file: base.file ?? this.wrenFile,
        line: base.line,
        column: base.column,
        cause: base.cause ?? `${api} ${role} callback '${handler}' (${isError ? 'error' : 'result'}) failed`,
        related: base.related,
        uiError: base.uiError,
        details: base.details,
      }));
      return;
    }
    if (this._pendingAction) {
      const action = this._pendingAction;
      this._pendingAction = null;
      void this._runAction(action).catch((err) => {
        this._report(asMosaicError(err, ErrorCodes.UI_NAVIGATE_FAILED, `Navigation failed after ${api} callback '${handler}'`, {
          file: this.uiFile,
        }));
      });
    }
  }

  _handlePlatform(op, a, b, c, d, e) {
    switch (op) {
      case WEB_OPS.CLIPBOARD_WRITE: return this._platformClipboardWrite(a, b, c);
      case WEB_OPS.CLIPBOARD_READ: return this._platformClipboardRead(a, b);
      case WEB_OPS.DOWNLOAD_TEXT: return this._platformDownloadText(a, b, c);
      case WEB_OPS.DOWNLOAD_URL: return this._platformDownloadUrl(a, b);
      case WEB_OPS.BATTERY: return this._platformBattery(a);
      case WEB_OPS.NETWORK:
        return JSON.stringify(normalizeNetwork(this._platformCall('Device.network', () => this.platform.network())));
      case WEB_OPS.NETWORK_CHANGE: return this._platformNetworkChange(a);
      case WEB_OPS.DEVICE_INFO:
        return JSON.stringify(normalizeDeviceInfo(this._platformCall('Device.info', () => this.platform.deviceInfo())));
      case WEB_OPS.LOCATION_HREF: return this._platformLocationField('href', 'Location.href');
      case WEB_OPS.LOCATION_PATHNAME: return this._platformLocationField('pathname', 'Location.pathname');
      case WEB_OPS.LOCATION_SEARCH: return this._platformLocationField('search', 'Location.search');
      case WEB_OPS.LOCATION_HASH: return this._platformLocationField('hash', 'Location.hash');
      case WEB_OPS.LOCATION_ASSIGN:
      case WEB_OPS.LOCATION_REPLACE:
      case WEB_OPS.LOCATION_OPEN: return this._platformLocationNavigate(op, a, b);
      case WEB_OPS.NOTIFY_PERMISSION: return this._platformNotifyPermission();
      case WEB_OPS.NOTIFY_REQUEST_PERMISSION: return this._platformNotifyRequest(a);
      case WEB_OPS.NOTIFY_SHOW: return this._platformNotifyShow(a, b, c, d, e);
      default:
        throw new MosaicError(ErrorCodes.UI_API_ERROR, `Unknown web API operation: ${op}`, { file: this.wrenFile });
    }
  }

  _platformClipboardWrite(text, onDone, onError) {
    const api = 'Clipboard.writeText';
    const done = this._optionalCallback(onDone, 'onDone', api);
    const fail = this._optionalCallback(onError, 'onError', api);
    let pending;
    try {
      pending = Promise.resolve(this.platform.clipboardWriteText(typeof text === 'string' ? text : String(text ?? '')));
    } catch (err) {
      pending = Promise.reject(err);
    }
    pending.then(
      () => { if (done) this._deliverPlatform(done, '', api, 'onDone'); },
      (err) => {
        if (!this._started) return;
        const reason = err && err.message ? err.message : String(err);
        if (fail) this._deliverPlatform(fail, reason, api, 'onError', true);
        else this._report(this._platformFailure(api, err));
      },
    ).catch((err) => this.logger.error(`${api} callback handling failed: ${err?.message ?? err}`));
  }

  _platformClipboardRead(onSuccess, onError) {
    const api = 'Clipboard.readText';
    const ok = this._requiredCallback(onSuccess, 'onSuccess', api);
    const fail = this._optionalCallback(onError, 'onError', api);
    let pending;
    try {
      pending = Promise.resolve(this.platform.clipboardReadText());
    } catch (err) {
      pending = Promise.reject(err);
    }
    pending.then(
      (value) => this._deliverPlatform(ok, value === undefined || value === null ? '' : String(value), api, 'onSuccess'),
      (err) => {
        if (!this._started) return;
        const reason = err && err.message ? err.message : String(err);
        if (fail) this._deliverPlatform(fail, reason, api, 'onError', true);
        else this._report(this._platformFailure(api, err));
      },
    ).catch((err) => this.logger.error(`${api} callback handling failed: ${err?.message ?? err}`));
  }

  _platformDownloadText(filename, content, mimeType) {
    const api = 'Download.saveText';
    if (typeof filename !== 'string' || filename.trim().length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: filename must be a non-empty string`, { file: this.wrenFile });
    }
    const safeName = sanitizeFilename(filename);
    const type = defaultMimeType(safeName, mimeType);
    const text = typeof content === 'string' ? content : String(content ?? '');
    let result;
    try {
      result = this.platform.saveText({ filename: safeName, content: text, mimeType: type });
    } catch (err) {
      throw this._platformFailure(api, err);
    }
    if (result && typeof result.then === 'function') {
      result.catch((err) => { if (this._started) this._report(this._platformFailure(api, err)); });
    }
  }

  _platformDownloadUrl(url, filename) {
    const api = 'Download.saveUrl';
    if (typeof url !== 'string' || url.trim().length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: url must be a non-empty string`, { file: this.wrenFile });
    }
    const trimmed = url.trim();
    let resolved;
    if (/^https?:\/\//i.test(trimmed)) {
      resolved = trimmed;
    } else if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(trimmed)) {
      throw new MosaicError(
        ErrorCodes.UI_API_ERROR,
        `${api}: unsupported URL scheme in '${trimmed}' (only http, https or relative URLs are allowed)`,
        { file: this.wrenFile },
      );
    } else {
      resolved = this.loader.resolve(this.manifestUrl, trimmed);
    }
    let rawName = typeof filename === 'string' ? filename.trim() : '';
    if (rawName.length === 0) {
      try {
        const parsed = new URL(resolved, 'http://localhost/');
        rawName = parsed.pathname.split('/').filter(Boolean).pop() ?? '';
      } catch { rawName = ''; }
      if (rawName.length === 0) rawName = 'download';
    }
    const safeName = sanitizeFilename(rawName);
    let result;
    try {
      result = this.platform.saveUrl({ url: resolved, filename: safeName });
    } catch (err) {
      throw this._platformFailure(api, err);
    }
    if (result && typeof result.then === 'function') {
      result.catch((err) => { if (this._started) this._report(this._platformFailure(api, err)); });
    }
  }

  _platformBattery(onResult) {
    const api = 'Device.battery';
    const handler = this._requiredCallback(onResult, 'onResult', api);
    let pending;
    try {
      pending = Promise.resolve(this.platform.battery());
    } catch (err) {
      pending = Promise.reject(err);
    }
    pending.then(
      (raw) => {
        if (!this._started) return;
        this._deliverPlatform(handler, JSON.stringify(normalizeBattery(raw)), api, 'onResult');
      },
      () => {
        if (!this._started) return;
        this._deliverPlatform(handler, JSON.stringify(normalizeBattery({ supported: false })), api, 'onResult');
      },
    ).catch((err) => this.logger.error(`${api} callback handling failed: ${err?.message ?? err}`));
  }

  _platformNetworkChange(callback) {
    const api = 'Device.onNetworkChange';
    const handler = this._requiredCallback(callback, 'callback', api);
    let unsubscribe;
    try {
      unsubscribe = this.platform.onNetworkChange((info) => {
        if (!this._started) return;
        const eventName = info && typeof info.event === 'string' ? info.event : 'connectionchange';
        const payload = JSON.stringify({ event: eventName, ...normalizeNetwork(info ?? {}) });
        this._deliverPlatform(handler, payload, api, 'callback');
      });
    } catch (err) {
      throw this._platformFailure(api, err);
    }
    if (typeof unsubscribe === 'function') this._platformUnsubscribers.push(unsubscribe);
  }

  _platformLocationField(field, api) {
    const loc = this._platformCall(api, () => (typeof this.platform.location === 'function' ? this.platform.location() : {})) ?? {};
    const value = loc[field];
    return value === undefined || value === null ? '' : String(value);
  }

  _platformLocationNavigate(op, url, newTabFlag) {
    const api = op === WEB_OPS.LOCATION_ASSIGN
      ? 'Location.assign'
      : (op === WEB_OPS.LOCATION_REPLACE ? 'Location.replace' : 'Location.open');
    if (typeof url !== 'string' || url.trim().length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: url must be a non-empty string`, { file: this.wrenFile });
    }
    let base = '';
    try {
      base = typeof this.platform.location === 'function' ? String(this.platform.location()?.href ?? '') : '';
    } catch { base = ''; }
    const target = resolveNavigationUrl(url, base);
    if (target === null) {
      throw new MosaicError(
        ErrorCodes.UI_API_ERROR,
        `${api}: unsupported URL scheme in '${url.trim()}' (only http, https or relative URLs are allowed)`,
        { file: this.wrenFile },
      );
    }
    const newTab = newTabFlag === 'true';
    let result;
    try {
      if (op === WEB_OPS.LOCATION_ASSIGN) result = this.platform.locationAssign(target);
      else if (op === WEB_OPS.LOCATION_REPLACE) result = this.platform.locationReplace(target);
      else result = this.platform.locationOpen(target, newTab);
    } catch (err) {
      throw this._platformFailure(api, err);
    }
    if (result && typeof result.then === 'function') {
      result.catch((err) => { if (this._started) this._report(this._platformFailure(api, err)); });
    }
  }

  _platformNotifyPermission() {
    try {
      if (typeof this.platform.notificationPermission !== 'function') return 'unsupported';
      return normalizePermission(this.platform.notificationPermission());
    } catch {
      return 'unsupported';
    }
  }

  _platformNotifyRequest(onResult) {
    const api = 'Notify.requestPermission';
    const handler = this._requiredCallback(onResult, 'onResult', api);
    let pending;
    try {
      pending = Promise.resolve(this.platform.requestNotificationPermission());
    } catch (err) {
      pending = Promise.reject(err);
    }
    pending.then(
      (value) => {
        if (!this._started) return;
        this._deliverPlatform(handler, normalizePermission(value), api, 'onResult');
      },
      () => {
        if (!this._started) return;
        let fallback = 'unsupported';
        try { fallback = normalizePermission(this.platform.notificationPermission()); } catch { fallback = 'unsupported'; }
        this._deliverPlatform(handler, fallback, api, 'onResult');
      },
    ).catch((err) => this.logger.error(`${api} callback handling failed: ${err?.message ?? err}`));
  }

  _platformNotifyShow(title, body, icon, onDone, onError) {
    const api = 'Notify.show';
    if (typeof title !== 'string' || title.trim().length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: title must be a non-empty string`, { file: this.wrenFile });
    }
    const done = this._optionalCallback(onDone, 'onDone', api);
    const fail = this._optionalCallback(onError, 'onError', api);
    const options = {
      title,
      body: typeof body === 'string' ? body : '',
      icon: typeof icon === 'string' && icon.length > 0 ? icon : null,
    };
    let pending;
    try {
      if (typeof this.platform.showNotification !== 'function') {
        pending = Promise.reject(new Error('Notifications are not supported in this environment'));
      } else {
        pending = Promise.resolve(this.platform.showNotification(options));
      }
    } catch (err) {
      pending = Promise.reject(err);
    }
    pending.then(
      () => { if (done) this._deliverPlatform(done, '', api, 'onDone'); },
      (err) => {
        if (!this._started) return;
        const reason = err && err.message ? err.message : String(err);
        if (fail) this._deliverPlatform(fail, reason, api, 'onError', true);
        else this._report(this._platformFailure(api, err));
      },
    ).catch((err) => this.logger.error(`${api} callback handling failed: ${err?.message ?? err}`));
  }

  // --- Dynamic DOM API (DOM.*) ------------------------------------------------------

  _lookupNode(id) {
    return this.idIndex.get(id) ?? this._detachedIds.get(id) ?? null;
  }

  _requireNode(id, api) {
    if (typeof id !== 'string' || id.length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: element id must be a non-empty string`, { file: this.wrenFile });
    }
    const node = this._lookupNode(id);
    if (!node) {
      throw new MosaicError(ErrorCodes.UI_ELEMENT_NOT_FOUND, `${api}: element '${id}' not found`, { file: this.uiFile });
    }
    return node;
  }

  _assignUids(root) {
    walkElements(root, (node) => { node.uid = `d${++this._domUidCounter}`; });
  }

  _markDetachedTree(root) {
    walkElements(root, (node) => {
      node._active = false;
      node._attached = false;
      if (node.id !== null && node.id !== undefined) this._detachedIds.set(node.id, node);
    });
  }

  _isTargetedParent(node) {
    if (!node || !TARGETED_SIMPLE_PARENT.has(node.tag)) return false;
    if (node.tag === 'list' && node.attrs?.sortable === 'true') return false;
    return true;
  }

  _assertIdsFree(nodes, { ignoreIds = new Set() } = {}) {
    const seen = new Set();
    for (const root of nodes) {
      if (!root || root.type !== 'element') continue;
      walkElements(root, (node) => {
        if (node.id === null || node.id === undefined) return;
        if (seen.has(node.id)) {
          throw new MosaicError(ErrorCodes.UI_DUPLICATE_ID, `Duplicate id '${node.id}': already used in the current screen`, {
            file: node.location?.file ?? '<dom>',
            element: elementLabel(node),
            attribute: 'id',
          });
        }
        seen.add(node.id);
        const existing = this.idIndex.get(node.id) ?? this._detachedIds.get(node.id) ?? null;
        if (existing && existing !== node && !ignoreIds.has(node.id)) {
          throw new MosaicError(ErrorCodes.UI_DUPLICATE_ID, `Duplicate id '${node.id}': already used in the current screen`, {
            file: node.location?.file ?? '<dom>',
            element: elementLabel(node),
            attribute: 'id',
          });
        }
      });
    }
  }

  _preflightNodes(nodes, { ignoreIds = new Set() } = {}) {
    this._assertIdsFree(nodes, { ignoreIds });
    const plannedBinds = new Map();
    const checkHandler = (node, handler, attr) => {
      if (handler === null || handler === undefined) return;
      const exists = typeof this.engine.hasAppMethod === 'function'
        ? this.engine.hasAppMethod(`${handler}()`)
        : this.engine.hasMethod(this.appClass, `${handler}()`, false);
      if (!exists) {
        throw new MosaicError(
          ErrorCodes.UI_EVENT_HANDLER_NOT_FOUND,
          `Event handler not defined in class ${this.appClass}: '${handler}'`,
          {
            file: node.location?.file ?? '<dom>',
            line: node.location?.line ?? null,
            column: node.location?.column ?? null,
            element: elementLabel(node),
            attribute: attr,
          },
        );
      }
    };
    for (const root of nodes) {
      if (!root || root.type !== 'element') continue;
      walkElements(root, (node) => {
        if (node.tag === 'embed') {
          throw new MosaicError(ErrorCodes.UI_API_ERROR, 'DOM: <embed> cannot be added dynamically', {
            file: node.location?.file ?? '<dom>',
            element: elementLabel(node),
          });
        }
        if (node.bind !== null) {
          const expected = BIND_TYPES[node.tag] ?? 'string';
          if (this.state.has(node.bind)) {
            if (this.state.typeOf(node.bind) !== expected) {
              throw new MosaicError(
                ErrorCodes.UI_STATE_TYPE_MISMATCH,
                `State '${node.bind}' is ${this.state.typeOf(node.bind)} and cannot be bound to <${node.tag}> (expects ${expected})`,
                {
                  file: node.location?.file ?? '<dom>',
                  element: elementLabel(node),
                  attribute: 'bind',
                },
              );
            }
          } else if (plannedBinds.has(node.bind)) {
            if (plannedBinds.get(node.bind) !== expected) {
              throw new MosaicError(
                ErrorCodes.UI_STATE_TYPE_MISMATCH,
                `State '${node.bind}' is defined as ${plannedBinds.get(node.bind)} in this fragment and cannot be bound to <${node.tag}> (expects ${expected})`,
                {
                  file: node.location?.file ?? '<dom>',
                  element: elementLabel(node),
                  attribute: 'bind',
                },
              );
            }
          } else {
            plannedBinds.set(node.bind, expected);
          }
        }
        checkHandler(node, node.handler, 'on-click');
        checkHandler(node, node.changeHandler, 'on-change');
      });
    }
  }

  _activateSubtree(root, parent) {
    const visit = (node, parentNode) => {
      node.parent = parentNode;
      if (node._active) return;
      if (node.id !== null && node.id !== undefined) {
        this._detachedIds.delete(node.id);
        this.idIndex.set(node.id, node);
      }
      node.value = this._initialValue(node);
      if (COLLAPSIBLE.has(node.tag)) node.visible = Boolean(node.value);
      if (node.bind !== null) {
        if (!this.state.has(node.bind)) {
          this.state.define(node.bind, node.value);
        }
        node.value = this.state.get(node.bind);
        if (COLLAPSIBLE.has(node.tag)) node.visible = Boolean(node.value);
        const unsubscribe = this.state.subscribe(node.bind, (value) => this._onStateChange(node, value));
        node._unsubscribe = unsubscribe;
        this._unsubscribers.push(unsubscribe);
        if (!this.bindings.has(node.bind)) this.bindings.set(node.bind, []);
        this.bindings.get(node.bind).push(node);
      }
      if (node.handler !== null && !this.events.has(node, 'click')) {
        this.events.register(node, 'click', node.handler);
      }
      if (node.changeHandler !== null && !this.events.has(node, 'change')) {
        this.events.register(node, 'change', node.changeHandler);
      }
      node._active = true;
      node._attached = true;
      for (const child of node.children ?? []) {
        if (child.type === 'element') visit(child, node);
      }
    };
    visit(root, parent);
  }

  _deactivateSubtree(root) {
    const visit = (node) => {
      if (!node || node.type !== 'element') return;
      for (const child of node.children ?? []) {
        if (child.type === 'element') visit(child);
      }
      if (node._unsubscribe) {
        try { node._unsubscribe(); } catch { /* ignore */ }
        node._unsubscribe = null;
      }
      if (node.bind !== null && this.bindings.has(node.bind)) {
        const list = this.bindings.get(node.bind);
        const index = list.indexOf(node);
        if (index >= 0) list.splice(index, 1);
      }
      this.events.removeElement(node);
      this._dynamicEvents.delete(node);
      if (node.id !== null && node.id !== undefined) {
        if (this.idIndex.get(node.id) === node) this.idIndex.delete(node.id);
        if (this._detachedIds.get(node.id) === node) this._detachedIds.delete(node.id);
      }
      node._active = false;
      node._attached = false;
    };
    visit(root);
  }

  _bindDynamicRendererEvents(roots) {
    if (!this.renderer || typeof this.renderer.bindEvent !== 'function') return;
    for (const root of roots) {
      if (!root || root.type !== 'element' || !root._attached) continue;
      walkElements(root, (node) => {
        const types = this._dynamicEvents.get(node);
        if (!types) return;
        for (const type of types) {
          try { this.renderer.bindEvent(node, type); } catch (err) {
            this.logger.error(`Renderer failed to bind DOM event '${type}': ${err?.message ?? err}`);
          }
        }
      });
    }
  }

  _rendererRefresh(node) {
    if (!this.renderer || typeof this.renderer.refreshElement !== 'function') return;
    try { this.renderer.refreshElement(node); } catch (err) {
      this.logger.error(`Renderer failed to refresh <${node.tag}>: ${err?.message ?? err}`);
    }
  }

  _domRefreshTarget(node) {
    if (!node._attached || !this.renderer || typeof this.renderer.refreshElement !== 'function') return;
    let target = node;
    const hostTag = COMPOSITE_HOST_TAGS[node.tag];
    if (hostTag) {
      let parent = node.parent ?? null;
      while (parent && parent.tag !== hostTag) parent = parent.parent ?? null;
      if (parent) target = parent;
    }
    this._rendererRefresh(target);
  }

  _registerDetachedTree(root) {
    walkElements(root, (node) => {
      if (node.id !== null && node.id !== undefined) this._detachedIds.set(node.id, node);
    });
  }

  _resolveInsertItems(parentNode, idOrXml, api, { ignoreIds = new Set() } = {}) {
    if (typeof idOrXml !== 'string') {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: content must be a string`, { file: this.wrenFile });
    }
    const trimmed = idOrXml.trim();
    if (trimmed.length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: content must not be empty`, { file: this.wrenFile });
    }
    if (trimmed.startsWith('<')) {
      const nodes = parseUiFragment(trimmed, { file: '<dom>' });
      if (nodes.length === 0) {
        throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: content has no elements`, { file: this.wrenFile });
      }
      for (const node of nodes) {
        if (node.type === 'element') {
          validateUiFragment(node, { file: '<dom>', parentTag: parentNode.tag });
        }
      }
      for (const node of nodes) validateInsertion(parentNode, node, { file: '<dom>' });
      this._preflightNodes(nodes, { ignoreIds });
      for (const node of nodes) {
        if (node.type === 'element') {
          this._assignUids(node);
          this._localizeTree(node);
        }
      }
      return nodes;
    }
    const existing = this._lookupNode(trimmed);
    if (!existing) {
      throw new MosaicError(ErrorCodes.UI_ELEMENT_NOT_FOUND, `${api}: element '${trimmed}' not found`, { file: this.uiFile });
    }
    let parent = parentNode;
    while (parent) {
      if (parent === existing) {
        throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: cannot insert '${trimmed}' into itself or its descendant`, { file: this.uiFile });
      }
      parent = parent.parent ?? null;
    }
    validateInsertion(parentNode, existing, { file: this.uiFile });
    this._preflightNodes([existing], { ignoreIds });
    return [existing];
  }

  _domCreate(tag, id) {
    const api = 'DOM.create';
    if (typeof tag !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(tag.trim())) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: tag must be a component name`, { file: this.wrenFile });
    }
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: id must be a non-empty string`, { file: this.wrenFile });
    }
    const cleanTag = tag.trim();
    const cleanId = id.trim();
    const xml = `<${cleanTag} id="${cleanId.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"/>`;
    const nodes = parseUiFragment(xml, { file: '<dom>' });
    if (nodes.length !== 1 || nodes[0].type !== 'element') {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: could not create <${cleanTag}>`, { file: this.wrenFile });
    }
    const node = validateUiFragment(nodes[0], { file: '<dom>', allowOrphans: true });
    if (node.id === null) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: <${cleanTag}> does not accept an id attribute`, { file: this.wrenFile });
    }
    this._preflightNodes([node]);
    this._assignUids(node);
    this._localizeTree(node);
    node._active = false;
    node._attached = false;
    this._registerDetachedTree(node);
    return node.id;
  }

  _domCreateFromXml(xml) {
    const api = 'DOM.createFromXml';
    if (typeof xml !== 'string' || xml.trim().length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: xml must be a non-empty string`, { file: this.wrenFile });
    }
    const nodes = parseUiFragment(xml, { file: '<dom>' });
    if (nodes.length !== 1 || nodes[0].type !== 'element') {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: expected a single element fragment`, { file: this.wrenFile });
    }
    const node = validateUiFragment(nodes[0], { file: '<dom>', allowOrphans: true });
    if (node.id === null) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: the root element needs an 'id' attribute`, { file: this.wrenFile });
    }
    this._preflightNodes([node]);
    this._assignUids(node);
    this._localizeTree(node);
    node._active = false;
    node._attached = false;
    this._registerDetachedTree(node);
    return node.id;
  }

  _domInsert(position, parentId, idOrXml, refId) {
    const api = position === 'append' ? 'DOM.append' : (position === 'prepend' ? 'DOM.prepend' : 'DOM.insertBefore');
    const parentNode = this._requireNode(parentId, api);
    let refNode = null;
    if (position === 'before') {
      refNode = this._requireNode(refId, api);
      if (refNode.parent !== parentNode) {
        throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: '${refId}' is not a child of '${parentId}'`, { file: this.uiFile });
      }
    }
    const items = this._resolveInsertItems(parentNode, idOrXml, api);
    if (position === 'before' && items.includes(refNode)) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: cannot insert '${refId}' before itself`, { file: this.uiFile });
    }
    this._commitInsert(parentNode, items, position, refNode, api);
  }

  _commitInsert(parentNode, items, position, refNode, api) {
    const movedElements = items.filter((item) => item.type === 'element');
    for (const item of movedElements) {
      let ancestor = parentNode;
      while (ancestor) {
        if (ancestor === item) {
          throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: cannot insert an element into itself or its descendant`, { file: this.uiFile });
        }
        ancestor = ancestor.parent ?? null;
      }
    }
    const baseChildren = parentNode.children.filter((child) => !movedElements.includes(child));
    let index;
    if (position === 'prepend') {
      index = 0;
    } else if (position === 'before') {
      index = baseChildren.indexOf(refNode);
      if (index < 0) {
        throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: reference element is not a child of '${parentNode.id ?? ''}'`, { file: this.uiFile });
      }
    } else {
      index = baseChildren.length;
    }
    const newChildren = [...baseChildren.slice(0, index), ...items, ...baseChildren.slice(index)];
    validateParentChildren(parentNode, newChildren, { file: '<dom>' });

    const parentActive = Boolean(parentNode._active);
    const movedInfo = movedElements.map((node) => ({
      node,
      oldParent: node.parent ?? null,
      wasActive: Boolean(node._active),
      wasAttached: Boolean(node._attached),
    }));
    const affectedOldParents = new Set();
    for (const info of movedInfo) {
      if (info.oldParent && info.oldParent !== parentNode) {
        const oldIndex = info.oldParent.children.indexOf(info.node);
        if (oldIndex >= 0) info.oldParent.children.splice(oldIndex, 1);
        affectedOldParents.add(info.oldParent);
      }
    }
    parentNode.children = newChildren;
    for (const item of movedElements) item.parent = parentNode;

    if (parentActive) {
      for (const item of movedElements) {
        if (!item._active) this._activateSubtree(item, parentNode);
      }
    } else {
      for (const item of movedElements) {
        if (item._active) this._deactivateSubtree(item);
        item.parent = parentNode;
        this._markDetachedTree(item);
      }
    }

    if (this.renderer) {
      for (const info of movedInfo) {
        if (info.wasAttached) {
          try { this.renderer.removeSubtreeDom?.(info.node); } catch { /* ignore */ }
        }
      }
      for (const oldParent of affectedOldParents) {
        if (oldParent._attached) this._rendererRefresh(oldParent);
      }
      if (parentActive && parentNode._attached) {
        const sameParentReorder = movedInfo.some((info) => info.wasAttached && info.oldParent === parentNode);
        if (sameParentReorder) {
          this._rendererRefresh(parentNode);
        } else if (this._isTargetedParent(parentNode)) {
          const elementItems = items.filter((item) => item.type === 'element');
          const lastElement = elementItems.length > 0 ? elementItems[elementItems.length - 1] : null;
          let anchorNode = null;
          if (lastElement) {
            const lastIndex = parentNode.children.indexOf(lastElement);
            anchorNode = parentNode.children.slice(lastIndex + 1).find((child) => child.type === 'element') ?? null;
          }
          if (typeof this.renderer.insertSubtrees === 'function') {
            try { this.renderer.insertSubtrees(parentNode, elementItems, anchorNode); } catch (err) {
              this.logger.error(`Renderer failed to insert subtree: ${err?.message ?? err}`);
            }
          }
        } else {
          this._rendererRefresh(parentNode);
        }
        this._bindDynamicRendererEvents(movedElements);
      }
    }
  }

  _domReplace(targetId, idOrXml) {
    const api = 'DOM.replace';
    const target = this._requireNode(targetId, api);
    const parent = target.parent;
    if (!parent) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: '${targetId}' has no parent`, { file: this.uiFile });
    }
    const ignoreIds = new Set();
    walkElements(target, (node) => { if (node.id !== null && node.id !== undefined) ignoreIds.add(node.id); });
    const items = this._resolveInsertItems(parent, idOrXml, api, { ignoreIds });
    for (const item of items) {
      if (item.type !== 'element') continue;
      let current = item;
      while (current) {
        if (current === target) {
          throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: cannot replace '${targetId}' with itself or its descendant`, { file: this.uiFile });
        }
        current = current.parent ?? null;
      }
    }
    const index = parent.children.indexOf(target);
    if (index < 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: '${targetId}' is not a child of its parent`, { file: this.uiFile });
    }
    const movedElements = items.filter((item) => item.type === 'element');
    const baseChildren = parent.children.filter((child) => child !== target && !movedElements.includes(child));
    const newChildren = [...baseChildren.slice(0, index), ...items, ...baseChildren.slice(index)];
    validateParentChildren(parent, newChildren, { file: '<dom>' });

    const parentAttached = Boolean(parent._attached);
    const movedInfo = movedElements.map((node) => ({
      node,
      oldParent: node.parent ?? null,
      wasAttached: Boolean(node._attached),
    }));
    const affectedOldParents = new Set();
    for (const info of movedInfo) {
      if (info.oldParent && info.oldParent !== parent) {
        const oldIndex = info.oldParent.children.indexOf(info.node);
        if (oldIndex >= 0) info.oldParent.children.splice(oldIndex, 1);
        affectedOldParents.add(info.oldParent);
      }
    }
    parent.children = newChildren;
    for (const item of movedElements) item.parent = parent;
    this._deactivateSubtree(target);
    if (parent._active) {
      for (const item of movedElements) {
        if (!item._active) this._activateSubtree(item, parent);
      }
    } else {
      for (const item of movedElements) this._markDetachedTree(item);
    }
    if (this.renderer) {
      for (const info of movedInfo) {
        if (info.wasAttached) {
          try { this.renderer.removeSubtreeDom?.(info.node); } catch { /* ignore */ }
        }
      }
      for (const oldParent of affectedOldParents) {
        if (oldParent._attached) this._rendererRefresh(oldParent);
      }
      if (parentAttached) this._rendererRefresh(parent);
      this._bindDynamicRendererEvents(movedElements);
    }
  }

  _domRemove(id) {
    const api = 'DOM.remove';
    const target = this._requireNode(id, api);
    const parent = target.parent;
    if (!parent) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: '${id}' has no parent`, { file: this.uiFile });
    }
    const prospective = parent.children.filter((child) => child !== target);
    validateParentChildren(parent, prospective, { file: '<dom>' });
    const targetAttached = Boolean(target._attached);
    const parentAttached = Boolean(parent._attached);
    parent.children = prospective;
    this._deactivateSubtree(target);
    if (parentAttached) {
      if (targetAttached && this._isTargetedParent(parent)) {
        try { this.renderer?.removeSubtreeDom?.(target); } catch (err) {
          this.logger.error(`Renderer failed to remove subtree: ${err?.message ?? err}`);
        }
      } else {
        this._rendererRefresh(parent);
      }
    }
  }

  _syncNodeValueFromContent(node) {
    if (!node || node.type !== 'element') return;
    const schema = COMPONENTS[node.tag];
    if (!schema || !schema.allowsText) return;
    if (node.tag === 'checkbox' || node.tag === 'switch') return;
    const text = textContent(node);
    if (TEXT_VALUE_TAGS.has(node.tag)) {
      if (node.bind !== null && this.state.has(node.bind) && this.state.typeOf(node.bind) === 'string') {
        try { this.state.set(node.bind, text); } catch { /* ignore */ }
        node.value = this.state.get(node.bind);
        return;
      }
      node.value = text;
    }
  }

  _domClear(parentId) {
    const api = 'DOM.clear';
    const parent = this._requireNode(parentId, api);
    validateParentChildren(parent, [], { file: '<dom>' });
    const attached = Boolean(parent._attached);
    const oldChildren = parent.children;
    for (const child of oldChildren) {
      if (child.type === 'element') this._deactivateSubtree(child);
    }
    parent.children = [];
    this._syncNodeValueFromContent(parent);
    if (attached) this._domRefreshTarget(parent);
  }

  _domSetContent(parentId, xml) {
    const api = 'DOM.setContent';
    const parent = this._requireNode(parentId, api);
    if (typeof xml !== 'string') {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: xml must be a string`, { file: this.wrenFile });
    }
    const nodes = xml.trim().length === 0 ? [] : parseUiFragment(xml, { file: '<dom>' });
    const ignoreIds = new Set();
    for (const child of parent.children) {
      if (child.type === 'element') {
        walkElements(child, (node) => { if (node.id !== null && node.id !== undefined) ignoreIds.add(node.id); });
      }
    }
    for (const node of nodes) {
      if (node.type === 'element') validateUiFragment(node, { file: '<dom>', parentTag: parent.tag });
    }
    for (const node of nodes) validateInsertion(parent, node, { file: '<dom>' });
    validateParentChildren(parent, nodes, { file: '<dom>' });
    this._preflightNodes(nodes, { ignoreIds });
    for (const node of nodes) {
      if (node.type === 'element') {
        this._assignUids(node);
        this._localizeTree(node);
      }
    }
    const attached = Boolean(parent._attached);
    const oldChildren = parent.children;
    for (const child of oldChildren) {
      if (child.type === 'element') this._deactivateSubtree(child);
    }
    parent.children = nodes;
    if (attached) {
      for (const node of nodes) {
        if (node.type === 'element') this._activateSubtree(node, parent);
      }
    } else {
      for (const node of nodes) {
        if (node.type === 'element') {
          node.parent = parent;
          this._markDetachedTree(node);
        }
      }
    }
    this._syncNodeValueFromContent(parent);
    if (attached) {
      this._domRefreshTarget(parent);
      this._bindDynamicRendererEvents(nodes);
    }
  }

  _domSetText(id, text) {
    const api = 'DOM.setText';
    const node = this._requireNode(id, api);
    const schema = COMPONENTS[node.tag];
    if (!schema) {
      throw new MosaicError(ErrorCodes.UI_UNKNOWN_COMPONENT, `Unknown component <${node.tag}>`, { file: this.wrenFile });
    }
    if (!schema.allowsText) {
      throw new MosaicError(ErrorCodes.UI_INVALID_CHILD, `${api}: <${node.tag}> cannot contain text`, {
        file: this.uiFile,
        element: elementLabel(node),
      });
    }
    const raw = typeof text === 'string' ? text : String(text ?? '');
    const trimmed = raw.trim();
    const elementChildren = (node.children ?? []).filter((child) => child.type === 'element');
    const newChildren = [];
    if (trimmed.length > 0) {
      newChildren.push({ type: 'text', value: trimmed, location: { file: '<dom>', line: null, column: null } });
    }
    for (const child of elementChildren) newChildren.push(child);
    node.children = newChildren;
    this._syncNodeValueFromContent(node);
    if (node._attached && this.renderer && typeof this.renderer.updateTextNode === 'function') {
      try { this.renderer.updateTextNode(node); } catch (err) {
        this.logger.error(`Renderer failed to update text: ${err?.message ?? err}`);
      }
    }
  }

  _applyAttributeValue(node, value) {
    if (node.bind !== null && this.state.has(node.bind)) {
      const expected = BIND_TYPES[node.tag] ?? 'string';
      if (this.state.typeOf(node.bind) === expected) {
        try { this.state.set(node.bind, value); } catch { /* ignore */ }
        node.value = this.state.get(node.bind);
        if (COLLAPSIBLE.has(node.tag)) node.visible = Boolean(node.value);
        return;
      }
    }
    node.value = value;
    if (COLLAPSIBLE.has(node.tag)) node.visible = Boolean(value);
  }

  _renameNodeId(node, newId, api) {
    const existing = this.idIndex.get(newId) ?? this._detachedIds.get(newId) ?? null;
    if (existing && existing !== node) {
      throw new MosaicError(ErrorCodes.UI_DUPLICATE_ID, `Duplicate id '${newId}': already used in the current screen`, {
        file: this.uiFile,
        element: elementLabel(node),
        attribute: 'id',
      });
    }
    const oldId = node.id;
    if (oldId !== null && oldId !== undefined) {
      if (this.idIndex.get(oldId) === node) this.idIndex.delete(oldId);
      if (this._detachedIds.get(oldId) === node) this._detachedIds.delete(oldId);
    }
    node.attrs.id = newId;
    node.id = newId;
    if (node._attached) this.idIndex.set(newId, node);
    else this._detachedIds.set(newId, node);
    this._domRefreshTarget(node);
    void api;
  }

  _setNodeBind(node, newBind, api) {
    const expected = BIND_TYPES[node.tag] ?? 'string';
    if (this.state.has(newBind) && this.state.typeOf(newBind) !== expected) {
      throw new MosaicError(
        ErrorCodes.UI_STATE_TYPE_MISMATCH,
        `State '${newBind}' is ${this.state.typeOf(newBind)} and cannot be bound to <${node.tag}> (expects ${expected})`,
        { file: this.uiFile, element: elementLabel(node), attribute: 'bind' },
      );
    }
    if (node.bind !== null) {
      if (node._unsubscribe) { try { node._unsubscribe(); } catch { /* ignore */ } node._unsubscribe = null; }
      const list = this.bindings.get(node.bind);
      if (list) {
        const index = list.indexOf(node);
        if (index >= 0) list.splice(index, 1);
      }
    }
    node.attrs.bind = newBind;
    node.bind = newBind;
    if (node._attached) {
      if (!this.state.has(newBind)) this.state.define(newBind, node.value);
      node.value = this.state.get(newBind);
      if (COLLAPSIBLE.has(node.tag)) node.visible = Boolean(node.value);
      const unsubscribe = this.state.subscribe(newBind, (value) => this._onStateChange(node, value));
      node._unsubscribe = unsubscribe;
      this._unsubscribers.push(unsubscribe);
      if (!this.bindings.has(newBind)) this.bindings.set(newBind, []);
      this.bindings.get(newBind).push(node);
      if (this.renderer && typeof this.renderer.updateElement === 'function') {
        try { this.renderer.updateElement(node, { value: node.value, visible: node.visible }); } catch { /* ignore */ }
      }
    }
    void api;
  }

  _setNodeHandlerAttr(node, key, value, api) {
    const type = key === 'on-click' ? 'click' : 'change';
    const exists = typeof this.engine.hasAppMethod === 'function'
      ? this.engine.hasAppMethod(`${value}()`)
      : this.engine.hasMethod(this.appClass, `${value}()`, false);
    if (!exists) {
      throw new MosaicError(
        ErrorCodes.UI_EVENT_HANDLER_NOT_FOUND,
        `${api}: handler '${value}' is not defined in class ${this.appClass}`,
        { file: this.uiFile, element: elementLabel(node), attribute: key },
      );
    }
    node.attrs[key] = value;
    if (key === 'on-click') node.handler = value;
    else node.changeHandler = value;
    this.events.remove(node, type);
    this.events.register(node, type, value);
    this._domRefreshTarget(node);
  }

  _domSetAttr(id, key, value) {
    const api = 'DOM.setAttr';
    const node = this._requireNode(id, api);
    if (typeof key !== 'string' || key.length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: attribute name must be a non-empty string`, { file: this.wrenFile });
    }
    const textValue = typeof value === 'string' ? value : String(value ?? '');
    validateAttrChange(node, key, textValue, { file: node.location?.file ?? '<dom>' });
    if (node.attrs[key] === textValue) return;
    if (key === 'id') { this._renameNodeId(node, textValue, api); return; }
    if (key === 'bind') { this._setNodeBind(node, textValue, api); return; }
    if (key === 'on-click' || key === 'on-change') { this._setNodeHandlerAttr(node, key, textValue, api); return; }
    if (key === 'value' && node.parent && ['bottom-nav', 'tabs', 'select', 'radio-group'].includes(node.parent.tag)) {
      const previous = node.attrs.value;
      node.attrs.value = textValue;
      try {
        validateParentChildren(node.parent, node.parent.children, { file: '<dom>' });
      } catch (err) {
        if (previous === undefined) delete node.attrs.value;
        else node.attrs.value = previous;
        throw err;
      }
    } else {
      node.attrs[key] = textValue;
    }
    if (key === 'to') node.to = textValue;
    else if (key === 'toggle') node.toggle = textValue;
    else if (key === 'transition') node.transition = textValue;
    else if (key === 'selected') node.selected = textValue === 'true';
    else if (key === 'disabled') node.disabled = textValue === 'true';
    if ((node.tag === 'checkbox' || node.tag === 'switch') && key === 'checked') {
      this._applyAttributeValue(node, textValue === 'true');
    } else if (COLLAPSIBLE.has(node.tag) && key === 'open') {
      this._applyAttributeValue(node, textValue === 'true');
    } else if ((node.tag === 'slider' || node.tag === 'progress') && key === 'value') {
      const numeric = Number(textValue);
      node.value = numeric;
      if (node.bind !== null && this.state.has(node.bind) && this.state.typeOf(node.bind) === 'number') {
        try { this.state.set(node.bind, numeric); } catch { /* ignore */ }
      }
    }
    this._domRefreshTarget(node);
  }

  _domRemoveAttr(id, key) {
    const api = 'DOM.removeAttr';
    const node = this._requireNode(id, api);
    if (typeof key !== 'string' || key.length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: attribute name must be a non-empty string`, { file: this.wrenFile });
    }
    validateAttrRemoval(node, key, { file: node.location?.file ?? '<dom>' });
    if (!Object.prototype.hasOwnProperty.call(node.attrs, key)) return;
    if (key === 'id') {
      const oldId = node.id;
      if (oldId !== null && oldId !== undefined) {
        if (this.idIndex.get(oldId) === node) this.idIndex.delete(oldId);
        if (this._detachedIds.get(oldId) === node) this._detachedIds.delete(oldId);
      }
      delete node.attrs.id;
      node.id = null;
      this._domRefreshTarget(node);
      return;
    }
    if (key === 'bind') {
      if (node._unsubscribe) { try { node._unsubscribe(); } catch { /* ignore */ } node._unsubscribe = null; }
      if (node.bind !== null && this.bindings.has(node.bind)) {
        const list = this.bindings.get(node.bind);
        const index = list.indexOf(node);
        if (index >= 0) list.splice(index, 1);
      }
      delete node.attrs.bind;
      node.bind = null;
      this._domRefreshTarget(node);
      return;
    }
    if (key === 'on-click' || key === 'on-change') {
      const type = key === 'on-click' ? 'click' : 'change';
      this.events.remove(node, type);
      delete node.attrs[key];
      if (key === 'on-click') node.handler = null;
      else node.changeHandler = null;
      this._domRefreshTarget(node);
      return;
    }
    delete node.attrs[key];
    if (key === 'to') node.to = null;
    else if (key === 'toggle') node.toggle = null;
    else if (key === 'transition') node.transition = null;
    else if (key === 'selected') node.selected = false;
    else if (key === 'disabled') node.disabled = false;
    if (key === 'open' && COLLAPSIBLE.has(node.tag)) {
      this._applyAttributeValue(node, false);
    } else if (key === 'checked' && (node.tag === 'checkbox' || node.tag === 'switch')) {
      this._applyAttributeValue(node, false);
    } else if (key === 'value' && (node.tag === 'slider' || node.tag === 'progress')) {
      const fallback = this._initialValue(node);
      node.value = fallback;
      if (node.bind !== null && this.state.has(node.bind) && this.state.typeOf(node.bind) === 'number') {
        try { this.state.set(node.bind, fallback); } catch { /* ignore */ }
      }
    }
    this._domRefreshTarget(node);
  }

  _domOn(id, eventName, callback) {
    const api = 'DOM.on';
    const node = this._requireNode(id, api);
    if (typeof eventName !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(eventName)) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: event name must be a DOM event name such as 'click'`, { file: this.wrenFile });
    }
    if (typeof callback !== 'string' || callback.length === 0) {
      throw new MosaicError(ErrorCodes.UI_API_ERROR, `${api}: callback name must be a non-empty string`, { file: this.wrenFile });
    }
    const exists = typeof this.engine.hasAppMethod === 'function'
      ? this.engine.hasAppMethod(`${callback}()`)
      : this.engine.hasMethod(this.appClass, `${callback}()`, false);
    if (!exists) {
      throw new MosaicError(
        ErrorCodes.UI_EVENT_HANDLER_NOT_FOUND,
        `${api}: callback '${callback}' is not defined in class ${this.appClass}`,
        { file: this.wrenFile },
      );
    }
    this.events.remove(node, eventName);
    this.events.register(node, eventName, callback);
    let types = this._dynamicEvents.get(node);
    if (!types) {
      types = new Set();
      this._dynamicEvents.set(node, types);
    }
    types.add(eventName);
    if (node._attached && this.renderer && typeof this.renderer.bindEvent === 'function') {
      try { this.renderer.bindEvent(node, eventName); } catch (err) {
        this.logger.error(`Renderer failed to bind DOM event '${eventName}': ${err?.message ?? err}`);
      }
    }
  }

  // --- error reporting and lifecycle -----------------------------------------------

  _report(error) {
    const mosaic = asMosaicError(error, ErrorCodes.WREN_RUNTIME_ERROR, 'Unknown runtime error');
    this.errors.push(mosaic);
    this.logger.error(mosaic.format());
    if (this.renderer && typeof this.renderer.showError === 'function') {
      try {
        this.renderer.showError(mosaic);
      } catch (err) {
        this.logger.error(`Failed to display error in renderer: ${err?.message ?? err}`);
      }
    }
    if (typeof this.onError === 'function') {
      try {
        this.onError(mosaic);
      } catch (err) {
        this.logger.error(`onError callback failed: ${err?.message ?? err}`);
      }
    }
  }

  /** Tears down DOM, events, subscriptions and the Wren VM. */
  dispose() {
    for (const unsubscribe of this._platformUnsubscribers) {
      try { unsubscribe(); } catch { /* ignore */ }
    }
    this._platformUnsubscribers = [];
    this._clearBindings();
    this.events.clear();
    if (this._mounted && this.renderer && typeof this.renderer.destroy === 'function') {
      try { this.renderer.destroy(); } catch { /* teardown best effort */ }
    }
    this._mounted = false;
    this._started = false;
    this._pendingAction = null;
    this._detachedIds.clear();
    this._dynamicEvents.clear();
    if (this.engine && this.engine.started) this.engine.shutdown();
  }
}
