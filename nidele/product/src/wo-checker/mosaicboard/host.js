// ホスト側の薄い接着コード（チェッカー / mosaicboard v5）
//
// v5 に無いのは次の 2 つだけで、どちらもこのページ側で補う。
//   1. 旧版が IndexedDB（checker-db）と localStorage（wo-checker-v1〜v3）に
//      保存していたデータの引き継ぎ。旧版のデータは消さずに読み出すだけ。
//   2. 旧版の保存先が IndexedDB なので、その読み出しは非同期になる。エンジン
//      より先に migrate() を await してから app.js を読み込む。
//
// 書き込むのは新しい保存形式（mosaicboard:<アプリ名>:state）だけ。
// 形式は app/logic.wren の _decode / _save と同じ、タブ区切りの 1 本のテキスト。

const STATE_KEY = 'mosaicboard:wo-checker:state';
const LEGACY_KEYS = ['wo-checker-v3', 'wo-checker-v2', 'wo-checker-v1'];
const DB_NAME = 'checker-db';
const DB_STORE = 'app-state';
const DB_KEY = 'state';

const TAB = '\t';
const LINE = '\n';

function esc(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\t/g, '\\t')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n');
}

/** 旧版の items / さらに古い links を、新しいタスクの並びに揃える。 */
function normalizeItems(workspace) {
  if (Array.isArray(workspace.links)) {
    return workspace.links.map((link) => ({
      text: String(link?.name || link?.url || ''),
      done: false,
    }));
  }
  if (!Array.isArray(workspace.items)) return [];
  return workspace.items.map((item) => ({
    text: String(item?.text || item?.name || ''),
    done: Boolean(item?.done),
  }));
}

/** 旧版の state を、新しい保存形式のテキストにする。 */
function encode(legacy) {
  const workspaces = Array.isArray(legacy?.workspaces) ? legacy.workspaces : [];
  if (workspaces.length === 0) return null;
  let active = workspaces.findIndex((w) => w?.id === legacy.activeWorkspaceId);
  if (active < 0) active = 0;
  const lines = ['mb1', `A${TAB}${active}`];
  for (const workspace of workspaces) {
    const title = String(workspace?.title ?? '');
    const memo = String(workspace?.memo ?? '');
    lines.push(`B${TAB}${esc(title)}${TAB}${esc(memo)}`);
    for (const item of normalizeItems(workspace)) {
      lines.push(`T${TAB}${item.done ? '1' : '0'}${TAB}${esc(item.text)}`);
    }
  }
  return lines.join(LINE);
}

function readLocalStorage() {
  for (const key of LEGACY_KEYS) {
    let raw = null;
    try {
      raw = localStorage.getItem(key);
    } catch {
      return null;
    }
    if (!raw) continue;
    try {
      return JSON.parse(raw);
    } catch {
      continue;
    }
  }
  return null;
}

function readIndexedDb() {
  return new Promise((resolve) => {
    let request;
    try {
      request = indexedDB.open(DB_NAME, 1);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      // 旧版がまだ一度も保存していない場合に、空の DB を作ってしまわない。
      try {
        request.transaction.abort();
      } catch { /* ignore */ }
    };
    request.onerror = () => resolve(null);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.close();
        resolve(null);
        return;
      }
      try {
        const tx = db.transaction(DB_STORE, 'readonly');
        const get = tx.objectStore(DB_STORE).get(DB_KEY);
        get.onsuccess = () => {
          resolve(get.result ?? null);
          db.close();
        };
        get.onerror = () => {
          resolve(null);
          db.close();
        };
      } catch {
        db.close();
        resolve(null);
      }
    };
  });
}

/**
 * 旧版のデータを、新しい保存形式へ一度だけ引き継ぐ。
 * 新形式がまだ無いときだけ書き、旧データはそのまま残す。
 */
export async function migrate() {
  let current = null;
  try {
    current = localStorage.getItem(STATE_KEY);
  } catch {
    return; // localStorage が使えない環境ではメモリ保存に任せる（エンジン側が落ちない）
  }
  if (current) return;
  const legacy = readLocalStorage() ?? (await readIndexedDb());
  if (!legacy) return;
  const encoded = encode(legacy);
  if (encoded === null) return;
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify({ k: 'string', v: encoded }));
  } catch {
    // 容量超過などは旧版のデータを残したまま諦める（新形式は起動時に作られる）。
  }
}
