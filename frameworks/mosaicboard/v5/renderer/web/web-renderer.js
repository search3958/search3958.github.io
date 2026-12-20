// Web renderer: converts the runtime's UI tree into native DOM elements.
// It never reads .ui files, never evaluates Wren, and only touches the DOM
// nodes that changed for a targeted update.
//
// Visual language: Material 3 Expressive built on one brand primary colour
// (see theme.js). Every widget below owns its own M3 look and motion, so a .ui
// file never carries CSS: <select> is a real M3 menu, <checkbox> draws its own
// check mark, <tabs> slides its indicator, <sidebar> slides over a scrim.

import { DEFAULT_PRIMARY, applyTheme, deriveTheme } from './theme.js';
import {
  DURATION,
  EASING,
  SMOOTH_DURATION,
  animate,
  changeText,
  collapse,
  createScrim,
  drawCheck,
  enterScreen,
  expand,
  fade,
  finished,
  insetCss,
  leaveScreen as animateScreenOut,
  pop,
  prefersReducedMotion,
  radiusCap,
  smoothGeometry,
  stagger,
} from './motion.js';
import { attachSmoothCaret } from './caret.js';
import { SquircleClipper } from './squircle.js';

const DIMENSION_STYLES = {
  width: 'width',
  height: 'height',
  padding: 'padding',
  spacing: 'gap',
  size: 'fontSize',
};

const SVG_NS = 'http://www.w3.org/2000/svg';

// Controls whose CSS radius is a pill: their computed radius is capped at half
// of the long side so container transforms start from the radius the eye sees.
const PILL_RADIUS_SELECTOR = [
  '.mb-button', '.mb-chip', '.mb-tab', '.mb-fab', '.mb-fab-action',
  '.mb-window-back', '.mb-dialog-button', '.mb-toast',
].join(', ');

// Widgets whose child components are rendered by the parent widget rather than
// by their own node element. Refreshing a child therefore rebuilds the host.
const COMPOSITE_CHILD_HOST = {
  radio: 'radio-group',
  tab: 'tabs',
  option: 'select',
  'bottom-nav-item': 'bottom-nav',
  'fab-action': 'fab',
};

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/** Short, single-line description of an error for the error toast (~20 chars). */
export function errorSummary(error, limit = 20) {
  const message = error && typeof error.message === 'string' && error.message.trim().length > 0
    ? error.message
    : (typeof error?.format === 'function' ? error.format() : String(error ?? ''));
  const firstLine = message.split('\n')[0].trim();
  const title = firstLine.includes(' | ') ? firstLine.split(' | ')[0] : firstLine;
  const chars = Array.from(title);
  if (chars.length <= limit) return title;
  return `${chars.slice(0, limit).join('')}…`;
}

function textOf(node) {
  let text = '';
  for (const child of node.children ?? []) {
    if (child.type === 'text') text += child.value;
  }
  return text.trim();
}

function elementChildren(node) {
  return (node.children ?? []).filter((child) => child.type === 'element');
}

function svgIcon(doc, pathData, { viewBox = '0 0 24 24', className = '' } = {}) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  if (className) svg.setAttribute('class', className);
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', pathData);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(path);
  return svg;
}

const ICON = {
  back: 'M15 5l-7 7 7 7',
  chevronDown: 'M6 9l6 6 6-6',
  chevronRight: 'M9 6l6 6-6 6',
  plus: 'M12 5v14M5 12h14',
  check: 'M5 12.5l4.2 4.3L19 7',
  drag: 'M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01',
};

/** CSS class for a bundled 0f8 symbol (validated before the renderer runs). */
export function iconClass(name) {
  return `mb-symbol mb-icon-${name}`;
}

export class WebRenderer {
  /**
   * @param {object} options
   * @param {HTMLElement} options.container where the app root is mounted
   * @param {Document} [options.document]
   */
  constructor({ container, document: doc = globalThis.document } = {}) {
    if (!container) throw new Error('WebRenderer requires a container element');
    this.container = container;
    this.document = doc;
    this.root = null;
    this.nodeMap = new Map();
    this.listeners = [];
    this.errorPanel = null;
    this.callbacks = null;
    this._alertQueue = [];
    this.activeDialog = null;
    this._originStack = [];
    this._pendingOrigin = null;
    this._transient = new Set();
    this._idNodes = new Map();
    this._openSelect = null;
    this.currentTheme = deriveTheme(DEFAULT_PRIMARY);
    this._bodyListeners = [];
    this._selectBodyListeners = [];
    this._caretHandles = new Map();
    this._sortableHandles = [];
    this._outgoing = null;
    this._toastHost = null;
    this._toastTimers = new Set();
    this._errorToast = null;
    this._errorToastTimer = null;
    this.transitionMode = 'smooth';
    // Dynamic DOM support (DOM.* API): owner tracking lets a subtree be
    // torn down or rebuilt without touching unrelated listeners.
    this._buildStack = [];
    this._domEventBindings = new Map();
    this._genericListeners = new Map();
    // Smooth (squircle) corners: one clipper measures every surface and keeps
    // its clip-path in step with the layout.
    this._squircle = null;
  }

  /** Transition requested by the element that was just pressed (or null). */
  pendingTransition() {
    return this._pendingOrigin?.transition ?? null;
  }

  /** Scroll positions of the window content and every <scroll> inside it. */
  captureScroll() {
    const content = this.container.querySelector('.mb-window-content');
    if (!content) return null;
    const scrolls = [...this.container.querySelectorAll('.mb-scroll')].map((el) => el.scrollTop);
    return { window: content.scrollTop, scrolls };
  }

  /** Restores positions captured by captureScroll() on the freshly mounted screen. */
  restoreScroll(state) {
    if (!state) return;
    // `scroll-behavior: smooth` on the content would animate this restore;
    // the screen must appear already at its remembered position.
    const jump = (element, top) => {
      if (!element) return;
      try {
        element.scrollTo({ top: top ?? 0, left: element.scrollLeft, behavior: 'instant' });
      } catch {
        element.scrollTop = top ?? 0;
      }
    };
    const content = this.container.querySelector('.mb-window-content');
    jump(content, state.window ?? 0);
    const scrolls = [...this.container.querySelectorAll('.mb-scroll')];
    (state.scrolls ?? []).forEach((top, index) => {
      if (scrolls[index]) jump(scrolls[index], top);
    });
  }

  // --- mounting -----------------------------------------------------------------

  /**
   * Runtime hook called before a screen swap. With a transition, the current
   * screen must stay visible while the next one animates in, so its DOM is
   * handed over to `this._outgoing` (listeners removed: it is a picture now)
   * instead of being destroyed.
   *
   * @param {'forward'|'back'|'initial'} direction
   * @param {'smooth'|'fullscreen'|'instant'} transition
   * @returns {boolean} true when the old screen was kept
   */
  prepareSwap(direction, transition = 'smooth') {
    if (!this.root) return false;
    if (transition === 'instant') return false;
    if (prefersReducedMotion()) return false;
    this._teardownTree({ keepRoot: true });
    this._outgoing = { el: this.root, direction };
    this.root = null;
    return true;
  }

  /** Mounts the UI tree into the container. Replaces any previously mounted tree. */
  mount(rootNode, callbacks = {}) {
    if (!rootNode || rootNode.type !== 'element') {
      throw new Error('WebRenderer.mount expects a UI element node');
    }
    this._teardownTree();
    this.callbacks = callbacks;
    this.transitionMode = rootNode.attrs?.transition ?? callbacks.transition ?? 'smooth';
    const appTheme = deriveTheme(callbacks.themePrimary || DEFAULT_PRIMARY);
    // The page shell (and anything portaled to <body>: menus, dialogs) uses the
    // app theme; a <window primary="..."> only re-themes its own subtree.
    this.currentTheme = deriveTheme(rootNode.attrs?.primary || callbacks.themePrimary || DEFAULT_PRIMARY);
    applyTheme(this.document.documentElement, appTheme);
    applyTheme(this.container, appTheme);
    if (this.document.body) applyTheme(this.document.body, appTheme);

    let element;
    try {
      element = this._createElement(rootNode, { depth: 0 });
      this.root = element;
      const outgoing = this._outgoing;
      const direction = callbacks.direction ?? 'initial';
      const origin = this._pendingOrigin;
      this._pendingOrigin = null;
      // The runtime resolves the effective mode (including a pressed element's
      // `transition` attribute) and passes it explicitly, so going back can
      // replay exactly the mode the forward navigation used.
      const mode = callbacks.transition ?? rootNode.attrs?.transition ?? 'smooth';

      if (!outgoing) {
        this.container.appendChild(element);
      } else if (direction === 'back') {
        // The incoming (parent) screen sits *behind* the outgoing child, which
        // shrinks back into the rectangle the user pressed.
        this.container.insertBefore(element, outgoing.el);
      } else {
        this.container.appendChild(element);
      }

      // Layout is available now: give every pill control its visual radius and
      // clip every surface to the smooth-corner outline.
      this._capPillRadii(element);
      this._applySquircleCorners(element);
      this._listen(globalThis, 'resize', () => this._capPillRadii(this.root));

      // Tab panels are declarative: the selected tab shows its panel, the rest
      // stay collapsed. Applied before paint so no panel flashes open.
      for (const [node, el] of this.nodeMap) {
        if (node.tag === 'tabs') this._applyTabPanels(el, false);
      }

      if (outgoing) {
        this._animateSwap({ element, outgoing, direction, mode, origin });
      } else if (direction === 'forward') {
        this._originStack.push(origin);
        this._animateEnter(element, { mode, origin });
      } else if (direction === 'back') {
        // Instant/reduced-motion back: keep the origin stack in step with history.
        this._originStack.pop();
      } else if (direction === 'initial') {
        this._originStack = [];
        if (mode !== 'instant') fade(element, [0.65, 1], DURATION.standard);
      }
      this._attachCarets();
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  _animateEnter(element, { mode, origin }) {
    if (mode === 'instant') return;
    const scrim = mode === 'smooth' ? this._track(createScrim(this.document)) : null;
    if (scrim) this.container.insertBefore(scrim, element);
    element._mbLayerAbove = null;
    const animation = enterScreen(element, { mode, origin, scrim });
    finished(animation).then(() => {
      if (scrim) this._removeTransient(scrim);
    });
  }

  _animateSwap({ element, outgoing, direction, mode, origin }) {
    const previous = outgoing.el;
    if (mode === 'instant' || prefersReducedMotion()) {
      this._removeTransient(previous);
      if (direction === 'back') this._originStack.pop();
      this._outgoing = null;
      return;
    }
    const scrim = mode === 'smooth' ? this._track(createScrim(this.document)) : null;
    if (direction === 'back') {
      if (scrim) {
        // Between the two screens: above the incoming parent, below the
        // outgoing child. The scrim starts opaque (dimmed parent) and releases
        // on the same timeline as the child's shrink.
        scrim.style.opacity = '1';
        this.container.insertBefore(scrim, previous);
      }
      const target = this._originStack.pop() ?? origin;
      this._outgoing = null;
      animateScreenOut(previous, { mode, origin: target, scrim, behind: element }).then(() => {
        this._removeTransient(previous);
        if (scrim) this._removeTransient(scrim);
      });
      return;
    }
    if (scrim) this.container.insertBefore(scrim, element);
    this._outgoing = null;
    this._originStack.push(origin);
    element._mbLayerAbove = previous;
    const animation = enterScreen(element, { mode, origin, scrim, behind: previous });
    finished(animation).then(() => {
      this._removeTransient(previous);
      if (scrim) this._removeTransient(scrim);
    });
  }

  _removeTransient(element) {
    if (!element) return;
    this._transient.delete(element);
    if (element.parentNode) element.parentNode.removeChild(element);
  }

  _track(element) {
    if (!element) return element;
    this._transient.add(element);
    return element;
  }

  _listen(el, type, listener, options, owner = undefined) {
    el.addEventListener(type, listener, options);
    const resolvedOwner = owner !== undefined
      ? owner
      : (this._buildStack.length > 0 ? this._buildStack[this._buildStack.length - 1] : null);
    this.listeners.push({ el, type, listener, options, owner: resolvedOwner });
  }

  _listenBody(type, listener, options) {
    this.document.addEventListener(type, listener, options);
    this._bodyListeners.push({ el: this.document, type, listener, options });
  }

  /** Document listeners owned by an open select menu (closed independently). */
  _listenSelectBody(type, listener, options) {
    this.document.addEventListener(type, listener, options);
    this._selectBodyListeners.push({ el: this.document, type, listener, options });
  }

  _appendChildren(el, node) {
    for (const child of elementChildren(node)) el.appendChild(this._createElement(child));
    return el;
  }

  _emit(node, type = 'click', event = null) {
    if (this.callbacks?.onEvent) this.callbacks.onEvent(node, type, event);
  }

  /** Makes a non-button element behave like a button (Enter/Space/click). */
  _interactive(el, node, { role = 'button' } = {}) {
    el.setAttribute('role', role);
    el.tabIndex = 0;
    el.classList.add('mb-interactive');
    const activate = (event) => {
      this._emit(node, 'click', event);
    };
    this._listen(el, 'click', activate);
    this._listen(el, 'keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
        event.preventDefault();
        activate(event);
      }
    });
    return el;
  }

