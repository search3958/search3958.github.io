// Gliding caret for text fields — shared default for every <input>/<textarea>.
//
// What it does
// ------------
// The browser draws the text caret itself and CSS cannot animate it. To make
// the caret glide between characters (Word-like), this module hides the native
// caret (`caret-color: transparent`) and paints a 2px proxy bar at a position
// measured from a mirror element that copies the field's typography. The proxy
// has `transition: transform 90ms ...` in style.css, so every repaint moves
// the bar smoothly instead of jumping.
//
// Why the proxy is NOT wrapped around the field
// ----------------------------------------------
// The previous revision wrapped the field in `<span class="mb-caret-host">`.
// That changes the DOM tree around every input: a field that was a flex item
// (for example the search box of girog) becomes a child of a block wrapper, so
// `flex: 1` on the field stops applying and the layout shifts. Text input
// motion must not move anything, so the proxy now lives directly under <body>
// as `position: fixed` and is placed at the field's viewport coordinates
// (`getBoundingClientRect()` + the caret offset inside the field). No wrapper,
// no new sibling, no layout change.
//
// Default and opt-out
// -------------------
// Smooth is the default for all text fields. `caret="native"` opts a field out
// and leaves the browser's own caret in place. The hidden `caret` attribute is
// still validated by core/validator.js (`native` | `smooth`).
//
// Fallbacks and limits (honest list)
// ----------------------------------
//  - While a range is selected the proxy hides; the native selection highlight
//    stays untouched.
//  - During IME composition the native caret and composition underline come
//    back (the proxy hides), because the candidate window is anchored to the
//    native caret position. Composition end restores the proxy.
//  - Measuring copies computed typography into an off-screen mirror. A field
//    whose font finishes loading or whose ancestor is transforming re-measures
//    on the next keystroke, resize, scroll or selection change.
//  - `prefers-reduced-motion: reduce` sets every transition to 1ms and turns
//    the blink animation off (style.css), so the caret simply appears solid.
//
// Typing behaviour
// ----------------
// Input events keep the caret solid (`.mb-caret-typing`, `animation: none`)
// and restart a 700ms timer; once typing pauses the blink resumes from the
// top (same rhythm as Word).

const TYPOGRAPHY_PROPS = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant',
  'letterSpacing', 'lineHeight', 'textTransform', 'textIndent', 'wordSpacing',
  'tabSize', 'overflowWrap', 'wordBreak',
];

/** How long the caret stays solid after the last keystroke (Word-like). */
export const BLINK_RESUME_MS = 700;

/**
 * Holds the proxy caret solid while the user types and lets it blink again
 * once typing pauses. The blink itself is the CSS animation on `.mb-caret`;
 * the `mb-caret-typing` class switches it off, so adding the class parks the
 * caret in its lit state and removing it restarts the blink from the top.
 *
 * Split out from `attachSmoothCaret` so the timer logic can be tested without
 * a DOM.
 *
 * @param {{classList: {add: Function, remove: Function}}} caretElement
 * @param {{delay?: number, timers?: {setTimeout: Function, clearTimeout: Function}}} [options]
 * @returns {{hold: () => void, stop: () => void, isHolding: () => boolean}}
 */
export function createCaretBlinker(caretElement, { delay = BLINK_RESUME_MS, timers } = {}) {
  const timer = timers ?? {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  };
  let handle = null;

  const stop = () => {
    if (handle !== null) {
      timer.clearTimeout(handle);
      handle = null;
    }
    caretElement.classList.remove('mb-caret-typing');
  };

  const hold = () => {
    caretElement.classList.add('mb-caret-typing');
    if (handle !== null) timer.clearTimeout(handle);
    handle = timer.setTimeout(() => {
      handle = null;
      caretElement.classList.remove('mb-caret-typing');
    }, delay);
  };

  return { hold, stop, isHolding: () => handle !== null };
}

