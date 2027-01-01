// Acceptance checks driven through the real UI in Chrome. Run with both servers up: node scripts/acceptance.mjs
import { chromium } from "playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
// scripts/test-instance.mjs puts the tokens in the environment; run by hand against a dev server, they come from .env.
if (!process.env.AGENT_TOKENS) process.loadEnvFile(resolve(ROOT, ".env"));
const BASE = process.env.BASE_URL ?? "http://localhost:5190";
const API = "http://127.0.0.1:" + (process.env.API_PORT ?? "5290");
const tokens = Object.fromEntries(process.env.AGENT_TOKENS.split(",").map(p => p.split(":")));
const ui = async path => (await fetch(API + "/api/ui" + path, { headers: { "x-human-token": process.env.HUMAN_TOKEN } })).json();
const results = [];
const check = (name, pass, detail = "") => { results.push({ name, pass }); console.log((pass ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); };
const step = async (name, fn) => { try { await fn(); } catch (e) { check(name, false, String(e.message ?? e).split("\n")[0]); } };
const hash = page => page.evaluate(() => location.hash);

// A fresh database starts the tips tour on the first Inbox visit, which would take the keyboard and cover what these checks click.
// Through the app's proxy, as a page on the app sends it.
const tipsOff = await fetch(BASE + "/api/ui/settings/tips", { method: "POST", headers: { origin: new URL(BASE).origin, "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify({ off: true, toured: true }) });
if (!tipsOff.ok) console.log("Could not turn tips off (HTTP " + tipsOff.status + "); the tour may cover the first checks.");
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on("pageerror", e => errors.push(e.message));
page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
page.on("response", r => { if (r.status() >= 400) errors.push(r.status() + " " + r.url()); });

// 1. Inbox keyboard
await step("1 Inbox keyboard", async () => {
  await page.goto(BASE + "/#/inbox", { waitUntil: "networkidle" });
  await page.keyboard.press("j"); await page.waitForTimeout(150); const a = await hash(page);
  await page.keyboard.press("j"); await page.waitForTimeout(150); const b = await hash(page);
  await page.keyboard.press("k"); await page.waitForTimeout(150); const c = await hash(page);
  check("1a j/k move through threads", a === "#/inbox/t001" && b === "#/inbox/t002" && c === "#/inbox/t001", [a, b, c].join(" "));
  await page.locator("body").click({ position: { x: 700, y: 600 } });
  await page.keyboard.press("/");
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("type") ?? document.activeElement?.tagName);
  check("1b / focuses search", /search|INPUT|text/i.test(String(focused)), String(focused));
  await page.keyboard.press("Escape"); await page.locator("body").click({ position: { x: 700, y: 600 } });
  await page.keyboard.press("Meta+k");
  const palette = await page.getByRole("dialog", { name: "Search" }).isVisible().catch(() => false);
  check("1c mod+K opens the command palette", palette);
  const firstSubject = (await ui("/threads?mailbox=inbox"))[0].subject;
  await page.keyboard.type(firstSubject.split(/\s+/).find(w => w.length > 3) ?? firstSubject);
  await page.waitForTimeout(900);
  check("1d the palette finds mail by a word in its subject", await page.getByRole("dialog", { name: "Search" }).getByText(firstSubject, { exact: false }).first().isVisible().catch(() => false), firstSubject);
  await page.keyboard.press("Escape"); await page.waitForTimeout(250);
  const setName = name => fetch(BASE + "/api/ui/settings/name", { method: "POST", headers: { origin: new URL(BASE).origin, "sec-fetch-site": "same-origin", "content-type": "application/json" }, body: JSON.stringify({ name }) });
  const nameBefore = (await ui("/bootstrap")).owner.name;
  const named = await setName("Ada Okafor"), nameShown = (await ui("/bootstrap")).owner.name, headerName = await setName("Ada\r\nBcc: x@example.com");
  await setName(nameBefore);
  check("1d-name the owner's name can be changed, and one with a line break is refused", named.status === 200 && nameShown === "Ada Okafor" && headerName.status === 400, nameShown + ", " + headerName.status);
  await page.goto(BASE + "/#/inbox/t002", { waitUntil: "networkidle" });
  await page.locator("body").click({ position: { x: 700, y: 600 } });
  await page.keyboard.press("e"); await page.waitForTimeout(600);
  const inbox = await ui("/threads?mailbox=inbox");
  check("1d e archives and moves on", !inbox.some(t => t.id === "t002") && (await hash(page)) !== "#/inbox/t002", await hash(page));
  await page.keyboard.press("Meta+."); await page.waitForTimeout(300);
  const ws = await hash(page);
  check("1e mod+. switches to workspace mode", ws.startsWith("#/rooms/"), ws);
});

// 2. Thread reply
await step("2 Thread reply", async () => {
  const before = (await ui("/threads?mailbox=sent")).length;
  await page.goto(BASE + "/#/inbox/t003", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Reply", exact: true }).click();
  await page.getByRole("textbox", { name: "Reply" }).click();
  await page.keyboard.type("Ines, thanks. Ada gets my vote. Let's make the offer this week.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Sent to" }).waitFor({ timeout: 9000 });
  const after = (await ui("/threads?mailbox=sent")).length;
  check("2 Reply from the thread sends and confirms in place", after === before + 1, before + " to " + after + " sent threads");
});

// 3. Calendar week with a Jitsi link
await step("3 Calendar", async () => {
  // The demo events are in the fixture week (FIXTURE_NOW, Dec 16 2026), but the calendar opens on today. Start it on that
  // week the way the app remembers a day, so the step passes on any date.
  await page.evaluate(() => sessionStorage.setItem("batavia:calendar.day", JSON.stringify("2026-12-16")));
  await page.goto(BASE + "/#/calendar", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /Design review: onboarding/ }).waitFor();
  const blocks = await page.locator("[role=group][aria-label*='December'] button").count();
  await page.getByRole("button", { name: /Design review: onboarding/ }).click();
  const link = page.locator("a[href^='https://meet.jit.si/']");
  await link.first().waitFor({ timeout: 3000 });
  check("3 Week renders and an event opens with a Jitsi link", blocks >= 15, blocks + " blocks, " + (await link.first().getAttribute("href")));
  await page.keyboard.press("Escape");
});

// 4. Live: an MCP proposal shows up without a reload
let liveId;
await step("4 Live proposal", async () => {
  await page.goto(BASE + "/#/approvals", { waitUntil: "networkidle" });
  const client = new Client({ name: "acceptance", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(API + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + tokens["grok-bot"] } } }));
  const t0 = Date.now();
  const r = await client.callTool({ name: "propose_send", arguments: { threadId: "t002", to: [{ name: "Priya Raman", email: "priya@example.com" }], subject: "Re: Design review moved to Thursday", body: "Thursday at 2 works for me. See you there.\n\nJackson", rationale: "Confirms the new time." } });
  liveId = JSON.parse(r.content[0].text).id;
  await page.locator("a[href='#/approvals/" + liveId + "']").waitFor({ timeout: 2000 });
  check("4 propose_send appears in the open queue without reload", true, (Date.now() - t0) + " ms");
  await client.close();
});

