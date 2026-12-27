// Text4pro — Wren owns the overlays (menus, confirm/message dialog, busy
// spinner, snackbar) and the screen-aware Escape handling. Every action is
// routed to the page engine through `jobTicket`; the engine keeps the data
// layer (localStorage "notes", OF8Account auth + batch upload/download via
// setItems, the card / trash / cloud list hosts, the listing ads, the custom
// Markdown editor, ZIP backup export/import, the copy button and the .txt
// download) and owns the mosaicboard screens: main (list), editor, trash,
// cloud, cover (theme list) and coverImages (image list, fullscreen
// transition) are separate <window> screens navigated with the engine's
// container-transform transition, so Wren no longer shows/hides full views.
//
// Wren → page (jobTicket "command|seq", or "command|arg|seq"):
//   new            create a note and open the editor screen
//   saveClose      save the active note and go back to the list screen
//   trashNote      move the active note to the trash (back to list, undoable snackbar)
//   copy           copy the open note's title + content to the clipboard
//   download       download the open note as .txt
//   backupExport   download every note as a ZIP backup
//   backupImport   pick a ZIP backup and merge its notes
//   trashOpen / trashClose
//   restoreAll / emptyTrash
//   upload         cloud upload (after the confirm dialog)
//   downloadFetch  fetch cloud notes, then open the cloud screen
//   dlSelectNew / dlClear / dlApply / cloudClose
//   login / logout
//   undo           run the snackbar's undo
//   snackTimer|token   ask the page to report back after 5 s
//
// page → Wren (pageEvent "kind|...") :
//   auth|in|<name>        auth|out
//   logindone
//   screen|<main|editor|trash|cloud|cover|coverImages>   a screen has just been mounted
//   result|<ok|error>|<message>
//   errmsg|<title>|<message>
//   cloudready
//   dlcount|<n>
//   snack|<0|1>|<message>
//   snacktimeout|<token>
//   closemenu             accmenu             escape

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
    _screen = "main"
    _menu = ""
    _dialog = ""
    _askMode = ""
    _snackToken = 0

    UI.set("askTitle", "")
    UI.set("askText", "")
    UI.set("accName", "")
    UI.set("searchQuery", "")
    UI.set("snackbarMsg", "")

    UI.hide("jobTicket")
    UI.hide("pageEvent")
    UI.hide("accWrap")
    UI.hide("loginBtn")
    UI.hide("backupMenu")
    UI.hide("backupCloudGroup")
    UI.hide("backupDivider")
    UI.hide("accMenu")
    UI.hide("busy")
    UI.hide("askDialog")
    UI.hide("snackbar")
    UI.hide("snackbarUndo")
  }

  send(command) {
    _seq = _seq + 1
    UI.set("jobTicket", "%(command)|%(_seq)")
  }

  sendArg(command, argument) {
    _seq = _seq + 1
    UI.set("jobTicket", "%(command)|%(argument)|%(_seq)")
  }

  // ---- topbar ----------------------------------------------------------------

  login() {
    closeMenus()
    UI.show("busy")
    send("login")
  }

  logout() {
    closeMenus()
    UI.show("busy")
    send("logout")
  }

  toggleBackupMenu() {
    if (_menu == "backup") {
      closeMenus()
      return
    }
    closeMenus()
    _menu = "backup"
    UI.show("backupMenu")
  }

  toggleAccMenu() {
    if (_menu == "acc") {
      closeMenus()
      return
    }
    closeMenus()
    _menu = "acc"
    UI.show("accMenu")
  }

  closeMenus() {
    if (_menu == "") return
    _menu = ""
    UI.hide("backupMenu")
    UI.hide("accMenu")
  }

  openAccountManage() {
    closeMenus()
    Location.open("https://search3958.github.io/accounts/index.html", true)
  }

  addNote() {
    closeMenus()
    send("new")
  }

  // ---- backup (ZIP) ----------------------------------------------------------

  backupExport() {
    closeMenus()
    send("backupExport")
  }

  backupImport() {
    closeMenus()
    send("backupImport")
  }

  // ---- cloud -----------------------------------------------------------------

  syncUpload() {
    closeMenus()
    ask(I18n.t("upload.title"), I18n.t("upload.text"), I18n.t("upload.ok"), false, "upload")
  }

  syncDownload() {
    closeMenus()
    UI.show("busy")
    send("downloadFetch")
  }

  dlSelectNew() { send("dlSelectNew") }
  dlClear() { send("dlClear") }
  dlApply() { send("dlApply") }

  dlCancel() { send("cloudClose") }

  // ---- editor ----------------------------------------------------------------

  editorBack() { send("saveClose") }
  saveNote() { send("saveClose") }
  trashNote() { send("trashNote") }
  copyNote() { send("copy") }
  downloadNote() { send("download") }

  // ---- cover picker ------------------------------------------------------------

  // 戻るは page が判断する（画像一覧ならテーマ一覧へ、テーマ一覧なら編集画面へ）
  coverBack() { send("coverBack") }

  // ---- trash -----------------------------------------------------------------

  openTrash() {
    closeMenus()
    send("trashOpen")
  }

  closeTrash() { send("trashClose") }
  restoreAll() { send("restoreAll") }

  emptyTrash() {
    ask(I18n.t("trash.emptyTitle"), I18n.t("trash.emptyText"), I18n.t("trash.emptyOk"), false, "emptyTrash")
  }

  // ---- dialogs & snackbar ----------------------------------------------------

  ask(title, text, okLabel, single, mode) {
    _askMode = mode
    UI.set("askTitle", title)
    UI.set("askText", text)
    UI.set("askOkBtn", okLabel)
    if (single) {
      UI.hide("askCancelBtn")
    } else {
      UI.show("askCancelBtn")
    }
    _dialog = "ask"
    UI.show("askDialog")
  }

  showMessage(title, text) {
    _askMode = ""
    UI.set("askTitle", title)
    UI.set("askText", text)
    UI.set("askOkBtn", I18n.t("action.close"))
    UI.hide("askCancelBtn")
    _dialog = "ask"
    UI.show("askDialog")
  }

  askOk() {
    UI.hide("askDialog")
    _dialog = ""
    var mode = _askMode
    _askMode = ""
    if (mode == "upload") {
      UI.show("busy")
      send("upload")
    } else if (mode == "emptyTrash") {
      send("emptyTrash")
    }
  }

  askCancel() {
    UI.hide("askDialog")
    _dialog = ""
    _askMode = ""
  }

  snackUndo() {
    _snackToken = _snackToken + 1
    UI.hide("snackbar")
    send("undo")
  }

  showSnack(undoFlag, message) {
    UI.set("snackbarMsg", message)
    if (undoFlag) {
      UI.show("snackbarUndo")
    } else {
      UI.hide("snackbarUndo")
    }
    UI.show("snackbar")
    _snackToken = _snackToken + 1
    sendArg("snackTimer", "%(_snackToken)")
  }

  setApplyCount(count) {
    var base = I18n.t("action.add")
    if (count > 0) {
      UI.set("dlApply", "%(base)（%(count)件）")
      DOM.setAttr("dlApply", "disabled", "false")
    } else {
      UI.set("dlApply", base)
      DOM.setAttr("dlApply", "disabled", "true")
    }
  }

  // ---- screen lifecycle ------------------------------------------------------

  // Every screen mounts with all of its elements visible; the fresh mount is
  // reset here (before the first paint) to the resting state of that screen.
  resetScreen(name) {
    _screen = name
    _menu = ""
    _dialog = ""
    _askMode = ""
    _snackToken = _snackToken + 1
    UI.hide("jobTicket")
    UI.hide("pageEvent")
    if (name == "main") {
      UI.hide("accWrap")
      UI.hide("loginBtn")
      UI.hide("backupMenu")
      UI.hide("backupCloudGroup")
      UI.hide("backupDivider")
      UI.hide("accMenu")
      UI.hide("askDialog")
      UI.hide("snackbar")
      UI.hide("snackbarUndo")
      UI.hide("busy")
    } else if (name == "editor") {
      UI.hide("snackbar")
      UI.hide("snackbarUndo")
    } else if (name == "trash") {
      UI.hide("askDialog")
      UI.hide("snackbar")
      UI.hide("snackbarUndo")
    }
  }

  handleEscape() {
    if (_menu != "") {
      closeMenus()
      return
    }
    if (_dialog == "ask") {
      askCancel()
      return
    }
    if (_screen == "editor") {
      editorBack()
    } else if (_screen == "cover" || _screen == "coverImages") {
      coverBack()
    } else if (_screen == "trash") {
      closeTrash()
    } else if (_screen == "cloud") {
      dlCancel()
    }
  }

  // ---- messages from the page -------------------------------------------------

  pageEventChanged() {
    var value = UI.get("pageEvent")
    if (value == "") return
    var head = Parts.of(value, "|", 2)
    var kind = head[0]
    var rest = head.count > 1 ? head[1] : ""

    if (kind == "auth") {
      if (_screen != "main") return
      var fields = Parts.of(rest, "|", 2)
      var state = fields.count > 0 ? fields[0] : ""
      var name = fields.count > 1 ? fields[1] : ""
      if (state == "in") {
        UI.set("accName", name)
        UI.hide("loginBtn")
        UI.show("accWrap")
        UI.show("backupCloudGroup")
        UI.show("backupDivider")
      } else {
        UI.set("accName", "")
        closeMenus()
        UI.hide("accWrap")
        UI.hide("backupCloudGroup")
        UI.hide("backupDivider")
        UI.show("loginBtn")
      }
      return
    }
    if (kind == "logindone") {
      if (_screen == "main") UI.hide("busy")
      return
    }
    if (kind == "screen") {
      resetScreen(rest)
      return
    }
    if (kind == "result") {
      var fields = Parts.of(rest, "|", 2)
      var tone = fields.count > 0 ? fields[0] : ""
      var message = fields.count > 1 ? fields[1] : ""
      if (_screen == "main") {
        UI.hide("busy")
        showMessage(tone == "ok" ? I18n.t("msg.done") : I18n.t("msg.error"), message)
      }
      return
    }
    if (kind == "errmsg") {
      var fields = Parts.of(rest, "|", 2)
      var title = fields.count > 0 ? fields[0] : I18n.t("msg.error")
      var message = fields.count > 1 ? fields[1] : ""
      if (_screen == "main") {
        UI.hide("busy")
        showMessage(title, message)
      }
      return
    }
    if (kind == "cloudready") {
      if (_screen == "main") UI.hide("busy")
      return
    }
    if (kind == "dlcount") {
      var count = Num.fromString(rest)
      setApplyCount(count is Num ? count : 0)
      return
    }
    if (kind == "snack") {
      var fields = Parts.of(rest, "|", 2)
      var undoFlag = fields.count > 0 && fields[0] == "1"
      var message = fields.count > 1 ? fields[1] : ""
      showSnack(undoFlag, message)
      return
    }
    if (kind == "snacktimeout") {
      if (rest == _snackToken.toString && (_screen == "main" || _screen == "trash" || _screen == "editor")) UI.hide("snackbar")
      return
    }
    if (kind == "closemenu") {
      closeMenus()
      return
    }
    if (kind == "accmenu") {
      toggleAccMenu()
      return
    }
    if (kind == "escape") {
      handleEscape()
      return
    }
  }
}
