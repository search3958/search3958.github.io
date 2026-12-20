// 配色スタジオ — Wren owns the screen state and the small labels around it.
// The colour engine (sRGB / OKLab / OKLCH tones, schemes, contrast, CSS /
// Compose / JSON export) and every rendered swatch stay in the browser (page
// script), driven through `jobTicket`:
//
//   random|<n>   copyLink|<n>   copyCode|<n>   downloadCode|<n>
//   mode|<n>     format|<n>
//
// The page reports back through `pageEvent`:
//   seederror|<message>   previewlabel|<text>   exportname|<file name>
//   ratio|<text>          toast|<message>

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
    UI.set("seedError", "")
    UI.set("previewModeLabel", I18n.t("preview.lightLabel"))
    UI.set("exportName", "")
    UI.set("checkerRatio", I18n.t("checker.ratio"))
    UI.hide("jobTicket")
    UI.hide("pageEvent")
  }

  send(command) {
    _seq = _seq + 1
    UI.set("jobTicket", "%(command)|%(_seq)")
  }

  // --- commands ---------------------------------------------------------------

  random() { send("random") }
  copyLink() { send("copyLink") }
  copyCode() { send("copyCode") }
  downloadCode() { send("downloadCode") }
  modeChanged() { send("mode") }
  formatChanged() { send("format") }

  // --- messages from the page -------------------------------------------------

  pageEventChanged() {
    var value = UI.get("pageEvent")
    if (value == "") return
    var head = Parts.of(value, "|", 2)
    var kind = head[0]
    var rest = head.count > 1 ? head[1] : ""

    if (kind == "seederror") {
      UI.set("seedError", rest)
      return
    }
    if (kind == "previewlabel") {
      UI.set("previewModeLabel", rest)
      return
    }
    if (kind == "exportname") {
      UI.set("exportName", rest)
      return
    }
    if (kind == "ratio") {
      UI.set("checkerRatio", rest)
      return
    }
    if (kind == "toast") {
      UI.toast(rest)
      return
    }
  }
}
