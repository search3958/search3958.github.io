// JSON Studio — Wren owns the screen state and its labels. The JSON parser,
// formatter, key sorter, escape/unescape, syntax highlighting and the foldable
// tree stay in the browser (page script) and are driven through `jobTicket`:
//
//   format|<indent>|<n>   minify|<n>     sort|<indent>|<n>
//   escape|<n>            unescape|<n>   indent|<indent>|<n>
//   copy|<n>              download|<n>   collapse|<n>
//
// The page reports back through `pageEvent`:
//   validate|<tone>|<pill>|<text>    sizes|<input>|<output>
//   structure|<text>                 tab|<name>             toast|<message>

class Parts {
  static of(text, separator, count) {
    var parts = []
    var rest = text
    while (parts.count < count - 1) {
      var index = rest.indexOf(separator)
      if (index == -1) break
      parts.add(rest[0...index])
      if (index + 1 >= rest.count) {
        rest = ""
        break
      }
      rest = rest[(index + 1)..-1]
    }
    parts.add(rest)
    return parts
  }
}

class App {
  construct new() {
    _seq = 0
    UI.set("validatePill", I18n.t("status.idlePill"))
    UI.set("validateText", I18n.t("status.idleText"))
    UI.set("sizeInfo", I18n.t("foot.sizeZero"))
    UI.set("structureInfo", "")
    UI.hide("jobTicket")
    UI.hide("pageEvent")
  }

  send(command) {
    _seq = _seq + 1
    UI.set("jobTicket", "%(command)|%(_seq)")
  }

  // --- commands ---------------------------------------------------------------

  sample() { send("sample") }
  clearAll() { send("clear") }
  format() { send("format|" + UI.get("indent")) }
  minify() { send("minify") }
  sortKeys() { send("sort|" + UI.get("indent")) }
  escape() { send("escape") }
  unescape() { send("unescape") }
  indentChanged() { send("indent|" + UI.get("indent")) }
  copyResult() { send("copy") }
  downloadResult() { send("download") }
  collapseAll() { send("collapse") }
  resultTabChanged() { }

  // --- messages from the page -------------------------------------------------

  pageEventChanged() {
    var value = UI.get("pageEvent")
    if (value == "") return
    var head = Parts.of(value, "|", 2)
    var kind = head[0]
    var rest = head.count > 1 ? head[1] : ""

    if (kind == "validate") {
      var fields = Parts.of(rest, "|", 3)
      var pill = fields.count > 1 ? fields[1] : ""
      var text = fields.count > 2 ? fields[2] : ""
      UI.set("validatePill", pill)
      UI.set("validateText", text)
      return
    }
    if (kind == "sizes") {
      var fields = Parts.of(rest, "|", 2)
      var inputSize = fields[0]
      var outputSize = fields.count > 1 ? fields[1] : ""
      UI.set("sizeInfo", "入力 %(inputSize) ／ 出力 %(outputSize)")
      return
    }
    if (kind == "structure") {
      UI.set("structureInfo", rest)
      return
    }
    if (kind == "tab") {
      if (rest == "text" || rest == "tree") UI.set("resultTab", rest)
      return
    }
    if (kind == "toast") {
      UI.toast(rest)
      return
    }
  }
}
