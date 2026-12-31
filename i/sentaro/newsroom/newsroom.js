/*!
 * Sentaro Newsroom - shared runtime
 * ・多言語 UI（ja / en / ko / kp / zh / zh-hk / ru）
 * ・posts.yaml（小さな YAML サブセット）のパーサ
 * ・外部依存なしの Markdown レンダラ（XSS 安全）
 *
 * 生成物はすべて自前のタグだけで組み立て、Markdown 内の生 HTML は
 * テキストとしてエスケープする。URL はスキームを検査してから使う。
 */
(function (global) {
  "use strict";

  /* ------------------------------------------------------------------ *
   * 言語
   * ------------------------------------------------------------------ */

  var LANG_CODES = ["ja", "en", "ko", "kp", "zh", "zh-hk", "ru"];

  /* 言語セレクタに出す名前（その言語自身の表記） */
  var LANG_LABELS = {
    ja: "日本語",
    en: "English",
    ko: "한국어",
    kp: "조선어",
    zh: "简体中文",
    "zh-hk": "繁體中文",
    ru: "Русский"
  };

  var LANGS = {
    ja: {
      htmlLang: "ja",
      locale: "ja_JP",
      title: "ニュースルーム | Sentaro",
      description: "Sentaroの最新ニュース、プロダクトの更新、開発の記録をお届けします。",
      keywords: "Sentaro, ニュースルーム, ニュース, お知らせ, アップデート, プロダクト",
      heroTitle: "ニュースルーム",
      lead: "Sentaroの最新ニュース、プロダクトの更新、開発の記録をお届けします。",
      listTitle: "最新のニュース",
      empty: "まだニュースはありません。",
      error: "ニュースを読み込めませんでした。",
      sampleBadge: "サンプル",
      langLabel: "言語",
      backToList: "ニュースルームに戻る",
      articleNotFoundTitle: "記事が見つかりませんでした",
      articleNotFound: "リンクが古いか、記事がまだ公開されていません。",
      articleLoadError: "記事を読み込めませんでした。",
      articleEmpty: "この記事にはまだ本文がありません。",
      publishedOn: "公開日",
      sourceLabel: "原文",
      fallbackNote: "この記事は現在{language}版のみで提供しています。",
      contactTitle: "お問い合わせ",
      contactDescription: "何かございましたらご遠慮なくお問い合わせください。",
      contactButton: "フォームを表示",
      languageNames: {
        ja: "日本語",
        en: "英語",
        ko: "韓国語",
        kp: "朝鮮語",
        zh: "中国語（簡体字）",
        "zh-hk": "中国語（繁体字）",
        ru: "ロシア語"
      }
    },
    en: {
      htmlLang: "en",
      locale: "en_US",
      title: "Newsroom | Sentaro",
      description: "The latest news from Sentaro: product updates and notes from development.",
      keywords: "Sentaro, newsroom, news, announcements, updates, products",
      heroTitle: "Newsroom",
      lead: "The latest news from Sentaro: product updates and notes from development.",
      listTitle: "Latest news",
      empty: "There are no news items yet.",
      error: "Could not load the news.",
      sampleBadge: "Sample",
      langLabel: "Language",
      backToList: "Back to the newsroom",
      articleNotFoundTitle: "Article not found",
      articleNotFound: "The link may be out of date, or the article has not been published yet.",
      articleLoadError: "Could not load the article.",
      articleEmpty: "This article does not have any content yet.",
      publishedOn: "Published",
      sourceLabel: "Source",
      fallbackNote: "This article is currently available only in {language}.",
      contactTitle: "Contact us",
      contactDescription: "Please feel free to get in touch if you have any questions.",
      contactButton: "Open the contact form",
      languageNames: {
        ja: "Japanese",
        en: "English",
        ko: "Korean",
        kp: "North Korean",
        zh: "Simplified Chinese",
        "zh-hk": "Traditional Chinese",
        ru: "Russian"
      }
    },
    ko: {
      htmlLang: "ko",
      locale: "ko_KR",
      title: "뉴스룸 | Sentaro",
      description: "Sentaro의 최신 뉴스와 제품 업데이트, 개발 기록을 전합니다.",
      keywords: "Sentaro, 뉴스룸, 뉴스, 공지, 업데이트, 제품",
      heroTitle: "뉴스룸",
      lead: "Sentaro의 최신 뉴스와 제품 업데이트, 개발 기록을 전합니다.",
      listTitle: "최신 뉴스",
      empty: "아직 뉴스가 없습니다.",
      error: "뉴스를 불러오지 못했습니다.",
      sampleBadge: "샘플",
      langLabel: "언어",
      backToList: "뉴스룸으로 돌아가기",
      articleNotFoundTitle: "글을 찾을 수 없습니다",
      articleNotFound: "링크가 오래되었거나 글이 아직 공개되지 않았습니다.",
      articleLoadError: "글을 불러오지 못했습니다.",
      articleEmpty: "이 글에는 아직 본문이 없습니다.",
      publishedOn: "공개일",
      sourceLabel: "원문",
      fallbackNote: "이 글은 현재 {language}로만 제공됩니다.",
      contactTitle: "문의하기",
      contactDescription: "궁금한 점이 있으시면 언제든지 문의해 주세요.",
      contactButton: "문의 양식 열기",
      languageNames: {
        ja: "일본어",
        en: "영어",
        ko: "한국어",
        kp: "조선어",
        zh: "중국어(간체)",
        "zh-hk": "중국어(번체)",
        ru: "러시아어"
      }
    },
    kp: {
      htmlLang: "ko-KP",
      locale: "ko_KP",
      title: "소식방 | Sentaro",
      description: "Sentaro의 최신 소식과 제품 갱신, 개발 기록을 전합니다.",
      keywords: "Sentaro, 소식방, 소식, 알림, 갱신, 제품",
      heroTitle: "소식방",
      lead: "Sentaro의 최신 소식과 제품 갱신, 개발 기록을 전합니다.",
      listTitle: "최신 소식",
      empty: "아직 소식이 없습니다.",
      error: "소식을 불러오지 못했습니다.",
      sampleBadge: "본보기",
      langLabel: "언어",
      backToList: "소식방으로 돌아가기",
      articleNotFoundTitle: "글을 찾을 수 없습니다",
      articleNotFound: "련결이 오래되었거나 글이 아직 공개되지 않았습니다.",
      articleLoadError: "글을 불러오지 못했습니다.",
      articleEmpty: "이 글에는 아직 본문이 없습니다.",
      publishedOn: "공개일",
      sourceLabel: "원문",
      fallbackNote: "이 글은 현재 {language}로만 제공됩니다.",
      contactTitle: "문의하기",
      contactDescription: "문의하실 내용이 있으면 언제든지 련락해 주십시오.",
      contactButton: "문의 양식 열기",
      languageNames: {
        ja: "일본어",
        en: "영어",
        ko: "조선어",
        kp: "조선어",
        zh: "중국어(간체)",
        "zh-hk": "중국어(번체)",
        ru: "로씨야어"
      }
    },
    zh: {
      htmlLang: "zh-CN",
      locale: "zh_CN",
      title: "新闻中心 | Sentaro",
      description: "了解 Sentaro 的最新消息、产品更新和开发记录。",
      keywords: "Sentaro, 新闻中心, 新闻, 公告, 更新, 产品",
      heroTitle: "新闻中心",
      lead: "了解 Sentaro 的最新消息、产品更新和开发记录。",
      listTitle: "最新消息",
      empty: "目前还没有消息。",
      error: "无法加载消息。",
      sampleBadge: "示例",
      langLabel: "语言",
      backToList: "返回新闻中心",
      articleNotFoundTitle: "找不到文章",
      articleNotFound: "链接可能已过期，或文章尚未发布。",
      articleLoadError: "无法加载文章。",
      articleEmpty: "这篇文章还没有正文。",
      publishedOn: "发布日期",
      sourceLabel: "原文",
      fallbackNote: "本文目前仅提供{language}版本。",
      contactTitle: "联系我们",
      contactDescription: "如有任何问题，欢迎随时联系我们。",
      contactButton: "打开联系表单",
      languageNames: {
        ja: "日文",
        en: "英文",
        ko: "韩文",
        kp: "朝鲜语",
        zh: "简体中文",
        "zh-hk": "繁体中文",
        ru: "俄文"
      }
    },
    "zh-hk": {
      htmlLang: "zh-Hant-HK",
      locale: "zh_HK",
      title: "新聞中心 | Sentaro",
      description: "了解 Sentaro 的最新消息、產品更新及開發記錄。",
      keywords: "Sentaro, 新聞中心, 新聞, 公告, 更新, 產品",
      heroTitle: "新聞中心",
      lead: "了解 Sentaro 的最新消息、產品更新及開發記錄。",
      listTitle: "最新消息",
      empty: "目前還沒有消息。",
      error: "無法載入消息。",
      sampleBadge: "示例",
      langLabel: "語言",
      backToList: "返回新聞中心",
      articleNotFoundTitle: "找不到文章",
      articleNotFound: "連結可能已失效，或文章尚未發佈。",
      articleLoadError: "無法載入文章。",
      articleEmpty: "這篇文章還沒有正文。",
      publishedOn: "發佈日期",
      sourceLabel: "原文",
      fallbackNote: "本文目前僅提供{language}版本。",
      contactTitle: "聯絡我們",
      contactDescription: "如有任何問題，歡迎隨時聯絡我們。",
      contactButton: "開啟聯絡表單",
      languageNames: {
        ja: "日文",
        en: "英文",
        ko: "韓文",
        kp: "朝鮮語",
        zh: "簡體中文",
        "zh-hk": "繁體中文",
        ru: "俄文"
      }
    },
    ru: {
      htmlLang: "ru",
      locale: "ru_RU",
      title: "Новости | Sentaro",
      description: "Последние новости Sentaro: обновления продуктов и заметки о разработке.",
      keywords: "Sentaro, новости, объявления, обновления, продукты, разработка",
      heroTitle: "Новости",
      lead: "Последние новости Sentaro: обновления продуктов и заметки о разработке.",
      listTitle: "Последние записи",
      empty: "Пока нет новостей.",
      error: "Не удалось загрузить новости.",
      sampleBadge: "Пример",
      langLabel: "Язык",
      backToList: "Вернуться к новостям",
      articleNotFoundTitle: "Статья не найдена",
      articleNotFound: "Возможно, ссылка устарела или статья ещё не опубликована.",
      articleLoadError: "Не удалось загрузить статью.",
      articleEmpty: "У этой статьи пока нет текста.",
      publishedOn: "Опубликовано",
      sourceLabel: "Источник",
      fallbackNote: "Эта статья пока доступна только на {language}.",
      contactTitle: "Связаться с нами",
      contactDescription: "Если у вас есть вопросы или замечания, напишите нам — будем рады помочь.",
      contactButton: "Открыть форму",
      languageNames: {
        ja: "японском языке",
        en: "английском языке",
        ko: "корейском языке",
        kp: "северокорейском варианте корейского языка",
        zh: "китайском языке",
        "zh-hk": "традиционном китайском языке",
        ru: "русском языке"
      }
    }
  };

  /**
   * サイト共通の selectedLang 表記（ja / en / ko / kp / zh / zh-hk / ru）に正規化する。
   * headerv2.js などが使う ko-kp / zh-tw / zh-CN も受け付ける。
   */
  function normalizeLang(raw) {
    if (typeof raw !== "string") return null;
    var v = raw.trim().toLowerCase().replace(/_/g, "-");
    if (!v) return null;
    if (v === "ru" || v.indexOf("ru-") === 0) return "ru";
    if (v === "zh-hk" || v === "zh-tw" || v === "zh-hant" || v.indexOf("zh-hant") === 0) return "zh-hk";
    if (v === "zh" || v === "zh-cn" || v === "zh-hans" || v.indexOf("zh-hans") === 0) return "zh";
    if (v === "kp" || v === "ko-kp" || v.indexOf("ko-kp") === 0) return "kp";
    if (v === "ko" || v.indexOf("ko-") === 0) return "ko";
    if (v === "en" || v.indexOf("en-") === 0) return "en";
    if (v === "ja" || v.indexOf("ja-") === 0) return "ja";
    return null;
  }

  function storedLang() {
    try {
      return normalizeLang(global.localStorage.getItem("selectedLang"));
    } catch (error) {
      return null;
    }
  }

  /*
   * サイトの他のページ（headerv2.js・lang.js・check.js）が読む selectedLang の表記。
   * 内部の短い符号（kp / zh-hk）ではなく、サイト全体で使われている表記で保存する。
   */
  var STORAGE_CODES = {
    ja: "ja",
    en: "en",
    ko: "ko",
    kp: "ko-kp",
    zh: "zh",
    "zh-hk": "zh-tw",
    ru: "ru"
  };

  function storageCode(lang) {
    var code = normalizeLang(lang);
    return (code && STORAGE_CODES[code]) || "ja";
  }

  function browserLang() {
    var list = [];
    try {
      if (global.navigator && global.navigator.languages) list = Array.prototype.slice.call(global.navigator.languages);
      if (!list.length && global.navigator && global.navigator.language) list = [global.navigator.language];
    } catch (error) {
      list = [];
    }
    for (var i = 0; i < list.length; i += 1) {
      var code = normalizeLang(list[i]);
      if (code) return code;
    }
    return null;
  }

  /** URL の ?lang= → localStorage → ブラウザ言語 → ja の順で決める。 */
  function resolveLang() {
    var fromUrl = null;
    try {
      fromUrl = normalizeLang(new URLSearchParams(global.location.search).get("lang"));
    } catch (error) {
      fromUrl = null;
    }
    var lang = fromUrl || storedLang() || browserLang() || "ja";
    storeLang(lang);
    return lang;
  }

  function storeLang(lang) {
    var value = storageCode(lang);
    try {
      global.localStorage.setItem("selectedLang", value);
    } catch (error) {
      /* ストレージが使えなくても表示は続ける */
    }
  }

  /* ------------------------------------------------------------------ *
   * 日付
   * ------------------------------------------------------------------ */

  var MONTHS = {
    en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
    ru: ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"]
  };

  /** "2026-12-10" → 言語ごとの表記。ISO でない値はそのまま返す。 */
  function formatDate(value, lang) {
    var text = value == null ? "" : String(value).trim();
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
    if (!m) return text;
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return text;
    switch (normalizeLang(lang)) {
      case "en":
        return MONTHS.en[mo - 1] + " " + d + ", " + y;
      case "ru":
        return d + " " + MONTHS.ru[mo - 1] + " " + y + " г.";
      case "ko":
      case "kp":
        return y + "년 " + mo + "월 " + d + "일";
      default:
        return y + "年" + mo + "月" + d + "日";
    }
  }

  function languageName(forLang, ofLang) {
    var dict = LANGS[normalizeLang(forLang) || "ja"] || LANGS.ja;
    return dict.languageNames[normalizeLang(ofLang) || "ja"] || LANGS.ja.languageNames.ja;
  }

  /* ------------------------------------------------------------------ *
   * 小さな YAML サブセットパーサ
   *   posts.yaml 用。マップ・リスト・引用符付き文字列・| と > のブロック
   *   スカラー・コメントだけを扱う。複数ドキュメントやアンカーは非対応。
   * ------------------------------------------------------------------ */

  function parseYaml(source) {
    var lines = String(source == null ? "" : source)
      .replace(/^\uFEFF/, "")
      .replace(/\r\n?/g, "\n")
      .split("\n");
    var at = 0;

    function indentOf(line) {
      return /^ */.exec(line)[0].length;
    }

    function isIgnorable(line) {
      var t = line.trim();
      return t === "" || t.charAt(0) === "#";
    }

    function skipIgnorable() {
      while (at < lines.length && isIgnorable(lines[at])) at += 1;
    }

    function unquote(text) {
      var v = String(text).trim();
      if (v.length >= 2 && v.charAt(0) === '"') {
        var dm = /^"((?:[^"\\]|\\.)*)"/.exec(v);
        if (dm) {
          return dm[1]
            .replace(/\\u([0-9a-fA-F]{4})/g, function (all, hex) {
              return String.fromCharCode(parseInt(hex, 16));
            })
            .replace(/\\(["\\/bfnrt])/g, function (all, ch) {
              return { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" }[ch];
            });
        }
      }
      if (v.length >= 2 && v.charAt(0) === "'") {
        var sm = /^'((?:[^']|'')*)'/.exec(v);
        if (sm) return sm[1].replace(/''/g, "'");
      }
      return null;
    }

    function readScalar(text) {
      var v = String(text).trim();
      if (v === "") return null;
      var quoted = unquote(v);
      if (quoted !== null) return quoted;
      v = v.replace(/\s+#.*$/, "").trim();
      if (v === "true") return true;
      if (v === "false") return false;
      if (v === "null" || v === "~") return null;
      if (/^-?\d+(?:\.\d+)?$/.test(v)) return Number(v);
      return v;
    }

    function readBlockScalar(parentIndent, style) {
      var collected = [];
      var minIndent = Infinity;
      while (at < lines.length) {
        var line = lines[at];
        if (line.trim() === "") {
          collected.push("");
          at += 1;
          continue;
        }
        var ind = indentOf(line);
        if (ind <= parentIndent) break;
        if (ind < minIndent) minIndent = ind;
        collected.push(line);
        at += 1;
      }
      while (collected.length && collected[collected.length - 1] === "") collected.pop();
      var content = collected.map(function (line) {
        if (line === "") return "";
        return line.slice(minIndent === Infinity ? 0 : minIndent);
      });
      if (style === ">") {
        var folded = "";
        for (var k = 0; k < content.length; k += 1) {
          var current = content[k];
          if (current === "") folded += "\n";
          else folded += (folded && folded.charAt(folded.length - 1) !== "\n" ? " " : "") + current;
        }
        return folded;
      }
      return content.join("\n");
    }

    function parseMap(indent) {
      var obj = {};
      for (;;) {
        skipIgnorable();
        if (at >= lines.length) break;
        var line = lines[at];
        var ind = indentOf(line);
        if (ind !== indent) break;
        var content = line.slice(ind);
        if (/^-(\s|$)/.test(content)) break;
        var colon = content.indexOf(":");
        if (colon < 0) break;
        var key = content.slice(0, colon).trim().replace(/^["']|["']$/g, "");
        var rawValue = content.slice(colon + 1).trim();
        at += 1;
        if (rawValue === "") {
          skipIgnorable();
          if (at < lines.length) {
            var nextIndent = indentOf(lines[at]);
            var nextIsItem = /^-(\s|$)/.test(lines[at].slice(nextIndent));
            if (nextIndent > ind || (nextIndent === ind && nextIsItem)) {
              obj[key] = parseBlock(nextIndent);
              continue;
            }
          }
          obj[key] = null;
        } else if (/^[|>][+-]?$/.test(rawValue)) {
          obj[key] = readBlockScalar(ind, rawValue.charAt(0));
        } else {
          obj[key] = readScalar(rawValue);
        }
      }
      return obj;
    }

    function parseList(indent) {
      var list = [];
      for (;;) {
        skipIgnorable();
        if (at >= lines.length) break;
        var line = lines[at];
        var ind = indentOf(line);
        if (ind !== indent) break;
        var content = line.slice(ind);
        if (!/^-(\s|$)/.test(content)) break;
        var rest = content.slice(1).trim();
        if (rest === "") {
          at += 1;
          list.push(parseBlock(indent + 2));
          continue;
        }
        if (rest.indexOf(":") >= 0 && !/^["'\[{]/.test(rest)) {
          /* "- key: value" はその行を 2 つ字下げしたマップとして読み直す */
          lines[at] = new Array(indent + 3).join(" ") + rest;
          list.push(parseMap(indent + 2));
          continue;
        }
        list.push(readScalar(rest));
        at += 1;
      }
      return list;
    }

    function parseBlock(indent) {
      skipIgnorable();
      if (at >= lines.length) return null;
      var line = lines[at];
      var ind = indentOf(line);
      if (ind < indent) return null;
      if (ind > indent) indent = ind;
      if (/^-(\s|$)/.test(line.slice(ind))) return parseList(ind);
      return parseMap(ind);
    }

    var result = parseBlock(0);
    return result;
  }

  function coerceLocalizedMap(value) {
    var out = {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return out;
    Object.keys(value).forEach(function (key) {
      var code = normalizeLang(key);
      if (!code) return;
      var text = value[key];
      if (text == null) return;
      out[code] = String(text);
    });
    return out;
  }

  function comparePosts(a, b) {
    if (a.date === b.date) return 0;
    if (!a.date) return 1;
    if (!b.date) return -1;
    return a.date < b.date ? 1 : -1;
  }

  /**
   * posts.yaml を { languages: [...], posts: [...] } に整える。
   * posts は新しい日付順（同じ日付はファイル内の順）。
   */
  function parsePosts(yamlText) {
    var doc = parseYaml(yamlText);
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) doc = {};
    var languages = Array.isArray(doc.languages)
      ? doc.languages.map(normalizeLang).filter(function (code, index, all) {
          return code && all.indexOf(code) === index;
        })
      : LANG_CODES.slice();
    if (!languages.length) languages = LANG_CODES.slice();
    var raw = Array.isArray(doc.posts) ? doc.posts : [];
    var posts = raw
      .filter(function (post) {
        return post && typeof post === "object" && typeof post.slug === "string" && post.slug.trim();
      })
      .map(function (post) {
        return {
          slug: String(post.slug).trim(),
          date: post.date == null ? "" : String(post.date).trim(),
          sample: post.sample === true,
          hidden: post.hidden === true,
          source: post.source == null ? "" : String(post.source).trim(),
          image: post.image == null ? "" : String(post.image).trim(),
          titles: coerceLocalizedMap(post.titles),
          summaries: coerceLocalizedMap(post.summaries)
        };
      })
      .filter(function (post) {
        return !post.hidden;
      })
      .sort(comparePosts);
    return { languages: languages, posts: posts };
  }

  function pickLocalized(map, lang) {
    if (!map || typeof map !== "object") return "";
    var code = normalizeLang(lang) || "ja";
    var order = [code, "ja", "en", "ko", "zh", "zh-hk", "kp", "ru"];
    for (var i = 0; i < order.length; i += 1) {
      var value = map[order[i]];
      if (typeof value === "string" && value.trim()) return value;
    }
    return "";
  }

  /* ------------------------------------------------------------------ *
   * フロントマター
   * ------------------------------------------------------------------ */

  /**
   * `---` で囲んだ key: value を読む（入れ子・複数行は非対応）。
   * posts.yaml から補える項目（title / date / summary / source / image / sample）だけを想定。
   */
  function parseFrontMatter(text) {
    var src = String(text == null ? "" : text)
      .replace(/^\uFEFF/, "")
      .replace(/\r\n?/g, "\n");
    var m = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(src);
    if (!m) return { data: {}, body: src };
    var data = {};
    m[1].split("\n").forEach(function (line) {
      var kv = /^\s*(?:-\s+)?([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
      if (!kv) return;
      var value = kv[2].trim();
      if (value.length >= 2 && (value.charAt(0) === '"' || value.charAt(0) === "'")) {
        var quote = value.charAt(0);
        var close = value.indexOf(quote, 1);
        if (close > 0) value = value.slice(1, close);
      }
      value = value.replace(/\s+#.*$/, "").trim();
      if (value === "true") data[kv[1]] = true;
      else if (value === "false") data[kv[1]] = false;
      else data[kv[1]] = value;
    });
    return { data: data, body: m[2] };
  }

  /* ------------------------------------------------------------------ *
   * Markdown
   * ------------------------------------------------------------------ */

  var HTML_ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" };

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"'`]/g, function (ch) {
      return HTML_ESCAPES[ch];
    });
  }

  function unescapeBasic(value) {
    return String(value)
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&#96;/g, "`")
      .replace(/&amp;/g, "&");
  }

  var SAFE_SCHEMES = /^(https?|mailto|tel):/;

  /** 危険なスキーム・制御文字を弾いた URL。使えなければ null。 */
  function safeUrl(raw) {
    if (raw == null) return null;
    var url = String(raw).replace(/[\u0000-\u001F\u007F]/g, "").trim();
    if (!url) return null;
    var probe = url.replace(/&amp;/g, "&");
    try {
      probe = decodeURIComponent(probe);
    } catch (error) {
      /* 不正な % エスケープはそのまま検査する */
    }
    probe = probe.replace(/[\s\u0000-\u001F\u007F]/g, "").toLowerCase();
    if (/^(javascript|vbscript|data|file|blob|about):/.test(probe)) return null;
    if (/^[a-z][a-z0-9+.-]*:/.test(probe) && !SAFE_SCHEMES.test(probe)) return null;
    return url;
  }

  function absoluteHref(url) {
    return String(url).replace(/&amp;/g, "&");
  }

  function isExternalHref(url, siteHost) {
    var value = absoluteHref(url);
    var m = /^https?:\/\/([^/?#]+)/i.exec(value);
    if (!m) return false;
    if (!siteHost) return true;
    var host = m[1].toLowerCase().replace(/^www\./, "");
    return host !== String(siteHost).toLowerCase().replace(/^www\./, "");
  }

  function applyEmphasis(text) {
    var s = String(text);
    s = s.replace(/~~([\s\S]+?)~~/g, "<del>$1</del>");
    s = s.replace(/\*\*\*([\s\S]+?)\*\*\*/g, "<strong><em>$1</em></strong>");
    s = s.replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/___([\s\S]+?)___/g, "<strong><em>$1</em></strong>");
    s = s.replace(/(^|[\s(（「])__([\s\S]+?)__(?=[\s.,;:!?、。)\]）]|$)/g, "$1<strong>$2</strong>");
    s = s.replace(/(^|[\s(（「])_(?!\s)([\s\S]+?)_(?=[\s.,;:!?、。)\]）]|$)/g, "$1<em>$2</em>");
    s = s.replace(/(^|[^*])\*(?![\s*])([^*]+?)\*(?!\*)/g, "$1<em>$2</em>");
    return s;
  }

  /**
   * リンク・画像を拾って HTML にし、プレースホルダに退避する。
   * 入力 s はエスケープ済みテキスト（プレースホルダを含んでよい）。
   */
  function replaceLinksAndImages(s, stash, opts) {
    var out = "";
    var i = 0;
    while (i < s.length) {
      var open = s.indexOf("[", i);
      if (open < 0) {
        out += s.slice(i);
        break;
      }
      var isImage = open > 0 && s.charAt(open - 1) === "!";
      var depth = 0;
      var close = -1;
      for (var j = open; j < s.length; j += 1) {
        var ch = s.charAt(j);
        if (ch === "[") depth += 1;
        else if (ch === "]") {
          depth -= 1;
          if (depth === 0) {
            close = j;
            break;
          }
        }
      }
      if (close < 0 || s.charAt(close + 1) !== "(") {
        out += s.slice(i, open + 1);
        i = open + 1;
        continue;
      }
      var k = close + 2;
      while (k < s.length && /\s/.test(s.charAt(k))) k += 1;
      var dest = "";
      if (s.charAt(k) === "<") {
        var endAngle = s.indexOf(">", k);
        if (endAngle < 0) {
          out += s.slice(i, open + 1);
          i = open + 1;
          continue;
        }
        dest = s.slice(k + 1, endAngle);
        k = endAngle + 1;
      } else {
        var start = k;
        var parens = 0;
        for (; k < s.length; k += 1) {
          var c = s.charAt(k);
          if (c === "(") parens += 1;
          else if (c === ")") {
            if (parens === 0) break;
            parens -= 1;
          } else if (/\s/.test(c) && parens === 0) break;
        }
        dest = s.slice(start, k);
      }
      while (k < s.length && /\s/.test(s.charAt(k))) k += 1;
      var title = "";
      if (s.charAt(k) === '"' || s.charAt(k) === "'") {
        var q = s.charAt(k);
        var qEnd = s.indexOf(q, k + 1);
        if (qEnd > k) {
          title = s.slice(k + 1, qEnd);
          k = qEnd + 1;
        }
      } else if (s.indexOf("&quot;", k) === k) {
        var dqEnd = s.indexOf("&quot;", k + 6);
        if (dqEnd > 0) {
          title = s.slice(k + 6, dqEnd);
          k = dqEnd + 6;
        }
      } else if (s.indexOf("&#39;", k) === k) {
        var sqEnd = s.indexOf("&#39;", k + 5);
        if (sqEnd > 0) {
          title = s.slice(k + 5, sqEnd);
          k = sqEnd + 5;
        }
      }
      while (k < s.length && /\s/.test(s.charAt(k))) k += 1;
      if (s.charAt(k) !== ")") {
        out += s.slice(i, open + 1);
        i = open + 1;
        continue;
      }
      var rawDest = unescapeBasic(dest);
      var url = safeUrl(rawDest);
      if (!url) {
        out += s.slice(i, open + 1);
        i = open + 1;
        continue;
      }
      var alt = s.slice(open + 1, close);
      var titleAttr = title ? ' title="' + escapeHtml(unescapeBasic(title)) + '"' : "";
      out += s.slice(i, isImage ? open - 1 : open);
      if (isImage) {
        out += stash(
          '<img src="' + escapeHtml(absoluteHref(url)) + '" alt="' + alt + '"' + titleAttr + ' loading="lazy" decoding="async">'
        );
      } else {
        var label = applyEmphasis(alt.trim());
        var external = isExternalHref(url, opts && opts.siteHost);
        var rel = external ? ' target="_blank" rel="noopener noreferrer"' : "";
        out += stash(
          '<a href="' + escapeHtml(absoluteHref(url)) + '"' + titleAttr + rel + ">" + (label || escapeHtml(absoluteHref(url))) + "</a>"
        );
      }
      i = k + 1;
    }
    return out;
  }

  function linkify(text, siteHost) {
    return text.replace(/(^|[\s(（「])((?:https?:\/\/|www\.)[^\s<>"'\u0001\u0002]+)/g, function (all, before, rawUrl) {
      var url = rawUrl.replace(/[.,;:!?、。]+$/, "");
      while (url.slice(-1) === ")" && (url.match(/\(/g) || []).length < (url.match(/\)/g) || []).length) {
        url = url.slice(0, -1);
      }
      var href = /^www\./i.test(url) ? "https://" + url : url;
      if (!safeUrl(href)) return all;
      var external = isExternalHref(href, siteHost);
      var rel = external ? ' target="_blank" rel="noopener noreferrer"' : "";
      return before + '<a href="' + escapeHtml(href) + '"' + rel + ">" + escapeHtml(url) + "</a>";
    });
  }

  function renderInline(text, opts) {
    var tokens = [];
    function stash(html) {
      tokens.push(html);
      return "\u0001" + (tokens.length - 1) + "\u0002";
    }
    var s = String(text == null ? "" : text);
    s = s.replace(/[\u0000-\u0002\u0004-\u0008\u000B\u000C\u000E-\u001F]/g, "");
    s = s.replace(/(`+)([^`]|[^`][\s\S]*?)\1(?!`)/g, function (all, ticks, code) {
      var body = code;
      if (/^ .* $/.test(body) && body.trim()) body = body.slice(1, -1);
      return stash("<code>" + escapeHtml(body) + "</code>");
    });
    s = escapeHtml(s);
    s = replaceLinksAndImages(s, stash, opts);
    s = applyEmphasis(s);
    s = linkify(s, opts && opts.siteHost);
    return s.replace(/\u0001(\d+)\u0002/g, function (all, index) {
      return tokens[Number(index)] || "";
    });
  }

  var BLOCK_START_RE = /^ {0,3}(#{1,6}\s|```|~~~|>|(?:[-*+]|\d{1,9}[.)])\s)/;
  var CJK_LINE_JOIN_RE = /([\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef])\n(?=[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef])/g;
  var HR_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
  var TABLE_DIVIDER_RE = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/;

  function splitTableRow(line) {
    var row = line.trim();
    if (row.charAt(0) === "|") row = row.slice(1);
    if (row.charAt(row.length - 1) === "|") row = row.slice(0, -1);
    var cells = [];
    var current = "";
    for (var i = 0; i < row.length; i += 1) {
      var ch = row.charAt(i);
      if (ch === "\\" && row.charAt(i + 1) === "|") {
        current += "|";
        i += 1;
        continue;
      }
      if (ch === "|") {
        cells.push(current.trim());
        current = "";
        continue;
      }
      current += ch;
    }
    cells.push(current.trim());
    return cells;
  }

  function tableAlignment(cell) {
    var value = cell.replace(/\s/g, "");
    if (/^:-+:$/.test(value)) return "center";
    if (/-+:$/.test(value)) return "right";
    if (/^:-+$/.test(value) || /^:+$/.test(value)) return "left";
    return "";
  }

  function renderTable(headerLine, dividerLine, bodyLines, opts) {
    var heads = splitTableRow(headerLine);
    var aligns = splitTableRow(dividerLine).map(tableAlignment);
    var html = "<table><thead><tr>";
    heads.forEach(function (cell, index) {
      var align = aligns[index] ? ' style="text-align:' + aligns[index] + '"' : "";
      html += "<th" + align + ">" + renderInline(cell, opts) + "</th>";
    });
    html += "</tr></thead><tbody>";
    bodyLines.forEach(function (line) {
      var cells = splitTableRow(line);
      html += "<tr>";
      for (var i = 0; i < heads.length; i += 1) {
        var align = aligns[i] ? ' style="text-align:' + aligns[i] + '"' : "";
        html += "<td" + align + ">" + renderInline(cells[i] || "", opts) + "</td>";
      }
      html += "</tr>";
    });
    return html + "</tbody></table>";
  }

  function renderList(blockLines, baseIndent, ordered, opts) {
    var items = [];
    var current = null;
    blockLines.forEach(function (line) {
      var marker = /^( *)([-*+]|\d{1,9}[.)])( +)([\s\S]*)$/.exec(line);
      if (marker && marker[1].length <= baseIndent + 1) {
        var contentIndent = marker[1].length + marker[2].length + marker[3].length;
        if (current) items.push(current);
        current = { contentIndent: contentIndent, lines: [marker[4]], loose: false };
        return;
      }
      if (!current) return;
      if (!line.trim()) {
        current.lines.push("");
        current.loose = true;
        return;
      }
      var ind = /^ */.exec(line)[0].length;
      current.lines.push(line.slice(Math.min(ind, current.contentIndent)));
    });
    if (current) items.push(current);
    var tag = ordered ? "ol" : "ul";
    var lis = items.map(function (item) {
      var html = renderBlocks(item.lines, opts).trim();
      var single = /^<p>([\s\S]*)<\/p>$/.exec(html);
      if (!item.loose && single && single[1].indexOf("</p>") < 0) html = single[1];
      else if (!item.loose) html = html.replace(/^<p>([\s\S]*?)<\/p>/, "$1");
      return "<li>" + html + "</li>";
    });
    return "<" + tag + ">" + lis.join("") + "</" + tag + ">";
  }

  function renderBlocks(lines, opts) {
    var out = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }

      var fence = /^ {0,3}(```+|~~~+)[ \t]*([^`\s]*)[ \t]*$/.exec(line);
      if (fence) {
        var fenceChar = fence[1].charAt(0);
        var fenceLength = fence[1].length;
        var closing = new RegExp("^ {0,3}" + (fenceChar === "`" ? "`" : "~") + "{" + fenceLength + ",}[ \t]*$");
        i += 1;
        var code = [];
        while (i < lines.length && !closing.test(lines[i])) {
          code.push(lines[i]);
          i += 1;
        }
        i += 1;
        var language = fence[2] ? ' class="language-' + escapeHtml(fence[2]) + '"' : "";
        out.push("<pre><code" + language + ">" + escapeHtml(code.join("\n")) + "</code></pre>");
        continue;
      }

      var heading = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(line);
      if (heading) {
        var level = heading[1].length;
        out.push("<h" + level + ">" + renderInline(heading[2], opts) + "</h" + level + ">");
        i += 1;
        continue;
      }

      if (HR_RE.test(line)) {
        out.push("<hr>");
        i += 1;
        continue;
      }

      if (/^ {0,3}>/.test(line)) {
        var quoted = [];
        while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
          quoted.push(lines[i].replace(/^ {0,3}> ?/, ""));
          i += 1;
        }
        out.push("<blockquote>" + renderBlocks(quoted, opts) + "</blockquote>");
        continue;
      }

      if (line.indexOf("|") >= 0 && i + 1 < lines.length && TABLE_DIVIDER_RE.test(lines[i + 1])) {
        var headerLine = line;
        var dividerLine = lines[i + 1];
        i += 2;
        var bodyLines = [];
        while (i < lines.length && lines[i].trim() && lines[i].indexOf("|") >= 0) {
          bodyLines.push(lines[i]);
          i += 1;
        }
        out.push(renderTable(headerLine, dividerLine, bodyLines, opts));
        continue;
      }

      var listMarker = /^( {0,3})([-*+]|\d{1,9}[.)])( +)(.*)$/.exec(line);
      if (listMarker) {
        var baseIndent = listMarker[1].length;
        var ordered = /\d/.test(listMarker[2]);
        var blockLines = [];
        while (i < lines.length) {
          var current = lines[i];
          if (!current.trim()) {
            var look = i + 1;
            while (look < lines.length && !lines[look].trim()) look += 1;
            if (look >= lines.length) break;
            var lookIndent = /^ */.exec(lines[look])[0].length;
            var lookMarker = /^( *)([-*+]|\d{1,9}[.)])( +)/.exec(lines[look]);
            /* 種類の違うリストが始まったら、そこでこのリストは終わり */
            if (lookMarker && lookIndent <= baseIndent + 1 && /\d/.test(lookMarker[2]) !== ordered) break;
            var resumes = lookIndent > baseIndent || /^ {0,3}([-*+]|\d{1,9}[.)])\s/.test(lines[look]);
            if (resumes) {
              blockLines.push("");
              i += 1;
              continue;
            }
            break;
          }
          var ind = /^ */.exec(current)[0].length;
          var hereMarker = /^( *)([-*+]|\d{1,9}[.)])( +)/.exec(current);
          if (hereMarker && ind <= baseIndent + 1 && /\d/.test(hereMarker[2]) !== ordered) break;
          if (ind > baseIndent || /^ {0,3}([-*+]|\d{1,9}[.)])\s/.test(current)) {
            blockLines.push(current);
            i += 1;
            continue;
          }
          if (!BLOCK_START_RE.test(current) && blockLines.length && blockLines[blockLines.length - 1].trim()) {
            blockLines.push(current);
            i += 1;
            continue;
          }
          break;
        }
        out.push(renderList(blockLines, baseIndent, ordered, opts));
        continue;
      }

      var paragraph = [];
      while (i < lines.length && lines[i].trim()) {
        if (paragraph.length && (BLOCK_START_RE.test(lines[i]) || HR_RE.test(lines[i]))) break;
        paragraph.push(lines[i].replace(/^[ \t]+/, ""));
        i += 1;
      }
      var joined = paragraph.join("\n");
      joined = joined
        .replace(/ {2,}\n/g, "\u0003")
        .replace(/\\\n/g, "\u0003")
        /* 日本語などの全角文字どうしの改行は、空白を挟まずにつなぐ */
        .replace(CJK_LINE_JOIN_RE, "$1")
        .replace(/\n/g, " ");
      out.push("<p>" + renderInline(joined, opts).replace(/\u0003/g, "<br>") + "</p>");
    }
    return out.join("\n");
  }

  /**
   * Markdown → HTML。
   * 対応: 見出し / 太字・斜体・打消し / リンク・画像 / 箇条書き（入れ子） /
   *       引用 / コード（フェンス・インライン）/ 表 / 水平線 / 生 URL。
   * 生 HTML は常にエスケープし、javascript: などの URL は無効化する。
   */
  function renderMarkdown(markdown, options) {
    var opts = options || {};
    var text = String(markdown == null ? "" : markdown)
      .replace(/^\uFEFF/, "")
      .replace(/\r\n?/g, "\n")
      .replace(/\t/g, "    ");
    return renderBlocks(text.split("\n"), opts).trim();
  }

  var API = {
    LANG_CODES: LANG_CODES,
    LANG_LABELS: LANG_LABELS,
    LANGS: LANGS,
    normalizeLang: normalizeLang,
    storedLang: storedLang,
    browserLang: browserLang,
    resolveLang: resolveLang,
    storeLang: storeLang,
    storageCode: storageCode,
    formatDate: formatDate,
    languageName: languageName,
    parseYaml: parseYaml,
    parsePosts: parsePosts,
    pickLocalized: pickLocalized,
    parseFrontMatter: parseFrontMatter,
    renderMarkdown: renderMarkdown,
    renderInline: renderInline,
    escapeHtml: escapeHtml,
    safeUrl: safeUrl
  };

  global.SentaroNewsroom = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})(typeof window !== "undefined" ? window : globalThis);
