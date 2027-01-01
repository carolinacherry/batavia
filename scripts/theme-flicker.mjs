// Frame capture across a theme toggle on every screen, both directions.
// Samples computed colors of every visible element each animation frame. After the theme attribute flips,
// an element passes only if each sampled color is either its pre-toggle color or its final color.
import { chromium, webkit } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
const BASE = process.env.BASE_URL ?? "http://localhost:5190";
// A fresh database starts the tips tour on the first Inbox visit, which covers what these checks click.
await fetch(BASE + "/api/ui/settings/tips", { method: "POST", headers: { origin: new URL(BASE).origin, "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify({ off: true, toured: true }) });
const tag = process.argv[2] ?? "run";
const dir = "screenshots/theme/" + tag; mkdirSync(dir, { recursive: true });
const PROPS = ["color", "backgroundColor", "borderTopColor", "borderBottomColor", "fill", "stroke", "outlineColor"];
const scenarios = [
  ["inbox", 1440, 900, "#/inbox"], ["thread", 1440, 900, "#/inbox/t005"], ["agent-panel", 1440, 900, "#/inbox/t005"],
  ["calendar", 1440, 900, "#/calendar"], ["room", 1440, 900, "#/rooms/triage"], ["approvals", 1440, 900, "#/approvals/prop_seed_theo"],
  ["approvals-decided", 1440, 900, "#/approvals", async p => { await p.getByText("Decided", { exact: true }).click(); }],
  ["command-palette", 1440, 900, "#/inbox", async p => { await p.keyboard.press("Meta+k"); await p.waitForTimeout(500); }],
  ["mobile-inbox", 382, 580, "#/inbox"], ["mobile-thread", 382, 580, "#/inbox/t005"],
  ["mobile-drawer", 382, 580, "#/inbox", async p => { await p.getByRole("button", { name: "Open navigation" }).click(); await p.waitForTimeout(600); }],
  ["mobile-agents-drawer", 382, 580, "#/inbox/t005", async p => { await p.getByRole("button", { name: "Agents", exact: true }).click(); await p.waitForTimeout(600); }],
  ["mobile-calendar", 382, 580, "#/calendar"], ["mobile-approvals", 382, 580, "#/approvals"],
];
// ONLY=name runs one scenario.
if (process.env.ONLY) scenarios.splice(0, scenarios.length, ...scenarios.filter(s => s[0] === process.env.ONLY));
const results = [];
for (const [en, eng] of [["chromium", chromium], ["webkit", webkit]]) {
  const b = await eng.launch(en === "chromium" ? { channel: "chrome" } : {});
  for (const [name, w, h, hash, setup] of scenarios) for (const start of ["dark", "light"]) {
    const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 700, colorScheme: start });
    const p = await ctx.newPage();
    await p.goto(BASE + "/" + hash, { waitUntil: "networkidle" });
    await p.waitForTimeout(500);
    if (setup) await setup(p);
    await p.waitForTimeout(500);
    await p.evaluate((PROPS) => {
      const els = [...document.querySelectorAll("body *")].filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; });
      window.__els = els; window.__frames = []; window.__stop = false;
      const snap = () => {
        window.__frames.push({ theme: document.documentElement.dataset.theme, c: els.map(e => { const cs = getComputedStyle(e); return PROPS.map(k => cs[k]).join(";"); }) });
        if (!window.__stop) requestAnimationFrame(snap);
      };
      requestAnimationFrame(snap);
    }, PROPS);
    if (name === "command-palette") {
      // Flip the theme with the palette's own command, the way a person does it. Clicking the switch behind the open
      // palette is not something a person can do, and it is not reliable.
      const inp = p.locator("[role=dialog] input").first();
      await inp.fill("theme"); await p.waitForTimeout(300); await inp.press("Enter");
    } else if (name === "mobile-drawer") {
      await p.locator('[role=dialog] [role=switch][aria-labelledby="theme-label"]').click();
    } else if (name === "mobile-agents-drawer") {
      // The agents drawer covers the top bar; activate the theme switch in place without navigating away.
      // On phones the switch only exists inside the closed navigation drawer, so use the palette's theme command on top of the open drawer.
      await p.keyboard.press("Meta+k"); await p.waitForTimeout(500);
      const inp = p.locator("[role=dialog] input").first();
      await inp.fill("theme"); await p.waitForTimeout(300); await inp.press("Enter");
      await p.waitForTimeout(400);
    } else if (w < 700) {
      // On phones the theme switch lives in the navigation drawer.
      await p.getByRole("button", { name: "Open navigation" }).click(); await p.waitForTimeout(600);
      await p.locator('[role=dialog] [role=switch][aria-labelledby="theme-label"]').click();
    } else await p.getByRole("switch", { name: "Theme", exact: true }).first().click();
    await p.waitForTimeout(900);
    const res = await p.evaluate(() => {
      window.__stop = true;
      const f = window.__frames; const els = window.__els;
      const flip = f.findIndex((x, i) => i > 0 && x.theme !== f[i - 1].theme);
      if (flip < 1) return { error: "theme never changed", frames: f.length };
      const before = f[flip - 1].c, final = f[f.length - 1].c;
      const bad = []; let intermediateSamples = 0; let settleFrames = 0;
      for (let i = flip; i < f.length; i++) {
        let anyDiff = false;
        for (let j = 0; j < els.length; j++) {
          if (!els[j].isConnected) continue; // removed nodes (the outgoing theme icon, a closing overlay) have no rendered color
          const v = f[i].c[j];
          if (v !== final[j]) anyDiff = true;
          if (v !== before[j] && v !== final[j]) { intermediateSamples++; if (bad.length < 8) { const e = els[j]; bad.push((e.getAttribute("aria-label") || e.textContent || e.tagName).trim().slice(0, 30) + " @frame " + (i - flip) + " " + v.slice(0, 60)); } }
        }
        if (anyDiff) settleFrames = i - flip + 1;
      }
      // elements replaced between frames cannot be compared; report how many probes detached
      const detached = els.filter(e => !e.isConnected).length;
      const dialogs = document.querySelectorAll("[role=dialog]").length;
      return { frames: f.length, flip, elements: els.length, intermediateSamples, settleFrames, detached, dialogsOpenAtEnd: dialogs, bad };
    });
    results.push({ eng: en, screen: name, dir: start + "-to-" + (start === "dark" ? "light" : "dark"), ...res, ok: !res.error && res.intermediateSamples === 0 });
    await ctx.close();
  }
  await b.close();
}
writeFileSync(dir + "/flicker.json", JSON.stringify(results, null, 1));
const fails = results.filter(r => !r.ok);
console.log("runs", results.length, "pass", results.length - fails.length, "fail", fails.length);
console.log("max settle frames after flip:", Math.max(...results.map(r => r.settleFrames ?? 0)), "| detached probes:", results.reduce((a, r) => a + (r.detached ?? 0), 0));
for (const f of fails) console.log("FAIL", JSON.stringify(f).slice(0, 500));