  // --- element factory ------------------------------------------------------------

  /**
   * Wraps the element factory so every listener created while building a node
   * is attributed to that node's subtree (needed by dynamic removal/refresh).
   */
  _createElement(node, context = {}) {
    this._buildStack.push(node);
    try {
      return this._createElementInner(node, context);
    } finally {
      this._buildStack.pop();
    }
  }

  _createElementInner(node, context = {}) {
    const doc = this.document;
    let el;

    switch (node.tag) {
      // Layout -------------------------------------------------------------------
      case 'window': {
        el = this._createWindow(node, context);
        break;
      }
      case 'column':
      case 'row':
      case 'scroll':
      case 'frame':
      case 'grid': {
        el = doc.createElement('div');
        el.className = `mb-${node.tag}`;
        this._appendChildren(el, node);
        break;
      }
      case 'card': {
        el = this._createCard(node);
        break;
      }
      case 'embed': {
        el = doc.createElement('div');
        el.className = 'mb-embed';
        this._appendChildren(el, node);
        break;
      }
      case 'divider': {
        el = doc.createElement('div');
        el.className = 'mb-divider';
        el.setAttribute('role', 'separator');
        break;
      }
      case 'space': {
        el = doc.createElement('div');
        el.className = 'mb-space';
        el.setAttribute('aria-hidden', 'true');
        break;
      }

      // Display ------------------------------------------------------------------
      case 'text': {
        el = doc.createElement('span');
        el.className = 'mb-text';
        el.textContent = node.value ?? '';
        break;
      }
      case 'badge': {
        el = doc.createElement('span');
        el.className = 'mb-badge';
        el.textContent = node.value ?? '';
        break;
      }
      case 'image': {
        el = doc.createElement('img');
        el.className = 'mb-image';
        el.draggable = false;
        const src = node.attrs.src;
        el.src = this.callbacks?.resolveAsset ? this.callbacks.resolveAsset(src) : src;
        el.alt = '';
        break;
      }

      // Actions / inputs ---------------------------------------------------------
      case 'button':
      case 'chip': {
        el = this._createButton(node);
        break;
      }
      case 'button-group': {
        el = doc.createElement('div');
        el.className = 'mb-button-group';
        el.setAttribute('role', 'group');
        this._appendChildren(el, node);
        break;
      }
      case 'icon': {
        el = this._createIcon(node);
        break;
      }
      case 'toolbar': {
        el = this._createToolbar(node);
        break;
      }
      case 'input': {
        el = this._createTextInput(node, false);
        break;
      }
      case 'textarea': {
        el = this._createTextInput(node, true);
        break;
      }
      case 'checkbox': {
        el = this._createCheckbox(node);
        break;
      }
      case 'switch': {
        el = this._createSwitch(node);
        break;
      }
      case 'radio-group': {
        el = this._createRadioGroup(node);
        break;
      }
      case 'select': {
        el = this._createSelect(node);
        break;
      }
      case 'slider': {
        el = doc.createElement('input');
        el.type = 'range';
        el.className = 'mb-slider';
        el.min = node.attrs.min !== undefined ? node.attrs.min : '0';
        el.max = node.attrs.max !== undefined ? node.attrs.max : '100';
        el.step = node.attrs.step !== undefined ? node.attrs.step : '1';
        el.value = String(node.value ?? 0);
        this._listen(el, 'input', () => {
          if (this.callbacks?.onInput) this.callbacks.onInput(node, Number(el.value));
        });
        if (node.changeHandler !== null) {
          this._listen(el, 'change', () => {
            if (this.callbacks?.onEvent) this.callbacks.onEvent(node, 'change');
          });
        }
        break;
      }
      case 'progress': {
        el = this._createProgress(node);
        break;
      }

      // Expressive widgets -------------------------------------------------------
      case 'list': {
        el = doc.createElement('div');
        el.className = 'mb-list';
        el.setAttribute('role', 'list');
        this._appendChildren(el, node);
        if (node.attrs.sortable === 'true') this._initSortable(el, node);
        break;
      }
      case 'list-item': {
        el = this._createListItem(node);
        break;
      }
      case 'accordion': {
        el = doc.createElement('div');
        el.className = 'mb-accordion';
        this._appendChildren(el, node);
        break;
      }
      case 'accordion-item': {
        el = this._createAccordionItem(node);
        break;
      }
      case 'sidebar': {
        el = this._createSidebar(node);
        break;
      }
      case 'fab': {
        el = this._createFab(node);
        break;
      }
      case 'fab-action': {
        el = doc.createElement('button');
        el.type = 'button';
        el.className = 'mb-fab-action';
        const label = doc.createElement('span');
        label.className = 'mb-label';
        label.textContent = node.attrs.label ?? '';
        el.appendChild(label);
        break;
      }
      case 'tabs': {
        el = this._createTabs(node);
        break;
      }
      case 'bottom-nav': {
        el = this._createBottomNav(node);
        break;
      }
      case 'bottom-nav-item': {
        // Rendered by <bottom-nav>.
        el = doc.createElement('span');
        el.className = 'mb-bottom-nav-item';
        el.textContent = node.attrs.label ?? '';
        break;
      }
      case 'bottom-sheet': {
        el = this._createBottomSheet(node);
        break;
      }
      case 'chat-bubble': {
        el = this._createChatBubble(node);
        break;
      }
      case 'tab':
      case 'option': {
        // Rendered by their parent widget (tabs / select).
        el = doc.createElement('span');
        el.className = `mb-${node.tag}`;
        el.textContent = textOf(node);
        break;
      }
      case 'radio': {
        el = doc.createElement('label');
        el.className = 'mb-radio';
        el.textContent = textOf(node);
        break;
      }
      default:
        throw new Error(`WebRenderer cannot render unknown component <${node.tag}>`);
    }

    el.setAttribute('data-mb-component', node.tag);
    if (node.uid) el.setAttribute('data-mb-uid', node.uid);
    if (node.id !== null && node.id !== undefined) {
      el.setAttribute('data-mb-id', node.id);
      this._idNodes.set(node.id, node);
    }

    // Layout attributes only: width, height, padding, spacing, size.
    // A sidebar's width belongs to its panel, not to the full-screen scrim box.
    for (const [attr, cssProperty] of Object.entries(DIMENSION_STYLES)) {
      if (node.tag === 'sidebar') break;
      const value = node.attrs?.[attr];
      if (value !== undefined) el.style[cssProperty] = `${value}px`;
    }
    if (node.tag === 'grid' && node.attrs.columns !== undefined) {
      el.style.gridTemplateColumns = `repeat(${Number(node.attrs.columns)}, minmax(0, 1fr))`;
    }
    if (node.tag === 'divider' && node.attrs.height !== undefined) {
      el.style.height = `${node.attrs.height}px`;
    }

    if (node.visible === false && !['accordion-item', 'sidebar', 'bottom-sheet', 'fab'].includes(node.tag)) {
      el.hidden = true;
    }

    this.nodeMap.set(node, el);
    return el;
  }

  // --- window ---------------------------------------------------------------------

  _shouldShowBack(node) {
    const mode = node.attrs?.back ?? 'auto';
    if (mode === 'true') return true;
    if (mode === 'false') return false;
    return Boolean(this.callbacks?.canBack);
  }

  _createWindow(node, context = {}) {
    const doc = this.document;
    const depth = context.depth ?? 0;
    const el = doc.createElement('div');
    el.className = 'mb-window';
    el.setAttribute('role', 'application');
    if (depth > 0) el.classList.add('mb-window-embedded');

    if (node.attrs.primary) applyTheme(el, deriveTheme(node.attrs.primary));

    const bar = doc.createElement('div');
    bar.className = 'mb-window-bar';
    const showBack = depth === 0 && this._shouldShowBack(node);
    if (showBack) {
      const back = doc.createElement('button');
      back.type = 'button';
      back.className = 'mb-window-back';
      back.setAttribute('aria-label', 'Back');
      back.setAttribute('data-mb-back', '');
      back.appendChild(svgIcon(doc, ICON.back, { className: 'mb-icon' }));
      this._listen(back, 'click', () => {
        if (this.callbacks?.onBack) this.callbacks.onBack();
      });
      bar.appendChild(back);
    }
    if (node.attrs.title !== undefined) {
      const title = doc.createElement('span');
      title.className = 'mb-window-title';
      title.textContent = node.attrs.title;
      bar.appendChild(title);
    }
    if (bar.childNodes.length > 0) el.appendChild(bar);

    const content = doc.createElement('div');
    content.className = 'mb-window-content';
    el.appendChild(content);

    const overlays = doc.createElement('div');
    overlays.className = 'mb-window-overlays';
    el.appendChild(overlays);

    const navLayer = doc.createElement('div');
    navLayer.className = 'mb-window-nav';
    el.appendChild(navLayer);

    const fabLayer = doc.createElement('div');
    fabLayer.className = 'mb-fab-layer';
    el.appendChild(fabLayer);

    for (const child of elementChildren(node)) {
      if (child.tag === 'sidebar' || child.tag === 'bottom-sheet') overlays.appendChild(this._createElement(child, { depth: depth + 1 }));
      else if (child.tag === 'fab') fabLayer.appendChild(this._createElement(child, { depth: depth + 1 }));
      else if (child.tag === 'bottom-nav') navLayer.appendChild(this._createElement(child, { depth: depth + 1 }));
      else content.appendChild(this._createElement(child, { depth: depth + 1 }));
    }
    if (navLayer.childNodes.length === 0) navLayer.remove();
    return el;
  }

  // --- containers ------------------------------------------------------------------

  _createCard(node) {
    const doc = this.document;
    const el = doc.createElement('div');
    el.className = 'mb-card';
    const children = elementChildren(node);
    const mediaIndex = children.findIndex((child) => child.tag === 'image');
    if (mediaIndex === -1) {
      this._appendChildren(el, node);
      return el;
    }
    // Photo card: the image bleeds to the card edges, everything else keeps
    // the normal padding inside a body block.
    el.classList.add('mb-card-media');
    const media = doc.createElement('div');
    media.className = 'mb-card-media-frame';
    const body = doc.createElement('div');
    body.className = 'mb-card-body';
    for (const child of children) {
      if (child.tag === 'image' && media.childNodes.length === 0) {
        const image = this._createElement(child);
        image.classList.add('mb-card-image');
        media.appendChild(image);
      } else {
        body.appendChild(this._createElement(child));
      }
    }
    el.appendChild(media);
    if (body.childNodes.length > 0) el.appendChild(body);
    return el;
  }

  // --- text-like value elements ----------------------------------------------------

  _labelOf(el, { create = false } = {}) {
    const existing = el.querySelector('.mb-label');
    if (existing) return existing;
    if (!create) return el;
    const label = this.document.createElement('span');
    label.className = 'mb-label';
    el.appendChild(label);
    return label;
  }

  _setLabelText(el, value) {
    const label = this._labelOf(el, { create: true });
    const next = String(value ?? '');
    if (label.textContent === next) return;
    changeText(label, next);
  }

  // --- icons and buttons ------------------------------------------------------------

  /** A bundled 0f8 symbol as a decorative inline mask. */
  _iconSpan(name, extraClass = '') {
    const span = this.document.createElement('span');
    span.className = `${iconClass(name)}${extraClass ? ` ${extraClass}` : ''}`;
    span.setAttribute('aria-hidden', 'true');
    return span;
  }

  _createIcon(node) {
    // Standalone icons are decoration: the label belongs on the control that
    // uses them, so a screen reader does not announce the artwork.
    return this._iconSpan(node.attrs.name, 'mb-symbol-standalone');
  }

  _createButton(node) {
    const doc = this.document;
    const el = doc.createElement('button');
    el.type = 'button';
    const variant = node.tag === 'chip' ? 'chip' : (node.attrs.variant ?? 'filled');
    const size = node.attrs.size ?? 'm';
    if (node.tag === 'button') {
      el.className = `mb-button mb-button-${variant} mb-size-${size}`;
    } else {
      el.className = `mb-chip mb-size-${size}`;
    }
    const text = String(node.value ?? '');
    if (node.attrs.icon) el.appendChild(this._iconSpan(node.attrs.icon));
    if (text.length > 0) {
      const label = doc.createElement('span');
      label.className = 'mb-label';
      label.textContent = text;
      el.appendChild(label);
    }
    if (node.attrs['icon-end']) el.appendChild(this._iconSpan(node.attrs['icon-end']));
    if (text.length === 0 && node.attrs.icon) {
      el.classList.add('mb-icon-only');
      el.setAttribute('aria-label', node.attrs.icon);
    }
    if (node.attrs.selected === 'true') {
      el.classList.add('mb-selected');
      el.setAttribute('aria-pressed', 'true');
    }
    if (node.attrs.disabled === 'true') {
      el.disabled = true;
      el.setAttribute('aria-disabled', 'true');
    }
    if (node.to !== null || node.toggle !== null) el.classList.add('mb-button-navigates');
    this._listen(el, 'click', (event) => {
      if (el.disabled) return;
      this._emit(node, 'click', event);
    });
    return el;
  }

