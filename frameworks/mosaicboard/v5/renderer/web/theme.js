// Brand-color driven Material 3 Expressive palette for the web renderer.
//
// The UI language never carries colours, so every colour the user sees comes
// from here: the brand primary (#449966 by default), its tonal containers and
// the neutral surfaces. `manifest.json` ("theme.primary") and a per-window
// `<window primary="...">` override both feed `deriveTheme()`.
//
// Pure functions only: no DOM access outside `applyTheme()`.

/** The default brand primary, used when neither the manifest nor a window sets one. */
export const DEFAULT_PRIMARY = '#449966';

const WHITE = { r: 255, g: 255, b: 255 };
const BLACK = { r: 0, g: 0, b: 0 };

const HEX_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** True when `value` is a #RGB or #RRGGBB colour. Used by manifest/window validation. */
export function isHexColor(value) {
  return typeof value === 'string' && HEX_PATTERN.test(value.trim());
}

/** Parses #RGB / #RRGGBB into {r, g, b}. Throws for anything else. */
export function parseHexColor(value) {
  if (!isHexColor(value)) {
    throw new Error(`Not a hex colour: ${JSON.stringify(value)}`);
  }
  let hex = value.trim().slice(1);
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  };
}

export function toHex({ r, g, b }) {
  const part = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`.toUpperCase();
}

/** Mixes `a` toward `b` by `weight` (0 keeps a, 1 returns b). */
export function mix(a, b, weight) {
  const w = Math.max(0, Math.min(1, weight));
  return {
    r: a.r + (b.r - a.r) * w,
    g: a.g + (b.g - a.g) * w,
    b: a.b + (b.b - a.b) * w,
  };
}

/** WCAG relative luminance (0 = black, 1 = white). */
export function luminance(color) {
  const channel = (value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

/** WCAG contrast ratio between two colours (1 … 21). */
export function contrastRatio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Black or white, whichever reads better on `color`. */
export function bestOnColor(color) {
  return contrastRatio(color, BLACK) >= contrastRatio(color, WHITE) ? '#000000' : '#FFFFFF';
}

/**
 * Derives the full light palette from one brand primary.
 * Tones follow the Material 3 idea (containers are light tints of the primary,
 * "on" colours are deep shades) and stay neutral: only the primary family is
 * coloured, supporting text and outlines are achromatic greys.
 */
export function deriveTheme(primary = DEFAULT_PRIMARY) {
  const base = typeof primary === 'string' ? parseHexColor(primary) : primary;
  const grey = { r: 95, g: 95, b: 95 };     // #5F5F5F supporting text / icons
  const greyStrong = { r: 43, g: 45, b: 44 }; // #2B2D2C on-surface
  const outline = { r: 110, g: 110, b: 110 }; // #6E6E6E
  const neutral = { r: 246, g: 246, b: 246 };

  return {
    primary: toHex(base),
    onPrimary: '#FFFFFF',
    primaryHover: toHex(mix(base, BLACK, 0.12)),
    primaryActive: toHex(mix(base, BLACK, 0.2)),
    primaryTint: toHex(mix(base, WHITE, 0.45)),          // #99CCAA-ish medium tint
    primaryContainer: toHex(mix(base, WHITE, 0.8)),      // very light container
    onPrimaryContainer: toHex(mix(base, BLACK, 0.62)),
    secondaryContainer: toHex(mix(base, WHITE, 0.9)),
    onSecondaryContainer: toHex(mix(base, BLACK, 0.45)),
    surface: '#FFFFFF',
    surfaceDim: toHex(mix(WHITE, base, 0.045)),          // #F7FAF8-ish
    surfaceContainerLow: toHex(mix(WHITE, base, 0.02)),
    surfaceContainer: toHex(mix(WHITE, base, 0.04)),
    surfaceContainerHigh: toHex(mix(WHITE, base, 0.07)),
    background: toHex(mix(neutral, base, 0.05)),        // #EEF2F0-ish
    onSurface: toHex(greyStrong),
    onSurfaceVariant: toHex(grey),
    outline: toHex(outline),
    outlineVariant: toHex(mix(WHITE, base, 0.16)),
    inverseSurface: toHex(mix(BLACK, base, 0.12)),
    scrim: '#000000',
    error: '#B3261E',
    onError: '#FFFFFF',
    errorContainer: '#F9DEDC',
  };
}

/** Maps a palette onto the CSS custom properties the stylesheet consumes. */
export function themeVariables(theme) {
  return {
    '--mb-primary': theme.primary,
    '--mb-on-primary': theme.onPrimary,
    '--mb-primary-hover': theme.primaryHover,
    '--mb-primary-active': theme.primaryActive,
    '--mb-primary-tint': theme.primaryTint,
    '--mb-primary-container': theme.primaryContainer,
    '--mb-on-primary-container': theme.onPrimaryContainer,
    '--mb-secondary-container': theme.secondaryContainer,
    '--mb-on-secondary-container': theme.onSecondaryContainer,
    '--mb-surface': theme.surface,
    '--mb-surface-dim': theme.surfaceDim,
    '--mb-surface-container-low': theme.surfaceContainerLow,
    '--mb-surface-container': theme.surfaceContainer,
    '--mb-surface-container-high': theme.surfaceContainerHigh,
    '--mb-background': theme.background,
    '--mb-on-surface': theme.onSurface,
    '--mb-on-surface-variant': theme.onSurfaceVariant,
    '--mb-outline': theme.outline,
    '--mb-outline-variant': theme.outlineVariant,
    '--mb-inverse-surface': theme.inverseSurface,
    '--mb-scrim': theme.scrim,
    '--mb-error': theme.error,
    '--mb-on-error': theme.onError,
    '--mb-error-container': theme.errorContainer,
  };
}

/** Writes the palette onto an element's inline style (scoped theming). */
export function applyTheme(element, theme) {
  if (!element || !element.style) return;
  for (const [name, value] of Object.entries(themeVariables(theme))) {
    element.style.setProperty(name, value);
  }
  element.setAttribute('data-mb-primary', theme.primary);
}
