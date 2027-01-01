// Automated layout checks: nothing wider than the viewport, no clipped tooltips or avatar names,
// and on short landscape screens the fixed chrome leaves room for content.
import { chromium, webkit } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
const BASE = process.env.BASE_URL ?? "http://localhost:5190";
// A fresh database starts the tips tour on the first Inbox visit, which covers what these checks click.
await fetch(BASE + "/api/ui/settings/tips", { method: "POST", headers: { origin: new URL(BASE).origin, "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify({ off: true, toured: true }) });
const screens = [["inbox", "#/inbox"], ["thread", "#/inbox/t005"], ["injection", "#/inbox/t004"], ["calendar", "#/calendar"], ["room", "#/rooms/triage"], ["approvals-list", "#/approvals"], ["approvals", "#/approvals/prop_seed_marcus_v2"]];
const views = [["320", 320, 568], ["outer-portrait-382", 382, 580], ["outer-landscape-594", 594, 368], ["inner-portrait-669", 669, 867], ["inner-landscape-951", 951, 585], ["inner-split-385", 385, 571], ["1440", 1440, 900]];
const results = [];
const rec = (eng, theme, vn, sn, check, ok, detail) => results.push({ eng, theme, vn, sn, check, ok, detail });

const overflowProbe = () => {
  const vw = window.innerWidth, bad = [];
  const docWide = document.documentElement.scrollWidth > vw + 1;
  const clipsX = (el) => { for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o !== "visible") return true; } return false; };
  for (const el of document.querySelectorAll("body *")) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || el.closest("[inert],[aria-hidden=true]")) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (cs.position === "fixed") { if (r.right > vw + 1 && r.left < vw) bad.push("fixed " + el.tagName + " right=" + Math.round(r.right)); continue; }
    if ((r.right > vw + 1 || r.left < -1) && !clipsX(el)) bad.push(el.tagName + "." + String(el.className).split(" ")[0].slice(0, 30) + " " + Math.round(r.left) + ".." + Math.round(r.right));
  }
  return { docWide, scrollWidth: document.documentElement.scrollWidth, vw, bad: [...new Set(bad)].slice(0, 6) };
};

const tipProbe = () => {
  const tips = [...document.querySelectorAll("[data-floating-tip], [role=tooltip]")].filter(e => { const cs = getComputedStyle(e); return cs.visibility !== "hidden" && Number(cs.opacity) > 0.5; });
  return tips.map(e => {
    const box = e.hasAttribute("data-floating-tip") ? e : (e.closest("[data-radix-popper-content-wrapper]") ?? e);
    const r = box.getBoundingClientRect();
    const inside = r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
    let clipped = false;
    for (let a = box.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a); if (cs.overflow === "visible" && cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      const ar = a.getBoundingClientRect();
      if (r.left < ar.left - 0.5 || r.top < ar.top - 0.5 || r.right > ar.right + 0.5 || r.bottom > ar.bottom + 0.5) clipped = true;
    }
    const prev = box.style.pointerEvents; box.style.pointerEvents = "auto";
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const pts = [[cx, cy], [cx, r.top + 2], [cx, r.bottom - 2], [r.left + 3, cy], [r.right - 3, cy], [cx - r.width / 4, cy], [cx + r.width / 4, cy]];
    const covered = inside && pts.some(([x, y]) => { const h = document.elementFromPoint(x, y); return !(h && (h === box || box.contains(h))); });
    box.style.pointerEvents = prev;
    return { text: e.textContent.trim().slice(0, 30), rect: [r.left, r.top, r.right, r.bottom].map(Math.round), ok: inside && !clipped && !covered, inside, clipped, covered };
  });
};

const chromeProbe = () => {
  // The content area is the largest scroll container on screen (or, when the page itself is short, the main region minus its fixed parts).
  const vh = innerHeight, vw = innerWidth;
  let best = null;
  for (const el of document.querySelectorAll("main *")) {
    if (el.closest("[inert],[role=dialog]")) continue;
    const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
    if (r.width < vw * 0.5 || r.height < 20) continue;
    if (!/(auto|scroll)/.test(cs.overflowY)) continue;
    if (!best || r.height > best.h) best = { h: Math.round(r.height), top: Math.round(r.top), cls: String(el.className).split(" ")[0].slice(0, 30) };
  }
  return { vh, content: best ? best.h : null, scroller: best };
};

for (const [eng, en] of [[webkit, "webkit"], [chromium, "chromium"]]) {
  const b = await eng.launch(eng === chromium ? { channel: "chrome" } : {});
  for (const theme of ["light", "dark"]) for (const [vn, w, h] of views) {
    const mobile = w < 1000;
    const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: mobile ? 3 : 2, hasTouch: mobile, colorScheme: theme });
    const p = await ctx.newPage();
    for (const [sn, hash] of screens) {
      await p.goto(BASE + "/" + hash, { waitUntil: "networkidle" });
      await p.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
      await p.waitForTimeout(400);
      const o = await p.evaluate(overflowProbe);
      rec(en, theme, vn, sn, "overflow", !o.docWide && o.bad.length === 0, o);
      if (h <= 420 || h <= 600) { const c = await p.evaluate(chromeProbe); if (c.content !== null) rec(en, theme, vn, sn, "short-screen-content-room", c.content >= c.vh * 0.45, c); }
      // Tooltips
      const tips = [];
      const lifts = p.locator("[class*=lift]");
      const n = await lifts.count();
      for (let i = 0; i < n; i++) { const l = lifts.nth(i); if (!(await l.isVisible())) continue; await l.hover(); await p.waitForTimeout(250); tips.push(...await p.evaluate(tipProbe)); if (i === n - 1) await p.screenshot({ path: "screenshots-v2/checks/avatar-" + [sn, vn, theme, en].join("-") + ".png" }); await p.mouse.move(0, 0); await p.waitForTimeout(100); }
      for (const name of ["Archive", "Flag", "Toggle agent panel"]) { const btn = p.getByRole("button", { name, exact: true }); if (await btn.count() && await btn.first().isVisible()) { await btn.first().hover(); await p.waitForTimeout(700); tips.push(...await p.evaluate(tipProbe)); await p.mouse.move(0, 0); await p.waitForTimeout(300); } }
      const bad = tips.filter(t => !t.ok);
      rec(en, theme, vn, sn, "tooltips", bad.length === 0, { shown: tips.length, bad });
    }
    if (w <= 760) {
      await p.goto(BASE + "/#/inbox/t005", { waitUntil: "networkidle" });
      await p.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
      await p.getByRole("button", { name: "Agents", exact: true }).click().catch(() => {});
      await p.waitForTimeout(700);
      const o = await p.evaluate(overflowProbe);
      rec(en, theme, vn, "agents-drawer", "overflow", !o.docWide && o.bad.length === 0, o);
    }
    await ctx.close();
  }
  await b.close();
}
const fails = results.filter(r => !r.ok);
mkdirSync("screenshots/checks", { recursive: true });
writeFileSync("screenshots/checks/mobile-checks.json", JSON.stringify(results, null, 1));
const by = {}; for (const r of results) { const k = r.check; by[k] ??= { pass: 0, fail: 0 }; by[k][r.ok ? "pass" : "fail"]++; }
console.log(JSON.stringify(by));
console.log("tooltip instances seen:", results.filter(r => r.check === "tooltips").reduce((a, r) => a + r.detail.shown, 0));
for (const f of fails.slice(0, 40)) console.log("FAIL", f.eng, f.theme, f.vn, f.sn, f.check, JSON.stringify(f.detail).slice(0, 300));
