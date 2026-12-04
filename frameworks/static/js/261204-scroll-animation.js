(() => {
"use strict";
const targets = Array.from(document.querySelectorAll(".scroll-reveal"));
if (!targets.length) {
console.error("[Home] スクロール表示対象 .scroll-reveal が見つかりません。");
return;
}
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const REVEAL_LINE_RATIO = 0.78;
let frameId = 0;
let resizeObserver = null;
const updateReveal = () => {
frameId = 0;
if (reducedMotion.matches) {
    targets.forEach((element) => element.classList.add("is-scroll-visible"));
    return;
}
const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
const revealLine = viewportHeight * REVEAL_LINE_RATIO;
let changedCount = 0;
targets.forEach((element) => {
    const rect = element.getBoundingClientRect();
    // 上端が画面下寄りの判定線を通過したら表示。上へ戻れば半透明へ戻す。
    const shouldReveal = rect.top <= revealLine;
    const isRevealed = element.classList.contains("is-scroll-visible");
    if (shouldReveal !== isRevealed) {
    element.classList.toggle("is-scroll-visible", shouldReveal);
    changedCount++;
    }
});
if (changedCount) {
    console.info(`[Home] スクロール表示状態を更新しました（${changedCount}要素、判定位置 ${Math.round(REVEAL_LINE_RATIO * 100)}%）。`);
}
};
const scheduleReveal = () => {
if (frameId) return;
frameId = window.requestAnimationFrame(updateReveal);
};
window.addEventListener("scroll", scheduleReveal, { passive:true });
window.addEventListener("resize", scheduleReveal, { passive:true });
if ("ResizeObserver" in window) {
resizeObserver = new ResizeObserver(scheduleReveal);
const content = document.getElementById("homeContent");
if (content) resizeObserver.observe(content);
else console.error("[Home] #homeContent が見つからないため、コンテンツサイズ監視を省略しました。");
}
reducedMotion.addEventListener?.("change", scheduleReveal);
window.addEventListener("load", scheduleReveal, { once:true });
if (document.fonts?.ready) document.fonts.ready.then(scheduleReveal).catch((error) => console.error("[Home] フォント読み込み後の表示再計算に失敗しました。", error));
scheduleReveal();
console.info(`[Home] ${targets.length}要素に可逆スクロール表示を設定しました（初期透明度0.5、判定位置78%、遷移0.5秒）。`);
})();