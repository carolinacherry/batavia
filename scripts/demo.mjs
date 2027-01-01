#!/usr/bin/env node
// Runs Batavia with a staged mailbox, so you can try it, and connect an agent to it, before setting up any mail:
//
//   pnpm demo
//
// Everything is made up (packages/providers/src/demo-fixtures.ts) and nothing leaves this Mac: the mock provider never
// sends mail. A fresh database lives in a temp folder for as long as the demo runs, with its own ports and keys, so it
// never reads or touches a real mailbox, .env or data/. Ctrl+C stops it and deletes the folder.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const WEB_PORT = process.env.DEMO_WEB_PORT ?? "5490";
const API_PORT = process.env.DEMO_API_PORT ?? "5491";
const key = () => "am_" + randomBytes(24).toString("base64url");
const yourKey = key();

if (!existsSync(join(ROOT, "apps/mcp/dist/http.js"))) {
  console.log("Building once (about a minute)...");
  const built = spawnSync("npx", ["-y", "pnpm@10.20.0", "build"], { cwd: ROOT, stdio: "inherit" });
  if (built.status !== 0) process.exit(built.status ?? 1);
}

// Usage counts, opt-in like iPhone setup: asked once per Mac, two equal keys and no default (apps/mcp/src/usage.ts sends,
// and reads the same file). Skipped with --no-usage-counts, BATAVIA_USAGE_COUNTS=off, DO_NOT_TRACK=1 or when not in a terminal.
const USAGE_FILE = process.env.BATAVIA_USAGE_FILE || join(homedir(), "Library", "Application Support", "Batavia", "usage.json");
const readUsage = () => { try { return JSON.parse(readFileSync(USAGE_FILE, "utf8")); } catch { return {}; } };
async function askUsage() {
  if (process.argv.includes("--no-usage-counts") || process.env.BATAVIA_USAGE_COUNTS === "off" || process.env.DO_NOT_TRACK === "1" || !process.stdin.isTTY || readUsage().choice) return null;
  const b = s => "\x1b[1m" + s + "\x1b[22m", dim = s => "\x1b[2m" + s + "\x1b[22m", key = s => "\x1b[7m " + s + " \x1b[27m";
  console.log(`
  ${b("Help improve Batavia?")}
  Batavia can send anonymous analytics to its developer:
  that it was installed and is still running, with the app
  and macOS versions. Never your mail, addresses, domain or
  agent names. Nothing is shared unless you opt in. You can
  change your choice anytime from the account menu. We don't
  collect personal information or sell your data. Analytics
  are only used to improve Batavia.
  ${dim("What's sent: docs/README.md, Usage counts")}

  ${key("S")} Share   ${key("D")} Don't share`);
  const choice = await new Promise(done => {
    process.stdin.setRawMode(true); process.stdin.resume();
    const onKey = buf => {
      const k = String(buf).toLowerCase();
      if (k === "\u0003") { process.stdin.setRawMode(false); process.exit(130); }
      if (k !== "s" && k !== "d") return; // Enter alone does nothing: there is no default.
      process.stdin.off("data", onKey); process.stdin.setRawMode(false); process.stdin.pause();
      done(k === "s" ? "share" : "none");
    };
    process.stdin.on("data", onKey);
  });
  const f = readUsage();
  mkdirSync(dirname(USAGE_FILE), { recursive: true });
  writeFileSync(USAGE_FILE, JSON.stringify({ ...f, choice, chosenAt: new Date().toISOString(), installId: f.installId ?? randomUUID() }, null, 2) + "\n");
  return choice;
}
const usageChoice = await askUsage();

const dir = mkdtempSync(join(tmpdir(), "batavia-demo-"));
const env = { ...process.env, MAIL_PROVIDER: "mock", BATAVIA_FIXTURES: "demo", BATAVIA_DATA: dir, DB_PATH: join(dir, "demo.db"),
  API_PORT, AGENT_PORT: "5496", INGEST_PORT: "5498", HUMAN_TOKEN: key(), AGENT_TOKENS: "claude-code:" + key() + ",hermes:" + key() + ",your-agent:" + yourKey };
for (const k of ["STALWART_ACCOUNT", "WORKSPACE_DB_PATH", "OUTBOUND_READY"]) delete env[k];

const kids = [];
const start = (argv, cwd) => {
  const log = [];
  const k = spawn(process.execPath, argv, { env, cwd, stdio: ["ignore", "pipe", "pipe"] });
  k.stdout.on("data", d => log.push(String(d))); k.stderr.on("data", d => log.push(String(d)));
  kids.push(k);
  return { k, log };
};
async function stop() {
  await Promise.all(kids.map(k => k.exitCode !== null ? null : new Promise(r => {
    const force = setTimeout(() => k.kill("SIGKILL"), 5000);
    k.once("exit", () => { clearTimeout(force); r(null); });
    k.kill("SIGTERM");
  })));
  rmSync(dir, { recursive: true, force: true });
}
async function ready(url, name, { k, log }) {
  for (const until = Date.now() + 30_000; Date.now() < until;) {
    if (k.exitCode !== null) throw new Error(name + " stopped: " + log.join("").slice(-600));
    try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(name + " did not start: " + log.join("").slice(-600));
}

const api = start([join(ROOT, "apps/mcp/dist/http.js")], ROOT);
const web = start([join(ROOT, "apps/web/node_modules/vite/bin/vite.js"), "--port", WEB_PORT, "--strictPort"], join(ROOT, "apps/web"));
try {
  await ready("http://127.0.0.1:" + API_PORT + "/mcp", "The demo API", api);
  await ready("http://127.0.0.1:" + WEB_PORT + "/", "The demo app", web);
} catch (e) {
  console.log(e instanceof Error ? e.message : String(e));
  await stop();
  process.exit(1);
}

if (usageChoice) console.log("\n  \x1b[32m✓\x1b[39m " + (usageChoice === "share" ? "Sharing analytics. Thanks." : "Not sharing.") + " Change it anytime: account menu, Analytics.");
console.log(`
Batavia demo is running at http://localhost:${WEB_PORT}

Doug Whitcomb's inbox, calendar and workspace are made up, and nothing you do here sends real mail.
Claude has drafted a reply and an invitation answer for you to approve; a third reply goes out on its own through Autopilot.

Connect your own agent. Any MCP client works with this address and header:

  MCP server  http://127.0.0.1:${API_PORT}/mcp
  Header      Authorization: Bearer ${yourKey}

In Claude Code, for example:

  claude mcp add --transport http batavia-demo http://127.0.0.1:${API_PORT}/mcp --header "Authorization: Bearer ${yourKey}"

Then ask your agent something like "Read my inbox in batavia-demo and draft a reply to Rick about lunch." The draft waits in Approvals under "Your agent".
Remove it from Claude Code afterwards with: claude mcp remove batavia-demo

Ctrl+C stops the demo and deletes its data.
`);
// Opens the demo in the default browser. Skipped with --no-open and when not in a terminal, so scripted runs stay quiet.
if (process.stdout.isTTY && !process.argv.includes("--no-open")) {
  const opener = { darwin: ["open"], win32: ["cmd", "/c", "start", ""] }[process.platform] ?? ["xdg-open"];
  spawn(opener[0], [...opener.slice(1), "http://localhost:" + WEB_PORT], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}
process.on("SIGINT", () => { void stop().then(() => process.exit(0)); });
process.on("SIGTERM", () => { void stop().then(() => process.exit(0)); });
