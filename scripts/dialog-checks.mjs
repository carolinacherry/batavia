// Every Dialog and Sheet: no horizontal scroll (scrollWidth == clientWidth) on the container and its scrollable parts,
// and the container stays inside the viewport with margins.
import { chromium, webkit } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
const BASE = process.env.BASE_URL ?? "http://localhost:5190";
// A fresh database starts the tips tour on the first Inbox visit, which covers what these checks click.
await fetch(BASE + "/api/ui/settings/tips", { method: "POST", headers: { origin: new URL(BASE).origin, "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify({ off: true, toured: true }) });
const dir = "screenshots/dialogs"; mkdirSync(dir, { recursive: true });
const surfaces = [
  ["reject-dialog", 1440, 900, "#/approvals/prop_seed_theo", async p => { await p.getByRole("button", { name: /^Reject/ }).first().click(); }],
  ["command-palette", 1440, 900, "#/inbox", async p => { await p.keyboard.press("Meta+k"); }],
  ["calendar-event-sheet", 1440, 900, "#/calendar", async p => { await p.getByRole("button", { name: /Design review: onboarding/ }).first().click(); }],
  ["reject-dialog", 382, 580, "#/approvals/prop_seed_theo", async p => { await p.getByRole("button", { name: /^Reject/ }).first().click(); }],
  ["command-palette", 382, 580, "#/calendar", async p => { await p.getByRole("button", { name: "Search", exact: true }).click(); }],
  ["calendar-event-sheet", 382, 580, "#/calendar", async p => { await p.getByRole("button", { name: /Team standup/ }).first().click(); }],
  ["nav-drawer", 382, 580, "#/inbox", async p => { await p.getByRole("button", { name: "Open navigation" }).click(); }],
  ["agents-drawer", 382, 580, "#/inbox/t005", async p => { await p.getByRole("button", { name: "Agents", exact: true }).click(); }],
  ["reject-dialog", 385, 571, "#/approvals/prop_seed_theo", async p => { await p.getByRole("button", { name: /^Reject/ }).first().click(); }],
];
const results = [];
for (const [en, eng] of [["webkit", webkit], ["chromium", chromium]]) for (const theme of ["light", "dark"]) for (const [name, w, h, hash, open] of surfaces) {
  const b = await eng.launch(en === "chromium" ? { channel: "chrome" } : {});
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: w < 1000 ? 3 : 2, hasTouch: w < 1000, colorScheme: theme });
  const p = await ctx.newPage();
  // The sample events sit in the week of December 14, 2026, so the page opens on a day in that week.
  await p.clock.setFixedTime(new Date(2026, 11, 17, 12));
  await p.goto(BASE + "/" + hash, { waitUntil: "networkidle" });
  await p.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
  await p.waitForTimeout(500);
  try { await open(p); } catch (e) { results.push({ eng: en, theme, name, w, ok: false, error: String(e).split("\n")[0] }); await b.close(); continue; }
  await p.waitForTimeout(700);
  if (name === "reject-dialog") { await p.locator("[role=dialog] textarea").fill("Shorter, and please don't commit to a signing date in this round. Also mention the revised pro rata language."); await p.waitForTimeout(200); }
  const m = await p.evaluate(() => {
    const ds = [...document.querySelectorAll("[role=dialog]")].filter(d => d.getBoundingClientRect().width > 0);
    return ds.map(d => {
      const r = d.getBoundingClientRect();
      // Fully transparent counts as hidden: a checkbox keeps an invisible native input beside itself for forms.
      const hidden = e => { const cs = getComputedStyle(e); return e.clientWidth <= 1 || cs.opacity === "0" || cs.clipPath !== "none" || /inset\(50%\)/.test(cs.clip); };
      const parts = [d, ...d.querySelectorAll("*")].filter(e => { const cs = getComputedStyle(e); return e === d || /(auto|scroll)/.test(cs.overflowX) || /(auto|scroll)/.test(cs.overflowY); })
        .map(e => ({ el: e.tagName.toLowerCase() + "." + String(e.className).split(" ")[0].replace(/_.*/, "_"), sw: e.scrollWidth, cw: e.clientWidth, ox: getComputedStyle(e).overflowX }))
        .filter(x => x.cw > 0);
      // Only elements that can actually scroll sideways count; overflow hidden with an ellipsis is intentional truncation.
      const over = parts.filter(x => x.sw > x.cw && /(auto|scroll)/.test(x.ox));
      const clippedText = [d, ...d.querySelectorAll("*")].filter(e => e.clientWidth > 1 && e.scrollWidth > e.clientWidth && getComputedStyle(e).overflowX === "hidden" && [...e.querySelectorAll("*")].some(c => { const cr = c.getBoundingClientRect(); const er = e.getBoundingClientRect(); return cr.width > 0 && (cr.right > er.right + 0.5 || cr.left < er.left - 0.5); }) && getComputedStyle(e).textOverflow !== "ellipsis" && !hidden(e)).map(e => e.tagName.toLowerCase() + ":" + e.textContent.trim().slice(0, 20));
      const spill = [...d.querySelectorAll("*")].filter(e => { const er = e.getBoundingClientRect(); return er.width > 0 && !hidden(e) && (er.right > r.right + 0.5 || er.left < r.left - 0.5) && getComputedStyle(e).position !== "fixed"; }).map(e => e.tagName.toLowerCase());
      return { side: d.getAttribute("data-side") || "center", left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), vw: innerWidth, container: { sw: d.scrollWidth, cw: d.clientWidth }, scrollers: parts.length, parts: parts.map(x => x.el + " " + x.sw + "/" + x.cw + " " + x.ox), overflowing: over, clippedText, spill: [...new Set(spill)] };
    });
  });
  const ok = m.length > 0 && m.every(x => x.container.sw === x.container.cw && x.overflowing.length === 0 && x.clippedText.length === 0 && x.spill.length === 0 && x.left >= 0 && x.right <= x.vw && (w >= 1000 || x.side !== "center" || (x.left >= 15 && x.vw - x.right >= 15)));
  results.push({ eng: en, theme, name, w, ok, dialogs: m });
  if (en === "webkit") await p.screenshot({ path: dir + "/" + [name, w, theme].join("-") + ".png" });
  await b.close();
}
writeFileSync(dir + "/dialog-checks.json", JSON.stringify(results, null, 1));
console.log("checks", results.length, "pass", results.filter(r => r.ok).length);
for (const r of results) console.log(r.ok ? "PASS" : "FAIL", r.eng, r.theme, r.name, r.w, r.error || JSON.stringify(r.dialogs.map(d => ({ side: d.side, w: d.width, lr: [d.left, d.right], c: d.container.sw + "/" + d.container.cw, over: d.overflowing, clipped: d.clippedText, spill: d.spill, parts: d.parts }))));
