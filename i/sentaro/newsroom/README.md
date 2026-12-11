# Sentaro Newsroom

`https://search3958.github.io/support/` と同じ仕組み・同じ見た目で、**Markdown で書いた記事**を
7言語（日本語 / 英語 / 韓国語 / 朝鮮語 / 簡体字 / 繁体字 / ロシア語）で表示するニュースルームです。

外部ライブラリ・ビルド不要。フォルダをそのまま置けば動きます。

## ファイル構成

```
newsroom/
├── index.html                 記事一覧（/newsroom/ で開くページ）
├── article.html               記事ビューア（?slug=<slug>&lang=<lang>）
├── newsroom.js                多言語 UI・Markdown レンダラ・posts.yaml パーサ
├── newsroom.css               サポートページと揃えたスタイル
├── posts.yaml                 記事インデックス（タイトル・日付・概要）
└── articles/
    ├── ja/0f8-sk-hub-id.md    日本語
    ├── en/0f8-sk-hub-id.md    英語
    ├── ko/0f8-sk-hub-id.md    韓国語
    ├── kp/0f8-sk-hub-id.md    朝鮮語
    ├── zh/0f8-sk-hub-id.md    簡体字
    ├── zh-hk/0f8-sk-hub-id.md 繁体字
    └── ru/0f8-sk-hub-id.md    ロシア語
```

- URL: 一覧 `./` / 記事 `./article.html?slug=0f8-sk-hub-id&lang=ru`
- すべて `./` の相対パスなので、`i/sentaro/newsroom/` など別の場所へフォルダごと移しても動きます。
  共通ヘッダー・フッターだけは `https://search3958.github.io/frameworks/headerv2.js` を絶対 URL で読んでいます。

## 記事を追加する手順

1. **本文を書く** — `articles/<言語>/<slug>.md` を作る

   ```md
   ---
   title: "新しいアプリを公開しました"
   date: 2026-12-20
   summary: "1行の概要。"
   sample: false
   source: "https://example.com/original"
   ---

   本文を Markdown で書きます。
   ```

   - `title` / `date` / `summary` / `source` / `sample` は省略できます。
     省略した項目は `posts.yaml` の同じ slug の内容が使われます。
   - `source` を書くと、記事の末尾に「原文: <URL>」のリンクが付きます（元の文書へのリンク用）。
   - 本文に見出しを書く場合、ページの大見出しは `title` が使われるので、
     本文の先頭に同じ `#` 見出しを重ねる必要はありません。

2. **一覧に登録する** — `posts.yaml` の `posts:` に1件追加する

   ```yaml
   - slug: 2026-12-launch
     date: "2026-12-20"
     titles:
       ja: "新しいアプリを公開しました"
       en: "A new app is out"
       ru: "Вышло новое приложение"
     summaries:
       ja: "1行の概要。"
       en: "A one-line summary."
       ru: "Краткое описание."
   ```

   - `slug` は拡張子を除いたファイル名（英数字・ハイフン・アンダースコア・ピリオド、先頭は英数字）。
   - 一覧は `date` の新しい順（同じ日付はファイル内の順）に並びます。
   - `sample: true` で「サンプル」表示、`hidden: true` で一覧から隠せます（記事ページは開けます）。

3. **他の言語を足す** — 同じ slug で `articles/<言語>/<slug>.md` を置くだけ。
   翻訳が無い言語では 日本語 → 英語 の順に代替表示し、記事ページに
   「この記事は現在日本語版のみで提供しています。」と表示されます。

## 対応している Markdown

| 記法 | 書き方 |
| --- | --- |
| 見出し | `#` 〜 `######` |
| 太字・斜体・打消し | `**太字**`、`*斜体*`、`~~打消し~~` |
| リスト（入れ子可） | `- 項目` / `1. 項目`、2スペースで入れ子 |
| 引用 | `> 引用` |
| コード | `` `インライン` ``、` ``` ` で囲むブロック（言語名を書くと `class="language-…"`） |
| リンク・画像 | `[文字](URL)`、`![代替文字](画像URL)` |
| 表 | `| 見出し | 見出し |` ＋ `| --- | :---: |` |
| 水平線 | `---` |
| 生の URL | そのまま書くとリンクになる |

- 生の HTML は常にエスケープされ、`javascript:` などの危険な URL は無効化されます（XSS 対策）。
- 段落内の改行は、日本語などの全角文字どうしなら空白を挟まずにつながります。
  強制改行は行末に半角スペース2つ、または `\`。
- 画像を置くときは `newsroom/assets/` などを作り、`![説明](./assets/name.png)` のように
  `article.html` からの相対パスで書きます。

## 言語の決まり方

`?lang=` クエリ → `localStorage["selectedLang"]` → ブラウザの言語 → `ja` の順。
右上のセレクトで切り替えると `selectedLang` に保存し、`?lang=` を付けて再読み込みします。

`ja` / `en` / `ko` / `kp` / `zh` / `zh-hk` / `ru` のほか、`ko-kp`・`zh-tw`・`zh-CN`・`en-US`・`ru-RU`
などの表記も同じ言語として扱います。

## ローカルで確認する

```sh
cd newsroom
python3 -m http.server 8000
# http://localhost:8000/?lang=ru
# http://localhost:8000/article.html?slug=0f8-sk-hub-id&lang=ru
```

`file://` で開くと `fetch` が使えないため、必ず HTTP 経由で確認してください。

## メモ

- 共通ヘッダー（`frameworks/headerv2.js`）は、ページ内に既にある `<header>` 要素を削除して
  自分のヘッダーを差し込みます。記事ページの見出しブロックは `<header>` ではなく `<div>` で
  組んでください（消えてしまいます）。
- `check.js`（RedCheck）は読み込んでいません。`check.js` は `selectedLang` を
  `ja / en / zh / ko / kp / zh-tw` にしか正規化しないため、`ru` を選ぶと `en` などに上書きされてしまいます。
  ニュースルームでロシア語を選んだあと他ページへ移ると、他ページ側で言語が戻ることがあります。
  サイト全体でロシア語を維持したい場合は `check.js` の言語リストに `ru` を足す必要があります。
