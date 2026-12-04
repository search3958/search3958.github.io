(() => {
"use strict";
const root = document.querySelector(".text-carousel");
const nav = document.querySelector(".text-carousel__nav");
if (!root || !nav) {
console.error("[TextCarousel] カルーセルまたは矢印ボタンが見つかりません。");
return;
}
const track = root.querySelector("#textCarouselTrack");
const cards = Array.from(track.querySelectorAll(".text-card"));
const prevBtn = nav.querySelector('[data-dir="-1"]');
const nextBtn = nav.querySelector('[data-dir="1"]');
const INTERVAL = 4000;
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

let index = 0;
let timer = null;
let hovering = false;
let rafId = 0;

const paddingLeft = () => parseFloat(getComputedStyle(track).paddingLeft) || 0;

const setActive = (i) => {
index = (i + cards.length) % cards.length;
};

const goTo = (i) => {
setActive(i);
const left = cards[index].offsetLeft - track.offsetLeft - paddingLeft();
track.scrollTo({ left, behavior: reducedMotion.matches ? "auto" : "smooth" });
};

const stopAutoplay = () => {
clearInterval(timer);
timer = null;
};

const startAutoplay = () => {
stopAutoplay();
if (reducedMotion.matches || hovering || document.hidden) return;
timer = setInterval(() => goTo(index + 1), INTERVAL);
};

// 手動スワイプ時に現在のカードを同期
track.addEventListener("scroll", () => {
if (rafId) return;
rafId = requestAnimationFrame(() => {
rafId = 0;
const x = track.scrollLeft + paddingLeft();
let best = 0;
let min = Infinity;
cards.forEach((card, i) => {
const d = Math.abs(card.offsetLeft - track.offsetLeft - x);
if (d < min) { min = d; best = i; }
});
if (best !== index) setActive(best);
});
}, { passive: true });

prevBtn.addEventListener("click", () => { goTo(index - 1); startAutoplay(); });
nextBtn.addEventListener("click", () => { goTo(index + 1); startAutoplay(); });

root.addEventListener("pointerenter", () => { hovering = true; stopAutoplay(); });
root.addEventListener("pointerleave", () => { hovering = false; startAutoplay(); });
root.addEventListener("focusin", () => { hovering = true; stopAutoplay(); });
root.addEventListener("focusout", () => { hovering = false; startAutoplay(); });

track.addEventListener("keydown", (e) => {
if (e.key === "ArrowRight") { e.preventDefault(); goTo(index + 1); startAutoplay(); }
if (e.key === "ArrowLeft") { e.preventDefault(); goTo(index - 1); startAutoplay(); }
});

document.addEventListener("visibilitychange", startAutoplay);
reducedMotion.addEventListener?.("change", startAutoplay);

setActive(0);
startAutoplay();
console.info(`[TextCarousel] ${cards.length}枚のカードを初期化しました。`);
})();