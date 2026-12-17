# mosaicboard v5 — 共通 Web エンジン

`search3958/mosaicboard` の Web エンジンを、サイト内の各アプリから読み込めるように配置したものです。
エンジン本体はこのディレクトリだけに依存し、読み込む側のページが別ディレクトリ（`/namu/hicss/` など）にあっても
スタイル・アイコン・Wasm の相対パスがそのまま解決されます。

- 版: **v5**（`mosaicboard` main / `2338789` 時点の `core/`・`renderer/web/`・`wren/dist/`・`web/` を同梱）
- 元リポジトリ: <https://github.com/search3958/mosaicboard>

## 使い方

```html
<div id="app-root"></div>
<link rel="stylesheet" href="/frameworks/mosaicboard/v5/web/style.css"> <!-- 省略可（自動注入されます） -->
<script type="module"
        src="/frameworks/mosaicboard/v5/web/app.js?app=./manifest.json&top=52"></script>
```

| クエリ | 意味 |
|---|---|
| `app` | 動かすアプリの `manifest.json`（ページからの相対 URL、または絶対 URL）。必須 |
| `top` | 上部の固定ヘッダーなど、アプリに使わせない高さ（px）。指定すると `#app-root` の上端をその分だけ下げ、ウィンドウと画面遷移がその領域に収まる |

- `style.css` と `icons.css` は `app.js` が `import.meta.url` 基準で自動的に `<link>` します（二重挿入しません）。
- `wren/dist/mosaicboard-wren.wasm` も同じくエンジン自身の URL から読みます。CDN は使いません。
- `manifest.json` の `locales` / テキストの `@string/key` / `I18n.setLocale` はそのまま使えます。
  言語の自動判定・切り替え・URL クエリ（`?lang=`）の解釈はアプリ（Wren）側の仕事です。

## v5 での変更（元リポジトリとの差分）

1. **ホスト領域への追従**: `top=` で `#app-root` をインセットできるようにし、画面遷移のジオメトリを
   ビューポートではなく **コンテナの矩形**から測るようにしました（`renderer/web/motion.js`）。
   遷移中のウィンドウは `position: fixed` ではなくコンテナ基準の `position: absolute` になります。
   これで 52px のサイトヘッダーと重ならず、拡大・クロップの中心もずれません。
2. **外部ページからの読み込み**: スタイルシートの自動注入、`?app=` 必須化（未指定時は分かりやすいエラー）、
   `window.mosaicboard` に `version` と `topInset` を公開。

## ファイル

```text
v5/
├── core/            パーサー・検証・状態・Wren ブリッジ・ランタイム
├── renderer/web/    DOM レンダラー・テーマ・モーション・カーソル
├── wren/dist/mosaicboard-wren.wasm
├── web/app.js       ブートストラップ（エントリー）
├── web/style.css    レンダラーのスタイル
├── web/icons.css    0f8 アイコン 100 種（インライン SVG マスク）
└── README.md
```

アプリ側は `manifest.json` と `app/main.ui`・`app/main.wren`・`locales/*.json` だけを持ちます。
例: `/namu/hicss/`（NaeCSS）。
