// Motion helpers for the web renderer.
//
// Everything the user feels as "smooth" lives here: screen transitions, card
// expansion for alerts, height collapse for show/hide, text crossfades, control
// feedback and the small spring pops. All of it uses the Web Animations API so
// animations can be inspected (`getAnimations()`), cancelled on teardown and
// skipped when the user prefers reduced motion.

export const DURATION = Object.freeze({
  fast: 140,
  control: 180,
  standard: 280,
  transform: 420,
  collapse: 240,
  menu: 200,
  toast: 220,
  caret: 90,
});

export const EASING = Object.freeze({
  standard: 'cubic-bezier(0.2, 0, 0, 1)',
  emphasizedIn: 'cubic-bezier(0.05, 0.7, 0.1, 1)',
  emphasizedOut: 'cubic-bezier(0.3, 0, 0.8, 0.15)',
  spring: 'cubic-bezier(0.34, 1.4, 0.64, 1)',
  // Screen transitions (`smooth` / `fullscreen`) share one curve in both
  // directions: quick departure, very long settle. Opening and closing are a
  // mirror of each other, so going forward and back feel like one motion.
  transition: 'cubic-bezier(0.65, 0.29, 0.01, 1)',
  // Every closing animation of the inner widgets (sheets, menus, accordions,
  // show/hide) uses a soft landing instead of a hard ease-in: the element
  // decelerates into its resting place (the brief's
  // cubic-bezier(1, 0, .52, .94)).
  close: 'cubic-bezier(1, 0, 0.52, 0.94)',
});

function mediaQuery() {
  return typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
}

/** True when the user asked the OS to reduce motion. */
export function prefersReducedMotion() {
  const query = mediaQuery();
  return Boolean(query && query.matches);
}

/**
 * Runs a WAAPI animation unless reduced motion is requested.
 * Returns the Animation, or null when nothing was animated.
 */
export function animate(element, keyframes, options = {}) {
  if (!element || typeof element.animate !== 'function') return null;
  if (prefersReducedMotion()) return null;
  try {
    return element.animate(keyframes, { fill: 'none', ...options });
  } catch {
    return null;
  }
}

/** Resolves when the animation finishes (or immediately when there is none). */
export function finished(animation) {
  if (!animation || !animation.finished) return Promise.resolve();
  return animation.finished.catch(() => {});
}

/** Runs `callback` only when the animation really completed (not cancelled). */
function onFinish(animation, callback) {
  if (!animation || !animation.finished) {
    callback();
    return;
  }
  animation.finished.then(callback).catch(() => {});
}

// The motion geometry is expressed in the coordinates of the box the window
// lives in, not of the browser viewport: a host page may give the app a smaller
// area (for example the 52px site header on search3958.github.io). Measuring the
// container keeps transitions, crops and scales exact inside that area.
function viewport(host = null) {
  const box = host && host.parentElement;
  if (box && typeof box.getBoundingClientRect === 'function') {
    const rect = box.getBoundingClientRect();
    if (rect.width >= 1 && rect.height >= 1) {
      return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    }
  }
  return { x: 0, y: 0, width: globalThis.innerWidth ?? 1024, height: globalThis.innerHeight ?? 768 };
}

