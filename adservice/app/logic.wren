// Sentaro Ad Service — 管理コンソール Wren ロジック
//
// Wren owns the screen state: tabs, the plan-driven form switch (banner /
// saetab_link), visibility of the order-result and admin sections, and status
// labels. The page script (app.js) owns the API calls and draws the dynamic
// hosts (plan cards, live preview, order status, admin dashboard) into the
// mosaicboard hosts, driven through `jobTicket`:
//
//   Wren → page (jobTicket "command|seq" or "command|arg|seq"):
//     connectApi   createOrder   openCheckout   refreshOrder   submitCreative
//     lookupOrder  connectAdmin  refreshAdmin   adminFilter|<value>   tab|<value>
//
//   page → Wren (pageEvent "kind|arg1|arg2|..."):
//     toast|<message>
//     status|<connection text>
//     selected|<planId>|<banner|saetab_link>|<plan name>
//     noselect
//     order|<status label>|<hasCheckout 0|1>
//     orderhide
//     adminok|<count>
//     adminoff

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

    UI.set("apiBase", "")
    UI.set("connStatus", I18n.t("api.idle"))
    UI.set("tab", "order")
    UI.set("selectedPlanText", I18n.t("plans.none"))
    UI.set("creativeType", I18n.t("creative.typeNone"))
    UI.set("resultStatus", "")
    UI.set("adminToken", "")
    UI.set("adminStatus", I18n.t("admin.disconnected"))
    UI.set("adminStatusFilter", "")

    UI.hide("jobTicket")
    UI.hide("pageEvent")
    UI.hide("bannerFields")
    UI.hide("saetabFields")
    UI.hide("orderResultCard")
    UI.hide("adminBody")
  }

  send(command) {
    _seq = _seq + 1
    UI.set("jobTicket", "%(command)|%(_seq)")
  }

  sendArg(command, argument) {
    _seq = _seq + 1
    UI.set("jobTicket", "%(command)|%(argument)|%(_seq)")
  }

  // ---- button handlers -------------------------------------------------------

  connectApi() { send("connectApi") }
  createOrder() { send("createOrder") }
  openCheckout() { send("openCheckout") }
  refreshOrder() { send("refreshOrder") }
  submitCreative() { send("submitCreative") }
  lookupOrder() { send("lookupOrder") }
  connectAdmin() { send("connectAdmin") }
  refreshAdmin() { send("refreshAdmin") }
  adminFilterChanged() { sendArg("adminFilter", UI.get("adminStatusFilter")) }
  tabChanged() { sendArg("tab", UI.get("tab")) }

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
    if (kind == "status") {
      UI.set("connStatus", rest)
      return
    }
    if (kind == "selected") {
      var f = Parts.of(rest, "|", 3)
      var type = f.count > 1 ? f[1] : ""
      var name = f.count > 2 ? f[2] : ""
      UI.set("selectedPlanText", "%(I18n.t("plans.selectedPrefix"))%(name)")
      if (type == "saetab_link") {
        UI.set("creativeType", I18n.t("creative.typeSaetab"))
        UI.hide("bannerFields")
        UI.show("saetabFields")
      } else {
        UI.set("creativeType", I18n.t("creative.typeBanner"))
        UI.hide("saetabFields")
        UI.show("bannerFields")
      }
      return
    }
    if (kind == "noselect") {
      UI.set("selectedPlanText", I18n.t("plans.none"))
      UI.set("creativeType", I18n.t("creative.typeNone"))
      UI.hide("bannerFields")
      UI.hide("saetabFields")
      return
    }
    if (kind == "order") {
      var f = Parts.of(rest, "|", 2)
      var label = f.count > 0 ? f[0] : ""
      var hasCheckout = f.count > 1 ? f[1] : "0"
      UI.set("resultStatus", label)
      UI.show("orderResultCard")
      if (hasCheckout == "1") {
        UI.show("openCheckoutBtn")
      } else {
        UI.hide("openCheckoutBtn")
      }
      return
    }
    if (kind == "orderhide") {
      UI.hide("orderResultCard")
      return
    }
    if (kind == "adminok") {
      UI.show("adminBody")
      UI.set("adminStatus", "%(I18n.t("admin.connectedPrefix"))%(rest)")
      return
    }
    if (kind == "adminoff") {
      UI.hide("adminBody")
      return
    }
  }
}
