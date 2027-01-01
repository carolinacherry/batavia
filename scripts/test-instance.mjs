#!/usr/bin/env node
// Runs one check against a throwaway instance: the mock mail provider, a new database in a temp folder, and its own ports,
// so a check never reads what an earlier run left behind and never touches the live app or the real mailbox.
//
//   node scripts/test-instance.mjs acceptance.mjs        (what pnpm check:ui runs)
//   node scripts/test-instance.mjs agent-demo.mjs        (pnpm check:agents)
//   node scripts/test-instance.mjs security-checks.mjs   (pnpm check:security)
//
// Needs a build of the API (pnpm build), and nothing else: it makes its own owner token and agent keys for the run, so it
// works in a clone with no .env. They are never printed.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const [name, ...args] = process.argv.slice(2);
// A name is a script in scripts/; a path (with a slash) runs as given, for one-off probes.
const script = name && (name.includes("/") ? resolve(name) : join(ROOT, "scripts", name));
if (!script || !existsSync(script)) { console.log("Usage: node scripts/test-instance.mjs <script in scripts/ or a path> [args]"); process.exit(1); }
if (!existsSync(join(ROOT, "apps/mcp/dist/http.js"))) { console.log("Build the API first: pnpm build"); process.exit(1); }

// Ports next to the live ones but never the same: 5290 and 5380 are the live API and the dev server, 5299 is live ingest.
const API_PORT = process.env.TEST_API_PORT ?? "5391";
const WEB_PORT = process.env.TEST_WEB_PORT ?? "5481";
const BASE = "http://127.0.0.1:" + WEB_PORT;
const dir = mkdtempSync(join(tmpdir(), "batavia-check-"));
const key = () => randomBytes(24).toString("base64url");
const env = { ...process.env, MAIL_PROVIDER: "mock", DB_PATH: join(dir, "batavia.db"), API_PORT, INGEST_PORT: "5398", AGENT_PORT: "5396", BATAVIA_DATA: ROOT,
  // Set here, they win over anything in .env for the API, the web server's proxy and the check alike.
  HUMAN_TOKEN: key(), AGENT_TOKENS: ["claude-code", "grok-bot", "hermes"].map(id => id + ":" + key()).join(","),
  // Checks never send usage counts, and never read or write the Mac's choice (apps/mcp/src/usage.ts).
  BATAVIA_USAGE_COUNTS: "off", BATAVIA_USAGE_FILE: join(dir, "usage.json") };
delete env.STALWART_ACCOUNT; delete env.WORKSPACE_DB_PATH;

const kids = [];
const start = (cmd, argv, opts) => { const k = spawn(cmd, argv, { env, stdio: ["ignore", "pipe", "pipe"], ...opts }); kids.push(k); return k; };
/** Stops both servers and waits until they have let go of their ports, then deletes the temp database. */
async function stop() {
  await Promise.all(kids.map(k => k.exitCode !== null ? null : new Promise(r => {
    const force = setTimeout(() => k.kill("SIGKILL"), 5000);
    k.once("exit", () => { clearTimeout(force); r(null); });
    k.kill("SIGTERM");
  })));
  rmSync(dir, { recursive: true, force: true });
}
process.on("SIGINT", () => { void stop().then(() => process.exit(130)); });

/** Polls until the URL answers, or fails after the timeout with the server's last output. */
async function ready(url, name, kid, log) {
  for (const until = Date.now() + 30_000; Date.now() < until;) {
    if (kid.exitCode !== null) throw new Error(name + " exited: " + log.join("").slice(-400));
    try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error(name + " did not start: " + log.join("").slice(-400));
}

const apiLog = [], webLog = [];
const api = start(process.execPath, [join(ROOT, "apps/mcp/dist/http.js")], { cwd: ROOT });
api.stdout.on("data", d => apiLog.push(String(d))); api.stderr.on("data", d => apiLog.push(String(d)));
const web = start(process.execPath, [join(ROOT, "apps/web/node_modules/vite/bin/vite.js"), "--port", WEB_PORT, "--strictPort"], { cwd: join(ROOT, "apps/web") });
web.stdout.on("data", d => webLog.push(String(d))); web.stderr.on("data", d => webLog.push(String(d)));

let code = 1;
try {
  await ready("http://127.0.0.1:" + API_PORT + "/mcp", "The test API", api, apiLog);
  await ready(BASE + "/", "The test web server", web, webLog);
  console.log("Test instance: " + BASE + " (API " + API_PORT + ", fresh database in " + dir + ")");
  const check = spawn(process.execPath, [script, ...args], { env: { ...env, BASE_URL: BASE }, stdio: "inherit", cwd: ROOT });
  code = await new Promise(r => check.on("close", c => r(c ?? 1)));
} catch (e) {
  console.log(String(e instanceof Error ? e.message : e));
} finally {
  await stop();
}
process.exit(code);
