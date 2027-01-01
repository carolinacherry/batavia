import { MotionGlobalConfig } from "motion/react";
import { waiting, whenIdle } from "./live";

/**
 * A reload should show the finished screen in one paint. index.html hides #root and makes CSS
 * animations finish instantly while <html data-booting> is set; this also skips motion's entrance
 * animations. The app renders hidden and is revealed once the first screen's requests are done,
 * fonts are in and the page has stopped changing, or after a cap so a slow server still gets its
 * skeletons. Later navigation animates as designed.
 */
const CAP_MS = 1200;
/** Anything that still starts right after the reveal finishes instantly too. */
const SETTLE_MS = 500;
const frame = () => new Promise<void>(r => requestAnimationFrame(() => r()));
let finishing = false;

export function startBoot() {
  MotionGlobalConfig.skipAnimations = true;
}

/**
 * Ready means: no requests in flight, fonts and first-screen images loaded, and no DOM change for two frames. Rendering goes
 * on after the last response (rows mount, observers report them in view, styles get set), so idle
 * network alone reveals a screen one frame before it is finished.
 */
async function settled() {
  const root = document.getElementById("root")!;
  let changed = true;
  const watch = new MutationObserver(() => { changed = true; });
  watch.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  try {
    for (;;) {
      await whenIdle();
      await document.fonts.ready;
      // Images on the first screen (the welcome backdrop) decode before the reveal, so none pops in.
      await Promise.all([...root.querySelectorAll("img")].filter(i => !i.complete).map(i => i.decode().catch(() => {})));
      changed = false;
      await frame();
      await frame();
      if (!changed && await Promise.race([whenIdle().then(() => true), frame().then(() => false)])) return;
    }
  } finally {
    watch.disconnect();
  }
}

const FONTS = ["1em 'Inter Variable'", "1em 'Geist Variable'"];
/** Starts loading the two families before the first render. Not awaited: an await at the top of the entry script ends its render-blocking and lets a blank frame paint. */
export const loadFonts = () => Promise.all(FONTS.map(f => document.fonts.load(f))).catch(() => {});

/**
 * A reload with every first-screen response already cached (lib/live.tsx) is complete as soon as React has rendered it.
 * main.tsx renders synchronously and calls this in the same task, and index.html holds the first paint until that
 * script has run (blocking="render"), so the first frame is the finished screen with no blank frame before it.
 * Anything not yet ready (a request, a font, an image) falls back to finishBoot's wait. The Latin fonts are inside
 * the stylesheet (vite.config.ts), so on a reload they are usually in by now.
 */
export function revealIfComplete() {
  const root = document.getElementById("root")!;
  const ready = root.childElementCount > 0 && !waiting() && FONTS.every(f => document.fonts.check(f)) && document.fonts.status === "loaded" && [...root.querySelectorAll("img")].every(i => i.complete);
  if (!ready) return;
  finishing = true;
  reveal();
}

export async function finishBoot() {
  if (finishing) return;
  finishing = true;
  await Promise.race([settled(), new Promise(r => setTimeout(r, CAP_MS))]);
  await reveal();
}

async function reveal() {
  document.documentElement.removeAttribute("data-booting");
  // CSS entrance animations started while the app was hidden. Getting their real duration back would
  // resume them partway on screen, so jump each one-time animation to its end in this same frame.
  for (const a of document.getAnimations()) {
    if (a.effect?.getComputedTiming().iterations === Infinity) continue;
    try { a.finish(); } catch { /* an animation without an end cannot be finished */ }
  }
  await new Promise(r => setTimeout(r, SETTLE_MS));
  MotionGlobalConfig.skipAnimations = false;
}
