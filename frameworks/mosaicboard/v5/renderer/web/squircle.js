// Figma-style smooth corners (a "squircle") for the Web renderer.
//
// A rounded rectangle ends in a quarter circle, so the curvature jumps from 0 to
// 1/r at the point where the edge meets the corner. The continuous corner below
// spreads that change over a longer lead-in: the corner eats `1.528665 * r` of
// each edge and is drawn as three cubic Béziers, which is the shape Figma calls
// "corner smoothing" and the iPhone uses for its icons.
//
// The numbers are the ones the design spec handed over, kept verbatim so the Web
// shape and the Android SmoothCornerShape that follows it are the same curve:
//
//   r   = min(cornerRadius, w / 2, h / 2)
//   lx  = min(w / 2, 1.528665 * r)          ly  = min(h / 2, 1.528665 * r)
//   cx3 = 0.63148 * r   cx4 = 0.37282 * r
//   cx5 = 0.16905 * r   cx6 = 0.07491 * r   (cy3..cy6 are the same)
//   d1x = 0.04 * r + 0.75697 * (lx - r)     d2x = 0.18 * r + 0.90847 * (lx - r)
//   d1y = 0.04 * r + 0.75697 * (ly - r)     d2y = 0.18 * r + 0.90847 * (ly - r)
//
// A corner therefore runs, from the horizontal edge to the vertical one:
//
//   M (lx, 0)
//   C (lx - d1x, 0)   (lx - d2x, 0)   (cx6, cy3)
//   C (cx5, cy4)      (cx4, cy5)      (cx3, cy6)
//   C (0, ly - d2y)   (0, ly - d1y)   (0, ly)
//
// All four corners are the same curve rotated, and the four edges are straight
// lines between them. Degenerate input (zero width, height or radius, or a radius
// past half of a side) falls back to a plain rectangle instead of producing an
// invalid path.

/** Lead-in along each edge, as a multiple of the radius. */
export const SQUIRCLE_EXTENSION = 1.528665;
/** Inner control points (the middle curve), as multiples of the radius. */
export const CORNER_C3 = 0.63148;
export const CORNER_C4 = 0.37282;
export const CORNER_C5 = 0.16905;
export const CORNER_C6 = 0.07491;
/** First control point of the outer curves: base + slope * (leadIn - r). */
export const CORNER_D1_BASE = 0.04;
export const CORNER_D1_SLOPE = 0.75697;
export const CORNER_D2_BASE = 0.18;
export const CORNER_D2_SLOPE = 0.90847;

/** A pill: the radius is clamped to half of the shorter side by the formula. */
export const SQUIRCLE_PILL = Number.POSITIVE_INFINITY;

const PRECISION = 3;