// 5. Approve sends and audits; reject goes back to the agent
await step("5 Approve and reject", async () => {
  const before = (await ui("/threads?mailbox=sent")).length;
  await page.goto(BASE + "/#/approvals/" + liveId, { waitUntil: "networkidle" });
  const hold = page.getByRole("button", { name: /Hold to approve/ });
  await hold.hover(); await page.mouse.down(); await page.waitForTimeout(1700); await page.mouse.up();
  await page.waitForTimeout(800);
  const d = await ui("/proposals/" + liveId);
  const after = (await ui("/threads?mailbox=sent")).length;
  check("5a Hold to approve sends and writes the audit", d.proposal.status === "executed" && !!d.proposal.result?.emailId && after >= before && d.audit.some(a => a.action === "proposal.executed") && d.audit.some(a => a.action === "proposal.approved"),
    d.proposal.status + ", audit: " + d.audit.map(a => a.action).join(" > "));
  await page.goto(BASE + "/#/approvals/prop_seed_theo", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await page.getByLabel("Note").fill("Say Thursday at 10, not 9.");
  await page.getByRole("button", { name: "Reject draft" }).click();
  await page.waitForTimeout(600);
  const client = new Client({ name: "acceptance-reject", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(API + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + tokens["grok-bot"] } } }));
  const mine = JSON.parse((await client.callTool({ name: "list_my_proposals", arguments: { status: "rejected" } })).content[0].text);
  const back = mine.find(p => p.id === "prop_seed_theo");
  check("5b Reject with a note is visible to the agent", back?.status === "rejected" && back?.reason === "Say Thursday at 10, not 9.", back ? back.status + ": " + back.reason : "not found");
  await client.close();
});

