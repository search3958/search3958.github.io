// Regex Studio — Wren owns the screen state, the status line and the preset
// selection. The browser keeps what only it has: RegExp in a Worker, the
// highlight / match list / replacement DOM, the clipboard and the toast.
//
// Wren writes commands into `jobTicket` (each with a sequence number so the
// same command still fires twice):
//   preset|<index>|<n>   sample|<n>   clear|<n>   copyMatches|<n>   copyReplace|<n>
//
// The page reports back through `pageEvent`:
//   status|<tone>|<pill>|<text>    toast|<message>    preset|<index or -1>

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
    _activePreset = -99
    UI.set("statusPill", I18n.t("status.idlePill"))
    UI.set("statusText", I18n.t("status.idleText"))
    UI.hide("jobTicket")
    UI.hide("pageEvent")
  }

  // --- commands to the page ---------------------------------------------------

  send(command) {
    _seq = _seq + 1
    UI.set("jobTicket", "%(command)|%(_seq)")
  }

  preset0() { send("preset|0") }
  preset1() { send("preset|1") }
  preset2() { send("preset|2") }
  preset3() { send("preset|3") }
  preset4() { send("preset|4") }
  preset5() { send("preset|5") }
  preset6() { send("preset|6") }
  preset7() { send("preset|7") }
  preset8() { send("preset|8") }
  preset9() { send("preset|9") }

  sample() { send("sample") }
  clearAll() { send("clear") }
  copyMatches() { send("copyMatches") }
  copyReplace() { send("copyReplace") }

  // --- messages from the page -------------------------------------------------

  pageEventChanged() {
    var value = UI.get("pageEvent")
    if (value == "") return
    var head = Parts.of(value, "|", 2)
    var kind = head[0]
    var rest = head.count > 1 ? head[1] : ""

    if (kind == "status") {
      var fields = Parts.of(rest, "|", 3)
      var pill = fields.count > 1 ? fields[1] : ""
      var text = fields.count > 2 ? fields[2] : ""
      UI.set("statusPill", pill)
      UI.set("statusText", text)
      return
    }
    if (kind == "toast") {
      UI.toast(rest)
      return
    }
    if (kind == "preset") {
      var index = Num.fromString(rest)
      if (index == null) index = -1
      markPreset(index.round)
      return
    }
  }

  markPreset(index) {
    if (index == _activePreset) return
    if (_activePreset >= 0 && _activePreset < 10) setChipSelected(_activePreset, false)
    _activePreset = index
    if (_activePreset >= 0 && _activePreset < 10) setChipSelected(_activePreset, true)
  }

  setChipSelected(index, on) {
    var id = "preset" + index.toString
    if (DOM.exists(id)) DOM.setAttr(id, "selected", on)
  }
}
