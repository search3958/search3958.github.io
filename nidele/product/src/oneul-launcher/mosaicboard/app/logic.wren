// 持ち場ランチャー — ボードごとのリンク集と一括起動。
//
// UI は app/main.ui、ここは計算とデータだけを持つ。
// 保存は Storage("state") に 1 本のテキスト（1 行 1 レコード）。
//
//   mb1
//   A<TAB>選択中ボードの位置
//   B<TAB>タイトル<TAB>付箋
//   L<TAB>起動回数<TAB>名前<TAB>URL

var LINK_ROWS = 64
var BOARD_ROWS = 16
var TOP_ROWS = 5
var LINE = "\n"
var TAB = "\t"
var NIDELE_URL = "https://search3958.github.io/i/nidele/"
var POLICIES_URL = "https://search3958.github.io/policies/"


/// タブ区切り 1 行に収めるためのエスケープ。
class Codec {
  static esc(value) {
    var text = value.toString
    text = text.replace("\\", "\\\\")
    text = text.replace(TAB, "\\t")
    text = text.replace("\r", "\\r")
    text = text.replace(LINE, "\\n")
    return text
  }

  static unesc(value) {
    var points = value.codePoints.toList
    var out = []
    var i = 0
    while (i < points.count) {
      var code = points[i]
      if (code == 92 && i + 1 < points.count) {
        var next = points[i + 1]
        if (next == 116) {
          out.add(9)
          i = i + 2
        } else if (next == 114) {
          out.add(13)
          i = i + 2
        } else if (next == 110) {
          out.add(10)
          i = i + 2
        } else if (next == 92) {
          out.add(92)
          i = i + 2
        } else {
          out.add(code)
          i = i + 1
        }
      } else {
        out.add(code)
        i = i + 1
      }
    }
    var parts = []
    for (code in out) parts.add(String.fromCodePoint(code))
    return parts.join()
  }
}


/// URL を扱う小さな道具（Wren に URL パーサは無い）。
class Url {
  static normalize(value) {
    var text = value.trim()
    if (text.startsWith("http://") || text.startsWith("https://")) return text
    return "https://" + text
  }

  static host(value) {
    var text = value
    if (text.startsWith("https://")) {
      text = text[8..-1]
    } else if (text.startsWith("http://")) {
      text = text[7..-1]
    }
    var cut = text.count
    for (mark in ["/", "?", "#"]) {
      var index = text.indexOf(mark)
      if (index >= 0 && index < cut) cut = index
    }
    if (cut < text.count) text = text[0...cut]
    return text
  }

  static favicon(value) {
    var host = Url.host(value)
    if (host.count == 0) return ""
    return "https://www.google.com/s2/favicons?domain=" + host + "&sz=64"
  }
}


/// 文字列の並び順（符号位置の順）。Wren の String には比較演算子が無い。
class Text {
  static before(left, right) {
    var a = left.codePoints.toList
    var b = right.codePoints.toList
    var count = a.count
    if (b.count < count) count = b.count
    var i = 0
    while (i < count) {
      if (a[i] != b[i]) return a[i] < b[i]
      i = i + 1
    }
    return a.count < b.count
  }
}


class Link {
  construct new(name, url, count) {
    _name = name
    _url = url
    _count = count
  }

  name { _name }
  name=(value) { _name = value }
  url { _url }
  url=(value) { _url = value }
  count { _count }
  count=(value) { _count = value }

  encode() { "L" + TAB + _count.toString + TAB + Codec.esc(_name) + TAB + Codec.esc(_url) }
}


class Board {
  construct new(title, memo) {
    _title = title
    _memo = memo
    _links = []
  }

  title { _title }
  title=(value) { _title = value }
  memo { _memo }
  memo=(value) { _memo = value }
  links { _links }
  links=(value) { _links = value }
}


