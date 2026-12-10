---
title: "The newsroom is now open"
date: 2026-12-10
summary: "A sample post for the Markdown-powered newsroom, available in seven languages."
sample: true
---

Hi, this is Sentaro. The newsroom now publishes articles written in **plain Markdown** — no build step, no external libraries.

This post doubles as a formatting sample. To add an article, copy this file and rewrite it.

![Sample image for the newsroom](./assets/sample.svg)

## What is supported

- Headings, **bold**, *italic* and ~~strikethrough~~
- Nested lists
  - second level
  - second level
- [Links](https://search3958.github.io/) — external ones open in a new tab
- `inline code` and fenced code blocks

## A table

| Item | Value |
| --- | :---: |
| Languages | 7 |
| Article format | Markdown |
| External libraries | none |

## Quote and code

> Quotes are rendered like this.
> Two lines in a row stay inside one quote.

```js
const greeting = "Hello";
console.log(greeting);
```

---

### Adding an article

1. Create `articles/en/<slug>.md`
2. Add one entry to `posts.yaml`
3. Add the other languages if you have them (a missing language falls back to Japanese)

See `newsroom/README.md` for details.
