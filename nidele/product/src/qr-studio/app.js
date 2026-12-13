/* QR Studio — Nidele Series
   QR generation, preview and export stay inside this browser tab. */
(function () {
  "use strict";

  var LANG = String(document.documentElement.getAttribute("data-locale") || document.documentElement.lang || "ja").toLowerCase();
  if (LANG === "zh-cn") LANG = "zh";

  var DICT = {
    ja: {
      empty: "内容を入力するとQRコードができます",
      tooLong: "内容が長すぎてQRコードに収まりません。短くしてください。",
      error: "QRコードを作成できませんでした",
      version: "バージョン",
      modules: "モジュール",
      pngSaved: "PNGを保存しました",
      svgSaved: "SVGを保存しました",
      pngFail: "PNGを保存できませんでした",
      historyCleared: "履歴を消去しました",
      historySaved: "この端末にだけ保存します",
      historyOff: "履歴の保存をオフにしました",
      historyStoreFail: "このブラウザでは履歴を保存できません",
      restore: "この内容を読み込む",
      remove: "履歴から削除",
      typeText: "テキスト", typeUrl: "URL", typeWifi: "Wi-Fi",
      typeContact: "連絡先", typeEmail: "メール", typeTel: "電話",
      untitled: "（無題）",
      wifiNeedSsid: "SSIDを入力してください",
      telNeedNumber: "電話番号を入力してください",
    },
    en: {
      empty: "Enter something to create a QR code",
      tooLong: "The content is too long for one QR code. Please shorten it.",
      error: "Could not create the QR code",
      version: "Version",
      modules: "modules",
      pngSaved: "PNG saved",
      svgSaved: "SVG saved",
      pngFail: "Could not save PNG",
      historyCleared: "History cleared",
      historySaved: "Saved only on this device",
      historyOff: "History saving turned off",
      historyStoreFail: "This browser cannot save history",
      restore: "Load this content",
      remove: "Remove from history",
      typeText: "Text", typeUrl: "URL", typeWifi: "Wi-Fi",
      typeContact: "Contact", typeEmail: "Email", typeTel: "Phone",
      untitled: "(untitled)",
      wifiNeedSsid: "Please enter the SSID",
      telNeedNumber: "Please enter a phone number",
    },
    kr: {
      empty: "내용을 입력하면 QR 코드가 만들어집니다",
      tooLong: "내용이 너무 길어 QR 코드에 담을 수 없습니다. 줄여 주세요.",
      error: "QR 코드를 만들 수 없습니다",
      version: "버전",
      modules: "모듈",
      pngSaved: "PNG를 저장했습니다",
      svgSaved: "SVG를 저장했습니다",
      pngFail: "PNG를 저장할 수 없습니다",
      historyCleared: "기록을 지웠습니다",
      historySaved: "이 기기에만 저장합니다",
      historyOff: "기록 저장을 껐습니다",
      historyStoreFail: "이 브라우저에서는 기록을 저장할 수 없습니다",
      restore: "이 내용 불러오기",
      remove: "기록에서 삭제",
      typeText: "텍스트", typeUrl: "URL", typeWifi: "Wi-Fi",
      typeContact: "연락처", typeEmail: "메일", typeTel: "전화",
      untitled: "(제목 없음)",
      wifiNeedSsid: "SSID를 입력하세요",
      telNeedNumber: "전화번호를 입력하세요",
    },
    kp: {
      empty: "내용을 입력하면 QR코드가 만들어집니다",
      tooLong: "내용이 너무 길어 QR코드에 담을수 없습니다. 줄이십시오.",
      error: "QR코드를 만들수 없습니다",
      version: "판본",
      modules: "모듈",
      pngSaved: "PNG를 저장했습니다",
      svgSaved: "SVG를 저장했습니다",
      pngFail: "PNG를 저장할수 없습니다",
      historyCleared: "력사기록을 지웠습니다",
      historySaved: "이 기기에만 저장합니다",
      historyOff: "력사기록저장을 껐습니다",
      historyStoreFail: "이 브라우저에서는 력사기록을 저장할수 없습니다",
      restore: "이 내용을 불러오기",
      remove: "력사기록에서 삭제",
      typeText: "본문", typeUrl: "련결주소", typeWifi: "Wi-Fi",
      typeContact: "련락처", typeEmail: "전자우편", typeTel: "전화",
      untitled: "(제목없음)",
      wifiNeedSsid: "SSID를 입력하십시오",
      telNeedNumber: "전화번호를 입력하십시오",
    },
    zh: {
      empty: "输入内容即可生成二维码",
      tooLong: "内容太长，无法放入一个二维码。请缩短。",
      error: "无法生成二维码",
      version: "版本",
      modules: "模块",
      pngSaved: "已保存 PNG",
      svgSaved: "已保存 SVG",
      pngFail: "无法保存 PNG",
      historyCleared: "已清除历史记录",
      historySaved: "只保存在此设备",
      historyOff: "已关闭历史记录保存",
      historyStoreFail: "此浏览器无法保存历史记录",
      restore: "载入此内容",
      remove: "从历史记录删除",
      typeText: "文本", typeUrl: "网址", typeWifi: "Wi-Fi",
      typeContact: "联系人", typeEmail: "邮件", typeTel: "电话",
      untitled: "（无标题）",
      wifiNeedSsid: "请输入 SSID",
      telNeedNumber: "请输入电话号码",
    },
    "zh-tw": {
      empty: "輸入內容即可產生 QR 碼",
      tooLong: "內容太長，無法放入一個 QR 碼。請縮短。",
      error: "無法產生 QR 碼",
      version: "版本",
      modules: "模組",
      pngSaved: "已儲存 PNG",
      svgSaved: "已儲存 SVG",
      pngFail: "無法儲存 PNG",
      historyCleared: "已清除歷史紀錄",
      historySaved: "只儲存在此裝置",
      historyOff: "已關閉歷史紀錄儲存",
      historyStoreFail: "此瀏覽器無法儲存歷史紀錄",
      restore: "載入此內容",
      remove: "從歷史紀錄刪除",
      typeText: "文字", typeUrl: "網址", typeWifi: "Wi-Fi",
      typeContact: "聯絡人", typeEmail: "郵件", typeTel: "電話",
      untitled: "（無標題）",
      wifiNeedSsid: "請輸入 SSID",
      telNeedNumber: "請輸入電話號碼",
    },
    hi: {
      empty: "कुछ लिखें और QR कोड बनेगा",
      tooLong: "सामग्री बहुत लंबी है, एक QR कोड में नहीं आएगी। छोटा करें।",
      error: "QR कोड नहीं बन सका",
      version: "संस्करण",
      modules: "मॉड्यूल",
      pngSaved: "PNG सहेजा गया",
      svgSaved: "SVG सहेजा गया",
      pngFail: "PNG सहेजा नहीं जा सका",
      historyCleared: "इतिहास मिटा दिया गया",
      historySaved: "केवल इसी डिवाइस पर सहेजा जाता है",
      historyOff: "इतिहास सहेजना बंद किया",
      historyStoreFail: "यह ब्राउज़र इतिहास नहीं सहेज सकता",
      restore: "यह सामग्री लोड करें",
      remove: "इतिहास से हटाएँ",
      typeText: "टेक्स्ट", typeUrl: "URL", typeWifi: "Wi-Fi",
      typeContact: "संपर्क", typeEmail: "ईमेल", typeTel: "फ़ोन",
      untitled: "(बिना शीर्षक)",
      wifiNeedSsid: "कृपया SSID डालें",
      telNeedNumber: "कृपया फ़ोन नंबर डालें",
    },
    ru: {
      empty: "Введите текст, чтобы создать QR-код",
      tooLong: "Содержимое слишком длинное для одного QR-кода. Сократите его.",
      error: "Не удалось создать QR-код",
      version: "Версия",
      modules: "модулей",
      pngSaved: "PNG сохранён",
      svgSaved: "SVG сохранён",
      pngFail: "Не удалось сохранить PNG",
      historyCleared: "История очищена",
      historySaved: "Сохраняется только на этом устройстве",
      historyOff: "Сохранение истории отключено",
      historyStoreFail: "Этот браузер не может сохранять историю",
      restore: "Загрузить это содержимое",
      remove: "Удалить из истории",
      typeText: "Текст", typeUrl: "URL", typeWifi: "Wi-Fi",
      typeContact: "Контакт", typeEmail: "Почта", typeTel: "Телефон",
      untitled: "(без названия)",
      wifiNeedSsid: "Введите SSID",
      telNeedNumber: "Введите номер телефона",
    }
  };

  var S = DICT[LANG] || DICT.ja;
  var $ = function (id) { return document.getElementById(id); };

  var stage = $("qrStage");
  var placeholder = $("qrPlaceholder");
  var metaEl = $("qrMeta");
  var errorEl = $("qrError");
  var pngBtn = $("pngBtn");
  var svgBtn = $("svgBtn");
  var fgInput = $("fgColor");
  var bgInput = $("bgColor");
  var marginSel = $("margin");
  var eccSel = $("ecc");
  var sizeInput = $("size");
  var transparentChk = $("transparentBg");
  var historyList = $("historyList");
  var historyEmpty = $("historyEmpty");
  var historyClear = $("historyClear");
  var historySave = $("historySave");
  var toastEl = $("toast");
  var form = $("qrForm");

  var tabs = Array.prototype.slice.call(document.querySelectorAll("[data-type-tab]"));
  var panels = Array.prototype.slice.call(document.querySelectorAll("[data-type-fields]"));
  var active = "text";
  var current = null; // {svg, count, payload, type, label}
  var timer = null;

  var HISTORY_KEY = "nidele.qr-studio.history.v1";

  // ---------- helpers ----------
  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toast.ft);
    toast.ft = setTimeout(function () { toastEl.classList.remove("show"); }, 2000);
  }

  // Wi-Fi (WIFI: scheme) escapes backslash, semicolon, comma, colon and quote
  function esc(s) {
    return String(s == null ? "" : s).replace(/[\\;,:"']/g, function (m) { return "\\" + m; });
  }

  // vCard text escapes only backslash, semicolon, comma and newlines
  function escV(s) {
    return String(s == null ? "" : s)
      .replace(/[\\;,]/g, function (m) { return "\\" + m; })
      .replace(/\r?\n/g, "\\n");
  }

  function val(id) {
    var el = $(id);
    return el ? el.value.trim() : "";
  }

  function typeLabel(type) {
    var map = {
      text: S.typeText, url: S.typeUrl, wifi: S.typeWifi,
      contact: S.typeContact, email: S.typeEmail, tel: S.typeTel
    };
    return map[type] || type;
  }

  function setType(type) {
    active = type;
    tabs.forEach(function (t) {
      var on = t.getAttribute("data-type-tab") === type;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
    });
    panels.forEach(function (p) {
      p.hidden = p.getAttribute("data-type-fields") !== type;
    });
    generate();
  }

  // ---------- payload ----------
  function buildPayload() {
    if (active === "text") {
      var t = val("textValue");
      if (!t) return null;
      return { text: t, label: t, type: "text" };
    }
    if (active === "url") {
      var u = val("urlValue");
      if (!u) return null;
      if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = "https://" + u;
      return { text: u, label: u, type: "url" };
    }
    if (active === "wifi") {
      var ssid = val("wifiSsid");
      if (!ssid) return { error: S.wifiNeedSsid };
      var enc = $("wifiEnc") ? $("wifiEnc").value : "WPA";
      var pass = val("wifiPass");
      var hidden = $("wifiHidden") && $("wifiHidden").checked;
      var parts = ["WIFI:"];
      parts.push("T:" + (enc === "nopass" ? "nopass" : enc) + ";");
      parts.push("S:" + esc(ssid) + ";");
      if (enc !== "nopass" && pass) parts.push("P:" + esc(pass) + ";");
      if (hidden) parts.push("H:true;");
      parts.push(";");
      var payload = parts.join("");
      return { text: payload, label: ssid, type: "wifi" };
    }
    if (active === "contact") {
      var first = val("cFirst"), last = val("cLast"), org = val("cOrg");
      var phone = val("cTel"), mail = val("cMail"), site = val("cUrl");
      if (!first && !last && !org && !phone && !mail) return null;
      var lines = ["BEGIN:VCARD", "VERSION:3.0"];
      var display = (first + " " + last).trim() || org;
      lines.push("N:" + escV(last) + ";" + escV(first) + ";;;");
      lines.push("FN:" + escV(display));
      if (org) lines.push("ORG:" + escV(org));
      if (phone) lines.push("TEL;TYPE=CELL:" + escV(phone));
      if (mail) lines.push("EMAIL:" + escV(mail));
      if (site) lines.push("URL:" + escV(site));
      lines.push("END:VCARD");
      return { text: lines.join("\n"), label: (first + " " + last).trim() || org || S.untitled, type: "contact" };
    }
    if (active === "email") {
      var to = val("mailTo");
      var subj = val("mailSubject");
      var body = val("mailBody");
      if (!to && !subj && !body) return null;
      var q = [];
      if (subj) q.push("subject=" + encodeURIComponent(subj));
      if (body) q.push("body=" + encodeURIComponent(body));
      var uri = "mailto:" + to + (q.length ? "?" + q.join("&") : "");
      return { text: uri, label: to || subj || S.untitled, type: "email" };
    }
    if (active === "tel") {
      var tel = val("telValue");
      if (!tel) return { error: S.telNeedNumber };
      var clean = tel.replace(/[^\d+]/g, "");
      return { text: "tel:" + clean, label: tel, type: "tel" };
    }
    return null;
  }

  // ---------- SVG ----------
  function buildSvg(qr, opts) {
    var n = qr.getModuleCount();
    var m = opts.margin;
    var total = n + m * 2;
    var fg = opts.fg;
    var shape = opts.shape;
    var body = "";
    if (!opts.transparent) {
      body += '<rect width="' + total + '" height="' + total + '" fill="' + opts.bg + '"/>';
    }
    if (shape === "square") {
      var d = "";
      for (var r = 0; r < n; r++) {
        var c = 0;
        while (c < n) {
          if (qr.isDark(r, c)) {
            var start = c;
            while (c < n && qr.isDark(r, c)) c++;
            d += "M" + (start + m) + " " + (r + m) + "h" + (c - start) + "v1h-" + (c - start) + "z";
          } else {
            c++;
          }
        }
      }
      body += '<path d="' + d + '" fill="' + fg + '" shape-rendering="crispEdges"/>';
    } else if (shape === "rounded") {
      var rects = "";
      for (var r2 = 0; r2 < n; r2++) {
        for (var c2 = 0; c2 < n; c2++) {
          if (qr.isDark(r2, c2)) {
            rects += '<rect x="' + (c2 + m) + '" y="' + (r2 + m) + '" width="1" height="1" rx="0.34"/>';
          }
        }
      }
      body += '<g fill="' + fg + '">' + rects + "</g>";
    } else {
      var dots = "";
      for (var r3 = 0; r3 < n; r3++) {
        for (var c3 = 0; c3 < n; c3++) {
          if (qr.isDark(r3, c3)) {
            dots += '<circle cx="' + (c3 + m + 0.5) + '" cy="' + (r3 + m + 0.5) + '" r="0.46"/>';
          }
        }
      }
      body += '<g fill="' + fg + '">' + dots + "</g>";
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + " " + total +
      '" role="img" shape-rendering="geometricPrecision">' + body + "</svg>";
  }

  // ---------- generate ----------
  function generate() {
    if (typeof qrcode !== "function") {
      if (errorEl) { errorEl.textContent = S.error; errorEl.hidden = false; }
      return;
    }
    var payload = buildPayload();
    if (errorEl) errorEl.hidden = true;

    if (!payload || payload.error) {
      current = null;
      if (stage) { stage.innerHTML = ""; stage.hidden = true; }
      if (placeholder) {
        placeholder.hidden = false;
        if (payload && payload.error) placeholder.querySelector("p").textContent = payload.error;
        else placeholder.querySelector("p").textContent = S.empty;
      }
      if (metaEl) metaEl.textContent = "";
      if (pngBtn) pngBtn.disabled = true;
      if (svgBtn) svgBtn.disabled = true;
      return;
    }

    var opts = {
      fg: fgInput ? fgInput.value : "#111114",
      bg: bgInput ? bgInput.value : "#ffffff",
      margin: marginSel ? parseInt(marginSel.value, 10) : 4,
      transparent: !!(transparentChk && transparentChk.checked),
      shape: (function () {
        var el = document.querySelector('input[name="shape"]:checked');
        return el ? el.value : "square";
      })(),
      ecc: eccSel ? eccSel.value : "M"
    };

    var qr;
    try {
      qr = qrcode(0, opts.ecc);
      qr.addData(payload.text);
      qr.make();
    } catch (e) {
      current = null;
      if (stage) { stage.innerHTML = ""; stage.hidden = true; }
      if (placeholder) placeholder.hidden = false;
      if (errorEl) { errorEl.textContent = S.tooLong; errorEl.hidden = false; }
      if (metaEl) metaEl.textContent = "";
      if (pngBtn) pngBtn.disabled = true;
      if (svgBtn) svgBtn.disabled = true;
      return;
    }

    var count = qr.getModuleCount();
    var svg = buildSvg(qr, opts);
    current = { svg: svg, count: count, payload: payload, opts: opts, version: Math.floor((count - 17) / 4) };

    if (placeholder) placeholder.hidden = true;
    if (stage) { stage.innerHTML = svg; stage.hidden = false; }
    if (metaEl) {
      metaEl.textContent = "";
      var v = document.createElement("span");
      v.textContent = S.version + " " + current.version;
      var md = document.createElement("span");
      md.textContent = count + "×" + count + " " + S.modules;
      metaEl.appendChild(v);
      metaEl.appendChild(md);
    }
    if (pngBtn) pngBtn.disabled = false;
    if (svgBtn) svgBtn.disabled = false;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(generate, 180);
  }

  // ---------- export ----------
  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  function stamp() {
    var d = new Date();
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes());
  }

  function exportPng() {
    if (!current) return;
    var size = Math.min(4096, Math.max(64, parseInt(sizeInput && sizeInput.value, 10) || 1024));
    var total = current.count + current.opts.margin * 2;
    var cell = size / total;
    var canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    var ctx = canvas.getContext("2d");
    if (!ctx) { toast(S.pngFail); return; }

    if (!current.opts.transparent) {
      ctx.fillStyle = current.opts.bg;
      ctx.fillRect(0, 0, size, size);
    }
    ctx.fillStyle = current.opts.fg;
    var qr = qrcode(0, current.opts.ecc);
    qr.addData(current.payload.text);
    qr.make();
    var n = qr.getModuleCount();
    var m = current.opts.margin;

    if (current.opts.shape === "dots") {
      for (var r = 0; r < n; r++) {
        for (var c = 0; c < n; c++) {
          if (!qr.isDark(r, c)) continue;
          var cx = (c + m + 0.5) * cell;
          var cy = (r + m + 0.5) * cell;
          ctx.beginPath();
          ctx.arc(cx, cy, cell * 0.46, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else {
      var radius = current.opts.shape === "rounded" ? cell * 0.34 : 0;
      for (var rr = 0; rr < n; rr++) {
        for (var cc = 0; cc < n; cc++) {
          if (!qr.isDark(rr, cc)) continue;
          var x0 = Math.round((cc + m) * cell);
          var y0 = Math.round((rr + m) * cell);
          var x1 = Math.round((cc + m + 1) * cell);
          var y1 = Math.round((rr + m + 1) * cell);
          var w = Math.max(1, x1 - x0);
          var h = Math.max(1, y1 - y0);
          if (radius) {
            if (ctx.roundRect) {
              ctx.beginPath();
              ctx.roundRect(x0, y0, w, h, radius);
              ctx.fill();
            } else {
              ctx.fillRect(x0, y0, w, h);
            }
          } else {
            ctx.fillRect(x0, y0, w, h);
          }
        }
      }
    }

    if (canvas.toBlob) {
      canvas.toBlob(function (blob) {
        if (!blob) { toast(S.pngFail); return; }
        download(blob, "nidele-qr-" + current.payload.type + "-" + stamp() + ".png");
        toast(S.pngSaved);
      }, "image/png");
    } else {
      toast(S.pngFail);
    }
  }

  function exportSvg() {
    if (!current) return;
    var size = Math.min(4096, Math.max(64, parseInt(sizeInput && sizeInput.value, 10) || 1024));
    var svg = current.svg.replace(
      "<svg ",
      '<svg width="' + size + '" height="' + size + '" '
    );
    var blob = new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n' + svg], { type: "image/svg+xml" });
    download(blob, "nidele-qr-" + current.payload.type + "-" + stamp() + ".svg");
    toast(S.svgSaved);
  }

  // ---------- history ----------
  function readHistory() {
    try {
      var raw = localStorage.getItem(HISTORY_KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function writeHistory(arr) {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(arr));
      return true;
    } catch (e) {
      return false;
    }
  }

  var FIELDS = {
    text: ["textValue"],
    url: ["urlValue"],
    wifi: ["wifiSsid", "wifiEnc", "wifiPass", "wifiHidden"],
    contact: ["cFirst", "cLast", "cOrg", "cTel", "cMail", "cUrl"],
    email: ["mailTo", "mailSubject", "mailBody"],
    tel: ["telValue"]
  };

  function snapshot(type) {
    var out = {};
    (FIELDS[type] || []).forEach(function (id) {
      var el = $(id);
      if (!el) return;
      out[id] = el.type === "checkbox" ? el.checked : el.value;
    });
    return out;
  }

  function saveHistoryEntry(payload) {
    if (!historySave || !historySave.checked) return;
    var arr = readHistory();
    var entry = {
      type: payload.type,
      label: payload.label,
      fields: snapshot(payload.type),
      at: Date.now()
    };
    arr = arr.filter(function (x) {
      return !(x && x.type === entry.type && x.label === entry.label);
    });
    arr.unshift(entry);
    if (arr.length > 12) arr = arr.slice(0, 12);
    if (!writeHistory(arr)) toast(S.historyStoreFail);
    renderHistory();
  }

  function renderHistory() {
    if (!historyList) return;
    var arr = readHistory();
    historyList.textContent = "";
    if (historyEmpty) historyEmpty.hidden = arr.length > 0;
    arr.forEach(function (entry, index) {
      var li = document.createElement("li");
      li.className = "history-item";

      var main = document.createElement("div");
      main.className = "history-main";
      var type = document.createElement("span");
      type.className = "history-type";
      type.textContent = typeLabel(entry.type);
      var label = document.createElement("span");
      label.className = "history-label";
      label.textContent = entry.label || S.untitled;
      label.title = entry.label || "";
      main.appendChild(type);
      main.appendChild(label);

      var actions = document.createElement("div");
      actions.className = "history-actions";

      var load = document.createElement("button");
      load.type = "button";
      load.className = "icon-btn";
      load.title = S.restore;
      load.setAttribute("aria-label", S.restore + ": " + (entry.label || S.untitled));
      var i1 = document.createElement("span");
      i1.className = "material-symbols-outlined";
      i1.textContent = "history";
      load.appendChild(i1);
      load.addEventListener("click", function () { restore(entry); });
      actions.appendChild(load);

      var del = document.createElement("button");
      del.type = "button";
      del.className = "icon-btn";
      del.title = S.remove;
      del.setAttribute("aria-label", S.remove + ": " + (entry.label || S.untitled));
      var i2 = document.createElement("span");
      i2.className = "material-symbols-outlined";
      i2.textContent = "close";
      del.appendChild(i2);
      del.addEventListener("click", function () {
        var next = readHistory().filter(function (x) { return !(x && x.at === entry.at && x.label === entry.label); });
        writeHistory(next);
        renderHistory();
      });
      actions.appendChild(del);

      li.appendChild(main);
      li.appendChild(actions);
      historyList.appendChild(li);
    });
  }

  function restore(entry) {
    if (!entry || !FIELDS[entry.type]) return;
    setType(entry.type);
    Object.keys(entry.fields || {}).forEach(function (id) {
      var el = $(id);
      if (!el) return;
      if (el.type === "checkbox") el.checked = !!entry.fields[id];
      else el.value = entry.fields[id];
    });
    generate();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ---------- wiring ----------
  tabs.forEach(function (tab) {
    tab.addEventListener("click", function () { setType(tab.getAttribute("data-type-tab")); });
    tab.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
      e.preventDefault();
      var i = tabs.indexOf(tab);
      var next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
      next.focus();
      setType(next.getAttribute("data-type-tab"));
    });
  });

  if (form) {
    form.addEventListener("input", schedule);
    form.addEventListener("change", schedule);
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      generate();
    });
  }
  [fgInput, bgInput].forEach(function (el) {
    if (!el) return;
    el.addEventListener("input", function () {
      var out = document.querySelector('[data-color-for="' + el.id + '"]');
      if (out) out.textContent = el.value;
      schedule();
    });
  });

  if (pngBtn) pngBtn.addEventListener("click", exportPng);
  if (svgBtn) svgBtn.addEventListener("click", exportSvg);
  if (historyClear) {
    historyClear.addEventListener("click", function () {
      writeHistory([]);
      renderHistory();
      toast(S.historyCleared);
    });
  }
  if (historySave) {
    historySave.addEventListener("change", function () {
      if (historySave.checked) toast(S.historySaved);
      else toast(S.historyOff);
    });
  }

  // save the last generated entry once the user stops typing
  var saveTimer = null;
  var origGenerate = generate;
  generate = function () {
    origGenerate();
    clearTimeout(saveTimer);
    if (current && historySave && historySave.checked) {
      saveTimer = setTimeout(function () {
        if (current) saveHistoryEntry(current.payload);
      }, 900);
    }
  };

  // initial state
  tabs.forEach(function (t) {
    var on = t.getAttribute("data-type-tab") === active;
    t.setAttribute("aria-selected", on ? "true" : "false");
    t.tabIndex = on ? 0 : -1;
  });
  panels.forEach(function (p) { p.hidden = p.getAttribute("data-type-fields") !== active; });
  [["fgColor"], ["bgColor"]].forEach(function (pair) {
    var el = $(pair[0]);
    var out = document.querySelector('[data-color-for="' + pair[0] + '"]');
    if (el && out) out.textContent = el.value;
  });
  renderHistory();
  generate();
})();