class App {
  // --- 言語 ----------------------------------------------------------------------
  // ページの言語ディレクトリ（/nidele/product/en/ など）か ?lang= から、
  // 表示する言語を決める。manifest.json の locales にこの 8 言語を持つ。

  applyLocale() {
    var wanted = ""
    var search = Location.search()
    if (search.startsWith("?")) search = search.count > 1 ? search[1..-1] : ""
    for (pair in search.split("&")) {
      var eq = pair.indexOf("=")
      if (eq > 0 && pair[0...eq] == "lang" && eq + 1 < pair.count) {
        wanted = pair[(eq + 1)..-1]
      }
    }
    if (wanted.count == 0) {
      var parts = Location.pathname().split("/")
      if (parts.count >= 2) wanted = parts[parts.count - 2]
    }
    var known = false
    for (code in ["ja", "en", "hi", "kp", "kr", "ru", "zh", "zh-tw", "zh-TW"]) {
      if (wanted == code) known = true
    }
    if (known) I18n.setLocale(wanted)
  }

  construct new() {
    applyLocale()
    _boards = []
    _active = 0
    _view = "links"
    _editingLink = -1
    _editingBoard = false
    _top = []
    loadState()
    render()
  }

  // --- 永続化 ------------------------------------------------------------------

  loadState() {
    var raw = Storage.get("state")
    if (raw.count > 0) decodeState(raw)
    if (_boards.count == 0) createDefaults()
    if (_active >= _boards.count) _active = _boards.count - 1
    if (_active < 0) _active = 0
  }

  createDefaults() {
    _boards = []
    var work = Board.new(I18n.t("defaultWorkTitle"), "")
    work.links.add(Link.new("Google", "https://www.google.com/", 0))
    work.links.add(Link.new("Gmail", "https://mail.google.com/", 0))
    work.links.add(Link.new(I18n.t("defaultLinkAboutNidele"), "https://search3958.github.io/i/nidele/", 0))
    work.links.add(Link.new(I18n.t("defaultLinkAboutSentaro"), "https://search3958.github.io/", 0))
    var dev = Board.new(I18n.t("defaultDevTitle"), "")
    dev.links.add(Link.new("GitHub", "https://github.com/", 0))
    dev.links.add(Link.new("MDN Web Docs", "https://developer.mozilla.org/", 0))
    var docs = Board.new(I18n.t("defaultDocsTitle"), "")
    _boards.add(work)
    _boards.add(dev)
    _boards.add(docs)
    _active = 0
  }

  decodeState(raw) {
    _boards = []
    var current = null
    for (line in raw.split(LINE)) {
      if (line.count == 0) continue
      var fields = line.split(TAB)
      var kind = fields[0]
      if (kind == "A") {
        var index = Num.fromString(fields.count > 1 ? fields[1] : "0")
        _active = index == null ? 0 : index
      } else if (kind == "B") {
        current = Board.new(fieldAt(fields, 1), fieldAt(fields, 2))
        _boards.add(current)
      } else if (kind == "L") {
        if (current == null) continue
        var count = Num.fromString(fieldAt(fields, 1))
        current.links.add(Link.new(fieldAt(fields, 2), fieldAt(fields, 3), count == null ? 0 : count))
      }
    }
  }

  fieldAt(fields, index) {
    if (index >= fields.count) return ""
    return Codec.unesc(fields[index])
  }

  saveState() {
    var lines = ["mb1", "A" + TAB + _active.toString]
    for (board in _boards) {
      lines.add("B" + TAB + Codec.esc(board.title) + TAB + Codec.esc(board.memo))
      for (link in board.links) lines.add(link.encode())
    }
    Storage.set("state", lines.join(LINE))
  }

  // --- 画面 --------------------------------------------------------------------

  hasBoard() { _boards.count > 0 }

  greetingText() {
    var hour = Num.fromString(Storage.get("hour"))
    if (hour == null) return I18n.t("greetingDay")
    if (hour >= 5 && hour < 11) return I18n.t("greetingMorning")
    if (hour >= 11 && hour < 18) return I18n.t("greetingDay")
    return I18n.t("greetingEvening")
  }