  _createToolbar(node) {
    const doc = this.document;
    const el = doc.createElement('div');
    el.className = 'mb-toolbar';
    el.setAttribute('role', 'toolbar');
    if (node.attrs.title !== undefined) {
      const title = doc.createElement('span');
      title.className = 'mb-toolbar-title';
      title.textContent = node.attrs.title;
      el.appendChild(title);
    }
    for (const child of node.children ?? []) {
      if (child.type === 'text') {
        const text = doc.createElement('span');
        text.className = 'mb-toolbar-text';
        text.textContent = child.value;
        el.appendChild(text);
      } else {
        el.appendChild(this._createElement(child));
      }
    }
    return el;
  }

  _createTextInput(node, isTextarea) {
    const doc = this.document;
    const el = doc.createElement(isTextarea ? 'textarea' : 'input');
    if (!isTextarea) el.type = 'text';
    el.className = isTextarea ? 'mb-textarea' : 'mb-input';
    if (isTextarea) el.rows = node.attrs.rows !== undefined ? Number(node.attrs.rows) : 3;
    el.value = node.value ?? '';
    if (node.attrs.placeholder !== undefined) el.placeholder = node.attrs.placeholder;
    // Smooth text input motion is the shared default for every tool (mosaicboard
    // v5): the gliding caret is attached unless the app writes caret="native".
    // The proxy is a fixed overlay outside the field (see caret.js), so making
    // it the default inserts no wrapper and cannot shift any layout. The
    // focus underline / fill transitions live in web/style.css.
    el._mbCaretMode = node.attrs.caret === 'native' ? 'native' : 'smooth';
    this._listen(el, 'input', () => {
      if (this.callbacks?.onInput) this.callbacks.onInput(node, el.value);
    });
    if (node.changeHandler !== null) {
      this._listen(el, 'change', () => {
        if (this.callbacks?.onEvent) this.callbacks.onEvent(node, 'change');
      });
    }
    return el;
  }

  /**
   * Attaches the gliding caret once the field is in the document. Every
   * <input>/<textarea> gets it by default; `caret="native"` leaves the
   * browser caret untouched.
   */
  _attachCarets() {
    for (const [node, el] of this.nodeMap) {
      if ((node.tag !== 'input' && node.tag !== 'textarea') || el._mbCaretMode !== 'smooth') continue;
      if (this._caretHandles.has(node)) continue;
      try {
        this._caretHandles.set(node, attachSmoothCaret(el, { document: this.document }));
      } catch {
        // A caret proxy is an enhancement: a measurement failure keeps the
        // native caret instead of breaking the field.
        el._mbCaretMode = 'native';
        el.style.caretColor = '';
      }
    }
  }

  _detachCarets() {
    for (const handle of this._caretHandles.values()) {
      try { handle.destroy(); } catch { /* ignore */ }
    }
    this._caretHandles.clear();
  }

  // --- inputs & controls ------------------------------------------------------------

  _createCheckbox(node) {
    const doc = this.document;
    const el = doc.createElement('label');
    el.className = 'mb-checkbox';

    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.className = 'mb-checkbox-input';
    input.checked = node.value === true;
    el.appendChild(input);

    const box = doc.createElement('span');
    box.className = 'mb-checkbox-box';
    box.setAttribute('aria-hidden', 'true');
    const mark = doc.createElementNS(SVG_NS, 'svg');
    mark.setAttribute('viewBox', '0 0 24 24');
    mark.setAttribute('class', 'mb-checkbox-mark');
    mark.setAttribute('aria-hidden', 'true');
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', ICON.check);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '2.6');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    mark.appendChild(path);
    box.appendChild(mark);
    el.appendChild(box);
    el._mbCheckPath = path;
    el._mbInput = input;

    const labelText = textOf(node);
    if (labelText.length > 0) {
      const span = doc.createElement('span');
      span.className = 'mb-label';
      span.textContent = labelText;
      el.appendChild(span);
    }
    if (node.value === true) {
      el.classList.add('mb-checkbox-on');
      path.style.strokeDashoffset = '0';
    }

    this._listen(input, 'change', (event) => {
      el.classList.toggle('mb-checkbox-on', input.checked);
      this._animateCheck(el, input.checked);
      if (this.callbacks?.onChange) this.callbacks.onChange(node, input.checked, event);
    });
    return el;
  }

  _animateCheck(el, checked) {
    const box = el.querySelector('.mb-checkbox-box');
    if (!box) return;
    if (checked) {
      // Exactly one animation draws the mark (drawCheck) and one scales the
      // box. The stylesheet keeps the static end state, so nothing re-draws.
      drawCheck(el._mbCheckPath);
      animate(box, [
        { transform: 'scale(0.86)' },
        { transform: 'scale(1)' },
      ], { duration: DURATION.control, easing: EASING.spring });
    } else {
      animate(box, [
        { transform: 'scale(1)' },
        { transform: 'scale(0.9)' },
        { transform: 'scale(1)' },
      ], { duration: DURATION.fast + 40, easing: EASING.standard });
    }
  }

  _createSwitch(node) {
    const doc = this.document;
    const el = doc.createElement('label');
    el.className = 'mb-switch';
    const input = doc.createElement('input');
    input.type = 'checkbox';
    input.className = 'mb-switch-input';
    input.checked = node.value === true;
    el.appendChild(input);
    const track = doc.createElement('span');
    track.className = 'mb-switch-track';
    track.setAttribute('aria-hidden', 'true');
    const handle = doc.createElement('span');
    handle.className = 'mb-switch-handle';
    track.appendChild(handle);
    el.appendChild(track);
    el._mbInput = input;
    el._mbHandle = handle;
    if (input.checked) el.classList.add('mb-switch-on');

    const labelText = textOf(node);
    if (labelText.length > 0) {
      const span = doc.createElement('span');
      span.className = 'mb-label';
      span.textContent = labelText;
      el.appendChild(span);
    }
    this._listen(input, 'change', (event) => {
      el.classList.toggle('mb-switch-on', input.checked);
      // The knob glides on its own CSS transition (position + size); adding a
      // WAAPI transform here would fight that transition and snap.
      if (this.callbacks?.onChange) this.callbacks.onChange(node, input.checked, event);
    });
    return el;
  }

  _createRadioGroup(node) {
    const doc = this.document;
    const el = doc.createElement('div');
    el.className = 'mb-radio-group';
    el.setAttribute('role', 'radiogroup');
    const name = `mb-radio-${node.uid ?? Math.random().toString(36).slice(2)}`;
    el._mbRadios = [];
    for (const child of elementChildren(node)) {
      if (child.tag !== 'radio') continue;
      const label = doc.createElement('label');
      label.className = 'mb-radio';
      label.setAttribute('data-mb-component', 'radio');
      label.setAttribute('data-mb-value', child.attrs.value);
      const input = doc.createElement('input');
      input.type = 'radio';
      input.className = 'mb-radio-input';
      input.name = name;
      input.value = child.attrs.value;
      const checked = String(node.value) === String(child.attrs.value);
      input.checked = checked;
      label.classList.toggle('mb-radio-on', checked);
      label.appendChild(input);
      const circle = doc.createElement('span');
      circle.className = 'mb-radio-circle';
      circle.setAttribute('aria-hidden', 'true');
      const dot = doc.createElement('span');
      dot.className = 'mb-radio-dot';
      circle.appendChild(dot);
      label.appendChild(circle);
      const text = textOf(child);
      const span = doc.createElement('span');
      span.className = 'mb-label';
      span.textContent = text.length > 0 ? text : child.attrs.value;
      label.appendChild(span);
      label._mbDot = dot;
      this._listen(input, 'change', (event) => {
        if (!input.checked) return;
        for (const other of el._mbRadios) other.label.classList.toggle('mb-radio-on', other.input.checked);
        pop(dot, { from: 0.3, duration: DURATION.fast });
        if (this.callbacks?.onChange) this.callbacks.onChange(node, input.value, event);
      });
      el._mbRadios.push({ label, input, value: child.attrs.value });
      el.appendChild(label);
    }
    return el;
  }

  _createSelect(node) {
    const doc = this.document;
    const el = doc.createElement('div');
    el.className = 'mb-select';
    el.setAttribute('role', 'combobox');
    el.setAttribute('aria-haspopup', 'listbox');
    el.setAttribute('aria-expanded', 'false');
    el.tabIndex = 0;
    el._mbOptions = elementChildren(node)
      .filter((child) => child.tag === 'option')
      .map((child) => ({ value: child.attrs.value, label: textOf(child), node: child }));
    el._mbValue = node.value ?? '';

    const value = doc.createElement('span');
    value.className = 'mb-select-value';
    value.textContent = this._optionLabel(el, node.value ?? '');
    el.appendChild(value);
    const chevron = svgIcon(doc, ICON.chevronDown, { className: 'mb-icon mb-select-chevron' });
    el.appendChild(chevron);
    el._mbValueEl = value;

    this._listen(el, 'click', () => {
      this._toggleSelectMenu(node, el);
    });
    this._listen(el, 'keydown', (event) => {
      if (this._openSelect && this._openSelect.trigger === el) {
        this._handleSelectKey(event, node, el);
        return;
      }
      if (['Enter', ' ', 'Spacebar', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault();
        this._openSelectMenu(node, el);
        if (event.key === 'ArrowUp') this._moveSelectActive(el, -1);
      }
    });
    return el;
  }

  _optionLabel(trigger, value) {
    const option = (trigger._mbOptions ?? []).find((entry) => String(entry.value) === String(value));
    return option ? option.label : String(value ?? '');
  }

  _setSelectValue(node, el, value) {
    const next = String(value ?? '');
    if (String(el._mbValue) === next && el._mbValueEl.textContent === this._optionLabel(el, next)) return;
    el._mbValue = next;
    changeText(el._mbValueEl, this._optionLabel(el, next));
    if (this._openSelect && this._openSelect.trigger === el) this._highlightSelect(el);
  }

  _toggleSelectMenu(node, el) {
    if (this._openSelect && this._openSelect.trigger === el) this._closeSelectMenu();
    else this._openSelectMenu(node, el);
  }

  _openSelectMenu(node, el) {
    if (this._openSelect) this._closeSelectMenu();
    const doc = this.document;
    const menu = doc.createElement('div');
    menu.className = 'mb-menu';
    menu.setAttribute('role', 'listbox');
    applyTheme(menu, this.currentTheme);
    const items = [];
    (el._mbOptions ?? []).forEach((option, index) => {
      const item = doc.createElement('div');
      item.className = 'mb-menu-item';
      item.setAttribute('role', 'option');
      item.setAttribute('data-mb-component', 'option');
      item.setAttribute('data-mb-value', option.value);
      item.setAttribute('id', `${node.uid ?? 'select'}-option-${index}`);
      item.tabIndex = -1;
      const itemLabel = doc.createElement('span');
      itemLabel.className = 'mb-menu-label';
      itemLabel.textContent = option.label;
      item.appendChild(itemLabel);
      // Material 3 marks the selected item with a trailing check mark.
      const check = doc.createElement('span');
      check.className = 'mb-menu-check';
      check.setAttribute('aria-hidden', 'true');
      check.appendChild(svgIcon(doc, ICON.check, { className: 'mb-icon' }));
      item.appendChild(check);
      item._mbActive = false;
      this._listen(item, 'click', () => this._chooseSelectOption(node, el, option.value));
      this._listen(item, 'mousemove', () => this._setSelectActive(el, index, false));
      items.push(item);
      menu.appendChild(item);
    });
    const rect = el.getBoundingClientRect();
    // The menu shell has no padding now: each row is the full menu width.
    const itemHeight = 48;
    const estimated = Math.min(items.length * itemHeight, 360);
    const below = rect.bottom + estimated + 12 <= (globalThis.innerHeight ?? 768);
    menu.style.minWidth = `${Math.max(rect.width, 200)}px`;
    if (below) menu.style.top = `${rect.bottom + 6}px`;
    else menu.style.top = `${Math.max(8, rect.top - 6 - estimated)}px`;
    menu.style.left = `${Math.min(rect.left, (globalThis.innerWidth ?? 1024) - Math.max(rect.width, 200) - 12)}px`;

    this._track(menu);
    doc.body.appendChild(menu);
    const animation = animate(menu, [
      { opacity: 0, transform: 'scale(0.92) translateY(-6px)' },
      { opacity: 1, transform: 'none' },
    ], { duration: DURATION.menu, easing: EASING.emphasizedIn });
    if (!animation) menu.style.opacity = '1';

    this._openSelect = { trigger: el, node, menu, items, active: -1 };
    el.setAttribute('aria-expanded', 'true');
    el.classList.add('mb-select-open');
    this._highlightSelect(el);
    const selectedIndex = (el._mbOptions ?? []).findIndex((option) => String(option.value) === String(el._mbValue));
    // The selection is shown by the check mark only; no row is painted as
    // "active" until the pointer moves or a key is pressed.
    this._setSelectActive(el, selectedIndex >= 0 ? selectedIndex : 0, false, false);

    const onPointerDown = (event) => {
      if (menu.contains(event.target) || el.contains(event.target)) return;
      this._closeSelectMenu();
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        this._closeSelectMenu();
        el.focus();
      }
    };
    this._listenSelectBody('pointerdown', onPointerDown, true);
    this._listenSelectBody('keydown', onKey, true);
  }