function num(value) {
  const factor = 10 ** PRECISION;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function length(value) {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(value);
  // Infinity is a valid *radius* ("a pill"): the formula clamps it to half of
  // the side. NaN, negatives and other garbage collapse to zero.
  if (Number.isNaN(parsed) || parsed <= 0) return 0;
  return parsed;
}

function finiteLength(value) {
  const parsed = length(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Resolves one corner of the shape.
 *
 * @param {number} radius requested corner radius in px
 * @param {number} width  element width in px
 * @param {number} height element height in px
 * @returns {{r:number, lx:number, ly:number, d1x:number, d2x:number, d1y:number, d2y:number,
 *   cx3:number, cx4:number, cx5:number, cx6:number, cy3:number, cy4:number, cy5:number, cy6:number}}
 */
export function cornerParams(radius, width, height) {
  const w = finiteLength(width);
  const h = finiteLength(height);
  const requested = length(radius);
  const r = Math.max(0, Math.min(requested, w / 2, h / 2));
  const lx = Math.min(w / 2, SQUIRCLE_EXTENSION * r);
  const ly = Math.min(h / 2, SQUIRCLE_EXTENSION * r);
  return {
    r,
    lx,
    ly,
    d1x: CORNER_D1_BASE * r + CORNER_D1_SLOPE * (lx - r),
    d2x: CORNER_D2_BASE * r + CORNER_D2_SLOPE * (lx - r),
    d1y: CORNER_D1_BASE * r + CORNER_D1_SLOPE * (ly - r),
    d2y: CORNER_D2_BASE * r + CORNER_D2_SLOPE * (ly - r),
    cx3: CORNER_C3 * r,
    cx4: CORNER_C4 * r,
    cx5: CORNER_C5 * r,
    cx6: CORNER_C6 * r,
    cy3: CORNER_C3 * r,
    cy4: CORNER_C4 * r,
    cy5: CORNER_C5 * r,
    cy6: CORNER_C6 * r,
  };
}

/** Expands a radius (number or per-corner object) into four non-negative radii. */
export function cornerRadii(cornerRadius) {
  if (cornerRadius && typeof cornerRadius === 'object') {
    return {
      topLeft: length(cornerRadius.topLeft),
      topRight: length(cornerRadius.topRight),
      bottomRight: length(cornerRadius.bottomRight),
      bottomLeft: length(cornerRadius.bottomLeft),
    };
  }
  const radius = length(cornerRadius);
  return { topLeft: radius, topRight: radius, bottomRight: radius, bottomLeft: radius };
}

/**
 * The outline of the shape as points and cubic segments, in element pixels.
 *
 * Clockwise, starting where the top-left corner leaves the left edge: three
 * cubics around that corner, then the top edge, and so on around the box.
 * Exposed as data (not only as a string) so the shape can be checked for
 * symmetry, clamping and constants.
 *
 * @returns {{start:[number,number], segments:Array<{type:'L'|'C', c1?:[number,number],
 *   c2?:[number,number], to:[number,number]}>}}
 */
export function smoothCornerOutline(width, height, cornerRadius = 0) {
  const w = finiteLength(width);
  const h = finiteLength(height);
  const radii = cornerRadii(cornerRadius);
  if (w <= 0 || h <= 0) {
    return { start: [0, 0], segments: [] };
  }
  const corners = {
    topLeft: cornerParams(radii.topLeft, w, h),
    topRight: cornerParams(radii.topRight, w, h),
    bottomRight: cornerParams(radii.bottomRight, w, h),
    bottomLeft: cornerParams(radii.bottomLeft, w, h),
  };

  const point = (corner, enterAxis, enterOffset, exitAxis, exitOffset) => [
    corner[0] + enterAxis[0] * enterOffset + exitAxis[0] * exitOffset,
    corner[1] + enterAxis[1] * enterOffset + exitAxis[1] * exitOffset,
  ];

  const axis = (params, horizontal) => (horizontal
    ? { lead: params.lx, d1: params.d1x, d2: params.d2x }
    : { lead: params.ly, d1: params.d1y, d2: params.d2y });

  /** Three cubics from the enter edge to the exit edge of one corner. */
  const corner = (origin, enterAxis, enter, exitAxis, exit, params) => {
    const { r } = params;
    const start = point(origin, enterAxis, enter.lead, exitAxis, 0);
    const c1 = point(origin, enterAxis, enter.lead - enter.d1, exitAxis, 0);
    const c2 = point(origin, enterAxis, enter.lead - enter.d2, exitAxis, 0);
    // The middle curve is the same whichever edge the path arrives from: the
    // point nearest the entering edge sits CORNER_C3 * r down that edge and
    // CORNER_C6 * r across, and the other two swap those roles.
    const p1 = point(origin, enterAxis, CORNER_C3 * r, exitAxis, CORNER_C6 * r);
    const c3 = point(origin, enterAxis, CORNER_C4 * r, exitAxis, CORNER_C5 * r);
    const c4 = point(origin, enterAxis, CORNER_C5 * r, exitAxis, CORNER_C4 * r);
    const p2 = point(origin, enterAxis, CORNER_C6 * r, exitAxis, CORNER_C3 * r);
    const c5 = point(origin, enterAxis, 0, exitAxis, exit.lead - exit.d2);
    const c6 = point(origin, enterAxis, 0, exitAxis, exit.lead - exit.d1);
    const end = point(origin, enterAxis, 0, exitAxis, exit.lead);
    return {
      start,
      segments: [
        { type: 'C', c1, c2, to: p1 },
        { type: 'C', c1: c3, c2: c4, to: p2 },
        { type: 'C', c1: c5, c2: c6, to: end },
      ],
    };
  };

  const segments = [];
  const line = (to) => segments.push({ type: 'L', to });
  const push = (shape) => {
    for (const segment of shape.segments) segments.push(segment);
  };

  const tl = corners.topLeft;
  const tr = corners.topRight;
  const br = corners.bottomRight;
  const bl = corners.bottomLeft;

  // Top-left corner: up the left edge, then right along the top edge.
  const topLeft = corner([0, 0], [0, 1], axis(tl, false), [1, 0], axis(tl, true), tl);
  // Top-right corner: back along the top edge, then down the right edge.
  const topRight = corner([w, 0], [-1, 0], axis(tr, true), [0, 1], axis(tr, false), tr);
  // Bottom-right corner: up the right edge, then left along the bottom edge.
  const bottomRight = corner([w, h], [0, -1], axis(br, false), [-1, 0], axis(br, true), br);
  // Bottom-left corner: along the bottom edge, then up the left edge.
  const bottomLeft = corner([0, h], [1, 0], axis(bl, true), [0, -1], axis(bl, false), bl);

  const start = topLeft.start;
  if (tl.r > 0) push(topLeft);
  line(topRight.start);
  if (tr.r > 0) push(topRight);
  line(bottomRight.start);
  if (br.r > 0) push(bottomRight);
  line(bottomLeft.start);
  if (bl.r > 0) push(bottomLeft);
  line(start);

  return { start, segments };
}

/**
 * SVG path data for a smooth-cornered rectangle.
 *
 * @param {number} width
 * @param {number} height
 * @param {number|{topLeft?:number,topRight?:number,bottomRight?:number,bottomLeft?:number}} cornerRadius
 * @returns {string} path data usable as `clip-path: path("...")`
 */
export function smoothCornerPath(width, height, cornerRadius = 0) {
  const outline = smoothCornerOutline(width, height, cornerRadius);
  const [sx, sy] = outline.start;
  if (outline.segments.length === 0) {
    // Zero-sized shape: a closed, empty path (a clip that hides nothing extra).
    return 'M 0 0 Z';
  }
  const parts = [`M ${num(sx)} ${num(sy)}`];
  for (const segment of outline.segments) {
    if (segment.type === 'C') {
      parts.push(
        `C ${num(segment.c1[0])} ${num(segment.c1[1])} ${num(segment.c2[0])} ${num(segment.c2[1])} `
        + `${num(segment.to[0])} ${num(segment.to[1])}`,
      );
    } else {
      parts.push(`L ${num(segment.to[0])} ${num(segment.to[1])}`);
    }
  }
  parts.push('Z');
  return parts.join(' ');
}

/** True when every corner of the shape is square (nothing to clip). */
export function isSquareCorner(radius) {
  const radii = cornerRadii(radius);
  return radii.topLeft === 0 && radii.topRight === 0 && radii.bottomRight === 0 && radii.bottomLeft === 0;
}

// ---------------------------------------------------------------------------------
// Renderer side: measure every surface and clip it to the shape above.
// ---------------------------------------------------------------------------------

/**
 * Components that carry a painted surface (background, shadow or border) and
 * therefore show a corner. Transparent containers are deliberately absent: a
 * clip there would only cut focus rings and child shadows without changing a
 * pixel of the design.
 */
export const SQUIRCLE_SELECTOR = [
  '.mb-card',
  '.mb-embed > .mb-window',
  '.mb-list',
  '.mb-accordion',
  '.mb-toolbar',
  '.mb-image',
  '.mb-badge',
  '.mb-button',
  '.mb-chip',
  '.mb-fab',
  '.mb-fab-action',
  '.mb-input',
  '.mb-textarea',
  '.mb-select',
  '.mb-menu',
  '.mb-dialog',
  '.mb-sheet-panel',
  '.mb-sidebar-panel',
  '.mb-toast',
  '.mb-error-panel',
  '.mb-chat-bubble',
  '.mb-checkbox-box',
  '.mb-switch-track',
  '.mb-tab-indicator',
  '.mb-bottom-nav-indicator',
  '.mb-sheet-handle',
].join(', ');

function boxSize(entry) {
  const border = entry.borderBoxSize;
  const first = Array.isArray(border) ? border[0] : border;
  if (first && Number.isFinite(first.inlineSize) && Number.isFinite(first.blockSize)) {
    return { width: first.inlineSize, height: first.blockSize };
  }
  const target = entry.target;
  return { width: target.offsetWidth ?? 0, height: target.offsetHeight ?? 0 };
}

/**
 * Applies the smooth-corner clip to every matching element under a root and
 * keeps it in step with the layout.
 *
 * The shape depends on the element's real size, so a single shared
 * ResizeObserver does the measuring; a MutationObserver picks up widgets that
 * are portaled to <body> later (menus, dialogs, toasts) and nodes that the DOM
 * API inserts at runtime. The radius comes from the element's computed
 * border-radius, so the design tokens stay the single source of truth.
 */
export class SquircleClipper {
  constructor({ document: doc = globalThis.document, window: win = globalThis } = {}) {
    this.document = doc;
    this.window = win;
    this.root = null;
    this._states = new Map();
    this._radii = new WeakMap();
    this._observer = null;
    this._mutations = null;
  }

  /** Starts following the mounted tree (and anything portaled under <body>). */
  attach(root = this.root) {
    if (root) this.root = root;
    if (!this._observer && typeof this.window.ResizeObserver === 'function') {
      this._observer = new this.window.ResizeObserver((entries) => {
        const plans = [];
        for (const entry of entries) {
          const { width, height } = boxSize(entry);
          const plan = this._plan(entry.target, width, height);
          if (plan) plans.push(plan);
        }
        for (const plan of plans) this._commit(plan);
      });
    }
    if (!this._mutations && typeof this.window.MutationObserver === 'function') {
      const target = this.document.body ?? this.document.documentElement;
      if (target) {
        this._mutations = new this.window.MutationObserver((records) => {
          for (const record of records) {
            for (const node of record.addedNodes ?? []) {
              if (node.nodeType === 1) this.applyTree(node);
            }
            for (const node of record.removedNodes ?? []) {
              if (node.nodeType === 1) this._release(node);
            }
          }
        });
        this._mutations.observe(target, { childList: true, subtree: true });
      }
    }
    if (this.root) this.applyTree(this.root);
  }

  /** Stops every observer; the mounted tree is going away. */
  detach() {
    this._observer?.disconnect();
    this._observer = null;
    this._mutations?.disconnect();
    this._mutations = null;
    this._states.clear();
    this._radii = new WeakMap();
    this.root = null;
  }

  /** Clips a subtree (the node itself included). */
  applyTree(node) {
    if (!node || node.nodeType !== 1) return;
    const targets = [];
    if (typeof node.matches === 'function' && node.matches(SQUIRCLE_SELECTOR)) targets.push(node);
    if (typeof node.querySelectorAll === 'function') targets.push(...node.querySelectorAll(SQUIRCLE_SELECTOR));
    this._batch(targets);
  }

  /** Re-measures one element now, e.g. after a class or text change. */
  apply(el) {
    if (!el || el.nodeType !== 1) return;
    if (typeof el.matches === 'function' && !el.matches(SQUIRCLE_SELECTOR)) return;
    this._batch([el]);
  }

  /**
   * Reads every box first, then writes every clip.
   *
   * Interleaving `offsetWidth` with `style.clipPath` would force one layout per
   * surface; a mounted screen has dozens of them, so the two phases are kept
   * apart and the whole screen costs a single layout.
   */
  _batch(elements) {
    const plans = [];
    for (const el of elements) {
      const plan = this._plan(el);
      if (plan) plans.push(plan);
    }
    for (const plan of plans) this._commit(plan);
  }

  /** Drops an element from the observers once it left the document. */
  _release(node) {
    if (node.isConnected) return;
    this._observer?.unobserve(node);
    this._states.delete(node);
    if (typeof node.querySelectorAll !== 'function') return;
    for (const el of node.querySelectorAll(SQUIRCLE_SELECTOR)) {
      this._observer?.unobserve(el);
      this._states.delete(el);
    }
  }

  _state(el) {
    let state = this._states.get(el);
    if (!state) {
      state = { width: -1, height: -1, measured: false, observed: false, clip: null };
      this._states.set(el, state);
    }
    return state;
  }

  /** Measures one element and decides its clip value (no style writes). */
  _plan(el, width, height) {
    const state = this._state(el);
    if (!Number.isFinite(width) || !Number.isFinite(height)) {
      width = el.offsetWidth ?? 0;
      height = el.offsetHeight ?? 0;
    }
    if (state.measured && state.width === width && state.height === height) return null;
    state.measured = true;
    state.width = width;
    state.height = height;
    const radius = this._radiusOf(el);
    const value = !radius || isSquareCorner(radius) || !(width > 0) || !(height > 0)
      ? ''
      : `path("${smoothCornerPath(width, height, radius)}")`;
    return { el, state, value };
  }

  /** Applies a plan from _plan(). */
  _commit({ el, state, value }) {
    if (this._observer && !state.observed) {
      this._observer.observe(el, { box: 'border-box' });
      state.observed = true;
    }
    if (state.clip === value) return;
    state.clip = value;
    el.style.clipPath = value;
    // Marker for the stylesheet (the clip must never be transitioned) and for
    // anything that wants to know this surface is shaped by the renderer.
    if (value) el.setAttribute('data-mb-clip', '');
    else el.removeAttribute('data-mb-clip');
    if (!value) {
      el.style.webkitClipPath = '';
      return;
    }
    // Safari before 16 only understands the prefixed form for path().
    if (!el.style.clipPath) el.style.webkitClipPath = value;
  }

  /** The element's own corner radii, taken from the stylesheet. */
  _radiusOf(el) {
    const cached = this._radii.get(el);
    if (cached) return cached;
    if (typeof this.window.getComputedStyle !== 'function') return null;
    const computed = this.window.getComputedStyle(el);
    const read = (name) => {
      const value = Number.parseFloat(computed[name]);
      return Number.isFinite(value) && value > 0 ? value : 0;
    };
    const radius = {
      topLeft: read('borderTopLeftRadius'),
      topRight: read('borderTopRightRadius'),
      bottomRight: read('borderBottomRightRadius'),
      bottomLeft: read('borderBottomLeftRadius'),
    };
    this._radii.set(el, radius);
    return radius;
  }
}