  render() {
    var hasBoard = hasBoard()
    if (hasBoard && (_active < 0 || _active >= _boards.count)) _active = 0

    var total = 0
    if (hasBoard) {
      var board = _boards[_active]
      total = board.links.count
      UI.set("boardTitle", board.title)
      UI.set("linkCount", I18n.t("linkCountFmt").replace("{n}", total.toString))
      UI.set("memo", board.memo)
    } else {
      UI.set("boardTitle", I18n.t("noBoardTitleShort"))
      UI.set("linkCount", "")
      UI.set("memo", "")
    }

    var i = 0
    while (i < LINK_ROWS) {
      if (i < total) {
        var link = _boards[_active].links[i]
        UI.set("ln%(i)", link.name)
        UI.set("lu%(i)", link.url)
        DOM.setText("op%(i)", link.name)
        DOM.setAttr("fav%(i)", "src", Url.favicon(link.url))
        UI.show("fr%(i)")
      } else {
        UI.hide("fr%(i)")
      }
      i = i + 1
    }

    var hiddenRows = total - LINK_ROWS
    if (hiddenRows > 0) {
      UI.set("overflowNote", I18n.t("overflowNote").replace("{hidden}", hiddenRows.toString).replace("{limit}", LINK_ROWS.toString))
      UI.show("overflowNote")
    } else {
      UI.hide("overflowNote")
    }

    if (!hasBoard) {
      UI.show("noBoardState")
      UI.hide("emptyState")
    } else if (total == 0) {
      UI.hide("noBoardState")
      UI.show("emptyState")
    } else {
      UI.hide("noBoardState")
      UI.hide("emptyState")
    }

    var j = 0
    while (j < BOARD_ROWS) {
      if (j < _boards.count) {
        var board = _boards[j]
        DOM.setText("bc%(j)", board.title)
        UI.set("bcn%(j)", "%(board.links.count)")
        DOM.setAttr("bc%(j)", "selected", j == _active && _view == "links" ? "true" : "false")
        UI.show("tf%(j)")
      } else {
        UI.hide("tf%(j)")
      }
      j = j + 1
    }
    DOM.setAttr("ovChip", "selected", _view == "overview" ? "true" : "false")

    if (_view == "overview") {
      UI.set("boardTitle", I18n.t("overview"))
      UI.hide("boardView")
      UI.show("overviewView")
      renderOverview()
    } else {
      UI.hide("overviewView")
      UI.show("boardView")
    }

    saveState()
  }

  renderOverview() {
    UI.set("greeting", greetingText())
    _top = []
    for (board in _boards) {
      for (link in board.links) _top.add(link)
    }
    // 起動回数の多い順、同じなら名前順（Wren の String には比較演算子が無い）。
    _top.sort {|a, b| a.count != b.count ? a.count > b.count : Text.before(a.name, b.name) }
    var shown = _top.count
    if (shown > TOP_ROWS) shown = TOP_ROWS
    var i = 0
    while (i < TOP_ROWS) {
      if (i < shown) {
        var link = _top[i]
        UI.set("tn%(i)", link.name)
        UI.set("tu%(i)", link.url)
        DOM.setText("top%(i)", link.name)
        DOM.setAttr("tfav%(i)", "src", Url.favicon(link.url))
        UI.show("tfr%(i)")
      } else {
        UI.hide("tfr%(i)")
      }
      i = i + 1
    }
  }

  // --- 画面切替 ----------------------------------------------------------------

  showOverview() {
    _view = "overview"
    render()
  }

  selectBoard(index) {
    if (index < 0 || index >= _boards.count) return
    _active = index
    _view = "links"
    render()
  }

  // --- リンク ------------------------------------------------------------------