  _highlightSelect(trigger) {
    const open = this._openSelect;
    if (!open || open.trigger !== trigger) return;
    open.items.forEach((item, index) => {
      const selected = item.getAttribute('data-mb-value') === String(trigger._mbValue);
      item.setAttribute('aria-selected', selected ? 'true' : 'false');
      item.classList.toggle('mb-menu-item-selected', selected);
      item.querySelector('.mb-menu-check')?.setAttribute('aria-hidden', selected ? 'false' : 'true');
      void index;
    });
  }

  _setSelectActive(trigger, index, scroll, visual = true) {
    const open = this._openSelect;
    if (!open || open.trigger !== trigger) return;
    const clamped = Math.max(0, Math.min(open.items.length - 1, index));
    open.active = clamped;
    open.items.forEach((item, i) => {
      item.classList.toggle('mb-menu-item-active', visual && i === clamped);
    });
    trigger.setAttribute('aria-activedescendant', open.items[clamped]?.id ?? '');
    if (scroll) open.items[clamped]?.scrollIntoView({ block: 'nearest' });
  }

  _moveSelectActive(trigger, delta) {
    const open = this._openSelect;
    if (!open || open.trigger !== trigger) return;
    this._setSelectActive(trigger, open.active + delta, true);
  }

  _handleSelectKey(event, node, el) {
    const open = this._openSelect;
    if (!open) return;
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        this._moveSelectActive(el, 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        this._moveSelectActive(el, -1);
        break;
      case 'Home':
        event.preventDefault();
        this._setSelectActive(el, 0, true);
        break;
      case 'End':
        event.preventDefault();
        this._setSelectActive(el, open.items.length - 1, true);
        break;
      case 'Enter':
      case ' ':
      case 'Spacebar': {
        event.preventDefault();
        const item = open.items[open.active];
        if (item) this._chooseSelectOption(node, el, item.getAttribute('data-mb-value'));
        break;
      }
      case 'Tab':
        this._closeSelectMenu();
        break;
      default:
        break;
    }
  }

  _chooseSelectOption(node, el, value) {
    this._closeSelectMenu();
    el.focus();
    const next = String(value);
    this._setSelectValue(node, el, next);
    if (this.callbacks?.onChange) this.callbacks.onChange(node, next);
  }

  _closeSelectMenu() {
    const open = this._openSelect;
    if (!open) return;
    this._openSelect = null;
    open.trigger.setAttribute('aria-expanded', 'false');
    open.trigger.removeAttribute('aria-activedescendant');
    open.trigger.classList.remove('mb-select-open');
    for (const { el, type, listener, options } of this._selectBodyListeners) {
      el.removeEventListener(type, listener, options);
    }
    this._selectBodyListeners = [];
    const menu = open.menu;
    const animation = animate(menu, [
      { opacity: 1, transform: 'none' },
      { opacity: 0, transform: 'scale(0.94)' },
    ], { duration: DURATION.fast + 40, easing: EASING.close });
    finished(animation).then(() => {
      menu.remove();
      this._transient.delete(menu);
    });
  }

  /** True when a <progress> should show an endless loading animation. */
  _isProgressIndeterminate(node) {
    if (node.attrs?.indeterminate === 'true') return true;
    // `<progress variant="linear"/>` without a value is the linear loading loop.
    return node.attrs?.variant === 'linear' && node.attrs?.value === undefined;
  }

  _createProgress(node) {
    const doc = this.document;
    const el = doc.createElement('div');
    el.className = 'mb-progress';
    el.setAttribute('role', 'progressbar');
    el.setAttribute('aria-valuemin', '0');
    el.setAttribute('aria-valuemax', String(node.attrs.max !== undefined ? Number(node.attrs.max) : 100));
    const variant = node.attrs.variant === 'linear' ? 'linear' : 'circular';
    const indeterminate = this._isProgressIndeterminate(node);
    if (variant === 'linear') el.classList.add('mb-progress-linear');
    if (indeterminate) {
      el.classList.add('mb-progress-indeterminate');
      el.setAttribute('aria-busy', 'true');
      if (variant === 'linear') {
        // Horizontal loading loop: a pill sliding across the track.
        el.classList.add('mb-progress-linear-indeterminate');
        const track = doc.createElement('div');
        track.className = 'mb-progress-track mb-progress-linear-track';
        const bar = doc.createElement('div');
        bar.className = 'mb-progress-linear-bar';
        track.appendChild(bar);
        el.appendChild(track);
      } else {
        // Material snake spinner: an SVG arc that grows/shrinks (stroke-dasharray)
        // while the ring rotates, never a plain border rotation.
        const svg = doc.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('class', 'mb-progress-spinner');
        svg.setAttribute('viewBox', '0 0 48 48');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        const track = doc.createElementNS(SVG_NS, 'circle');
        track.setAttribute('class', 'mb-spinner-track');
        track.setAttribute('cx', '24');
        track.setAttribute('cy', '24');
        track.setAttribute('r', '16');
        svg.appendChild(track);
        const arc = doc.createElementNS(SVG_NS, 'circle');
        arc.setAttribute('class', 'mb-spinner-arc');
        arc.setAttribute('cx', '24');
        arc.setAttribute('cy', '24');
        arc.setAttribute('r', '16');
        svg.appendChild(arc);
        el.appendChild(svg);
      }
    } else {
      const track = doc.createElement('div');
      track.className = 'mb-progress-track';
      const bar = doc.createElement('div');
      bar.className = 'mb-progress-bar';
      track.appendChild(bar);
      el.appendChild(track);
      el.setAttribute('aria-valuenow', String(node.value ?? 0));
      bar.style.width = `${this._progressPercent(node)}%`;
    }
    return el;
  }

