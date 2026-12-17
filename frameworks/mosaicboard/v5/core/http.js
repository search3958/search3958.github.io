// Minimal HTTP client used by the Wren `HTTP.get(url, onSuccess[, onError])` API.
// The runtime only needs `get(url) -> Promise<string>`; tests inject their own.

export function createFetchHttpClient(fetchImpl = null, { timeoutMs = 15000 } = {}) {
  const doFetch = fetchImpl ?? ((...args) => globalThis.fetch(...args));
  return {
    async get(url) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        let response;
        try {
          response = await doFetch(url, {
            method: 'GET',
            headers: { Accept: 'application/json, text/plain, */*' },
            signal: controller?.signal,
            cache: 'no-store',
          });
        } catch (err) {
          if (err?.name === 'AbortError') throw new Error(`Request timed out after ${timeoutMs} ms`);
          throw new Error(`Network error: ${err?.message ?? err}`);
        }
        if (!response.ok) {
          throw new Error(`HTTP ${response.status} ${response.statusText ?? ''}`.trim());
        }
        return await response.text();
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}