function copyTypography(from, to) {
  const computed = globalThis.getComputedStyle(from);
  for (const prop of TYPOGRAPHY_PROPS) {
    const value = computed[prop];
    if (value !== undefined && value !== '') to.style[prop] = value;
  }
  to.style.padding = '0';
  to.style.border = '0';
  to.style.margin = '0';
  to.style.boxSizing = 'content-box';
  to.style.whiteSpace = from.tagName.toLowerCase() === 'textarea' ? 'pre-wrap' : 'pre';
  to.style.position = 'absolute';
  to.style.visibility = 'hidden';
  to.style.top = '-10000px';
  to.style.left = '-10000px';
  to.style.pointerEvents = 'none';
  to.style.overflow = 'hidden';
}

/**
 * Turns a text field's smooth caret on. The field is NOT wrapped: the proxy
 * bar is appended to <body> as a fixed overlay, so the author's DOM tree and
 * flex/grid layout stay exactly as written. `destroy()` removes everything and
 * restores the native caret.
 *
 * @param {HTMLInputElement|HTMLTextAreaElement} field
 * @param {{document?: Document}} [options]
 * @returns {{destroy: () => void, refresh: () => void, state: () => object}}
 */
export function attachSmoothCaret(field, { document: doc = field.ownerDocument } = {}) {
  const isTextarea = field.tagName.toLowerCase() === 'textarea';
  const win = doc.defaultView ?? globalThis;

  const caret = doc.createElement('div');
  caret.className = 'mb-caret';
  caret.setAttribute('aria-hidden', 'true');
  (doc.body ?? doc.documentElement).appendChild(caret);

  // Typing (and focusing) parks the blink in the lit state; a short idle pause
  // brings it back. Focusing counts as activity so a field never first shows a
  // caret caught in the dark half of its blink cycle.
  const blinker = createCaretBlinker(caret);

  field.classList.add('mb-field-smooth-caret');
  field.style.caretColor = 'transparent';

  const mirror = doc.createElement('div');
  mirror.className = 'mb-caret-mirror';
  mirror.setAttribute('aria-hidden', 'true');
  doc.body.appendChild(mirror);
  copyTypography(field, mirror);

  let composing = false;
  let enabled = true;
  let rafId = 0;
  /**
   * Whether the proxy has been placed at least once since the field gained
   * focus. The first paint of a focus snaps into position (transition off) so
   * the caret does not fly across the screen from its previous / default
   * origin; later paints glide from where it was.
   */
  let placed = false;
  const state = { moves: 0, hidden: false, composing: false };

  const measure = () => {
    if (!enabled || doc.activeElement !== field) return null;
    const start = field.selectionStart ?? 0;
    const end = field.selectionEnd ?? start;
    // A selection range is drawn natively; the proxy caret would sit inside it.
    if (end !== start) return { hidden: true };
    const computed = win.getComputedStyle(field);
    const rect = field.getBoundingClientRect();
    const paddingLeft = Number.parseFloat(computed.paddingLeft || '0');
    const paddingRight = Number.parseFloat(computed.paddingRight || '0');
    const paddingTop = Number.parseFloat(computed.paddingTop || '0');
    const borderLeft = Number.parseFloat(computed.borderLeftWidth || '0');
    const borderTop = Number.parseFloat(computed.borderTopWidth || '0');
    const innerWidth = Math.max(0, field.clientWidth - paddingLeft - paddingRight);
    mirror.style.width = `${innerWidth}px`;
    mirror.textContent = '';
    const pre = doc.createElement('span');
    pre.textContent = field.value.slice(0, start);
    const marker = doc.createElement('span');
    marker.textContent = '\u200b';
    const post = doc.createElement('span');
    post.textContent = field.value.slice(start);
    mirror.appendChild(pre);
    mirror.appendChild(marker);
    mirror.appendChild(post);
    // Field-local coordinates from the old wrapper version, lifted into the
    // viewport by the field's own bounding box (the proxy is position: fixed).
    const x = rect.left + borderLeft + paddingLeft + marker.offsetLeft - field.scrollLeft;
    const lineHeight = Number.parseFloat(computed.lineHeight || '0') || 18;
    const y = isTextarea
      ? rect.top + borderTop + paddingTop + marker.offsetTop - field.scrollTop
      : rect.top + borderTop + Math.max(0, (field.clientHeight - borderTop * 2 - lineHeight) / 2);
    return { x, y, height: lineHeight };
  };

  const paint = () => {
    rafId = 0;
    if (!enabled) return;
    if (composing) {
      caret.style.opacity = '0';
      return;
    }
    const box = measure();
    if (!box || box.hidden) {
      caret.style.opacity = '0';
      state.hidden = true;
      return;
    }
    state.hidden = false;
    state.moves += 1;
    const height = `${Math.round(box.height)}px`;
    const transform = `translate3d(${Math.round(box.x)}px, ${Math.round(box.y)}px, 0)`;
    if (!placed) {
      // Snap the first position without a glide, then fade the bar in.
      caret.style.transition = 'none';
      caret.style.height = height;
      caret.style.transform = transform;
      // Flush the snapped position so restoring the transition cannot animate
      // back from the default origin.
      void caret.offsetWidth;
      caret.style.transition = '';
      placed = true;
    } else {
      caret.style.height = height;
      caret.style.transform = transform;
    }
    caret.style.opacity = '1';
  };

  const schedule = () => {
    if (rafId) return;
    rafId = win.requestAnimationFrame ? win.requestAnimationFrame(paint) : setTimeout(paint, 0);
  };

  // Any keystroke or caret move is "typing": the caret stays solid for a
  // moment instead of blinking under the user's eyes (Word does the same).
  const onTyping = () => {
    blinker.hold();
    schedule();
  };

  const onSelectionChange = () => {
    if (doc.activeElement === field) onTyping();
  };
  const onFocus = () => {
    enabled = true;
    placed = false;
    blinker.hold();
    schedule();
  };
  const onBlur = () => {
    blinker.stop();
    placed = false;
    caret.style.opacity = '0';
  };
  const onCompositionStart = () => {
    // Hand the caret back to the IME: the candidate window is anchored to it.
    composing = true;
    state.composing = true;
    blinker.stop();
    caret.style.opacity = '0';
    field.style.caretColor = '';
  };
  const onCompositionEnd = () => {
    composing = false;
    state.composing = false;
    field.style.caretColor = 'transparent';
    blinker.hold();
    schedule();
  };
  // Capture-phase scroll catches the page, any scrolling ancestor AND the
  // textarea's own internal scroll (field scroll does not bubble).
  const onScroll = () => schedule();

  field.addEventListener('focus', onFocus);
  field.addEventListener('blur', onBlur);
  field.addEventListener('input', onTyping);
  field.addEventListener('keyup', onTyping);
  field.addEventListener('click', onTyping);
  field.addEventListener('scroll', onScroll, { passive: true });
  field.addEventListener('compositionstart', onCompositionStart);
  field.addEventListener('compositionend', onCompositionEnd);
  doc.addEventListener('selectionchange', onSelectionChange);
  doc.addEventListener('scroll', onScroll, { capture: true, passive: true });

  const onResize = () => schedule();
  let observer = null;
  if (typeof win.ResizeObserver === 'function') {
    observer = new win.ResizeObserver(onResize);
    observer.observe(field);
  }
  win.addEventListener?.('resize', onResize);

  if (doc.activeElement === field) onFocus();

  return {
    refresh: schedule,
    state: () => ({ ...state, typing: blinker.isHolding() }),
    destroy() {
      enabled = false;
      blinker.stop();
      if (rafId) {
        if (win.cancelAnimationFrame) win.cancelAnimationFrame(rafId);
        else clearTimeout(rafId);
      }
      field.removeEventListener('focus', onFocus);
      field.removeEventListener('blur', onBlur);
      field.removeEventListener('input', onTyping);
      field.removeEventListener('keyup', onTyping);
      field.removeEventListener('click', onTyping);
      field.removeEventListener('scroll', onScroll);
      field.removeEventListener('compositionstart', onCompositionStart);
      field.removeEventListener('compositionend', onCompositionEnd);
      doc.removeEventListener('selectionchange', onSelectionChange);
      doc.removeEventListener('scroll', onScroll, { capture: true });
      if (observer) observer.disconnect();
      win.removeEventListener?.('resize', onResize);
      field.style.caretColor = '';
      field.classList.remove('mb-field-smooth-caret');
      caret.remove();
      mirror.remove();
    },
  };
}