  _progressPercent(node) {
    const max = node.attrs?.max !== undefined ? Number(node.attrs.max) : 100;
    const value = typeof node.value === 'number' ? node.value : Number(node.value ?? 0);
    if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(100, (value / max) * 100));
  }

  // --- expressive widgets -------------------------------------------------------------

  _createListItem(node) {
    const doc = this.document;
    const el = doc.createElement('div');
    el.className = 'mb-list-item';
    const interactive = node.handler !== null || node.to !== null || node.toggle !== null;
    if (interactive) el.classList.add('mb-list-item-interactive');
    if (node.attrs.value !== undefined) el.dataset.mbKey = node.attrs.value;
    if (node.attrs.icon) el.appendChild(this._iconSpan(node.attrs.icon, 'mb-list-item-icon'));
    const label = doc.createElement('span');
    label.className = 'mb-label mb-list-item-label';
    label.textContent = node.value ?? '';
    el.appendChild(label);
    const trailing = doc.createElement('span');
    trailing.className = 'mb-list-item-trailing';
    for (const child of elementChildren(node)) trailing.appendChild(this._createElement(child));
    if (trailing.childNodes.length > 0) {
      el.appendChild(trailing);
      el.classList.add('mb-list-item-rich');
    } else if (interactive) {
      // A chevron promises navigation; a static row must not show one.
      el.appendChild(svgIcon(doc, ICON.chevronRight, { className: 'mb-icon mb-list-item-chevron' }));
    }
    if (interactive) this._interactive(el, node, { role: 'button' });
    return el;
  }

  _createAccordionItem(node) {
    const doc = this.document;
    const el = doc.createElement('div');
    el.className = 'mb-accordion-item';
    const open = node.visible !== false;
    el.dataset.open = String(open);
    if (!open) el.classList.add('mb-collapsed');

    const header = doc.createElement('button');
    header.type = 'button';
    header.className = 'mb-accordion-header';
    header.setAttribute('aria-expanded', String(open));
    const title = doc.createElement('span');
    title.className = 'mb-accordion-title';
    title.textContent = node.attrs.title ?? '';
    header.appendChild(title);
    const chevron = svgIcon(doc, ICON.chevronDown, { className: 'mb-icon mb-accordion-chevron' });
    header.appendChild(chevron);

    const body = doc.createElement('div');
    body.className = 'mb-accordion-body';
    body.setAttribute('role', 'region');
    if (!open) body.hidden = true;
    const content = doc.createElement('div');
    content.className = 'mb-accordion-content';
    for (const child of elementChildren(node)) content.appendChild(this._createElement(child));
    body.appendChild(content);
    el._mbBody = body;
    el._mbContent = content;
    el._mbHeader = header;

    this._listen(header, 'click', (event) => {
      const next = el.dataset.open !== 'true';
      // A bound accordion is driven by the state subscription so that every
      // bound element agrees; an unbound one animates right here.
      if (node.bind !== null) {
        if (this.callbacks?.onChange) this.callbacks.onChange(node, next, event);
        return;
      }
      this._applyCollapsible(node, el, next);
      if (this.callbacks?.onChange) this.callbacks.onChange(node, next, event);
    });

    el.appendChild(header);
    el.appendChild(body);
    return el;
  }

  _createSidebar(node) {
    const doc = this.document;
    const el = doc.createElement('div');
    el.className = 'mb-sidebar';
    const open = node.visible === true;
    el.dataset.open = String(open);
    if (open) el.classList.add('mb-sidebar-open');

    const scrim = doc.createElement('div');
    scrim.className = 'mb-sidebar-scrim';
    scrim.setAttribute('aria-hidden', 'true');
    el.appendChild(scrim);

    const panel = doc.createElement('aside');
    panel.className = 'mb-sidebar-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.tabIndex = -1;
    if (node.attrs.width !== undefined) panel.style.width = `${node.attrs.width}px`;
    const content = doc.createElement('div');
    content.className = 'mb-sidebar-content';
    for (const child of elementChildren(node)) content.appendChild(this._createElement(child));
    panel.appendChild(content);
    el.appendChild(panel);
    el._mbPanel = panel;
    el._mbScrim = scrim;

    const requestClose = (event) => {
      if (el.dataset.open !== 'true') return;
      if (node.bind !== null) {
        if (this.callbacks?.onChange) this.callbacks.onChange(node, false, event);
      } else {
        this._applyCollapsible(node, el, false);
        if (this.callbacks?.onChange) this.callbacks.onChange(node, false, event);
      }
    };
    this._listen(scrim, 'click', requestClose);
    this._listen(panel, 'keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        requestClose(event);
      }
    });
    panel.setAttribute('aria-hidden', String(!open));
    panel.inert = !open;
    if (open) {
      window.requestAnimationFrame(() => {
        try { panel.focus({ preventScroll: true }); } catch { /* ignore */ }
      });
    }
    return el;
  }

  _createBottomSheet(node) {
    const doc = this.document;
    const el = doc.createElement('div');
    el.className = 'mb-bottom-sheet';
    const open = node.visible === true;
    el.dataset.open = String(open);
    if (open) el.classList.add('mb-sheet-open');

    const scrim = doc.createElement('div');
    scrim.className = 'mb-sheet-scrim';
    scrim.setAttribute('aria-hidden', 'true');
    el.appendChild(scrim);

    const panel = doc.createElement('section');
    panel.className = 'mb-sheet-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.tabIndex = -1;
    if (node.attrs.width !== undefined) panel.style.maxWidth = `${node.attrs.width}px`;

    const handle = doc.createElement('div');
    handle.className = 'mb-sheet-handle';
    handle.setAttribute('aria-hidden', 'true');
    panel.appendChild(handle);
    if (node.attrs.title !== undefined) {
      const title = doc.createElement('h2');
      title.className = 'mb-sheet-title';
      title.textContent = node.attrs.title;
      panel.appendChild(title);
    }
    const content = doc.createElement('div');
    content.className = 'mb-sheet-content';
    for (const child of elementChildren(node)) content.appendChild(this._createElement(child));
    panel.appendChild(content);
    el.appendChild(panel);
    el._mbPanel = panel;
    el._mbScrim = scrim;
    el._mbContent = content;

    const requestClose = (event) => {
      if (el.dataset.open !== 'true') return;
      if (node.bind !== null) {
        if (this.callbacks?.onChange) this.callbacks.onChange(node, false, event);
      } else {
        this._applyCollapsible(node, el, false);
        if (this.callbacks?.onChange) this.callbacks.onChange(node, false, event);
      }
    };
    this._listen(scrim, 'click', requestClose);
    this._listen(panel, 'keydown', (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        requestClose(event);
      }
    });
    panel.setAttribute('aria-hidden', String(!open));
    panel.inert = !open;
    if (open) {
      window.requestAnimationFrame(() => {
        try { panel.focus({ preventScroll: true }); } catch { /* ignore */ }
      });
    }
    return el;
  }

  _createBottomNav(node) {
    const doc = this.document;
    const el = doc.createElement('nav');
    el.className = 'mb-bottom-nav';
    el.setAttribute('role', 'tablist');
    el._mbItems = [];
    for (const child of elementChildren(node)) {
      if (child.tag !== 'bottom-nav-item') continue;
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'mb-bottom-nav-item';
      button.setAttribute('role', 'tab');
      button.setAttribute('data-mb-component', 'bottom-nav-item');
      button.setAttribute('data-mb-value', child.attrs.value);
      if (child.uid) button.setAttribute('data-mb-uid', child.uid);
      if (child.id) {
        button.setAttribute('data-mb-id', child.id);
        this._idNodes.set(child.id, child);
      }
      const indicator = doc.createElement('span');
      indicator.className = 'mb-bottom-nav-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      const icon = this._iconSpan(child.attrs.icon, 'mb-bottom-nav-icon');
      const label = doc.createElement('span');
      label.className = 'mb-label mb-bottom-nav-label';
      label.textContent = textOf(child) || child.attrs.label;
      button.appendChild(indicator);
      button.appendChild(icon);
      button.appendChild(label);
      this.nodeMap.set(child, button);
      el._mbItems.push({ node: child, el: button, value: child.attrs.value });
      this._listen(button, 'click', (event) => {
        this._selectNavItem(node, el, child.attrs.value, { notify: true });
        // A tab-like entry without a screen or handler only moves the selector.
        if (child.handler !== null || child.to !== null) this._emit(child, 'click', event);
      });
      el.appendChild(button);
    }
    el._mbNode = node;
    this._applyNavSelection(node, el, node.value ?? '');
    return el;
  }

  _applyNavSelection(node, el, value) {
    const target = String(value ?? '');
    let active = null;
    for (const entry of el._mbItems ?? []) {
      const selected = String(entry.value) === target;
      entry.el.setAttribute('aria-selected', String(selected));
      entry.el.classList.toggle('mb-bottom-nav-active', selected);
      if (selected) active = entry;
    }
    if (!active && el._mbItems?.length) {
      active = el._mbItems[0];
      active.el.setAttribute('aria-selected', 'true');
      active.el.classList.add('mb-bottom-nav-active');
    }
    el._mbActive = active;
    void node;
  }

  _selectNavItem(node, el, value, { notify = false } = {}) {
    if (String(el._mbActive?.value ?? '') === String(value)) return;
    this._applyNavSelection(node, el, value);
    if (notify && this.callbacks?.onChange) this.callbacks.onChange(node, String(value));
  }

  _createChatBubble(node) {
    const doc = this.document;
    const side = node.attrs.side ?? 'received';
    const row = doc.createElement('div');
    row.className = `mb-chat-row mb-chat-row-${side}`;
    const bubble = doc.createElement('div');
    bubble.className = 'mb-chat-bubble';
    if (node.attrs.author !== undefined) {
      const author = doc.createElement('span');
      author.className = 'mb-chat-author';
      author.textContent = node.attrs.author;
      bubble.appendChild(author);
    }
    const label = doc.createElement('span');
    label.className = 'mb-label mb-chat-text';
    label.textContent = node.value ?? '';
    bubble.appendChild(label);
    for (const child of elementChildren(node)) bubble.appendChild(this._createElement(child));
    if (node.attrs.time !== undefined) {
      const time = doc.createElement('span');
      time.className = 'mb-chat-time';
      time.textContent = node.attrs.time;
      bubble.appendChild(time);
    }
    row.appendChild(bubble);
    return row;
  }

  // --- sortable lists -----------------------------------------------------------------

  _listRows(el) {
    return [...el.children].filter((child) => child.classList?.contains('mb-list-item'));
  }

  _rowKey(row) {
    if (row.dataset.mbKey) return row.dataset.mbKey;
    const label = row.querySelector('.mb-list-item-label');
    return (label?.textContent ?? '').trim();
  }

  _initSortable(el, node) {
    el.classList.add('mb-list-sortable');
    el.dataset.mbSortable = 'true';
    const doc = this.document;
    const rows = this._listRows(el);
    for (const row of rows) {
      row.tabIndex = 0;
      row.setAttribute('aria-roledescription', 'sortable row');
      if (!row.querySelector('.mb-drag-handle')) {
        const handle = this._iconSpan('drag', 'mb-drag-handle');
        row.insertBefore(handle, row.firstChild);
      }
    }

    const commit = () => this._commitListOrder(node, el);

    this._listen(el, 'keydown', (event) => {
      if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
      const row = event.target.closest('.mb-list-item');
      if (!row || row.parentNode !== el) return;
      const list = this._listRows(el);
      const index = list.indexOf(row);
      const next = event.key === 'ArrowUp' ? index - 1 : index + 1;
      if (next < 0 || next >= list.length) return;
      event.preventDefault();
      const anchor = event.key === 'ArrowUp' ? list[next] : list[next].nextSibling;
      el.insertBefore(row, anchor);
      row.focus();
      commit();
    });

    let stopDrag = null;
    const cleanup = () => {
      if (stopDrag) stopDrag();
      stopDrag = null;
    };
    this._sortableHandles.push({ cleanup, node });

    this._listen(el, 'pointerdown', (event) => {
      if (event.button !== 0) return;
      const row = event.target.closest('.mb-list-item');
      if (!row || row.parentNode !== el) return;
      if (event.target.closest('button, a, input, textarea, select')) return;
      const startY = event.clientY;
      const pointerId = event.pointerId;
      let dragging = false;

      const onMove = (moveEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        const dy = moveEvent.clientY - startY;
        if (!dragging) {
          if (Math.abs(dy) < 6) return;
          dragging = true;
          el.classList.add('mb-list-dragging');
          row.classList.add('mb-list-item-dragging');
          // A drag must not leave a text selection behind.
          try { doc.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
          try { row.setPointerCapture(pointerId); } catch { /* ignore */ }
        }
        moveEvent.preventDefault();
        const over = this._listRows(el).find((other) => {
          if (other === row) return false;
          const rect = other.getBoundingClientRect();
          return moveEvent.clientY >= rect.top && moveEvent.clientY <= rect.bottom;
        });
        if (!over) return;
        const rect = over.getBoundingClientRect();
        const after = moveEvent.clientY > rect.top + rect.height / 2;
        el.insertBefore(row, after ? over.nextSibling : over);
      };

      const onUp = () => {
        doc.removeEventListener('pointermove', onMove);
        doc.removeEventListener('pointerup', onUp);
        doc.removeEventListener('pointercancel', onUp);
        stopDrag = null;
        if (!dragging) return;
        el.classList.remove('mb-list-dragging');
        row.classList.remove('mb-list-item-dragging');
        // Swallow the click that follows a drag so a draggable row does not
        // also navigate when the user only reordered it.
        const swallow = (clickEvent) => {
          clickEvent.stopPropagation();
          clickEvent.preventDefault();
        };
        el.addEventListener('click', swallow, { capture: true, once: true });
        window.setTimeout(() => el.removeEventListener('click', swallow, true), 320);
        commit();
      };

      stopDrag = () => {
        doc.removeEventListener('pointermove', onMove);
        doc.removeEventListener('pointerup', onUp);
        doc.removeEventListener('pointercancel', onUp);
      };
      doc.addEventListener('pointermove', onMove, { passive: false });
      doc.addEventListener('pointerup', onUp);
      doc.addEventListener('pointercancel', onUp);
    });
  }

  /** Reports the row order as a comma-separated list of row keys. */
  _commitListOrder(node, el) {
    const order = this._listRows(el).map((row) => this._rowKey(row)).join(',');
    if (node.value === order) return;
    if (this.callbacks?.onChange) this.callbacks.onChange(node, order);
  }

  /** Reorders the rows to match a bound value (e.g. restored from Storage). */
  _applyListOrder(el, value) {
    const keys = String(value ?? '').split(',').map((key) => key.trim()).filter((key) => key.length > 0);
    if (keys.length === 0) return;
    const rows = this._listRows(el);
    if (keys.length !== rows.length) return;
    const byKey = new Map(rows.map((row) => [this._rowKey(row), row]));
    const fragment = this.document.createDocumentFragment();
    for (const key of keys) {
      const row = byKey.get(key);
      if (!row) return;
      fragment.appendChild(row);
      byKey.delete(key);
    }
    el.appendChild(fragment);
  }

  _createFab(node) {
    const doc = this.document;
    const host = doc.createElement('div');
    host.className = 'mb-fab-host';
    const actions = elementChildren(node).filter((child) => child.tag === 'fab-action');
    const labelText = textOf(node);

    if (actions.length > 0) {
      const actionList = doc.createElement('div');
      actionList.className = 'mb-fab-actions';
      actionList.hidden = true;
      for (const action of actions) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'mb-fab-action';
        button.setAttribute('data-mb-component', 'fab-action');
        if (action.uid) button.setAttribute('data-mb-uid', action.uid);
        if (action.id) button.setAttribute('data-mb-id', action.id);
        if (action.attrs.icon) button.appendChild(this._iconSpan(action.attrs.icon));
        const label = doc.createElement('span');
        label.className = 'mb-label';
        label.textContent = action.attrs.label ?? '';
        button.appendChild(label);
        this._listen(button, 'click', (event) => {
          this._setFabOpen(host, false);
          this._emit(action, 'click', event);
        });
        actionList.appendChild(button);
        this.nodeMap.set(action, button);
      }
      host.appendChild(actionList);
      host._mbActions = actionList;
    }

    const main = doc.createElement('button');
    main.type = 'button';
    main.className = 'mb-fab';
    if (labelText.length > 0) {
      main.classList.add('mb-fab-extended');
      const label = doc.createElement('span');
      label.className = 'mb-label';
      label.textContent = labelText;
      main.appendChild(label);
    } else if (node.attrs.icon) {
      main.appendChild(this._iconSpan(node.attrs.icon));
      main.setAttribute('aria-label', node.attrs.icon);
    } else {
      main.appendChild(svgIcon(doc, actions.length > 0 ? ICON.plus : ICON.plus, { className: 'mb-icon' }));
    }
    host._mbMain = main;
    this._listen(main, 'click', (event) => {
      if (actions.length > 0) {
        this._setFabOpen(host, host.dataset.open !== 'true');
        return;
      }
      this._emit(node, 'click', event);
    });
    host.appendChild(main);
    host.dataset.open = 'false';
    this._listen(host.ownerDocument, 'keydown', (event) => {
      if (event.key === 'Escape' && host.dataset.open === 'true') this._setFabOpen(host, false);
    });
    this.nodeMap.set(node, host);
    this.nodeMap.set(node, main);
    return host;
  }

  _setFabOpen(host, open) {
    if (!host || host.dataset.open === String(open)) return;
    host.dataset.open = String(open);
    host.classList.toggle('mb-fab-open', open);
    const actions = host._mbActions;
    if (!actions) return;
    if (open) {
      actions.hidden = false;
      stagger(actions.querySelectorAll('.mb-fab-action'), () => {});
    } else {
      const animation = animate(actions, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(8px)' }], {
        duration: DURATION.fast,
        easing: EASING.standard,
      });
      finished(animation).then(() => {
        if (host.dataset.open !== 'true') actions.hidden = true;
      });
      if (!animation) actions.hidden = true;
    }
  }

  _createTabs(node) {
    const doc = this.document;
    const el = doc.createElement('div');
    el.className = 'mb-tabs';
    el.setAttribute('role', 'tablist');
    const indicator = doc.createElement('span');
    indicator.className = 'mb-tab-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    el._mbTabs = [];
    for (const child of elementChildren(node)) {
      if (child.tag !== 'tab') continue;
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'mb-tab';
      button.setAttribute('role', 'tab');
      button.setAttribute('data-mb-component', 'tab');
      if (child.uid) button.setAttribute('data-mb-uid', child.uid);
      button.setAttribute('data-mb-value', child.attrs.value);
      if (child.attrs.icon) button.appendChild(this._iconSpan(child.attrs.icon));
      const tabLabel = doc.createElement('span');
      tabLabel.className = 'mb-label';
      tabLabel.textContent = textOf(child);
      button.appendChild(tabLabel);
      this.nodeMap.set(child, button);
      el._mbTabs.push({ node: child, el: button, value: child.attrs.value, panel: child.attrs.panel ?? null });
      this._listen(button, 'click', () => {
        this._selectTab(node, el, child.attrs.value, { notify: true });
      });
      this._listen(button, 'keydown', (event) => {
        const index = el._mbTabs.findIndex((entry) => entry.el === button);
        let next = -1;
        if (event.key === 'ArrowRight') next = (index + 1) % el._mbTabs.length;
        else if (event.key === 'ArrowLeft') next = (index - 1 + el._mbTabs.length) % el._mbTabs.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = el._mbTabs.length - 1;
        if (next === -1) return;
        event.preventDefault();
        const target = el._mbTabs[next];
        this._selectTab(node, el, target.value, { notify: true });
        target.el.focus();
      });
      el.appendChild(button);
    }
    el.appendChild(indicator);
    el._mbIndicator = indicator;
    el._mbNode = node;
    this._applyTabSelection(node, el, node.value ?? '');
    window.requestAnimationFrame(() => this._positionTabIndicator(el, false));
    return el;
  }

  _applyTabSelection(node, el, value) {
    const target = String(value ?? '');
    let active = null;
    for (const entry of el._mbTabs ?? []) {
      const selected = String(entry.value) === target;
      entry.el.setAttribute('aria-selected', String(selected));
      entry.el.classList.toggle('mb-tab-active', selected);
      entry.el.tabIndex = selected ? 0 : -1;
      if (selected) active = entry;
    }
    if (!active && el._mbTabs?.length) {
      active = el._mbTabs[0];
      active.el.setAttribute('aria-selected', 'true');
      active.el.classList.add('mb-tab-active');
      active.el.tabIndex = 0;
    }
    el._mbActive = active;
    void node;
  }

  _selectTab(node, el, value, { notify = false } = {}) {
    if (String(el._mbActive?.value ?? '') === String(value)) return;
    this._applyTabSelection(node, el, value);
    this._positionTabIndicator(el, true);
    this._applyTabPanels(el, true);
    if (notify && this.callbacks?.onChange) this.callbacks.onChange(node, String(value));
  }

  /** Shows the selected tab's panel and collapses the others (`<tab panel="id">`). */
  _applyTabPanels(el, animateIt) {
    const active = el._mbActive;
    for (const entry of el._mbTabs ?? []) {
      if (!entry.panel) continue;
      const panelNode = this._idNodes.get(entry.panel);
      const panelEl = panelNode ? this.nodeMap.get(panelNode) : null;
      if (!panelEl) continue;
      const visible = entry === active;
      if (visible) {
        if (panelEl.hidden) {
          panelEl.hidden = false;
          if (animateIt) expand(panelEl);
        }
      } else if (!panelEl.hidden) {
        if (animateIt) collapse(panelEl);
        else panelEl.hidden = true;
      }
    }
  }

  _positionTabIndicator(el, animateIt = true) {
    const indicator = el._mbIndicator;
    const active = el._mbActive?.el;
    if (!indicator || !active) return;
    const left = active.offsetLeft;
    const width = active.offsetWidth;
    if (!animateIt || prefersReducedMotion()) {
      indicator.style.width = `${width}px`;
      indicator.style.transform = `translateX(${left}px)`;
      return;
    }
    animate(indicator, [
      { width: `${indicator.offsetWidth}px`, transform: indicator.style.transform || 'translateX(0)' },
      { width: `${width}px`, transform: `translateX(${left}px)` },
    ], { duration: DURATION.standard, easing: EASING.emphasizedIn });
    indicator.style.width = `${width}px`;
    indicator.style.transform = `translateX(${left}px)`;
  }

  // --- container transform hooks -------------------------------------------------------

  /**
   * Records where the user pressed, so the next screen (or alert) can grow from
   * that exact rectangle. A `transition` attribute on the pressed element wins
   * over the screen/manifest default for this one navigation.
   */
  captureOrigin(node) {
    const el = this.nodeMap.get(node);
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    // Keep the morphing start radius at most half of the pressed long side: a
    // pill button's 999px would otherwise interpolate as an absurd corner.
    this._capPillRadius(el);
    let radius = 16;
    try {
      const computed = globalThis.getComputedStyle ? globalThis.getComputedStyle(el) : null;
      const parsed = computed ? Number.parseFloat(computed.borderTopLeftRadius) : Number.NaN;
      if (Number.isFinite(parsed)) radius = radiusCap(parsed, rect);
    } catch { /* keep default radius */ }
    this._pendingOrigin = {
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      radius,
      transition: node.transition ?? node.attrs?.transition ?? null,
      node,
      el,
    };
  }

  /**
   * Rewrites a pill control's radius to its visual value: the inline value is
   * the computed radius capped at `max(width, height) / 2`. Rendering is
   * unchanged (the browser clamps the same way), but the computed value is now
   * what the container transform should interpolate from.
   */
  _capPillRadius(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') return;
    if (typeof globalThis.getComputedStyle !== 'function') return;
    const computed = globalThis.getComputedStyle(el).borderTopLeftRadius;
    const parsed = Number.parseFloat(computed);
    if (!Number.isFinite(parsed)) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const next = radiusCap(parsed, rect);
    if (Math.abs(next - parsed) < 0.01) return;
    el.style.borderRadius = `${Math.round(next * 100) / 100}px`;
  }

  /** Applies the radius cap to every pill control in a mounted subtree. */
  _capPillRadii(root = this.root) {
    if (!root) return;
    if (typeof root.matches === 'function' && root.matches(PILL_RADIUS_SELECTOR)) this._capPillRadius(root);
    const list = typeof root.querySelectorAll === 'function' ? root.querySelectorAll(PILL_RADIUS_SELECTOR) : [];
    for (const el of list) this._capPillRadius(el);
  }

  /**
   * Clips every painted surface in a subtree to the smooth-corner path.
   *
   * Menus, dialogs and toasts are portaled to <body> after mounting, so the
   * clipper also watches the document for new widgets; calling it here gives the
   * freshly mounted screen its shape before the first paint.
   */
  _applySquircleCorners(root = this.root) {
    if (!root) return;
    if (!this._squircle) {
      this._squircle = new SquircleClipper({ document: this.document, window: globalThis });
    }
    this._squircle.attach(root);
  }

  clearOrigin() {
    this._pendingOrigin = null;
  }

  /** Closing half of a transition when the runtime keeps no old screen. */
  async leaveScreen(direction = 'back') {
    if (!this.root || direction !== 'back') return;
    const origin = this._originStack.pop() ?? null;
    await animateScreenOut(this.root, { mode: this.transitionMode, origin });
  }

  // --- value updates ----------------------------------------------------------------

  _applyValue(node, el, rawValue) {
    switch (node.tag) {
      case 'checkbox': {
        const input = el._mbInput ?? el.querySelector('input');
        if (!input) break;
        const checked = Boolean(rawValue);
        if (input.checked !== checked) {
          input.checked = checked;
          el.classList.toggle('mb-checkbox-on', checked);
          this._animateCheck(el, checked);
        }
        break;
      }
      case 'switch': {
        const input = el._mbInput ?? el.querySelector('input');
        if (!input) break;
        const checked = Boolean(rawValue);
        if (input.checked !== checked) {
          input.checked = checked;
          el.classList.toggle('mb-switch-on', checked);
        }
        break;
      }
      case 'slider': {
        const value = String(rawValue ?? 0);
        if (el.value !== value) el.value = value;
        break;
      }
      case 'progress': {
        el.setAttribute('aria-valuenow', String(rawValue ?? 0));
        const bar = el.querySelector('.mb-progress-bar');
        if (bar) bar.style.width = `${this._progressPercent(node)}%`;
        break;
      }
      case 'radio-group': {
        const target = String(rawValue ?? '');
        for (const { label, input, value } of el._mbRadios ?? []) {
          const checked = String(value) === target;
          if (input.checked !== checked) {
            input.checked = checked;
            if (checked) pop(label._mbDot, { from: 0.3, duration: DURATION.fast });
          }
          label.classList.toggle('mb-radio-on', checked);
        }
        break;
      }
      case 'select': {
        this._setSelectValue(node, el, rawValue);
        break;
      }
      case 'tabs': {
        this._selectTab(node, el, rawValue, { notify: false });
        break;
      }
      case 'bottom-nav': {
        this._selectNavItem(node, el, rawValue, { notify: false });
        break;
      }
      case 'list': {
        this._applyListOrder(el, rawValue);
        break;
      }
      case 'accordion-item':
      case 'sidebar':
      case 'bottom-sheet': {
        this._applyCollapsible(node, el, Boolean(rawValue));
        break;
      }
      case 'input':
      case 'textarea': {
        const value = String(rawValue ?? '');
        if (el.value !== value) {
          el.value = value;
          // A programmatic change (clear button, sample, restore) moves the
          // caret too; let the gliding proxy follow it when the field is focused.
          if (this.document.activeElement === el) this._caretHandles.get(node)?.refresh?.();
        }
        break;
      }
      case 'fab':
        break;
      case 'list-item':
      case 'chat-bubble': {
        this._setLabelText(el, rawValue);
        break;
      }
      default: {
        if (el.classList.contains('mb-button') || el.classList.contains('mb-chip')) {
          this._setLabelText(el, rawValue);
        } else {
          changeText(el, String(rawValue ?? ''));
        }
      }
    }
  }

  /** Opens/closes an accordion item or sidebar exactly once per state. */
  _applyCollapsible(node, el, open) {
    if (!el) return;
    if (el.dataset.open === String(open)) return;
    el.dataset.open = String(open);
    if (node.tag === 'accordion-item') {
      el.classList.toggle('mb-collapsed', !open);
      el._mbHeader?.setAttribute('aria-expanded', String(open));
      if (open) expand(el._mbBody, { content: el._mbContent });
      else collapse(el._mbBody, { content: el._mbContent });
      return;
    }
    if (node.tag === 'bottom-sheet') {
      // Sheet: CSS transitions carry the slide, the scrim fade and the closing
      // easing; the class is the single source of the visual state.
      el.classList.toggle('mb-sheet-open', open);
      const sheet = el._mbPanel;
      if (sheet) {
        sheet.setAttribute('aria-hidden', String(!open));
        sheet.inert = !open;
      }
      if (open) {
        try { sheet?.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
      return;
    }
    // Sidebar: CSS transitions carry the slide and the scrim; the class is the
    // single source of the visual state.
    el.classList.toggle('mb-sidebar-open', open);
    const panel = el._mbPanel;
    if (panel) {
      panel.setAttribute('aria-hidden', String(!open));
      panel.inert = !open;
    }
    if (open) {
      try { panel?.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  /** Applies a targeted patch to one element's DOM node. */
  updateElement(node, patch) {
    const el = this.nodeMap.get(node);
    if (!el) throw new Error(`WebRenderer has no DOM node for element ${node.uid}`);
    const hasValue = Object.prototype.hasOwnProperty.call(patch, 'value');
    const hasVisible = Object.prototype.hasOwnProperty.call(patch, 'visible');
    if (node.tag === 'accordion-item' || node.tag === 'sidebar' || node.tag === 'bottom-sheet') {
      if (hasVisible) this._applyCollapsible(node, el, Boolean(patch.visible));
      else if (hasValue) this._applyCollapsible(node, el, Boolean(patch.value));
      return;
    }
    if (hasValue) this._applyValue(node, el, patch.value);
    if (hasVisible) this._toggleVisible(el, patch.visible);
    if (Object.prototype.hasOwnProperty.call(patch, 'attrs')) {
      // Deliberately unsupported: attribute changes are not part of the runtime.
      throw new Error('WebRenderer.updateElement does not support attribute patches');
    }
  }

  _toggleVisible(el, visible) {
    if (visible) {
      el.hidden = false;
      expand(el);
      return;
    }
    collapse(el);
  }

  /**
   * Refreshes DOM strings after a locale switch. The runtime has already
   * translated the node's attributes/text; this pushes the new values into the
   * DOM the node owns (including composite widgets built by their parents).
   */
  updateLocale(node) {
    const el = this.nodeMap.get(node);
    if (!el) return;
    switch (node.tag) {
      case 'window': {
        const title = el.querySelector('.mb-window-title');
        if (title && node.attrs.title !== undefined) title.textContent = node.attrs.title;
        break;
      }
      case 'toolbar': {
        const title = el.querySelector('.mb-toolbar-title');
        if (title && node.attrs.title !== undefined) title.textContent = node.attrs.title;
        const spans = el.querySelectorAll('.mb-toolbar-text');
        let index = 0;
        for (const child of node.children ?? []) {
          if (child.type !== 'text') continue;
          if (spans[index]) spans[index].textContent = child.value;
          index += 1;
        }
        break;
      }
      case 'input':
      case 'textarea': {
        if (node.attrs.placeholder !== undefined) el.placeholder = node.attrs.placeholder;
        break;
      }
      case 'select': {
        const options = elementChildren(node).filter((child) => child.tag === 'option');
        el._mbOptions = options.map((child) => ({
          value: child.attrs.value,
          label: textOf(child),
          node: child,
        }));
        if (el._mbValueEl) el._mbValueEl.textContent = this._optionLabel(el, el._mbValue);
        if (this._openSelect && this._openSelect.trigger === el) {
          this._openSelect.items.forEach((item, index) => {
            const label = item.querySelector('.mb-menu-label');
            if (label && el._mbOptions[index]) label.textContent = el._mbOptions[index].label;
          });
        }
        break;
      }
      case 'tabs': {
        for (const entry of el._mbTabs ?? []) {
          const label = entry.el.querySelector('.mb-label');
          if (label) label.textContent = textOf(entry.node);
        }
        window.requestAnimationFrame(() => this._positionTabIndicator(el, false));
        break;
      }
      case 'bottom-nav': {
        for (const entry of el._mbItems ?? []) {
          const label = entry.el.querySelector('.mb-label');
          if (label) label.textContent = textOf(entry.node) || entry.node.attrs.label || '';
        }
        break;
      }
      case 'bottom-nav-item': {
        const label = el.querySelector('.mb-label');
        if (label) label.textContent = textOf(node) || node.attrs.label || '';
        break;
      }
      case 'radio-group': {
        const radios = elementChildren(node).filter((child) => child.tag === 'radio');
        (el._mbRadios ?? []).forEach((entry, index) => {
          const span = entry.label.querySelector('.mb-label');
          if (!span) return;
          const child = radios[index];
          const text = child ? textOf(child) : '';
          span.textContent = text.length > 0 ? text : entry.value;
        });
        break;
      }
      case 'accordion-item': {
        const title = el.querySelector('.mb-accordion-title');
        if (title && node.attrs.title !== undefined) title.textContent = node.attrs.title;
        break;
      }
      case 'bottom-sheet': {
        const title = el.querySelector('.mb-sheet-title');
        if (title && node.attrs.title !== undefined) title.textContent = node.attrs.title;
        break;
      }
      case 'chat-bubble': {
        const author = el.querySelector('.mb-chat-author');
        if (author && node.attrs.author !== undefined) author.textContent = node.attrs.author;
        const time = el.querySelector('.mb-chat-time');
        if (time && node.attrs.time !== undefined) time.textContent = node.attrs.time;
        this._setLabelText(el, node.value);
        break;
      }
      case 'fab': {
        const label = el.querySelector?.('.mb-label') ?? el._mbMain?.querySelector('.mb-label');
        if (label) label.textContent = textOf(node);
        break;
      }
      case 'fab-action': {
        const label = el.querySelector('.mb-label');
        if (label && node.attrs.label !== undefined) label.textContent = node.attrs.label;
        break;
      }
      case 'checkbox':
      case 'switch': {
        const label = el.querySelector('.mb-label');
        if (label) label.textContent = textOf(node);
        break;
      }
      case 'text':
      case 'badge': {
        if (node.bind === null && node._i18nOrigin) el.textContent = node.value ?? '';
        break;
      }
      case 'button':
      case 'chip':
      case 'list-item': {
        if (node.bind === null && node._i18nOrigin) this._setLabelText(el, node.value);
        break;
      }
      default:
        break;
    }
  }

  // --- dialogs and errors ---------------------------------------------------------------

  /** In-app modal dialog for UI.alert(message). No browser window.alert() is used. */
  showAlert(message) {
    // The rectangle (and mode) belong to the press that asked for the alert.
    const origin = this._pendingOrigin;
    this._alertQueue.push({ message: String(message), origin });
    if (!this.activeDialog) this._showNextDialog();
  }

  /** Geometry that makes the dialog start at the pressed control's size and centre. */
  _dialogGeometry(origin, dialog) {
    const trigger = origin.rect;
    const box = dialog.getBoundingClientRect();
    const dw = Math.max(1, box.width);
    const dh = Math.max(1, box.height);
    const rw = Math.max(1, trigger.width);
    const rh = Math.max(1, trigger.height);
    const scale = clamp(Math.max(rw, rh) / Math.max(dw, dh), 0.05, 1);
    const dx = (trigger.x + rw / 2) - (box.left + dw / 2);
    const dy = (trigger.y + rh / 2) - (box.top + dh / 2);
    const halfW = rw / (2 * scale);
    const halfH = rh / (2 * scale);
    const insets = {
      top: Math.max(0, dh / 2 - halfH),
      right: Math.max(0, dw / 2 - halfW),
      bottom: Math.max(0, dh / 2 - halfH),
      left: Math.max(0, dw / 2 - halfW),
    };
    return {
      scale,
      dx,
      dy,
      transform: `translate(${Math.round(dx * 100) / 100}px, ${Math.round(dy * 100) / 100}px) scale(${Math.round(scale * 10000) / 10000})`,
      clipPath: insetCss(insets, radiusCap(origin.radius ?? 16, { width: rw, height: rh }) / scale),
      fullTransform: 'translate(0px, 0px) scale(1)',
      fullClipPath: insetCss({ top: 0, right: 0, bottom: 0, left: 0 }, 0),
    };
  }

  /** Per-mode alert entrance: card expansion with move+scale, small slide-in, or nothing. */
  _alertEnter(dialog, backdrop, origin, mode) {
    // A previous label hand-back (if any) must not be captured as this alert's
    // own entrance animation.
    this._triggerLabelAnimation = null;
    this._triggerLabel = null;
    if (mode === 'instant' || prefersReducedMotion()) return null;
    if (mode === 'smooth' && origin?.rect) {
      const geo = this._dialogGeometry(origin, dialog);
      const options = { duration: SMOOTH_DURATION, easing: EASING.emphasizedIn, fill: 'both' };
      const dialogAnim = animate(dialog, [
        { transform: geo.transform, clipPath: geo.clipPath, opacity: 0.55 },
        { transform: geo.fullTransform, clipPath: geo.fullClipPath, opacity: 1 },
      ], options);
      if (dialogAnim) dialogAnim.finished.then(() => { try { dialogAnim.cancel(); } catch { /* ignore */ } }).catch(() => {});
      const content = [dialog.querySelector('.mb-dialog-title'), dialog.querySelector('.mb-dialog-message'), dialog.querySelector('.mb-dialog-actions')];
      for (const part of content) {
        if (!part) continue;
        const partAnimation = animate(part, [
          { opacity: 0, filter: 'blur(6px)' },
          { opacity: 1, filter: 'blur(0px)' },
        ], { ...options });
        if (partAnimation) partAnimation.finished.then(() => { try { partAnimation.cancel(); } catch { /* ignore */ } }).catch(() => {});
      }
      animate(backdrop, [{ opacity: 0 }, { opacity: 1 }], { ...options });
      // The pressed control's own text blurs away as the alert takes over. The
      // animation is kept so closing can cancel its forwards fill and restore
      // the label (see _restoreTriggerLabel).
      const trigger = origin.el;
      const label = trigger?.querySelector?.('.mb-label') ?? trigger;
      if (label) {
        this._triggerLabel = label;
        this._triggerLabelAnimation = animate(label, [
          { opacity: 1, filter: 'blur(0px)' },
          { opacity: 0.1, filter: 'blur(5px)' },
        ], { ...options });
      }
      // Deliberately no scaling of the screen behind the dialog.
      return geo;
    }
    // fullscreen (and smooth without a trigger): the classic small slide-in.
    fade(backdrop, [0, 1], DURATION.fast);
    animate(dialog, [
      { opacity: 0, transform: 'translateY(28px) scale(0.98)' },
      { opacity: 1, transform: 'none' },
    ], { duration: DURATION.control + 60, easing: EASING.emphasizedIn });
    return null;
  }

  /**
   * Brings the pressed control's label back to full text after an alert.
   *
   * The entrance animation blurs the label to opacity .1 with `fill: 'both'`,
   * so it keeps applying that value for as long as it exists. The old closing
   * code ran a reverse fade with `fill: none`: once that finished, the still
   * filling entrance animation took over again and the label stayed blurred
   * and almost invisible. Cancel the entrance, hand the label back with a short
   * fade from its current state, and drop any inline value afterwards, so the
   * button reads exactly as authored (opacity 1, filter none) for every close
   * path: OK, Enter, Escape, scrim tap, consecutive alerts and teardown.
   */
  _restoreTriggerLabel() {
    const animation = this._triggerLabelAnimation;
    const label = this._triggerLabel;
    this._triggerLabelAnimation = null;
    this._triggerLabel = null;
    if (!label) return;
    const computed = typeof globalThis.getComputedStyle === 'function' ? globalThis.getComputedStyle(label) : null;
    const opacity = computed ? Number.parseFloat(computed.opacity) : Number.NaN;
    const filter = computed ? computed.filter : 'none';
    // Created before the entrance is cancelled so the later animation wins the
    // composite and there is no frame where the label snaps to full opacity.
    const restore = animate(label, [
      { opacity: Number.isFinite(opacity) ? opacity : 0.1, filter: filter && filter !== 'none' ? filter : 'blur(5px)' },
      { opacity: 1, filter: 'blur(0px)' },
    ], { duration: DURATION.standard, easing: EASING.standard });
    if (animation) {
      try { animation.cancel(); } catch { /* ignore */ }
    }
    const clear = () => {
      label.style.opacity = '';
      label.style.filter = '';
    };
    if (restore) finished(restore).then(clear);
    else clear();
  }

  _showNextDialog() {
    if (this._alertQueue.length === 0) {
      this.activeDialog = null;
      return;
    }
    const doc = this.document;
    const host = doc.body ?? this.container;
    const entry = this._alertQueue.shift();
    const message = typeof entry === 'string' ? entry : entry.message;
    const origin = typeof entry === 'string' ? this._pendingOrigin : entry.origin;
    const mode = origin?.transition ?? this.transitionMode;

    const backdrop = doc.createElement('div');
    backdrop.className = 'mb-dialog-backdrop';
    applyTheme(backdrop, this.currentTheme);
    const dialog = doc.createElement('div');
    dialog.className = 'mb-dialog';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    const title = doc.createElement('h2');
    title.className = 'mb-dialog-title';
    title.textContent = this.callbacks?.appName ? String(this.callbacks.appName) : 'Notice';
    const body = doc.createElement('div');
    body.className = 'mb-dialog-message';
    body.textContent = message;
    const actions = doc.createElement('div');
    actions.className = 'mb-dialog-actions';
    const ok = doc.createElement('button');
    ok.type = 'button';
    ok.className = 'mb-dialog-button';
    ok.textContent = 'OK';
    ok.setAttribute('data-mb-dialog-ok', '');
    actions.appendChild(ok);
    dialog.appendChild(title);
    dialog.appendChild(body);
    dialog.appendChild(actions);
    backdrop.appendChild(dialog);
    host.appendChild(backdrop);
    this._capPillRadii(backdrop);
    const geo = this._alertEnter(dialog, backdrop, origin, mode);

    const previousFocus = doc.activeElement;
    let closed = false;
    const onKey = (event) => {
      if (event.key === 'Escape' || event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    };
    const close = () => {
      if (closed) return;
      closed = true;
      doc.removeEventListener('keydown', onKey, true);
      let animation;
      if (mode === 'smooth' && geo && !prefersReducedMotion()) {
        // Shrink back into the pressed control, matching the opening timeline.
        const options = { duration: SMOOTH_DURATION, easing: EASING.close, fill: 'both' };
        animation = animate(dialog, [
          { transform: geo.fullTransform, clipPath: geo.fullClipPath, opacity: 1 },
          { transform: geo.transform, clipPath: geo.clipPath, opacity: 0.35 },
        ], options);
        animate(backdrop, [{ opacity: 1 }, { opacity: 0 }], options);
      } else {
        animation = animate(dialog, [
          { opacity: 1, transform: 'none' },
          { opacity: 0, transform: 'scale(0.96)' },
        ], { duration: DURATION.standard, easing: EASING.close });
        fade(backdrop, [1, 0], DURATION.standard);
      }
      const remove = () => { if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop); };
      if (animation) finished(animation).then(remove);
      else remove();
      this._restoreTriggerLabel();
      this.activeDialog = null;
      if (previousFocus && typeof previousFocus.focus === 'function') {
        try { previousFocus.focus(); } catch { /* ignore */ }
      }
      this._showNextDialog();
    };
    ok.addEventListener('click', close);
    // Any tap outside the dialog dismisses it, like the scrim of a sheet.
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) close();
    });
    doc.addEventListener('keydown', onKey, true);
    this.activeDialog = { backdrop, dialog, close };
    try { ok.focus(); } catch { /* ignore */ }
  }

  _closeDialogs() {
    this._alertQueue.length = 0;
    this._restoreTriggerLabel();
    if (this.activeDialog) {
      const dialog = this.activeDialog;
      this.activeDialog = null;
      if (dialog.backdrop?.parentNode) dialog.backdrop.parentNode.removeChild(dialog.backdrop);
      dialog.close?.();
    }
  }

  // --- snackbar / toast ---------------------------------------------------------------

  _ensureToastHost() {
    const doc = this.document;
    if (this._toastHost && this._toastHost.isConnected) {
      this._positionToastHost();
      return this._toastHost;
    }
    const host = doc.createElement('div');
    host.className = 'mb-toast-host';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    applyTheme(host, this.currentTheme);
    (doc.body ?? this.container).appendChild(host);
    this._toastHost = host;
    this._positionToastHost();
    return host;
  }

  /**
   * Shows a snackbar that grows and de-blurs in, then shrinks and blurs away.
   * `onAction` runs when the optional action button is pressed.
   */
  showToast(message, { action = null, onAction = null } = {}) {
    const doc = this.document;
    const host = this._ensureToastHost();
    // One toast at a time: an older one leaves immediately.
    for (const existing of [...host.children]) this._dismissToast(existing, { immediate: true });
    const toast = doc.createElement('div');
    toast.className = 'mb-toast';
    toast.setAttribute('data-mb-toast', '');
    const text = doc.createElement('span');
    text.className = 'mb-toast-message';
    text.textContent = String(message);
    toast.appendChild(text);
    let actionButton = null;
    if (action) {
      actionButton = doc.createElement('button');
      actionButton.type = 'button';
      actionButton.className = 'mb-toast-action';
      actionButton.textContent = String(action);
      actionButton.setAttribute('data-mb-toast-action', '');
      toast.appendChild(actionButton);
    }
    host.appendChild(toast);
    const animation = animate(toast, [
      { opacity: 0, transform: 'scale(0.9) translateY(10px)', filter: 'blur(8px)' },
      { opacity: 1, transform: 'none', filter: 'blur(0px)' },
    ], { duration: DURATION.toast + 80, easing: EASING.emphasizedIn });
    if (!animation) toast.style.opacity = '1';

    const timer = window.setTimeout(() => this._dismissToast(toast), 3600);
    toast._mbToastTimer = timer;
    this._toastTimers.add(timer);
    if (actionButton) {
      actionButton.addEventListener('click', () => {
        this._dismissToast(toast);
        if (typeof onAction === 'function') {
          try { onAction(); } catch { /* reported by the runtime */ }
        }
      });
    }
    return () => this._dismissToast(toast);
  }

  /** Keeps the snackbar above a bottom navigation bar when one is mounted. */
  _positionToastHost() {
    if (!this._toastHost) return;
    const nav = this.document.querySelector('.mb-window-nav');
    const height = nav ? Math.round(nav.getBoundingClientRect().height) : 0;
    this._toastHost.style.bottom = `${24 + height}px`;
  }

  _dismissToast(toast, { immediate = false } = {}) {
    if (!toast || toast._mbDismissed) return;
    toast._mbDismissed = true;
    if (toast._mbToastTimer) {
      window.clearTimeout(toast._mbToastTimer);
      this._toastTimers.delete(toast._mbToastTimer);
      toast._mbToastTimer = null;
    }
    const remove = () => this._removeTransient(toast);
    if (immediate) {
      remove();
      return;
    }
    const animation = animate(toast, [
      { opacity: 1, transform: 'none', filter: 'blur(0px)' },
      { opacity: 0, transform: 'scale(0.94) translateY(6px)', filter: 'blur(6px)' },
    ], { duration: DURATION.standard, easing: EASING.close });
    if (animation) finished(animation).then(remove);
    else remove();
  }

  _removeToastHost() {
    for (const timer of this._toastTimers) window.clearTimeout(timer);
    this._toastTimers.clear();
    if (this._toastHost?.parentNode) this._toastHost.parentNode.removeChild(this._toastHost);
    this._toastHost = null;
  }

  /**
   * Runtime/startup errors show an instant error-coloured toast with a short
   * summary (~20 characters). No animation runs and the full detail stays in
   * the console via the logger.
   */
  showError(error) {
    const doc = this.document;
    if (this._errorToast && this._errorToast.parentNode) this._removeTransient(this._errorToast);
    if (this._errorToastTimer) {
      window.clearTimeout(this._errorToastTimer);
      this._errorToastTimer = null;
    }
    const toast = doc.createElement('div');
    toast.className = 'mb-error-panel mb-error-toast';
    toast.setAttribute('role', 'alert');
    toast.setAttribute('data-mb-error-toast', '');
    applyTheme(toast, this.currentTheme);
    toast.textContent = errorSummary(error);
    (doc.body ?? this.container).appendChild(toast);
    this._errorToast = toast;
    this._track(toast);
    this._errorToastTimer = window.setTimeout(() => {
      if (this._errorToast === toast) this._errorToast = null;
      this._errorToastTimer = null;
      this._removeTransient(toast);
    }, 8000);
    return toast;
  }

  clearError() {
    if (this._errorToastTimer) {
      window.clearTimeout(this._errorToastTimer);
      this._errorToastTimer = null;
    }
    if (this._errorToast) {
      this._removeTransient(this._errorToast);
      this._errorToast = null;
    }
  }

  // --- dynamic DOM mutations (DOM.* API) -------------------------------------------

  /** Finds the composite widget node that owns a child rendered by its parent. */
  _compositeHost(node) {
    const hostTag = COMPOSITE_CHILD_HOST[node?.tag];
    if (!hostTag) return null;
    let parent = node.parent ?? null;
    while (parent && parent.tag !== hostTag) parent = parent.parent ?? null;
    return parent;
  }

  /** The DOM element that represents a node at its outermost level (fab has a host wrapper). */
  _domRootFor(node) {
    const el = this.nodeMap.get(node);
    if (!el) return null;
    if (node.tag === 'fab' && el.parentNode?.classList?.contains('mb-fab-host')) return el.parentNode;
    return el;
  }

  /**
   * Removes every renderer-side record for `node` and its descendants: DOM
   * listeners, caret proxies, sortable handles, node map entries. When
   * `keepDomEvents` is true the dynamic event bindings survive so the subtree
   * can be rebuilt in place (refreshElement).
   */
  _forgetSubtree(node, { keepDomEvents = false } = {}) {
    if (!node || node.type !== 'element') return;
    const nodes = new Set();
    const collect = (current) => {
      if (!current || current.type !== 'element') return;
      nodes.add(current);
      for (const child of current.children ?? []) {
        if (child.type === 'element') collect(child);
      }
    };
    collect(node);
    const rootEl = this._domRootFor(node);
    // Any node whose current DOM lives inside the subtree being torn down is
    // forgotten too (e.g. a removed child that is no longer in the tree after
    // DOM.replace, but whose DOM still sits inside the parent being refreshed).
    if (rootEl && typeof rootEl.contains === 'function') {
      for (const [mappedNode, mappedEl] of this.nodeMap) {
        if (mappedNode !== node && mappedEl && mappedEl !== rootEl
          && typeof mappedEl.nodeType === 'number' && rootEl.contains(mappedEl)) {
          nodes.add(mappedNode);
        }
      }
    }

    this._sortableHandles = this._sortableHandles.filter((handle) => {
      if (handle.node && nodes.has(handle.node)) {
        try { handle.cleanup(); } catch { /* ignore */ }
        return false;
      }
      return true;
    });

    for (const current of nodes) {
      const caret = this._caretHandles.get(current);
      if (caret) {
        try { caret.destroy(); } catch { /* ignore */ }
        this._caretHandles.delete(current);
      }
    }

    if (this._openSelect) {
      const trigger = this._openSelect.trigger;
      if (!rootEl || (trigger && rootEl.contains(trigger))) this._closeSelectMenu();
    }

    this.listeners = this.listeners.filter((entry) => {
      const owned = entry.owner && nodes.has(entry.owner);
      const isDomNode = Boolean(entry.el && typeof entry.el.nodeType === 'number');
      const inside = Boolean(rootEl && isDomNode && entry.el !== this.document && typeof rootEl.contains === 'function' && rootEl.contains(entry.el));
      if (owned || inside) {
        try { entry.el.removeEventListener(entry.type, entry.listener, entry.options); } catch { /* ignore */ }
        return false;
      }
      return true;
    });

    for (const current of nodes) {
      this.nodeMap.delete(current);
      this._genericListeners.delete(current);
      if (!keepDomEvents) this._domEventBindings.delete(current);
    }
    for (const [id, mapped] of [...this._idNodes.entries()]) {
      if (nodes.has(mapped)) this._idNodes.delete(id);
    }
  }

  /**
   * Rebuilds the DOM subtree of an already mounted node in place. Used after
   * attribute/text changes and for composite widgets whose children changed.
   * The new DOM goes through `_createElement`, so Material 3 pill radius caps
   * and widget wiring are applied automatically.
   */
  refreshElement(node) {
    if (!node || node.type !== 'element') return;
    const oldEl = this._domRootFor(node);
    if (!oldEl) return;
    const parentDom = oldEl.parentNode;
    if (!parentDom) return;
    const wasRoot = oldEl === this.root;
    this._forgetSubtree(node, { keepDomEvents: true });
    const newEl = this._createElement(node);
    parentDom.insertBefore(newEl, oldEl);
    oldEl.remove();
    if (wasRoot) this.root = newEl;
    this._capPillRadii(newEl);
    this._attachCarets();
    this._rebindDynamicEvents(node);
    if (node.tag === 'tabs') this._applyTabPanels(newEl, false);
  }

  /** Creates DOM for new child subtrees and inserts them before `anchorNode` (or appends). */
  insertSubtrees(parentNode, nodes, anchorNode = null) {
    const parentEl = this.nodeMap.get(parentNode);
    if (!parentEl) return;
    let anchorEl = anchorNode ? (this.nodeMap.get(anchorNode) ?? null) : null;
    if (anchorEl && anchorEl.parentNode !== parentEl) anchorEl = null;
    for (const node of nodes) {
      if (!node || node.type !== 'element') continue;
      const el = this._createElement(node);
      parentEl.insertBefore(el, anchorEl);
      this._capPillRadii(el);
      this._rebindDynamicEvents(node);
    }
    this._attachCarets();
  }

  /** Removes a mounted node's DOM and renderer records without touching siblings. */
  removeSubtreeDom(node) {
    const el = this._domRootFor(node);
    if (!el) return;
    const parentDom = el.parentNode;
    this._forgetSubtree(node, { keepDomEvents: false });
    if (parentDom) parentDom.removeChild(el);
  }

  /**
   * Binds a DOM event type (click / change / input / keydown / …) on a node,
   * emitting it to the runtime as `type`. Events already emitted by a widget's
   * own wiring are not bound twice; all other types get one generic listener.
   */
  bindEvent(node, type) {
    if (!node || node.type !== 'element' || typeof type !== 'string' || type.length === 0) return;
    let types = this._domEventBindings.get(node);
    if (!types) {
      types = new Set();
      this._domEventBindings.set(node, types);
    }
    types.add(type);
    this._attachGenericListener(node, type);
  }

  /** True when the widget's built-in listener already sends this event to the runtime. */
  _builtinHandlesEvent(node, type) {
    const tag = node.tag;
    if (type === 'click') {
      if (tag === 'button' || tag === 'chip' || tag === 'fab-action') return true;
      if (tag === 'list-item') return node.handler !== null || node.to !== null || node.toggle !== null;
      if (tag === 'bottom-nav-item') return node.handler !== null || node.to !== null;
      if (tag === 'fab') {
        const hasActions = (node.children ?? []).some((child) => child.type === 'element' && child.tag === 'fab-action');
        return !hasActions;
      }
      return false;
    }
    if (type === 'input') {
      return tag === 'input' || tag === 'textarea' || tag === 'slider';
    }
    if (type === 'change') {
      if (['checkbox', 'switch', 'radio-group', 'select', 'list', 'tabs', 'bottom-nav', 'accordion-item', 'sidebar', 'bottom-sheet'].includes(tag)) {
        return true;
      }
      if ((tag === 'input' || tag === 'textarea' || tag === 'slider') && node.changeHandler !== null) return true;
      return false;
    }
    return false;
  }

  _attachGenericListener(node, type) {
    if (this._builtinHandlesEvent(node, type)) return;
    let types = this._genericListeners.get(node);
    if (types?.has(type)) return;
    const el = this.nodeMap.get(node);
    if (!el || typeof el.addEventListener !== 'function') return;
    if (!types) {
      types = new Set();
      this._genericListeners.set(node, types);
    }
    types.add(type);
    this._listen(el, type, (event) => { this._emit(node, type, event); }, undefined, node);
  }

  _rebindDynamicEvents(rootNode) {
    const visit = (current) => {
      if (!current || current.type !== 'element') return;
      const types = this._domEventBindings.get(current);
      if (types) for (const type of types) this._attachGenericListener(current, type);
      for (const child of current.children ?? []) {
        if (child.type === 'element') visit(child);
      }
    };
    visit(rootNode);
  }

  /** Pushes a node's current text content into its DOM (DOM.setText). */
  updateTextNode(node) {
    if (!node || node.type !== 'element') return;
    const composite = this._compositeHost(node);
    if (composite) {
      this.refreshElement(composite);
      return;
    }
    const el = this.nodeMap.get(node);
    if (!el) return;
    const text = textOf(node);
    switch (node.tag) {
      case 'text':
      case 'badge':
      case 'button':
      case 'chip':
      case 'list-item':
      case 'chat-bubble':
      case 'textarea':
        this._applyValue(node, el, node.value ?? text);
        break;
      case 'checkbox':
      case 'switch':
      case 'toolbar':
      case 'fab':
      case 'fab-action':
        this.refreshElement(node);
        break;
      default:
        break;
    }
  }

  /** Returns the DOM node for a UI tree node (used by tests and debugging). */
  getElement(node) {
    return this.nodeMap.get(node) ?? null;
  }

  /** Removes one screen's DOM, listeners and per-screen state. */
  _teardownTree({ keepRoot = false } = {}) {
    this._detachCarets();
    for (const handle of this._sortableHandles) {
      try { handle.cleanup(); } catch { /* ignore */ }
    }
    this._sortableHandles = [];
    for (const { el, type, listener, options } of this.listeners) {
      try { el.removeEventListener(type, listener, options); } catch { /* ignore */ }
    }
    this.listeners = [];
    for (const { el, type, listener, options } of this._bodyListeners) {
      try { el.removeEventListener(type, listener, options); } catch { /* ignore */ }
    }
    this._bodyListeners = [];
    for (const { el, type, listener, options } of this._selectBodyListeners) {
      try { el.removeEventListener(type, listener, options); } catch { /* ignore */ }
    }
    this._selectBodyListeners = [];
    if (this._openSelect) {
      const menu = this._openSelect.menu;
      this._openSelect = null;
      this._removeTransient(menu);
    }
    if (this.root && !keepRoot) {
      if (typeof this.root.getAnimations === 'function') {
        for (const animation of this.root.getAnimations({ subtree: true })) {
          try { animation.cancel(); } catch { /* ignore */ }
        }
      }
      this._removeTransient(this.root);
      this.root = null;
    }
    this.nodeMap.clear();
    this._idNodes.clear();
    this._domEventBindings.clear();
    this._genericListeners.clear();
  }

  /** Removes the mounted tree, any outgoing screen, toasts and dialogs. */
  destroy() {
    this._teardownTree();
    this._removeToastHost();
    this._closeDialogs();
    this.clearError();
    if (this._outgoing) {
      this._removeTransient(this._outgoing.el);
      this._outgoing = null;
    }
    for (const element of [...this._transient]) this._removeTransient(element);
    this._transient.clear();
    this._squircle?.detach();
    this._squircle = null;
    this.root = null;
    this.callbacks = null;
  }
}
