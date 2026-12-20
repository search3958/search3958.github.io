// 文字数カウンター — every count is computed here in Wren.
//
// Characters (UTF-16 code units, exactly like the original text.length),
// characters without whitespace, lines, words and UTF-8 bytes update while
// typing. A word is a run of Latin/digit characters (apostrophes and hyphens
// inside a word keep it together) or one Japanese character (hiragana,
// katakana, kanji), which is how Japanese text is naturally counted.

class Text {
  static isSpace(c) {
    if (c == 32 || c == 9 || c == 10 || c == 13 || c == 12 || c == 11) return true
    if (c == 0xA0 || c == 0x1680 || c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000) return true
    if (c >= 0x2000 && c <= 0x200A) return true
    return false
  }

  static isAlnum(c) {
    if (c >= 48 && c <= 57) return true
    if (c >= 65 && c <= 90) return true
    if (c >= 97 && c <= 122) return true
    if (c >= 0xFF10 && c <= 0xFF19) return true
    if (c >= 0xFF21 && c <= 0xFF3A) return true
    if (c >= 0xFF41 && c <= 0xFF5A) return true
    return false
  }

  static isJapanese(c) {
    if (c >= 0x3041 && c <= 0x309F) return true
    if (c >= 0x30A0 && c <= 0x30FF) return true
    if (c >= 0x31F0 && c <= 0x31FF) return true
    if (c >= 0x4E00 && c <= 0x9FFF) return true
    if (c >= 0x3400 && c <= 0x4DBF) return true
    if (c == 0x3005) return true
    if (c >= 0xFF66 && c <= 0xFF9F) return true
    return false
  }

  static isJoiner(c) {
    return c == 0x27 || c == 0x2019 || c == 0x2D
  }

  static bytesOf(c) {
    if (c <= 0x7F) return 1
    if (c <= 0x7FF) return 2
    if (c <= 0xFFFF) return 3
    return 4
  }

  static group(n) {
    var s = n.toString
    var out = ""
    var count = 0
    var i = s.count - 1
    while (i >= 0) {
      out = s[i] + out
      count = count + 1
      if (count % 3 == 0 && i > 0) out = "," + out
      i = i - 1
    }
    return out
  }
}

class App {
  construct new() {
    _mode = "all"
    UI.set("charCount", "0")
    UI.set("wordCount", "0")
    UI.set("lineCount", "1")
    UI.set("byteCount", "0")
    UI.set("charsLabel", I18n.t("stat.charsAll"))
    UI.hide("pageEvent")
    recount()
  }

  pageEventChanged() {
    // The page sends "input|<n>" after every keystroke; the textarea's bound
    // state has already been updated by the runtime when this runs.
    recount()
  }

  modeChanged() {
    var value = UI.get("countMode")
    _mode = value == "no-space" ? "no-space" : "all"
    UI.set("charsLabel", I18n.t(_mode == "no-space" ? "stat.charsNoSpace" : "stat.charsAll"))
    recount()
  }

  clearText() {
    UI.set("textInput", "")
    recount()
  }

  recount() {
    var text = UI.get("textInput")
    var cps = text.codePoints.toList
    var total = 0
    var visible = 0
    var bytes = 0
    var lines = 1
    var words = 0
    var inWord = false
    var i = 0
    var n = cps.count
    while (i < n) {
      var c = cps[i]
      var width = c > 0xFFFF ? 2 : 1
      total = total + width
      bytes = bytes + Text.bytesOf(c)
      if (c == 10) lines = lines + 1
      if (!Text.isSpace(c)) visible = visible + width

      if (Text.isAlnum(c)) {
        if (!inWord) {
          words = words + 1
          inWord = true
        }
      } else if (inWord && Text.isJoiner(c) && i + 1 < n && Text.isAlnum(cps[i + 1])) {
        // an apostrophe or hyphen inside a word keeps the run going
      } else {
        inWord = false
        if (Text.isJapanese(c)) words = words + 1
      }
      i = i + 1
    }

    UI.set("charCount", Text.group(_mode == "no-space" ? visible : total))
    UI.set("wordCount", Text.group(words))
    UI.set("lineCount", Text.group(lines))
    UI.set("byteCount", Text.group(bytes))
  }
}
