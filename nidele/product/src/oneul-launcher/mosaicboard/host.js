// ホスト側の薄い接着コード（持ち場ランチャー / mosaicboard v5）
//
// v5 に無いのは次の 4 つだけで、どれもこのページ側で補う。
//   1. 旧版が IndexedDB（oneul-launcher-db）と localStorage（launchboard-v1/v2）に
//      保存していたデータの引き継ぎ。旧版のデータは消さずに読み出すだけ。
//   2. その読み出しが非同期なので、エンジンより先に migrate() を await する。
//   3. Wren から壁時計が読めないため、概要の挨拶に使う「いまの時刻」だけ渡す。
//   4. 旧版は favicon の読み込みに失敗したら画像を隠していた（onerror）。
//      読み込めない img を隠すだけの同じ振る舞いを、ここで page 全体に付ける。
//
// 書き込むのは新しい保存形式（mosaicboard:<アプリ名>:state）と hour だけ。
// 形式は app/logic.wren の decodeState / saveState と同じ、タブ区切りの 1 本のテキスト。

const STATE_KEY = 'mosaicboard:oneul-launcher:state';
const HOUR_KEY = 'mosaicboard:oneul-launcher:hour';
const LEGACY_KEYS = ['launchboard-v2', 'launchboard-v1'];
const DB_NAME = 'oneul-launcher-db';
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
    const links = Array.isArray(workspace?.links) ? workspace.links : [];
    for (const link of links) {
      const count = Number.isFinite(link?.accessCount) ? link.accessCount : 0;
      lines.push(`L${TAB}${count}${TAB}${esc(link?.name ?? '')}${TAB}${esc(link?.url ?? '')}`);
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
      // 旧版がまだ保存していない場合に、空の DB を作ってしまわない。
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

/** 旧版と同じく、読み込めない画像（favicon）は表示しない。 */
function hideBrokenImages() {
  document.addEventListener('error', (event) => {
    const target = event.target;
    if (target && target.tagName === 'IMG') target.style.visibility = 'hidden';
  }, true);
}

/** 概要の挨拶に使う時刻を、起動のたびに更新する。 */
function writeHour() {
  try {
    localStorage.setItem(HOUR_KEY, JSON.stringify({ k: 'number', v: new Date().getHours() }));
  } catch {
    // localStorage が使えない環境では挨拶が「こんにちは」のままになる。
  }
}

/** 旧版のデータを、新しい保存形式へ一度だけ引き継ぐ。 */
export async function migrate() {
  hideBrokenImages();
  writeHour();
  let current = null;
  try {
    current = localStorage.getItem(STATE_KEY);
  } catch {
    return;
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
