// Host loader abstractions. The runtime only needs `resolve` and `loadText`;
// the browser uses fetch(), tests use an in-memory or filesystem loader.

function normalizePath(path) {
  const parts = path.split('/');
  const out = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else out.push('..');
    } else {
      out.push(part);
    }
  }
  const absolute = path.startsWith('/');
  return `${absolute ? '/' : ''}${out.join('/')}`;
}

function isAbsoluteUrl(value) {
  return /^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(value);
}

function resolvePath(base, relativePath) {
  if (isAbsoluteUrl(base)) return new URL(relativePath, base).href;
  if (isAbsoluteUrl(relativePath)) return relativePath;
  const slash = base.lastIndexOf('/');
  const dir = slash >= 0 ? base.slice(0, slash + 1) : '';
  if (relativePath.startsWith('/')) return normalizePath(relativePath);
  return normalizePath(dir + relativePath);
}

/** Browser loader backed by fetch(). No external network is required beyond the app's own origin. */
export function createFetchLoader(fetchImpl = null) {
  const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  return {
    resolve: resolvePath,
    async loadText(url) {
      let response;
      try {
        response = await doFetch(url, { cache: 'no-store' });
      } catch (err) {
        throw new Error(`Network error while loading ${url}: ${err?.message ?? err}`);
      }
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText ?? ''}`.trim());
      return response.text();
    },
  };
}

/** In-memory loader for unit tests: files is a Map or object from path to string. */
export function createMemoryLoader(files) {
  const table = files instanceof Map ? files : new Map(Object.entries(files));
  return {
    resolve: resolvePath,
    async loadText(url) {
      if (!table.has(url)) throw new Error(`File not found: ${url}`);
      return table.get(url);
    },
  };
}

export { resolvePath };
