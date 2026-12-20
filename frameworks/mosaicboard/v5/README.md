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
3. **テキスト入力の共通モーション（2026-12-21）**: テキスト入力欄の滑らかな動きを全ツール共通の既定にしました。
   - **光学カーソルを既定で有効化**: すべての `<input>` / `<textarea>` に、文字間を滑らかに移動する 2px の
     カーソル（`renderer/web/caret.js`）が付きます。従来のオプトイン（`caret="smooth"`）は不要になり、
     ネイティブのカーソルに戻したい欄だけ `caret="native"` と書きます（属性の検証は従来どおり）。
     プロキシは `<body>` 直下の `position: fixed` 要素として重ねるため、**入力欄の DOM 構造は一切変わりません**
     （旧版の `.mb-caret-host` ラッパーは廃止。`flex: 1` の検索欄などが崩れません）。
   - **フォーカス下線のアニメーション**: Material 2 風の下線は、フォーカス時に 2px の Primary ラインが
     下端中央から伸び（`background-size: 0% → 100%`、`--mb-ease-emphasized` 260ms）、同時に休止時の
     1px グレー下線が透明へ抜けます。塗り色のホバー／フォーカス変化も従来どおり補間されます。
   - 入力中はカーソルの点滅を止めて常時点灯し、700ms 止まると点滅を再開します。IME 変換中・範囲選択中は
     ネイティブ描画に戻ります。`prefers-reduced-motion: reduce` ではすべての遷移が 1ms になり、
     点滅も止まります。
   - 角丸・余白・高さ・クラス名（`.mb-input` / `.mb-textarea`）は変えていません（動きの追加のみ）。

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
