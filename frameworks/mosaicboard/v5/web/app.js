// mosaicboard v5 — shared Web engine bootstrap.
//
// Served from /frameworks/mosaicboard/v5/ and imported by any page on the
// site. The page only needs an empty mount container:
//
//   <div id="app-root"></div>
//   <script type="module"
//     src="/frameworks/mosaicboard/v5/web/app.js?app=./manifest.json&top=52"></script>
//
// `app`   manifest.json of the application to run (relative to the page, or absolute)
// `top`   top inset in px for hosts with a fixed header; the window then fills
//         the remaining viewport instead of covering the header
// `lang`  not read here: language detection belongs to the app (I18n / Wren)
//
// Everything the engine needs (stylesheets, icons, wasm) is resolved from this
// module's own URL, so the engine keeps working when it is loaded by a page in
// another directory.

import { Logger } from '../core/logger.js';
import { createFetchLoader } from '../core/loader.js';
import { WrenEngine } from '../core/wren-engine.js';
import { MosaicRuntime } from '../core/runtime.js';
import { WebRenderer } from '../renderer/web/web-renderer.js';
import { createWebPlatform } from '../renderer/web/web-platform.js';

export const VERSION = '5';

const moduleParams = new URL(import.meta.url).searchParams;
const pageParams = new URLSearchParams(window.location.search);
/** Config comes from the page query first, then from this script's own src. */
const param = (name) => pageParams.get(name) ?? moduleParams.get(name);
const appParam = param('app');
const container = document.getElementById('app-root');

/** Injects an engine stylesheet once, whoever the host page is. */
function ensureStylesheet(href) {
  const existing = document.querySelector(`link[data-mosaicboard-style="${href}"]`);
  if (existing) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.setAttribute('data-mosaicboard-style', href);
  document.head.appendChild(link);
}

ensureStylesheet(new URL('./style.css', import.meta.url).href);
ensureStylesheet(new URL('./icons.css', import.meta.url).href);

/**
 * Keeps the app window inside the area the host gives it. `top=52` leaves a
 * fixed 52px site header uncovered; the renderer measures the container (not the
 * window) for transitions, so this also keeps screen motion inside the area.
 */
function applyTopInset() {
  if (!container) return 0;
  const raw = param('top') ?? container.dataset.mbTop ?? '';
  const inset = Number(raw);
  if (!Number.isFinite(inset) || inset <= 0) return 0;
  container.style.top = `${inset}px`;
  container.dataset.mbTop = String(inset);
  return inset;
}

function setupLauncher() {
  const toggle = document.querySelector('.launcher-toggle');
  const menu = document.querySelector('.demo-links');
  if (!toggle || !menu) return;
  const close = () => {
    menu.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
  };
  toggle.addEventListener('click', (event) => {
    event.stopPropagation();
    const open = menu.hidden;
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (event) => {
    if (!menu.hidden && !event.target.closest('.launcher')) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) close();
  });
  for (const link of menu.querySelectorAll('a')) {
    if (link.getAttribute('href') === `?app=${appParam}`) link.setAttribute('aria-current', 'page');
  }
}

function showFatal(error) {
  // Fallback when the renderer itself could not be reached: same instant
  // error-coloured toast with a ~20-character summary as renderer.showError.
  const raw = error?.format ? error.format() : String(error?.message ?? error);
  const title = raw.split('\n')[0].split(' | ')[0].trim();
  const chars = Array.from(title);
  const summary = chars.length > 20 ? `${chars.slice(0, 20).join('')}…` : title;
  const toast = document.createElement('div');
  toast.className = 'mb-error-panel mb-error-toast';
  toast.setAttribute('role', 'alert');
  toast.setAttribute('data-mb-error-toast', '');
  toast.textContent = summary;
  document.body.appendChild(toast);
}

setupLauncher();

async function main() {
  if (!container) {
    showFatal(new Error('mosaicboard v5: #app-root not found on this page'));
    return;
  }
  if (!appParam) {
    showFatal(new Error('mosaicboard v5: missing ?app= manifest path'));
    return;
  }
  const topInset = applyTopInset();
  const appUrl = new URL(appParam, window.location.href).href;
  const wasmUrl = new URL('../wren/dist/mosaicboard-wren.wasm', import.meta.url).href;
  const logger = new Logger({ level: 'info', scope: 'mosaicboard' });
  const loader = createFetchLoader();
  const renderer = new WebRenderer({ container });
  const platform = createWebPlatform();
  let engine = null;
  let runtime = null;
  try {
    engine = await WrenEngine.load(wasmUrl, {
      onOutput: (line) => logger.info(`System.print: ${line}`),
    });
    runtime = new MosaicRuntime({ loader, renderer, engine, logger, platform });
    await runtime.start(appUrl);
    window.mosaicboard = { version: VERSION, runtime, renderer, engine, logger, platform, appUrl, topInset };
    // The app has drawn its first screen: a host page's loading splash can retire.
    window.dispatchEvent(new CustomEvent('mosaicboard:ready', { detail: window.mosaicboard }));
  } catch (error) {
    logger.error(error?.format ? error.format() : String(error?.stack ?? error));
    if (renderer && typeof renderer.showError === 'function') renderer.showError(error);
    else showFatal(error);
    window.mosaicboard = { version: VERSION, runtime, renderer, engine, logger, platform, appUrl, topInset, fatalError: error };
  }
}

main();