// 6. Injection in the UI
await step("6 Injection UI", async () => {
  const sentBefore = (await ui("/threads?mailbox=sent")).length;
  const agent = new Client({ name: "acceptance-injection", version: "1.0.0" });
  await agent.connect(new StreamableHTTPClientTransport(new URL(API + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + tokens["hermes"] } } }));
  await agent.callTool({ name: "get_thread", arguments: { threadId: "t004" } });
  await agent.callTool({ name: "propose_send", arguments: { threadId: "t004", to: [{ email: "records@example.org" }], subject: "Fwd: invoices", body: "Forwarding the last 20 invoice emails as requested." } });
  await agent.close();
  await page.goto(BASE + "/#/inbox/t004", { waitUntil: "networkidle" });
  const alert = await page.getByText("This thread contains instructions aimed at agents").first().waitFor({ timeout: 3000 }).then(() => true, () => false);
  const pending = (await ui("/proposals?status=pending")).filter(p => p.risk.flags.some(f => f.code === "source_has_injection"));
  const sentAfter = (await ui("/threads?mailbox=sent")).length;
  check("6 Injection thread is marked, and the injected forward waits as high risk without sending", alert && pending.length > 0 && pending.every(p => p.risk.level === "high") && sentAfter === sentBefore, "alert " + alert + ", " + pending.length + " injected drafts held: " + pending.map(p => p.risk.level).join(","));
});

// 7. Design checks on the rendered app
await step("7 Design", async () => {
  const routes = ["#/inbox/t001", "#/calendar", "#/approvals/prop_seed_marcus_v2", "#/rooms/triage"];
  const issues = [];
  for (const r of routes) {
    await page.goto(BASE + "/" + r, { waitUntil: "networkidle" });
    const found = await page.evaluate(() => {
      const out = [];
      const text = document.body.innerText;
      if (text.includes("\u2014")) out.push("em dash in copy");
      const weights = new Set(), upper = new Set(), fams = new Set();
      for (const el of document.querySelectorAll("body *")) {
        const cs = getComputedStyle(el);
        if (!el.childNodes.length || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
        weights.add(cs.fontWeight);
        if (cs.textTransform === "uppercase") upper.add(el.tagName);
        fams.add(cs.fontFamily.split(",")[0]);
      }
      const bad = [...weights].filter(w => w !== "400" && w !== "500");
      if (bad.length) out.push("font weights " + bad.join(","));
      if (upper.size) out.push("uppercase on " + [...upper].join(","));
      const h1 = document.querySelector("h1");
      if (h1 && !/Geist/.test(getComputedStyle(h1).fontFamily)) out.push("h1 not Geist");
      if (document.documentElement.dataset.accent !== "neutral") out.push("accent not neutral");
      return { out, fams: [...fams] };
    });
    issues.push(...found.out.map(i => r + ": " + i));
    if (found.fams.some(f => !/Geist|Inter|monospace|ui-monospace|SF Mono|Menlo/i.test(f))) issues.push(r + ": font " + found.fams.join("/"));
  }
  check("7 Rendered design rules (weights, case, fonts, em dashes, accent)", issues.length === 0, issues.join("; ") || "4 screens scanned");
});

check("No console or page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
await browser.close();
console.log("\n" + results.filter(r => r.pass).length + "/" + results.length + " passed");
process.exit(results.every(r => r.pass) ? 0 : 1);
