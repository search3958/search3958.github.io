// チェッカー — カテゴリごとのメモとタスクチェックリスト。
//
// UI は app/main.ui、ここは計算とデータだけを持つ。
// 保存は Storage("state") に 1 本のテキストとして書き出す（1 行 1 レコード）。
//
//   mb1
//   A<TAB>選択中カテゴリの位置
//   B<TAB>タイトル<TAB>メモ
//   T<TAB>0|1<TAB>本文
//
// 本文・タイトル・メモの中の改行とタブは Codec が 1 文字ずつエスケープする。

var TASK_ROWS = 64
var BOARD_ROWS = 16
var LINE = "\n"
var TAB = "\t"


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


class Task {
  construct new(text, done) {
    _text = text
    _done = done
  }

  text { _text }
  text=(value) { _text = value }
  done { _done }
  done=(value) { _done = value }

  encode() { "T" + TAB + (_done ? "1" : "0") + TAB + Codec.esc(_text) }
}


class Board {
  construct new(title, memo) {
    _title = title
    _memo = memo
    _tasks = []
  }

  title { _title }
  title=(value) { _title = value }
  memo { _memo }
  memo=(value) { _memo = value }
  tasks { _tasks }
  tasks=(value) { _tasks = value }

  doneCount() {
    var count = 0
    for (task in _tasks) {
      if (task.done) count = count + 1
    }
    return count
  }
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
    _editingTask = -1
    _editingBoard = false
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
    var work = Board.new(I18n.t("defaultWorkTitle"), I18n.t("defaultWorkMemo"))
    work.tasks.add(Task.new(I18n.t("defaultWorkTask1"), false))
    work.tasks.add(Task.new(I18n.t("defaultWorkTask2"), true))
    var shopping = Board.new(I18n.t("defaultShoppingTitle"), "")
    shopping.tasks.add(Task.new(I18n.t("defaultShoppingTask1"), false))
    shopping.tasks.add(Task.new(I18n.t("defaultShoppingTask2"), false))
    var trip = Board.new(I18n.t("defaultTripTitle"), "")
    _boards.add(work)
    _boards.add(shopping)
    _boards.add(trip)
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
      } else if (kind == "T") {
        if (current == null) continue
        current.tasks.add(Task.new(fieldAt(fields, 2), fieldAt(fields, 1) == "1"))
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
      for (task in board.tasks) lines.add(task.encode())
    }
    Storage.set("state", lines.join(LINE))
  }

  // --- 画面 --------------------------------------------------------------------

  hasBoard() { _boards.count > 0 }

  render() {
    var hasBoard = hasBoard()
    if (hasBoard && (_active < 0 || _active >= _boards.count)) _active = 0

    var total = 0
    var done = 0
    if (hasBoard) {
      var board = _boards[_active]
      total = board.tasks.count
      done = board.doneCount()
      UI.set("boardTitle", board.title)
      UI.set("taskCount", I18n.t("taskCountFmt").replace("{total}", total.toString).replace("{done}", done.toString))
      UI.set("memo", board.memo)
    } else {
      UI.set("boardTitle", I18n.t("noCategoryTitle"))
      UI.set("taskCount", "")
      UI.set("memo", "")
    }

    var i = 0
    while (i < TASK_ROWS) {
      if (i < total) {
        var task = _boards[_active].tasks[i]
        UI.set("t%(i)", task.text)
        UI.set("cb%(i)", task.done)
        UI.show("row%(i)")
      } else {
        UI.hide("row%(i)")
      }
      i = i + 1
    }

    var hiddenRows = total - TASK_ROWS
    if (hiddenRows > 0) {
      UI.set("overflowNote", I18n.t("overflowNote").replace("{hidden}", hiddenRows.toString).replace("{limit}", TASK_ROWS.toString))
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
        UI.set("bcn%(j)", "%(board.doneCount())/%(board.tasks.count)")
        DOM.setAttr("bc%(j)", "selected", j == _active ? "true" : "false")
        UI.show("tf%(j)")
      } else {
        UI.hide("tf%(j)")
      }
      j = j + 1
    }

    saveState()
  }

  // --- タスク ------------------------------------------------------------------

  toggleTaskAt(index) {
    if (!hasBoard()) return
    var tasks = _boards[_active].tasks
    if (index < 0 || index >= tasks.count) return
    tasks[index].done = !tasks[index].done
    render()
  }

  quickAdd() {
    if (!hasBoard()) return
    var text = UI.get("quickAdd").trim()
    if (text.count == 0) return
    _boards[_active].tasks.add(Task.new(text, false))
    UI.set("quickAdd", "")
    render()
  }

  memoChanged() {
    if (!hasBoard()) return
    _boards[_active].memo = UI.get("memo")
    saveState()
  }

  clearDone() {
    if (!hasBoard()) return
    var kept = []
    for (task in _boards[_active].tasks) {
      if (!task.done) kept.add(task)
    }
    _boards[_active].tasks = kept
    render()
  }

  openAddSheet() {
    if (!hasBoard()) {
      newBoard()
      return
    }
    _editingTask = -1
    UI.set("taskSheetTitle", I18n.t("addTask"))
    UI.set("taskText", "")
    UI.hide("taskDelete")
    UI.show("taskSheet")
  }

  openTaskSheet(index) {
    if (!hasBoard()) return
    var tasks = _boards[_active].tasks
    if (index < 0 || index >= tasks.count) return
    _editingTask = index
    UI.set("taskSheetTitle", I18n.t("editTask"))
    UI.set("taskText", tasks[index].text)
    UI.show("taskDelete")
    UI.show("taskSheet")
  }

  saveTask() {
    if (!hasBoard()) return
    var text = UI.get("taskText").trim()
    if (text.count == 0) return
    var tasks = _boards[_active].tasks
    if (_editingTask >= 0 && _editingTask < tasks.count) {
      tasks[_editingTask].text = text
    } else {
      tasks.add(Task.new(text, false))
    }
    _editingTask = -1
    UI.hide("taskSheet")
    render()
  }

  deleteTask() {
    if (!hasBoard()) return
    var tasks = _boards[_active].tasks
    if (_editingTask < 0 || _editingTask >= tasks.count) return
    tasks.removeAt(_editingTask)
    _editingTask = -1
    UI.hide("taskSheet")
    render()
  }

  // --- カテゴリ ----------------------------------------------------------------

  selectBoard(index) {
    if (index < 0 || index >= _boards.count) return
    _active = index
    render()
  }

  newBoard() {
    if (_boards.count >= BOARD_ROWS) {
      UI.toast(I18n.t("toastBoardLimit").replace("{limit}", BOARD_ROWS.toString))
      return
    }
    _editingBoard = false
    UI.set("boardSheetTitle", I18n.t("newCategoryTitle"))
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
    UI.set("boardSheetTitle", I18n.t("editCategory"))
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
    UI.hide("taskSheet")
    UI.hide("boardSheet")
    UI.hide("confirmSheet")
  }

  // --- 行ハンドラ（.ui の行の数だけ機械的に並ぶ） ------------------------------

  toggle0() { toggleTaskAt(0) }
  toggle1() { toggleTaskAt(1) }
  toggle2() { toggleTaskAt(2) }
  toggle3() { toggleTaskAt(3) }
  toggle4() { toggleTaskAt(4) }
  toggle5() { toggleTaskAt(5) }
  toggle6() { toggleTaskAt(6) }
  toggle7() { toggleTaskAt(7) }
  toggle8() { toggleTaskAt(8) }
  toggle9() { toggleTaskAt(9) }
  toggle10() { toggleTaskAt(10) }
  toggle11() { toggleTaskAt(11) }
  toggle12() { toggleTaskAt(12) }
  toggle13() { toggleTaskAt(13) }
  toggle14() { toggleTaskAt(14) }
  toggle15() { toggleTaskAt(15) }
  toggle16() { toggleTaskAt(16) }
  toggle17() { toggleTaskAt(17) }
  toggle18() { toggleTaskAt(18) }
  toggle19() { toggleTaskAt(19) }
  toggle20() { toggleTaskAt(20) }
  toggle21() { toggleTaskAt(21) }
  toggle22() { toggleTaskAt(22) }
  toggle23() { toggleTaskAt(23) }
  toggle24() { toggleTaskAt(24) }
  toggle25() { toggleTaskAt(25) }
  toggle26() { toggleTaskAt(26) }
  toggle27() { toggleTaskAt(27) }
  toggle28() { toggleTaskAt(28) }
  toggle29() { toggleTaskAt(29) }
  toggle30() { toggleTaskAt(30) }
  toggle31() { toggleTaskAt(31) }
  toggle32() { toggleTaskAt(32) }
  toggle33() { toggleTaskAt(33) }
  toggle34() { toggleTaskAt(34) }
  toggle35() { toggleTaskAt(35) }
  toggle36() { toggleTaskAt(36) }
  toggle37() { toggleTaskAt(37) }
  toggle38() { toggleTaskAt(38) }
  toggle39() { toggleTaskAt(39) }
  toggle40() { toggleTaskAt(40) }
  toggle41() { toggleTaskAt(41) }
  toggle42() { toggleTaskAt(42) }
  toggle43() { toggleTaskAt(43) }
  toggle44() { toggleTaskAt(44) }
  toggle45() { toggleTaskAt(45) }
  toggle46() { toggleTaskAt(46) }
  toggle47() { toggleTaskAt(47) }
  toggle48() { toggleTaskAt(48) }
  toggle49() { toggleTaskAt(49) }
  toggle50() { toggleTaskAt(50) }
  toggle51() { toggleTaskAt(51) }
  toggle52() { toggleTaskAt(52) }
  toggle53() { toggleTaskAt(53) }
  toggle54() { toggleTaskAt(54) }
  toggle55() { toggleTaskAt(55) }
  toggle56() { toggleTaskAt(56) }
  toggle57() { toggleTaskAt(57) }
  toggle58() { toggleTaskAt(58) }
  toggle59() { toggleTaskAt(59) }
  toggle60() { toggleTaskAt(60) }
  toggle61() { toggleTaskAt(61) }
  toggle62() { toggleTaskAt(62) }
  toggle63() { toggleTaskAt(63) }

  taskMenu0() { openTaskSheet(0) }
  taskMenu1() { openTaskSheet(1) }
  taskMenu2() { openTaskSheet(2) }
  taskMenu3() { openTaskSheet(3) }
  taskMenu4() { openTaskSheet(4) }
  taskMenu5() { openTaskSheet(5) }
  taskMenu6() { openTaskSheet(6) }
  taskMenu7() { openTaskSheet(7) }
  taskMenu8() { openTaskSheet(8) }
  taskMenu9() { openTaskSheet(9) }
  taskMenu10() { openTaskSheet(10) }
  taskMenu11() { openTaskSheet(11) }
  taskMenu12() { openTaskSheet(12) }
  taskMenu13() { openTaskSheet(13) }
  taskMenu14() { openTaskSheet(14) }
  taskMenu15() { openTaskSheet(15) }
  taskMenu16() { openTaskSheet(16) }
  taskMenu17() { openTaskSheet(17) }
  taskMenu18() { openTaskSheet(18) }
  taskMenu19() { openTaskSheet(19) }
  taskMenu20() { openTaskSheet(20) }
  taskMenu21() { openTaskSheet(21) }
  taskMenu22() { openTaskSheet(22) }
  taskMenu23() { openTaskSheet(23) }
  taskMenu24() { openTaskSheet(24) }
  taskMenu25() { openTaskSheet(25) }
  taskMenu26() { openTaskSheet(26) }
  taskMenu27() { openTaskSheet(27) }
  taskMenu28() { openTaskSheet(28) }
  taskMenu29() { openTaskSheet(29) }
  taskMenu30() { openTaskSheet(30) }
  taskMenu31() { openTaskSheet(31) }
  taskMenu32() { openTaskSheet(32) }
  taskMenu33() { openTaskSheet(33) }
  taskMenu34() { openTaskSheet(34) }
  taskMenu35() { openTaskSheet(35) }
  taskMenu36() { openTaskSheet(36) }
  taskMenu37() { openTaskSheet(37) }
  taskMenu38() { openTaskSheet(38) }
  taskMenu39() { openTaskSheet(39) }
  taskMenu40() { openTaskSheet(40) }
  taskMenu41() { openTaskSheet(41) }
  taskMenu42() { openTaskSheet(42) }
  taskMenu43() { openTaskSheet(43) }
  taskMenu44() { openTaskSheet(44) }
  taskMenu45() { openTaskSheet(45) }
  taskMenu46() { openTaskSheet(46) }
  taskMenu47() { openTaskSheet(47) }
  taskMenu48() { openTaskSheet(48) }
  taskMenu49() { openTaskSheet(49) }
  taskMenu50() { openTaskSheet(50) }
  taskMenu51() { openTaskSheet(51) }
  taskMenu52() { openTaskSheet(52) }
  taskMenu53() { openTaskSheet(53) }
  taskMenu54() { openTaskSheet(54) }
  taskMenu55() { openTaskSheet(55) }
  taskMenu56() { openTaskSheet(56) }
  taskMenu57() { openTaskSheet(57) }
  taskMenu58() { openTaskSheet(58) }
  taskMenu59() { openTaskSheet(59) }
  taskMenu60() { openTaskSheet(60) }
  taskMenu61() { openTaskSheet(61) }
  taskMenu62() { openTaskSheet(62) }
  taskMenu63() { openTaskSheet(63) }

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
