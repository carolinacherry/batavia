import { createElement } from "react";
import { RefreshCw } from "lucide-react";
import { showToast } from "./toast";

/**
 * What a tab on older code does: reload itself while nobody is looking and nothing would be lost, offer a reload while
 * you're looking, and wait while a dialog, compose window or typed text is open, so it never gets in the way of work.
 */
export function updateStep(s: { outdated: boolean; hidden: boolean; busy: boolean }): "reload" | "note" | "wait" {
  if (!s.outdated || s.busy) return "wait";
  return s.hidden ? "reload" : "note";
}

/** An open dialog or compose window, or typed text a reload would throw away. */
export function busy(doc: Document = document) {
  if (doc.querySelector('[role="dialog"], [role="alertdialog"]')) return true;
  const fields = doc.querySelectorAll<HTMLElement>('textarea, input:not([type]), input[type="text"], input[type="email"], input[type="search"], [contenteditable="true"]');
  return [...fields].some(f => ("value" in f ? String(f.value) : f.textContent ?? "").trim() !== "");
}

/** The app's entry file in a page. Vite names it after its contents, so the same code keeps the same name across builds. */
export const entryOf = (html: string) => /<script type="module"[^>]*\ssrc="([^"]+)"/.exec(html)?.[1] ?? null;

let outdated = false;
let noted = false;
let retry: ReturnType<typeof setInterval> | undefined;

function act() {
  const hidden = document.visibilityState === "hidden";
  if (hidden) noted = false;
  const step = updateStep({ outdated, hidden, busy: busy() });
  if (step === "wait") { retry ??= setInterval(act, 2000); return; }
  clearInterval(retry);
  retry = undefined;
  if (step === "reload") location.reload();
  else if (!noted) {
    noted = true;
    showToast({ title: "Batavia updated", description: "Reload to get the new version.", icon: createElement(RefreshCw, { size: 15, strokeWidth: 2 }), action: { label: "Reload", onClick: () => location.reload() }, duration: 0 });
  }
}

/** Asks the app server which entry file it serves now and, if this tab runs a different one, takes the next step. */
export async function checkForUpdate() {
  // The dev server loads source modules and reloads itself; only a built app has an entry file to compare.
  const mine = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.getAttribute("src");
  if (!mine) return;
  if (!outdated) {
    try {
      const served = entryOf(await (await fetch("/", { cache: "no-store" })).text());
      outdated = !!served && served !== mine;
    } catch { return; }
  }
  if (outdated) act();
}
