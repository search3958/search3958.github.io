// Sentaro AdService — 管理コンソール Wren ロジック (2026-12-26 v3)
//
// Wren owns the left navigation (<tabs> bound to `tab`), the workspace title
// and the 新規広告 screen. The 新規広告 screen is its own mosaicboard <window>
// (app/new.ui: manifest.screens.new), opened with UI.navigate("new") and closed
// with UI.back(). The engine's own smooth container-transform transition runs
// natively: the new window expands from the pressed ＋新規 button, the console
// behind it shrinks to 0.94 and dims, and going back replays it in reverse
// (cubic-bezier(0.65, 0.29, 0.01, 1), 420ms — renderer/web/motion.js).
//
// The page script (app.js) owns API calls, charts and the form contents,
// driven through `jobTicket`:
//
//   Wren → page (jobTicket "command|seq"):
//     createOrder   refreshAll   tab|<value>|seq
//
//   page → Wren (pageEvent "kind|arg1|..."):
//     toast|<message>
//     goto|<overview|availability|orders|admin>   (page asks to switch the tab)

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

  // mosaicboard's own screen transition (smooth, from the pressed button).
  openNew() {
    UI.navigate("new")
  }

  closeNew() {
    if (UI.canBack()) {
      UI.back()
    }
  }

  createOrder() { send("createOrder") }
  applyCoupon() { send("applyCoupon") }
  refreshAll() { send("refreshAll") }
  // v10: 注文詳細スクリーン (app/order.ui) の「戻る」「更新」
  closeOrder() { send("closeOrder") }
  refreshOrder() { send("refreshOrder") }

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
    if (kind == "goto") {
      if (rest == "") return
      UI.set("tab", rest)
      applyView(rest)
      sendArg("tab", rest)
      return
    }
  }
}
