// Sentaro AdService — 管理コンソール Wren ロジック (2026-12-26 全面刷新)
//
// Wren owns the left navigation (<tabs> bound to `tab`) and the workspace title.
// The page script (app.js) owns API calls, charts and the full-screen 新規広告 modal,
// driven through `jobTicket`:
//
//   Wren → page (jobTicket "command|seq"):
//     openNew   closeNew   createOrder   refreshAll   tab|<value>|seq
//
//   page → Wren (pageEvent "kind|arg1|..."):
//     toast|<message>
//     status|<connection text>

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

    UI.set("tab", "overview")
    applyView("overview")

    UI.hide("jobTicket")
    UI.hide("pageEvent")
  }

  send(command) {
    _seq = _seq + 1
    UI.set("jobTicket", "%(command)|%(_seq)")
  }

  sendArg(command, argument) {
    _seq = _seq + 1
    UI.set("jobTicket", "%(command)|%(argument)|%(_seq)")
  }

  // ---- view header + navigation ---------------------------------------------

  applyView(view) {
    if (view == "availability") {
      UI.set("viewTitle", I18n.t("view.availability.title"))
    } else if (view == "orders") {
      UI.set("viewTitle", I18n.t("view.orders.title"))
    } else if (view == "admin") {
      UI.set("viewTitle", I18n.t("view.admin.title"))
    } else {
      UI.set("viewTitle", I18n.t("view.overview.title"))
    }
  }

  tabChanged() {
    var view = UI.get("tab")
    applyView(view)
    sendArg("tab", view)
  }

  // ---- button handlers -------------------------------------------------------

  openNew() { send("openNew") }
  closeNew() { send("closeNew") }
  createOrder() { send("createOrder") }
  refreshAll() { send("refreshAll") }

  // ---- messages from the page ------------------------------------------------

  pageEventChanged() {
    var value = UI.get("pageEvent")
    if (value == "") return
    var parts = Parts.of(value, "|", 2)
    var kind = parts[0]
    var rest = parts.count > 1 ? parts[1] : ""

    if (kind == "toast") {
      UI.toast(rest)
      return
    }
  }
}