/** Turns a viewport rectangle into the local coordinates of `view`. */
function toLocal(rect, view) {
  return {
    x: (rect?.x ?? 0) - (view?.x ?? 0),
    y: (rect?.y ?? 0) - (view?.y ?? 0),
    width: rect?.width ?? 0,
    height: rect?.height ?? 0,
  };
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Caps a corner radius at half of the rectangle's long side.
 *
 * A pill radius such as 999px is rendering-correct (the browser clamps each
 * corner per axis) but its *computed* value is not what the eye sees, and a
 * container transform interpolates the computed value: a 52px-tall button with
 * 999px would start the morph at a wildly over-rounded corner and the radius
 * visibly "unrounds" during the expansion. Capping at `longSide / 2` keeps the
 * exact same pill shape while giving the animation the radius the eye sees.
 *
 * @param {number} radius computed corner radius in px
 * @param {{width: number, height: number}} rect element size in px
 * @returns {number} the radius to use, never above longSide / 2
 */
export function radiusCap(radius, rect) {
  const longSide = Math.max(Math.abs(rect?.width ?? 0), Math.abs(rect?.height ?? 0));
  const cap = longSide / 2;
  const value = Number.isFinite(radius) ? radius : cap;
  return Math.max(0, Math.min(value, cap));
}

/**
 * A scrim between two screens. For `smooth` it darkens the outgoing screen
 * (which also shrinks behind the expanding screen). It never blurs: depth
 * comes from scale and darkness only.
 */
export function createScrim(doc) {
  const scrim = doc.createElement('div');
  scrim.className = 'mb-scrim';
  scrim.setAttribute('aria-hidden', 'true');
  scrim.hidden = false;
  scrim.style.opacity = '0';
  scrim.style.backdropFilter = 'none';
  scrim.style.webkitBackdropFilter = 'none';
  return scrim;
}

/** Insets that crop a full-screen element down to `rect`, in px from each edge. */
export function cropInsets(rect, view = viewport()) {
  const width = Math.max(0, Math.min(rect.width, view.width));
  const height = Math.max(0, Math.min(rect.height, view.height));
  const left = clamp(rect.x, 0, view.width);
  const top = clamp(rect.y, 0, view.height);
  return {
    top,
    right: Math.max(0, view.width - (left + width)),
    bottom: Math.max(0, view.height - (top + height)),
    left,
  };
}

export function insetCss(insets, radius = 0) {
  const px = (value) => `${Math.round(value)}px`;
  return `inset(${px(insets.top)} ${px(insets.right)} ${px(insets.bottom)} ${px(insets.left)} round ${Math.round(radius)}px)`;
}

/** The screen behind a `smooth` transition rests at this scale while covered. */
export const SMOOTH_BACK_SCALE = 0.94;
/** Opening and closing smooth transitions share one duration so reverse matches. */
export const SMOOTH_DURATION = DURATION.transform;

/** Geometry of a smooth screen/dialog expansion from a pressed element. */
export function smoothGeometry(rect, view = viewport(), radius = 16) {
  const width = clamp(rect.width, 1, view.width);
  const height = clamp(rect.height, 1, view.height);
  const x = clamp(rect.x, 0, view.width - width);
  const y = clamp(rect.y, 0, view.height - height);
  const cx = x + width / 2;
  const cy = y + height / 2;
  // Uniform scale matched to the pressed element's long side: the aspect
  // ratio of the expanding screen is never distorted.
  const longSide = Math.max(width, height);
  const viewLongSide = Math.max(view.width, view.height);
  const scale = clamp(longSide / viewLongSide, 0.02, 1);
  const dx = cx - view.width / 2;
  const dy = cy - view.height / 2;
  // The crop lives in the (untransformed) local coordinate space of the
  // screen; once the transform is applied it lands exactly on the pressed rect.
  const halfW = width / (2 * scale);
  const halfH = height / (2 * scale);
  const insets = {
    top: Math.max(0, view.height / 2 - halfH),
    right: Math.max(0, view.width / 2 - halfW),
    bottom: Math.max(0, view.height / 2 - halfH),
    left: Math.max(0, view.width / 2 - halfW),
  };
  const localRadius = radius > 0 ? radius / scale : 0;
  return {
    rect: { x, y, width, height },
    scale,
    dx,
    dy,
    insets,
    radius: localRadius,
    transform: `translate(${Math.round(dx * 100) / 100}px, ${Math.round(dy * 100) / 100}px) scale(${Math.round(scale * 10000) / 10000})`,
    clipPath: insetCss(insets, localRadius),
    fullTransform: 'translate(0px, 0px) scale(1)',
    fullClipPath: insetCss({ top: 0, right: 0, bottom: 0, left: 0 }, 0),
  };
}

/**
 * Opening half of a screen transition.
 *
 * smooth: the new screen starts scaled to the pressed element's long side,
 *   centred on the pressed element and cropped to it, then expands/moves to
 *   full screen while the crop resolves. The outgoing screen shrinks to 0.94
 *   and darkens behind it (no blur). Its content blur/fade starts on the very
 *   same frame as the transform.
 * fullscreen: the new screen starts with its horizontal centre on the right
 *   edge and its left half cropped, then slides to centre while the outgoing
 *   screen slides 50vw to the left and dims.
 * instant: nothing is animated (the caller swaps immediately).
 *
 * `behind` is the outgoing screen kept under the new one during the swap.
 * Returns the primary Animation (or null when nothing animated).
 */
export function enterScreen(windowEl, { mode = 'smooth', origin = null, scrim = null, behind = null } = {}) {
  if (!windowEl) return null;
  if (mode === 'instant') return null;
  windowEl.classList.add('mb-transform-running');
  const done = () => windowEl.classList.remove('mb-transform-running');

  if (!origin || prefersReducedMotion()) {
    const animation = fade(windowEl, [0.5, 1], DURATION.standard);
    if (scrim) fade(scrim, [0, 1], DURATION.standard);
    onFinish(animation, done);
    if (!animation) done();
    return animation;
  }

  const view = viewport(windowEl);
  const rect = toLocal(origin.rect ?? origin, view);
  // The pressed element's radius is capped at half of its long side, so the
  // corner never starts from an over-rounded pill value (999px / 99px).
  const radius = Math.min(radiusCap(origin.radius ?? 20, rect), 28);
  let animation;

  if (mode === 'fullscreen') {
    const options = { duration: DURATION.transform, easing: EASING.transition, fill: 'both' };
    animation = animate(windowEl, [
      { transform: 'translateX(50%)', clipPath: 'inset(0px 0px 0px 50%)' },
      { transform: 'translateX(0%)', clipPath: 'inset(0px 0px 0px 0%)' },
    ], options);
    if (behind) {
      animate(behind, [
        { transform: 'translateX(0%)', filter: 'brightness(1)' },
        { transform: 'translateX(-50%)', filter: 'brightness(0.72)' },
      ], options);
    }
  } else {
    const geo = smoothGeometry(rect, view, radius);
    const options = { duration: SMOOTH_DURATION, easing: EASING.transition, fill: 'both' };
    animation = animate(windowEl, [
      { transform: geo.transform, clipPath: geo.clipPath, opacity: 1 },
      { transform: geo.fullTransform, clipPath: geo.fullClipPath, opacity: 1 },
    ], options);
    // Blur and fade begin together with the transform (delay 0, same start),
    // and `fill: both` applies the first frame before the first paint so the
    // content never flashes at full opacity.
    const content = windowEl.querySelector('.mb-window-content');
    if (content) {
      const contentAnimation = animate(content, [
        { opacity: 0, filter: 'blur(4px)' },
        { opacity: 1, filter: 'blur(0px)' },
      ], { ...options });
      onFinish(contentAnimation, () => {
        try { contentAnimation.cancel(); } catch { /* ignore */ }
      });
    }
    if (behind) {
      const behindAnimation = animate(behind, [
        { transform: 'scale(1)' },
        { transform: `scale(${SMOOTH_BACK_SCALE})` },
      ], { ...options });
      onFinish(behindAnimation, () => {
        try { behindAnimation.cancel(); } catch { /* ignore */ }
      });
    }
    if (scrim) {
      animate(scrim, [
        { opacity: 0 },
        { opacity: 1 },
      ], { ...options });
    }
  }
  // Release the forwards fill once the transition lands so a finished
  // animation never lingers on the mounted screen.
  onFinish(animation, () => {
    try { animation.cancel(); } catch { /* ignore */ }
    done();
  });
  if (!animation) done();
  return animation;
}

/**
 * Closing half of a screen transition. The outgoing screen is still mounted
 * above the incoming one while this plays; the caller removes it afterwards.
 * `behind` is the incoming (parent) screen that must come back from the
 * dimmed/shrunk resting state on the exact same timeline and easing.
 */
export async function leaveScreen(windowEl, { mode = 'smooth', origin = null, scrim = null, behind = null } = {}) {
  if (!windowEl || mode === 'instant') return;
  if (prefersReducedMotion()) {
    fade(windowEl, [1, 0], DURATION.fast);
    if (scrim) fade(scrim, [1, 0], DURATION.fast);
    return;
  }
  windowEl.classList.add('mb-transform-running');
  const view = viewport(windowEl);
  let animation;
  if (mode === 'fullscreen') {
    const options = { duration: DURATION.transform, easing: EASING.transition, fill: 'both' };
    animation = animate(windowEl, [
      { transform: 'translateX(0%)', clipPath: 'inset(0px 0px 0px 0%)' },
      { transform: 'translateX(50%)', clipPath: 'inset(0px 0px 0px 50%)' },
    ], options);
    if (behind) {
      const behindAnimation = animate(behind, [
        { transform: 'translateX(-50%)', filter: 'brightness(0.72)' },
        { transform: 'translateX(0%)', filter: 'brightness(1)' },
      ], options);
      onFinish(behindAnimation, () => {
        try { behindAnimation.cancel(); } catch { /* ignore */ }
      });
    }
  } else if (origin) {
    const originRect = toLocal(origin.rect ?? origin, view);
    const geo = smoothGeometry(originRect, view, Math.min(radiusCap(origin.radius ?? 20, originRect), 28));
    // Reverse playback: every layer shares this one timing/easing object so the
    // background recovery is locked to the shrinking screen frame for frame.
    const options = { duration: SMOOTH_DURATION, easing: EASING.transition, fill: 'both' };
    animation = animate(windowEl, [
      { transform: geo.fullTransform, clipPath: geo.fullClipPath, opacity: 1 },
      { transform: geo.transform, clipPath: geo.clipPath, opacity: 1 },
    ], options);
    const content = windowEl.querySelector('.mb-window-content');
    if (content) {
      animate(content, [
        { opacity: 1, filter: 'blur(0px)' },
        { opacity: 0, filter: 'blur(4px)' },
      ], { ...options });
    }
    if (behind) {
      const behindAnimation = animate(behind, [
        { transform: `scale(${SMOOTH_BACK_SCALE})` },
        { transform: 'scale(1)' },
      ], { ...options });
      onFinish(behindAnimation, () => {
        try { behindAnimation.cancel(); } catch { /* ignore */ }
      });
    }
  } else {
    const options = { duration: DURATION.transform, easing: EASING.close, fill: 'both' };
    animation = animate(windowEl, [
      { opacity: 1 },
      { opacity: 0 },
    ], options);
    if (behind) {
      const behindAnimation = animate(behind, [
        { transform: `scale(${SMOOTH_BACK_SCALE})` },
        { transform: 'scale(1)' },
      ], options);
      onFinish(behindAnimation, () => {
        try { behindAnimation.cancel(); } catch { /* ignore */ }
      });
    }
  }
  if (scrim) {
    animate(scrim, [
      { opacity: 1 },
      { opacity: 0 },
    ], { duration: mode === 'fullscreen' ? DURATION.transform : SMOOTH_DURATION, easing: EASING.transition, fill: 'both' });
  }
  await finished(animation);
  if (animation) {
    try { animation.cancel(); } catch { /* ignore */ }
  }
  windowEl.classList.remove('mb-transform-running');
}

/** Simple opacity helper (scrims, fades). */
export function fade(element, [from, to], duration = DURATION.fast) {
  if (!element) return null;
  if (prefersReducedMotion()) {
    element.style.opacity = String(to);
    return null;
  }
  return animate(element, [{ opacity: from }, { opacity: to }], {
    duration,
    easing: EASING.standard,
  });
}

const NUMBER_TEXT = /^-?\d+(?:\.\d+)?$/;

/**
 * Direction of a numeric text change: 1 when the number grew, -1 when it
 * shrank, 0 when the text is not a plain number (or did not change).
 */
export function numericDirection(previous, next) {
  const before = String(previous ?? '').trim();
  const after = String(next ?? '').trim();
  if (before === after) return 0;
  if (!NUMBER_TEXT.test(before) || !NUMBER_TEXT.test(after)) return 0;
  const a = Number(before);
  const b = Number(after);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  if (b > a) return 1;
  if (b < a) return -1;
  return 0;
}

/**
 * Changes text in place. Numbers roll: a value that grew rises from below, a
 * value that shrank drops from above; anything else cross-fades.
 *
 * The outgoing copy lives in a separate, aria-hidden ghost layer positioned
 * over the host, so `host.textContent` is always exactly the new value (tests
 * and assistive technology never see a doubled string).
 */
export function changeText(host, nextText, { previous = null, duration = DURATION.fast + 40 } = {}) {
  if (!host) return null;
  const next = String(nextText ?? '');
  const before = previous ?? host.textContent ?? '';
  if (before === next) {
    host.textContent = next;
    return null;
  }
  const direction = numericDirection(before, next);
  host.textContent = next;
  if (prefersReducedMotion() || direction === 0) {
    return animate(host, [
      { opacity: 0.2 },
      { opacity: 1 },
    ], { duration, easing: EASING.standard });
  }

  const doc = host.ownerDocument;
  const ghost = doc.createElement('span');
  ghost.className = `mb-text-ghost mb-text-ghost-${direction > 0 ? 'up' : 'down'}`;
  ghost.dataset.mbTextAnim = direction > 0 ? 'up' : 'down';
  ghost.textContent = before;
  ghost.setAttribute('aria-hidden', 'true');
  const computed = globalThis.getComputedStyle(host);
  ghost.style.font = computed.font;
  ghost.style.letterSpacing = computed.letterSpacing;
  ghost.style.lineHeight = computed.lineHeight;
  ghost.style.color = computed.color;
  ghost.style.position = 'fixed';
  const rect = host.getBoundingClientRect();
  ghost.style.left = `${rect.left}px`;
  ghost.style.top = `${rect.top}px`;
  ghost.style.display = 'inline-block';
  host.parentNode.appendChild(ghost);

  const distance = Math.max(8, Math.min(18, rect.height * 0.6));
  const travel = direction > 0 ? distance : -distance;
  const incoming = animate(host, [
    { opacity: 0, transform: `translateY(${-travel}px)` },
    { opacity: 1, transform: 'translateY(0)' },
  ], { duration, easing: EASING.standard });
  const outgoing = animate(ghost, [
    { opacity: 1, transform: 'translateY(0)' },
    { opacity: 0, transform: `translateY(${travel}px)` },
  ], { duration, easing: EASING.standard });
  const cleanup = () => ghost.remove();
  if (!incoming && !outgoing) cleanup();
  else Promise.all([finished(incoming), finished(outgoing)]).then(cleanup);
  return incoming;
}

function measureHeight(element) {
  const previous = element.style.height;
  element.style.height = 'auto';
  const height = element.getBoundingClientRect().height;
  element.style.height = previous;
  return height;
}

/** Stops a running show/hide animation and removes its inline sizing. */
function cancelVisibilityAnimation(element) {
  const animation = element._mbVisibilityAnimation;
  if (animation) {
    element._mbVisibilityAnimation = null;
    try { animation.cancel(); } catch { /* ignore */ }
  }
  element.style.height = '';
  element.classList.remove('mb-collapsing');
}

/**
 * Reveals an element by animating its height from 0 while its content fades in
 * and de-blurs. `content` is faded separately when provided (e.g. an accordion
 * body wrapper). Calling it again while a hide is still running cancels it.
 */
export function expand(element, { content = null, duration = DURATION.collapse } = {}) {
  if (!element) return null;
  cancelVisibilityAnimation(element);
  element.hidden = false;
  if (prefersReducedMotion()) return null;
  const height = measureHeight(element);
  element.classList.add('mb-collapsing');
  element.style.height = '0px';
  const animation = animate(element, [
    { height: '0px' },
    { height: `${height}px` },
  ], { duration, easing: EASING.emphasizedIn });
  if (content) {
    animate(content, [
      { opacity: 0, filter: 'blur(4px)', transform: 'translateY(-4px)' },
      { opacity: 1, filter: 'blur(0px)', transform: 'none' },
    ], { duration, delay: 30, easing: EASING.standard });
  }
  element._mbVisibilityAnimation = animation;
  onFinish(animation, () => {
    if (element._mbVisibilityAnimation !== animation) return;
    element._mbVisibilityAnimation = null;
    element.style.height = '';
    element.classList.remove('mb-collapsing');
  });
  return animation;
}

/**
 * Collapses an element's height to 0 while its content fades out and blurs,
 * then hides it. Closing uses the soft `close` easing, not a hard ease-in.
 */
export function collapse(element, { content = null, duration = DURATION.collapse } = {}) {
  if (!element) return null;
  cancelVisibilityAnimation(element);
  if (element.hidden || prefersReducedMotion()) {
    element.hidden = true;
    return null;
  }
  const height = element.getBoundingClientRect().height;
  element.classList.add('mb-collapsing');
  const animation = animate(element, [
    { height: `${height}px` },
    { height: '0px' },
  ], { duration, easing: EASING.close });
  if (content) {
    animate(content, [
      { opacity: 1, filter: 'blur(0px)' },
      { opacity: 0, filter: 'blur(4px)' },
    ], { duration: DURATION.fast, easing: EASING.standard });
  }
  element._mbVisibilityAnimation = animation;
  onFinish(animation, () => {
    if (element._mbVisibilityAnimation !== animation) return;
    element._mbVisibilityAnimation = null;
    element.hidden = true;
    element.style.height = '';
    element.classList.remove('mb-collapsing');
  });
  return animation;
}

/** A quick spring pop, used when a control turns on. */
export function pop(element, { from = 0.72, duration = DURATION.control } = {}) {
  return animate(element, [
    { transform: `scale(${from})` },
    { transform: 'scale(1.08)', offset: 0.6 },
    { transform: 'scale(1)' },
  ], { duration: duration + 60, easing: EASING.spring });
}

/**
 * Animates a check mark path (stroke-dashoffset) when a checkbox turns on.
 * This is the only writer of the dash offset while a checkbox animates: the
 * stylesheet keeps a static final state, so the mark cannot draw twice.
 */
export function drawCheck(pathElement, duration = 220) {
  if (!pathElement) return null;
  let length = 24;
  try {
    length = pathElement.getTotalLength() || 24;
  } catch {
    length = 24;
  }
  const previous = pathElement._mbCheckAnimation;
  if (previous) {
    pathElement._mbCheckAnimation = null;
    try { previous.cancel(); } catch { /* ignore */ }
  }
  pathElement.style.strokeDasharray = `${length}`;
  pathElement.style.strokeDashoffset = `${length}`;
  const animation = animate(pathElement, [
    { strokeDashoffset: length },
    { strokeDashoffset: 0 },
  ], { duration, easing: EASING.emphasizedIn });
  if (!animation) {
    pathElement.style.strokeDashoffset = '0';
    return null;
  }
  pathElement._mbCheckAnimation = animation;
  // WAAPI does not keep the final value (fill: none), so the drawn state is
  // written in CSS once the animation is over.
  onFinish(animation, () => {
    if (pathElement._mbCheckAnimation !== animation) return;
    pathElement._mbCheckAnimation = null;
    pathElement.style.strokeDashoffset = '0';
  });
  return animation;
}

/** Runs `apply` on each element with a small stagger (menus, FAB actions). */
export function stagger(elements, apply, { step = 40, duration = DURATION.control } = {}) {
  const list = Array.from(elements ?? []);
  list.forEach((element, index) => {
    apply(element, index);
    animate(element, [
      { opacity: 0, transform: 'translateY(6px) scale(0.94)' },
      { opacity: 1, transform: 'none' },
    ], { duration, delay: index * step, easing: EASING.spring });
  });
}
