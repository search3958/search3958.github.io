/* Image Shrink — Nidele Series
   Everything runs in this browser tab: files never leave the device. */
(function () {
  "use strict";

  var LANG = String(document.documentElement.getAttribute("data-locale") || document.documentElement.lang || "ja").toLowerCase();
  if (LANG === "zh-cn") LANG = "zh";

  var DICT = {
    ja: {
      processing: "処理中…",
      download: "ダウンロード",
      remove: "一覧から削除",
      downloadAll: "すべてダウンロード",
      clearAll: "すべて削除",
      totalBefore: "元の合計",
      totalAfter: "出力の合計",
      totalSaved: "削減",
      added: "枚の画像を追加しました",
      downloaded: "をダウンロードしました",
      cleared: "すべて削除しました",
      notImage: "画像ファイルを選んでください",
      errDecode: "この画像は読み込めませんでした",
      errEncode: "この形式に変換できませんでした。形式を変えてお試しください。",
      tooLarge: "出力サイズが大きすぎます。縮小率を下げてください。",
      gifWarn: "アニメーション画像は最初のフレームだけが出力されます。",
    },
    en: {
      processing: "Processing…",
      download: "Download",
      remove: "Remove from list",
      downloadAll: "Download all",
      clearAll: "Clear all",
      totalBefore: "Original total",
      totalAfter: "Output total",
      totalSaved: "Saved",
      added: " image(s) added",
      downloaded: " downloaded",
      cleared: "Cleared all",
      notImage: "Please choose image files",
      errDecode: "This image could not be read",
      errEncode: "Could not convert to this format. Try another format.",
      tooLarge: "The output is too large. Lower the scale.",
      gifWarn: "For animated images only the first frame is exported.",
    },
    kr: {
      processing: "처리 중…",
      download: "다운로드",
      remove: "목록에서 삭제",
      downloadAll: "모두 다운로드",
      clearAll: "모두 삭제",
      totalBefore: "원본 합계",
      totalAfter: "출력 합계",
      totalSaved: "절감",
      added: "장의 이미지를 추가했습니다",
      downloaded: "을(를) 다운로드했습니다",
      cleared: "모두 삭제했습니다",
      notImage: "이미지 파일을 선택하세요",
      errDecode: "이 이미지를 불러올 수 없습니다",
      errEncode: "이 형식으로 변환할 수 없습니다. 다른 형식을 사용해 보세요.",
      tooLarge: "출력 크기가 너무 큽니다. 축소율을 낮추세요.",
      gifWarn: "움직이는 이미지는 첫 프레임만 출력됩니다.",
    },
    kp: {
      processing: "처리중…",
      download: "내리적재",
      remove: "명단에서 삭제",
      downloadAll: "모두 내리적재",
      clearAll: "모두 삭제",
      totalBefore: "원본 합계",
      totalAfter: "출력 합계",
      totalSaved: "절감",
      added: "장의 화상을 추가했습니다",
      downloaded: "을(를) 내리적재했습니다",
      cleared: "모두 삭제했습니다",
      notImage: "화상화일을 선택하십시오",
      errDecode: "이 화상을 읽을수 없습니다",
      errEncode: "이 형식으로 전환할수 없습니다. 다른 형식을 사용해보십시오.",
      tooLarge: "출력크기가 너무 큽니다. 축소률을 낮추십시오.",
      gifWarn: "동화상은 첫 화면만 출력됩니다.",
    },
    zh: {
      processing: "处理中…",
      download: "下载",
      remove: "从列表移除",
      downloadAll: "全部下载",
      clearAll: "全部清除",
      totalBefore: "原图合计",
      totalAfter: "输出合计",
      totalSaved: "节省",
      added: "张图片已添加",
      downloaded: " 已下载",
      cleared: "已全部清除",
      notImage: "请选择图片文件",
      errDecode: "无法读取这张图片",
      errEncode: "无法转换为此格式，请换一种格式试试。",
      tooLarge: "输出尺寸过大，请降低缩放比例。",
      gifWarn: "动图只输出第一帧。",
    },
    "zh-tw": {
      processing: "處理中…",
      download: "下載",
      remove: "從清單移除",
      downloadAll: "全部下載",
      clearAll: "全部清除",
      totalBefore: "原圖合計",
      totalAfter: "輸出合計",
      totalSaved: "節省",
      added: "張圖片已加入",
      downloaded: " 已下載",
      cleared: "已全部清除",
      notImage: "請選擇圖片檔案",
      errDecode: "無法讀取這張圖片",
      errEncode: "無法轉換為此格式，請換一種格式試試。",
      tooLarge: "輸出尺寸過大，請降低縮放比例。",
      gifWarn: "動態圖片只會輸出第一格。",
    },
    hi: {
      processing: "प्रोसेस हो रहा है…",
      download: "डाउनलोड",
      remove: "सूची से हटाएँ",
      downloadAll: "सभी डाउनलोड करें",
      clearAll: "सभी हटाएँ",
      totalBefore: "मूल कुल",
      totalAfter: "आउटपुट कुल",
      totalSaved: "बचत",
      added: " छवियाँ जोड़ी गईं",
      downloaded: " डाउनलोड हुआ",
      cleared: "सभी हटा दिए गए",
      notImage: "कृपया छवि फ़ाइलें चुनें",
      errDecode: "यह छवि पढ़ी नहीं जा सकी",
      errEncode: "इस फ़ॉर्मैट में बदला नहीं जा सका। दूसरा फ़ॉर्मैट आज़माएँ।",
      tooLarge: "आउटपुट बहुत बड़ा है। स्केल कम करें।",
      gifWarn: "एनिमेटेड छवि से केवल पहला फ़्रेम निकलता है।",
    },
    ru: {
      processing: "Обработка…",
      download: "Скачать",
      remove: "Убрать из списка",
      downloadAll: "Скачать все",
      clearAll: "Удалить все",
      totalBefore: "Исходный итог",
      totalAfter: "Итог вывода",
      totalSaved: "Экономия",
      added: " изображений добавлено",
      downloaded: " скачано",
      cleared: "Всё удалено",
      notImage: "Выберите файлы изображений",
      errDecode: "Не удалось прочитать это изображение",
      errEncode: "Не удалось преобразовать в этот формат. Попробуйте другой.",
      tooLarge: "Слишком большой размер вывода. Уменьшите масштаб.",
      gifWarn: "Из анимированных изображений выводится только первый кадр.",
    }
  };

  var S = DICT[LANG] || DICT.ja;

  var $ = function (id) { return document.getElementById(id); };

  var dropzone = $("dropzone");
  var fileInput = $("fileInput");
  var listEl = $("list");
  var emptyEl = $("empty");
  var summaryEl = $("summary");
  var downloadAllBtn = $("downloadAll");
  var clearAllBtn = $("clearAll");
  var countEl = $("itemCount");
  var toastEl = $("toast");
  var modeInputs = Array.prototype.slice.call(document.querySelectorAll('input[name="mode"]'));
  var percentField = $("percentField");
  var sizeField = $("sizeField");
  var percentRange = $("percentRange");
  var percentNum = $("percentNum");
  var widthNum = $("widthNum");
  var heightNum = $("heightNum");
  var lockAspect = $("lockAspect");
  var formatSel = $("format");
  var qualityField = $("qualityField");
  var qualityRange = $("qualityRange");
  var qualityNum = $("qualityNum");
  var bgField = $("bgField");
  var bgColor = $("bgColor");

  // Strings that only the script uses
  document.querySelectorAll("[data-i18n]").forEach(function (el) {
    var key = el.getAttribute("data-i18n");
    if (S[key]) el.textContent = S[key];
  });
  document.querySelectorAll("[data-i18n-aria]").forEach(function (el) {
    var key = el.getAttribute("data-i18n-aria");
    if (S[key]) el.setAttribute("aria-label", S[key]);
  });
  if (downloadAllBtn) downloadAllBtn.querySelector(".label").textContent = S.downloadAll;
  if (clearAllBtn) clearAllBtn.querySelector(".label").textContent = S.clearAll;

  var MAX_SIDE = 12000;
  var items = [];
  var seq = 0;
  var encodeTimer = null;
  var busy = false;

  function toast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { toastEl.classList.remove("show"); }, 2200);
  }

  function fmtBytes(n) {
    if (!isFinite(n)) return "—";
    if (n < 1024) return n + " B";
    var kb = n / 1024;
    if (kb < 1024) return (kb < 10 ? kb.toFixed(1) : Math.round(kb)) + " KB";
    var mb = kb / 1024;
    return (mb < 10 ? mb.toFixed(2) : mb.toFixed(1)) + " MB";
  }

  function fmtDelta(from, to) {
    if (!from || !to) return null;
    var pct = Math.round((1 - to / from) * 100);
    if (pct > 0) return { text: "-" + pct + "%", cls: "delta" };
    if (pct < 0) return { text: "+" + Math.abs(pct) + "%", cls: "delta grow" };
    return { text: "±0%", cls: "delta same" };
  }

  function currentMode() {
    for (var i = 0; i < modeInputs.length; i++) if (modeInputs[i].checked) return modeInputs[i].value;
    return "percent";
  }

  function encodable(type) {
    var canvas = document.createElement("canvas");
    canvas.width = 1; canvas.height = 1;
    return canvas.toDataURL(type).indexOf("data:" + type) === 0;
  }

  function resolveType(item) {
    var sel = formatSel ? formatSel.value : "auto";
    if (sel !== "auto") return sel;
    var t = (item.file.type || "").toLowerCase();
    if (t === "image/png" || t === "image/jpeg" || t === "image/webp") return t;
    if (t && encodable(t)) return t;
    return "image/jpeg";
  }

  function extFor(type) {
    if (type === "image/png") return ".png";
    if (type === "image/webp") return ".webp";
    if (type === "image/jpeg") return ".jpg";
    var m = /^image\/([a-z0-9.+-]+)$/.exec(type || "");
    return m ? "." + m[1] : ".img";
  }

  function targetSize(item) {
    var sw = item.srcW, sh = item.srcH;
    var mode = currentMode();
    var w = sw, h = sh;
    if (mode === "percent") {
      var p = parseFloat(percentNum.value) || 100;
      p = Math.min(400, Math.max(1, p));
      w = Math.max(1, Math.round(sw * p / 100));
      h = Math.max(1, Math.round(sh * p / 100));
    } else {
      var tw = parseInt(widthNum.value, 10);
      var th = parseInt(heightNum.value, 10);
      if (lockAspect.checked) {
        if (tw > 0) {
          w = tw; h = Math.max(1, Math.round(sh * (tw / sw)));
        } else if (th > 0) {
          h = th; w = Math.max(1, Math.round(sw * (th / sh)));
        }
      } else {
        if (tw > 0) w = tw;
        if (th > 0) h = th;
      }
    }
    if (w > MAX_SIDE || h > MAX_SIDE) return { w: w, h: h, tooLarge: true };
    return { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
  }

  function loadImage(file) {
    var url = URL.createObjectURL(file);
    if (window.createImageBitmap) {
      return createImageBitmap(file, { imageOrientation: "from-image" })
        .catch(function () { return createImageBitmap(file); })
        .catch(function () { return loadViaTag(url); })
        .then(function (bitmap) {
          if (bitmap && bitmap.width) {
            return { source: bitmap, w: bitmap.width, h: bitmap.height, url: url };
          }
          return loadViaTag(url);
        });
    }
    return loadViaTag(url);
  }

  function loadViaTag(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () {
        resolve({ source: img, w: img.naturalWidth, h: img.naturalHeight, url: url });
      };
      img.onerror = function () { reject(new Error("decode")); };
      img.src = url;
    });
  }

  function encode(item) {
    var t = targetSize(item);
    if (t.tooLarge) {
      item.state = "error";
      item.error = S.tooLarge;
      return Promise.resolve();
    }
    var type = resolveType(item);
    var quality = Math.min(1, Math.max(0.1, (parseFloat(qualityRange.value) || 80) / 100));
    item.state = "working";

    return new Promise(function (resolve) {
      var canvas = document.createElement("canvas");
      canvas.width = t.w;
      canvas.height = t.h;
      var ctx = canvas.getContext("2d");
      if (!ctx) { item.state = "error"; item.error = S.errEncode; return resolve(); }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      if (type === "image/jpeg") {
        ctx.fillStyle = bgColor && bgColor.value ? bgColor.value : "#ffffff";
        ctx.fillRect(0, 0, t.w, t.h);
      }
      try {
        ctx.drawImage(item.source, 0, 0, t.w, t.h);
      } catch (e) {
        item.state = "error"; item.error = S.errDecode; return resolve();
      }
      var done = function (blob) {
        if (!blob) {
          item.state = "error";
          item.error = S.errEncode;
          return resolve();
        }
        if (item.outUrl) URL.revokeObjectURL(item.outUrl);
        item.outBlob = blob;
        item.outUrl = URL.createObjectURL(blob);
        item.type = type;
        item.outW = t.w;
        item.outH = t.h;
        item.state = "ready";
        item.error = null;
        resolve();
      };
      if (canvas.toBlob) {
        canvas.toBlob(done, type, quality);
      } else {
        try {
          var bin = atob(canvas.toDataURL(type, quality).split(",")[1]);
          var arr = new Uint8Array(bin.length);
          for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          done(new Blob([arr], { type: type }));
        } catch (e) { done(null); }
      }
    });
  }

  function render() {
    if (!listEl) return;
    listEl.textContent = "";
    items.forEach(function (item, index) {
      var li = document.createElement("li");
      li.className = "item";

      var thumb = document.createElement(item.url ? "img" : "div");
      thumb.className = "thumb";
      if (item.url) {
        thumb.src = item.url;
        thumb.alt = "";
        thumb.loading = "lazy";
      }
      li.appendChild(thumb);

      var body = document.createElement("div");
      body.className = "item-body";

      var name = document.createElement("p");
      name.className = "item-name";
      name.textContent = item.name;
      name.title = item.name;
      body.appendChild(name);

      var meta = document.createElement("p");
      meta.className = "item-meta";

      var dims = document.createElement("span");
      dims.textContent = item.outW ? (item.srcW + "×" + item.srcH + " → " + item.outW + "×" + item.outH)
        : (item.srcW + "×" + item.srcH);
      meta.appendChild(dims);

      if (item.state === "working") {
        var b = document.createElement("span");
        b.textContent = S.processing;
        meta.appendChild(b);
      } else if (item.state === "error") {
        var e = document.createElement("span");
        e.style.color = "var(--warn)";
        e.textContent = item.error || S.errEncode;
        meta.appendChild(e);
      } else if (item.outBlob) {
        var sizes = document.createElement("span");
        sizes.textContent = fmtBytes(item.file.size) + " → " + fmtBytes(item.outBlob.size);
        meta.appendChild(sizes);
        var d = fmtDelta(item.file.size, item.outBlob.size);
        if (d) {
          var delta = document.createElement("span");
          delta.className = d.cls;
          delta.textContent = d.text;
          meta.appendChild(delta);
        }
      }
      body.appendChild(meta);
      li.appendChild(body);

      var actions = document.createElement("div");
      actions.className = "item-actions";

      var dl = document.createElement("button");
      dl.type = "button";
      dl.className = "icon-btn";
      dl.disabled = !(item.state === "ready" && item.outUrl);
      dl.setAttribute("aria-label", S.download + ": " + item.name);
      dl.title = S.download;
      var icon = document.createElement("span");
      icon.className = "material-symbols-outlined";
      icon.textContent = "download";
      dl.appendChild(icon);
      dl.addEventListener("click", function () { downloadItem(item); });
      actions.appendChild(dl);

      var rm = document.createElement("button");
      rm.type = "button";
      rm.className = "icon-btn";
      rm.setAttribute("aria-label", S.remove + ": " + item.name);
      rm.title = S.remove;
      var icon2 = document.createElement("span");
      icon2.className = "material-symbols-outlined";
      icon2.textContent = "close";
      rm.appendChild(icon2);
      rm.addEventListener("click", function () { removeItem(item); });
      actions.appendChild(rm);

      li.appendChild(actions);
      listEl.appendChild(li);
    });

    if (emptyEl) emptyEl.hidden = items.length > 0;
    if (countEl) countEl.textContent = items.length ? String(items.length) : "";
    if (downloadAllBtn) downloadAllBtn.disabled = !items.some(function (i) { return i.state === "ready"; });
    if (clearAllBtn) clearAllBtn.disabled = items.length === 0;
    renderSummary();
  }

  function renderSummary() {
    if (!summaryEl) return;
    var src = 0, out = 0, ready = 0;
    items.forEach(function (i) {
      src += i.file.size || 0;
      if (i.state === "ready" && i.outBlob) { out += i.outBlob.size; ready++; }
    });
    if (!items.length) { summaryEl.hidden = true; return; }
    summaryEl.hidden = false;
    summaryEl.textContent = "";
    var mk = function (label, value, strong) {
      var span = document.createElement("span");
      span.textContent = label + " ";
      var b = document.createElement(strong ? "strong" : "span");
      b.textContent = value;
      span.appendChild(b);
      return span;
    };
    summaryEl.appendChild(mk(S.totalBefore, fmtBytes(src)));
    if (ready) {
      summaryEl.appendChild(mk(S.totalAfter, fmtBytes(out)));
      var d = fmtDelta(src, out);
      if (d) summaryEl.appendChild(mk(S.totalSaved, d.text.replace("-", "")));
    }
  }

  function fileBase(name) {
    var i = name.lastIndexOf(".");
    return i > 0 ? name.slice(0, i) : name;
  }

  function downloadItem(item) {
    if (!item.outUrl) return;
    var a = document.createElement("a");
    a.href = item.outUrl;
    a.download = fileBase(item.name) + "-shrink" + extFor(item.type);
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast(a.download + S.downloaded);
  }

  function downloadAll() {
    var ready = items.filter(function (i) { return i.state === "ready"; });
    if (!ready.length) return;
    ready.forEach(function (item, i) {
      setTimeout(function () { downloadItem(item); }, i * 400);
    });
  }

  function removeItem(item) {
    var i = items.indexOf(item);
    if (i < 0) return;
    items.splice(i, 1);
    if (item.outUrl) URL.revokeObjectURL(item.outUrl);
    if (item.url) URL.revokeObjectURL(item.url);
    if (item.source && item.source.close) { try { item.source.close(); } catch (e) {} }
    render();
  }

  function clearAll() {
    items.forEach(function (item) {
      if (item.outUrl) URL.revokeObjectURL(item.outUrl);
      if (item.url) URL.revokeObjectURL(item.url);
      if (item.source && item.source.close) { try { item.source.close(); } catch (e) {} }
    });
    items = [];
    render();
    toast(S.cleared);
  }

  function scheduleEncode() {
    clearTimeout(encodeTimer);
    encodeTimer = setTimeout(runEncode, 160);
  }

  function runEncode() {
    if (!items.length) { render(); return; }
    busy = true;
    var chain = Promise.resolve();
    items.forEach(function (item) {
      chain = chain.then(function () {
        if (!item.source || !item.srcW) return null;
        item.state = "working";
        render();
        return encode(item).then(render);
      });
    });
    chain.then(function () {
      busy = false;
      render();
    });
  }

  function addFiles(fileList) {
    var files = Array.prototype.filter.call(fileList, function (f) {
      return f && (f.type.indexOf("image/") === 0 || /\.(png|jpe?g|webp|gif|bmp|avif|heic)$/i.test(f.name));
    });
    if (!files.length) {
      toast(S.notImage);
      return;
    }
    var gif = files.some(function (f) { return /gif/i.test(f.type); });
    files.forEach(function (file) {
      var item = {
        id: ++seq,
        file: file,
        name: file.name || "image",
        url: null,
        source: null,
        srcW: 0,
        srcH: 0,
        outBlob: null,
        outUrl: null,
        outW: 0,
        outH: 0,
        type: file.type,
        state: "working",
        error: null
      };
      items.push(item);
      loadImage(file).then(function (res) {
        item.source = res.source;
        item.srcW = res.w;
        item.srcH = res.h;
        item.url = res.url;
        return encode(item);
      }).catch(function () {
        item.state = "error";
        item.error = S.errDecode;
        item.url = item.url || "";
      }).then(render);
    });
    toast(files.length + S.added);
    if (gif && items.length === files.length) setTimeout(function () { toast(S.gifWarn); }, 2400);
    render();
  }

  // ---------- events ----------
  if (dropzone && fileInput) {
    fileInput.addEventListener("change", function () {
      if (fileInput.files && fileInput.files.length) addFiles(fileInput.files);
      fileInput.value = "";
    });
    dropzone.addEventListener("click", function (e) {
      if (e.target === fileInput) return;
      fileInput.click();
    });
    dropzone.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        fileInput.click();
      }
    });
    ["dragenter", "dragover"].forEach(function (type) {
      dropzone.addEventListener(type, function (e) {
        e.preventDefault();
        dropzone.classList.add("is-over");
      });
    });
    ["dragleave", "dragend"].forEach(function (type) {
      dropzone.addEventListener(type, function () { dropzone.classList.remove("is-over"); });
    });
    dropzone.addEventListener("drop", function (e) {
      e.preventDefault();
      dropzone.classList.remove("is-over");
      if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
    });
  }

  window.addEventListener("paste", function (e) {
    if (!e.clipboardData) return;
    var files = e.clipboardData.files;
    if (files && files.length) {
      e.preventDefault();
      addFiles(files);
    }
  });

  modeInputs.forEach(function (input) {
    input.addEventListener("change", function () {
      var mode = currentMode();
      if (percentField) percentField.hidden = mode !== "percent";
      if (sizeField) sizeField.hidden = mode !== "size";
      scheduleEncode();
    });
  });

  if (percentRange && percentNum) {
    percentRange.addEventListener("input", function () {
      percentNum.value = percentRange.value;
      scheduleEncode();
    });
    percentNum.addEventListener("input", function () {
      var v = Math.min(400, Math.max(1, parseFloat(percentNum.value) || 100));
      percentRange.value = Math.min(100, v);
      scheduleEncode();
    });
  }

  [widthNum, heightNum].forEach(function (input) {
    if (!input) return;
    input.addEventListener("input", function () {
      if (lockAspect && lockAspect.checked && items.length) {
        var src = items[0];
        var v = parseInt(input.value, 10);
        if (v > 0 && src && src.srcW) {
          if (input === widthNum) heightNum.value = Math.max(1, Math.round(src.srcH * v / src.srcW));
          else widthNum.value = Math.max(1, Math.round(src.srcW * v / src.srcH));
        }
      }
      scheduleEncode();
    });
  });

  if (lockAspect) lockAspect.addEventListener("change", scheduleEncode);
  if (formatSel) {
    formatSel.addEventListener("change", function () {
      updateFormatUi();
      scheduleEncode();
    });
  }
  if (qualityRange && qualityNum) {
    qualityRange.addEventListener("input", function () {
      qualityNum.value = qualityRange.value;
      scheduleEncode();
    });
    qualityNum.addEventListener("input", function () {
      qualityRange.value = Math.min(100, Math.max(10, parseInt(qualityNum.value, 10) || 80));
      scheduleEncode();
    });
  }
  if (bgColor) bgColor.addEventListener("input", scheduleEncode);
  if (downloadAllBtn) downloadAllBtn.addEventListener("click", downloadAll);
  if (clearAllBtn) clearAllBtn.addEventListener("click", clearAll);

  function updateFormatUi() {
    var val = formatSel ? formatSel.value : "auto";
    var lossy = val === "image/jpeg" || val === "image/webp" || val === "auto";
    if (qualityField) qualityField.hidden = !lossy;
    if (bgField) bgField.hidden = !(val === "image/jpeg");
  }

  updateFormatUi();
  render();
})();