  openLinkAt(index) {
    if (!hasBoard()) return
    var links = _boards[_active].links
    if (index < 0 || index >= links.count) return
    launch(links[index])
    render()
  }

  openTop(index) {
    if (index < 0 || index >= _top.count) return
    launch(_top[index])
    render()
  }

  launch(link) {
    link.count = link.count + 1
    Location.open(link.url, true)
  }

  launchAll() {
    if (!hasBoard()) return
    // ブラウザのポップアップ制限のため、1 回の操作でまとめて呼ぶ（旧版は 80ms 間隔だった）。
    for (link in _boards[_active].links) launch(link)
    render()
  }

  memoChanged() {
    if (!hasBoard()) return
    _boards[_active].memo = UI.get("memo")
    saveState()
  }

  openAddLink() {
    if (!hasBoard()) {
      newBoard()
      return
    }
    _editingLink = -1
    UI.set("linkSheetTitle", I18n.t("addLink"))
    UI.set("linkName", "")
    UI.set("linkUrl", "")
    UI.hide("linkDelete")
    UI.show("linkSheet")
  }

  openLinkSheet(index) {
    if (!hasBoard()) return
    var links = _boards[_active].links
    if (index < 0 || index >= links.count) return
    _editingLink = index
    UI.set("linkSheetTitle", I18n.t("editLink"))
    UI.set("linkName", links[index].name)
    UI.set("linkUrl", links[index].url)
    UI.show("linkDelete")
    UI.show("linkSheet")
  }

  saveLink() {
    if (!hasBoard()) return
    var name = UI.get("linkName").trim()
    var url = UI.get("linkUrl").trim()
    if (name.count == 0 || url.count == 0) return
    var links = _boards[_active].links
    if (_editingLink >= 0 && _editingLink < links.count) {
      links[_editingLink].name = name
      links[_editingLink].url = Url.normalize(url)
    } else {
      links.add(Link.new(name, Url.normalize(url), 0))
    }
    _editingLink = -1
    UI.hide("linkSheet")
    render()
  }

  deleteLink() {
    if (!hasBoard()) return
    var links = _boards[_active].links
    if (_editingLink < 0 || _editingLink >= links.count) return
    links.removeAt(_editingLink)
    _editingLink = -1
    UI.hide("linkSheet")
    render()
  }

  // --- ボード ------------------------------------------------------------------

  newBoard() {
    if (_boards.count >= BOARD_ROWS) {
      UI.toast(I18n.t("toastBoardLimit").replace("{limit}", BOARD_ROWS.toString))
      return
    }
    _editingBoard = false
    UI.set("boardSheetTitle", I18n.t("newBoardTitle"))
    UI.set("boardName", "")
    UI.hide("boardDelete")
    UI.show("boardSheet")
  }

  openBoardSettings() {
    if (!hasBoard()) {
      newBoard()
      return
    }
    _editingBoard = true
    UI.set("boardSheetTitle", I18n.t("editBoard"))
    UI.set("boardName", _boards[_active].title)
    UI.show("boardDelete")
    UI.show("boardSheet")
  }

  saveBoard() {
    var title = UI.get("boardName").trim()
    if (title.count == 0) return
    if (_editingBoard && hasBoard()) {
      _boards[_active].title = title
    } else if (!_editingBoard) {
      _boards.add(Board.new(title, ""))
      _active = _boards.count - 1
      _view = "links"
    }
    UI.hide("boardSheet")
    render()
  }

  askDeleteBoard() {
    if (!hasBoard()) return
    UI.hide("boardSheet")
    UI.show("confirmSheet")
  }

  confirmDelete() {
    UI.hide("confirmSheet")
    if (!hasBoard()) return
    _boards.removeAt(_active)
    if (_active >= _boards.count) _active = _boards.count - 1
    if (_active < 0) _active = 0
    render()
  }

  closeSheets() {
    UI.hide("linkSheet")
    UI.hide("boardSheet")
    UI.hide("confirmSheet")
  }

