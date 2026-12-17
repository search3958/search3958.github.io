// Smooth caret for text fields (opt-in: <input caret="smooth">).
//
// Why this is opt-in and not the default
// --------------------------------------
// The browser draws the text caret itself; CSS cannot animate it. The only way
// to glide a caret is to hide the native one (caret-color: transparent) and
// paint a proxy caret computed from a mirror element that copies the field's
// typography. That proxy can always drift from the native caret: during IME
// composition, when a font finishes loading, inside a scrolled field, or with
// bidi text. So the stable default stays the native caret, and this module is
// enabled only when the app asks for it with caret="smooth".
//
// Known limits (also documented in docs/design-notes.md):
//  - The selection highlight is native and does not glide; only the collapsed
//    caret moves, and while a range is selected the proxy caret is hidden.
//  - During IME composition the native caret and composition underline come
//    back (the proxy hides), because the IME candidate window is anchored to
//    the native caret position.
//  - Measuring uses a mirror element, so an unusual field (custom fonts that
//    load late, transforms on ancestors) can offset the proxy until the next
//    keystroke or resize re-measures.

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
 * Attaches a gliding caret proxy to a text input or textarea.
 * The field is wrapped in `.mb-caret-host` so the caret can sit beside it.
 *
 * @param {HTMLInputElement|HTMLTextAreaElement} field
 * @param {{document?: Document}} [options]
 * @returns {{destroy: () => void, refresh: () => void, state: () => object}}
 */
export function attachSmoothCaret(field, { document: doc = field.ownerDocument } = {}) {
  const isTextarea = field.tagName.toLowerCase() === 'textarea';

  const host = doc.createElement('span');
  host.className = 'mb-caret-host';
  field.parentNode.insertBefore(host, field);
  host.appendChild(field);

  const caret = doc.createElement('div');
  caret.className = 'mb-caret';
  caret.setAttribute('aria-hidden', 'true');
  host.appendChild(caret);

  // Typing parks the blink in the lit state; a short idle pause brings it back.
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
  const state = { moves: 0, hidden: false, composing: false };

  const measure = () => {
    if (!enabled || doc.activeElement !== field) return null;
    const start = field.selectionStart ?? 0;
    const end = field.selectionEnd ?? start;
    // A selection range is drawn natively; the proxy caret would sit inside it.
    if (end !== start) return { hidden: true };
    const computed = globalThis.getComputedStyle(field);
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
    const x = borderLeft + paddingLeft + marker.offsetLeft - field.scrollLeft;
    const lineHeight = Number.parseFloat(computed.lineHeight || '0') || 18;
    const y = isTextarea
      ? borderTop + paddingTop + marker.offsetTop - field.scrollTop
      : borderTop + Math.max(0, (field.clientHeight - borderTop * 2 - lineHeight) / 2);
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
    caret.style.opacity = '1';
    caret.style.height = `${Math.round(box.height)}px`;
    caret.style.transform = `translate3d(${Math.round(box.x)}px, ${Math.round(box.y)}px, 0)`;
  };

  const schedule = () => {
    if (rafId) return;
    rafId = globalThis.requestAnimationFrame ? globalThis.requestAnimationFrame(paint) : setTimeout(paint, 0);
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
    schedule();
  };
  const onBlur = () => {
    blinker.stop();
    caret.style.opacity = '0';
  };
  const onCompositionStart = () => {
    // Hand the caret back to the IME: the candidate window is anchored to it.
    composing = true;
    state.composing = true;
    caret.style.opacity = '0';
    field.style.caretColor = '';
  };
  const onCompositionEnd = () => {
    composing = false;
    state.composing = false;
    field.style.caretColor = 'transparent';
    schedule();
  };
  const onScroll = () => schedule();

  field.addEventListener('focus', onFocus);
  field.addEventListener('blur', onBlur);
  field.addEventListener('input', onTyping);
  field.addEventListener('keyup', onTyping);
  field.addEventListener('click', onTyping);
  field.addEventListener('scroll', onScroll);
  field.addEventListener('compositionstart', onCompositionStart);
  field.addEventListener('compositionend', onCompositionEnd);
  doc.addEventListener('selectionchange', onSelectionChange);

  const onResize = () => schedule();
  let observer = null;
  if (typeof ResizeObserver === 'function') {
    observer = new ResizeObserver(onResize);
    observer.observe(field);
  } else {
    globalThis.addEventListener?.('resize', onResize);
  }

  if (doc.activeElement === field) schedule();

  return {
    refresh: schedule,
    state: () => ({ ...state, typing: blinker.isHolding() }),
    destroy() {
      enabled = false;
      blinker.stop();
      if (rafId) {
        if (globalThis.cancelAnimationFrame) globalThis.cancelAnimationFrame(rafId);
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
      if (observer) observer.disconnect();
      else globalThis.removeEventListener?.('resize', onResize);
      field.style.caretColor = '';
      field.classList.remove('mb-field-smooth-caret');
      caret.remove();
      mirror.remove();
      if (host.parentNode) {
        host.parentNode.insertBefore(field, host);
        host.remove();
      }
    },
  };
}
