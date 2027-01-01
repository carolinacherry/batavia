// Screenshots of every screen. Run with the dev servers up: node scripts/shoot.mjs
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const BASE = process.env.BASE_URL ?? "http://localhost:5190";
const OUT = new URL("../screenshots/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });

const shots = [
  { name: "inbox-1440", w: 1440, hash: "#/inbox" },
  { name: "thread-1440", w: 1440, hash: "#/inbox/t001", key: "a" },
  { name: "agent-panel-1440", w: 1440, hash: "#/inbox/t005" },
  { name: "calendar-1440", w: 1440, hash: "#/calendar" },
  { name: "room-1440", w: 1440, hash: "#/rooms/triage" },
  { name: "approvals-1440", w: 1440, hash: "#/approvals/prop_seed_marcus_v2" },
  { name: "inbox-390", w: 390, hash: "#/inbox", mobile: true },
  { name: "thread-390", w: 390, hash: "#/inbox/t004", mobile: true },
];
const only = process.argv.slice(2);
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "chrome" });
for (const s of shots) {
  if (only.length && !only.some(o => s.name.startsWith(o))) continue;
  const ctx = await browser.newContext({ viewport: { width: s.w, height: s.mobile ? 844 : 900 }, deviceScaleFactor: 2, isMobile: !!s.mobile, hasTouch: !!s.mobile, colorScheme: process.env.SCHEME ?? "light" });
  const page = await ctx.newPage();
  await page.goto(BASE + "/" + s.hash, { waitUntil: "networkidle" });
  await page.waitForTimeout(900);
  if (s.key) { await page.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => {}); await page.keyboard.press(s.key); await page.waitForTimeout(600); }
  await page.screenshot({ path: OUT + s.name + (process.env.SCHEME === "dark" ? "-dark" : "") + ".png" });
  console.log("shot", s.name);
  await ctx.close();
}
await browser.close();