  // --- サイトへのリンク --------------------------------------------------------

  openNidele() { Location.open(NIDELE_URL, true) }

  openPolicies() { Location.open(POLICIES_URL, true) }

  // --- 行ハンドラ（.ui の行の数だけ機械的に並ぶ） ------------------------------

  linkOpen0() { openLinkAt(0) }
  linkOpen1() { openLinkAt(1) }
  linkOpen2() { openLinkAt(2) }
  linkOpen3() { openLinkAt(3) }
  linkOpen4() { openLinkAt(4) }
  linkOpen5() { openLinkAt(5) }
  linkOpen6() { openLinkAt(6) }
  linkOpen7() { openLinkAt(7) }
  linkOpen8() { openLinkAt(8) }
  linkOpen9() { openLinkAt(9) }
  linkOpen10() { openLinkAt(10) }
  linkOpen11() { openLinkAt(11) }
  linkOpen12() { openLinkAt(12) }
  linkOpen13() { openLinkAt(13) }
  linkOpen14() { openLinkAt(14) }
  linkOpen15() { openLinkAt(15) }
  linkOpen16() { openLinkAt(16) }
  linkOpen17() { openLinkAt(17) }
  linkOpen18() { openLinkAt(18) }
  linkOpen19() { openLinkAt(19) }
  linkOpen20() { openLinkAt(20) }
  linkOpen21() { openLinkAt(21) }
  linkOpen22() { openLinkAt(22) }
  linkOpen23() { openLinkAt(23) }
  linkOpen24() { openLinkAt(24) }
  linkOpen25() { openLinkAt(25) }
  linkOpen26() { openLinkAt(26) }
  linkOpen27() { openLinkAt(27) }
  linkOpen28() { openLinkAt(28) }
  linkOpen29() { openLinkAt(29) }
  linkOpen30() { openLinkAt(30) }
  linkOpen31() { openLinkAt(31) }
  linkOpen32() { openLinkAt(32) }
  linkOpen33() { openLinkAt(33) }
  linkOpen34() { openLinkAt(34) }
  linkOpen35() { openLinkAt(35) }
  linkOpen36() { openLinkAt(36) }
  linkOpen37() { openLinkAt(37) }
  linkOpen38() { openLinkAt(38) }
  linkOpen39() { openLinkAt(39) }
  linkOpen40() { openLinkAt(40) }
  linkOpen41() { openLinkAt(41) }
  linkOpen42() { openLinkAt(42) }
  linkOpen43() { openLinkAt(43) }
  linkOpen44() { openLinkAt(44) }
  linkOpen45() { openLinkAt(45) }
  linkOpen46() { openLinkAt(46) }
  linkOpen47() { openLinkAt(47) }
  linkOpen48() { openLinkAt(48) }
  linkOpen49() { openLinkAt(49) }
  linkOpen50() { openLinkAt(50) }
  linkOpen51() { openLinkAt(51) }
  linkOpen52() { openLinkAt(52) }
  linkOpen53() { openLinkAt(53) }
  linkOpen54() { openLinkAt(54) }
  linkOpen55() { openLinkAt(55) }
  linkOpen56() { openLinkAt(56) }
  linkOpen57() { openLinkAt(57) }
  linkOpen58() { openLinkAt(58) }
  linkOpen59() { openLinkAt(59) }
  linkOpen60() { openLinkAt(60) }
  linkOpen61() { openLinkAt(61) }
  linkOpen62() { openLinkAt(62) }
  linkOpen63() { openLinkAt(63) }

