# favicon-splash.js

ページを開いたとき、読み込みが終わるまで画面中央にそのページのファビコンを
Gmail の読み込み画面のように表示する、1 ファイルで完結するオーバーレイ。
mosaicboard には依存しないので、どのページ・どのツールでも `<script>` 1 本で使える。

## いちばん短い使い方

`<head>` の `<link rel="icon">` の後に置くだけ。

```html
<link rel="icon" href="icon.svg">
<script src="/frameworks/favicon-splash.js"></script>
```

- ファビコンは `<link rel="icon">`（`shortcut icon` / `apple-touch-icon` / `mask-icon`）から
  自動で選ぶ。無ければ `/favicon.ico`。それも無ければ控えめな代替アイコン。
- `DOMContentLoaded` / `load` で消える（最低表示 320ms でちらつきを防ぐ）。

## 非同期で描画するページ（mosaicboard など）

```html
<script src="/frameworks/favicon-splash.js"
        data-root="#app-root"
        data-bg="#F1F3F4"
        data-event="mosaicboard:ready"
        data-timeout="12000"></script>
```

`data-root` の要素に最初の子が描画された時点で消える。描画が失敗しても
`data-timeout`（既定 12 秒）で必ず消える。

## 属性

| 属性 | 既定 | 意味 |
| --- | --- | --- |
| `data-icon` | 自動 | ファビコン URL を明示 |
| `data-root` | `#app-root` | 初回描画を待つ要素のセレクタ（空文字で無効） |
| `data-event` | — | 追加で待つカスタムイベント（空白区切り）。`mosaicboard:ready` など |
| `data-bg` | `#ffffff` | オーバーレイの背景色（ページの背景に合わせる） |
| `data-accent` | `#1a73e8` | スピナーの色 |
| `data-size` | `48` | ファビコンの表示サイズ px |
| `data-ring` | `96` | スピナー円の直径 px |
| `data-timeout` | `12000` | 安全弁（ms） |
| `data-min` | `320` | 最低表示時間（ms） |
| `data-fade` | `300` | フェードアウト（ms） |
| `data-lock` | `true` | 表示中スクロールを固定する |
| `data-theme` | — | `dark` / `light` / `auto` |
| `data-label` | `Loading` | 読み上げ用ラベル |

## 消えるきっかけ（最初に成立したもの）

1. `data-root` の要素への初回描画
2. `data-event` / `mosaicboard:ready` / `page:ready` / `splash:ready` のカスタムイベント
3. `<body data-ready>`
4. `DOMContentLoaded` / `load`（`data-root` 待ちの間は除く）
5. `data-timeout` の安全弁

## 手で操作する

```js
window.FaviconSplash.finish(); // すぐ消す
window.FaviconSplash.show();   // もう一度出す（SPA の画面遷移など）
window.FaviconSplash.visible;  // 表示中か
window.addEventListener('favicon-splash:done', () => {});
```

`prefers-reduced-motion` ではアニメーションを止め、フェードもほぼ即時にする。