  linkMenu0() { openLinkSheet(0) }
  linkMenu1() { openLinkSheet(1) }
  linkMenu2() { openLinkSheet(2) }
  linkMenu3() { openLinkSheet(3) }
  linkMenu4() { openLinkSheet(4) }
  linkMenu5() { openLinkSheet(5) }
  linkMenu6() { openLinkSheet(6) }
  linkMenu7() { openLinkSheet(7) }
  linkMenu8() { openLinkSheet(8) }
  linkMenu9() { openLinkSheet(9) }
  linkMenu10() { openLinkSheet(10) }
  linkMenu11() { openLinkSheet(11) }
  linkMenu12() { openLinkSheet(12) }
  linkMenu13() { openLinkSheet(13) }
  linkMenu14() { openLinkSheet(14) }
  linkMenu15() { openLinkSheet(15) }
  linkMenu16() { openLinkSheet(16) }
  linkMenu17() { openLinkSheet(17) }
  linkMenu18() { openLinkSheet(18) }
  linkMenu19() { openLinkSheet(19) }
  linkMenu20() { openLinkSheet(20) }
  linkMenu21() { openLinkSheet(21) }
  linkMenu22() { openLinkSheet(22) }
  linkMenu23() { openLinkSheet(23) }
  linkMenu24() { openLinkSheet(24) }
  linkMenu25() { openLinkSheet(25) }
  linkMenu26() { openLinkSheet(26) }
  linkMenu27() { openLinkSheet(27) }
  linkMenu28() { openLinkSheet(28) }
  linkMenu29() { openLinkSheet(29) }
  linkMenu30() { openLinkSheet(30) }
  linkMenu31() { openLinkSheet(31) }
  linkMenu32() { openLinkSheet(32) }
  linkMenu33() { openLinkSheet(33) }
  linkMenu34() { openLinkSheet(34) }
  linkMenu35() { openLinkSheet(35) }
  linkMenu36() { openLinkSheet(36) }
  linkMenu37() { openLinkSheet(37) }
  linkMenu38() { openLinkSheet(38) }
  linkMenu39() { openLinkSheet(39) }
  linkMenu40() { openLinkSheet(40) }
  linkMenu41() { openLinkSheet(41) }
  linkMenu42() { openLinkSheet(42) }
  linkMenu43() { openLinkSheet(43) }
  linkMenu44() { openLinkSheet(44) }
  linkMenu45() { openLinkSheet(45) }
  linkMenu46() { openLinkSheet(46) }
  linkMenu47() { openLinkSheet(47) }
  linkMenu48() { openLinkSheet(48) }
  linkMenu49() { openLinkSheet(49) }
  linkMenu50() { openLinkSheet(50) }
  linkMenu51() { openLinkSheet(51) }
  linkMenu52() { openLinkSheet(52) }
  linkMenu53() { openLinkSheet(53) }
  linkMenu54() { openLinkSheet(54) }
  linkMenu55() { openLinkSheet(55) }
  linkMenu56() { openLinkSheet(56) }
  linkMenu57() { openLinkSheet(57) }
  linkMenu58() { openLinkSheet(58) }
  linkMenu59() { openLinkSheet(59) }
  linkMenu60() { openLinkSheet(60) }
  linkMenu61() { openLinkSheet(61) }
  linkMenu62() { openLinkSheet(62) }
  linkMenu63() { openLinkSheet(63) }

  ovOpen0() { openTop(0) }
  ovOpen1() { openTop(1) }
  ovOpen2() { openTop(2) }
  ovOpen3() { openTop(3) }
  ovOpen4() { openTop(4) }

  board0() { selectBoard(0) }
  board1() { selectBoard(1) }
  board2() { selectBoard(2) }
  board3() { selectBoard(3) }
  board4() { selectBoard(4) }
  board5() { selectBoard(5) }
  board6() { selectBoard(6) }
  board7() { selectBoard(7) }
  board8() { selectBoard(8) }
  board9() { selectBoard(9) }
  board10() { selectBoard(10) }
  board11() { selectBoard(11) }
  board12() { selectBoard(12) }
  board13() { selectBoard(13) }
  board14() { selectBoard(14) }
  board15() { selectBoard(15) }
}
