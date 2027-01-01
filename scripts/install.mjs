#!/usr/bin/env node
// Sets Batavia up on this Mac, or opens it when it already is:
//
//   pnpm start            check each step, do what's missing, then open the setup page (or the app)
//   pnpm start --check    only report; changes nothing
//
// Each step checks first, so running it again is safe. It never prints a secret. After it, the setup page in the
// browser finishes the parts that need your accounts: Cloudflare (mail in), Resend (mail out) and a test message.
//
// The order matters: the always-on API reads the mailbox at start, so your address is made here, in the terminal,
// before the services start. Steps that change the mail server go through scripts/stalwart.mjs and scripts/setup-address.mjs.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const check = process.argv.includes("--check");
const APP = "http://localhost:5190";
const bold = s => "\x1b[1m" + s + "\x1b[22m", dim = s => "\x1b[2m" + s + "\x1b[22m";
const mark = { ok: "\x1b[32m✓\x1b[39m", made: "\x1b[32m+\x1b[39m", todo: "\x1b[33m○\x1b[39m", stop: "\x1b[31m✕\x1b[39m" };
const line = (state, text, detail) => console.log("  " + mark[state] + " " + text + (detail ? dim("  " + detail) : ""));
function stop(text, how) {
  line("stop", text, "");
  if (how) console.log("\n    " + how.split("\n").join("\n    ") + "\n");
  console.log("  Run " + bold("pnpm start") + " again when that's done.\n");
  process.exit(1);
}
const which = cmd => { try { return execFileSync("/usr/bin/which", [cmd], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return null; } };
const run = (cmd, args, opts = {}) => { const r = spawnSync(cmd, args, { cwd: ROOT, stdio: "inherit", ...opts }); return r.status === 0; };
// The address you chose (scripts/stalwart.mjs address). A mailbox with only its login means that step never finished, so it's asked again.
const inboundAddress = () => { try { return JSON.parse(readFileSync(resolve(ROOT, ".stalwart/secrets.json"), "utf8")).inbound?.address ?? null; } catch { return null; } };
const answers = async (url) => { try { return (await fetch(url, { signal: AbortSignal.timeout(2000) })).status < 500; } catch { return false; } };

console.log("\n  " + bold("Batavia on this Mac") + (check ? dim("  (checking only)") : "") + "\n");

// 1. The Mac itself.
if (process.platform !== "darwin") stop("Batavia runs on macOS", "It uses launchd, the Keychain and Touch ID. Try the demo instead: pnpm demo");
line("ok", "macOS");
// node:sqlite works without a flag from Node 22.13.
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) stop("Node " + process.versions.node + " is too old: Batavia needs Node 22.13 or newer", "brew install node   (or: nvm install 24)");
line("ok", "Node " + process.versions.node);
if (!existsSync(resolve(ROOT, ".git"))) stop("This folder isn't a git clone", "Updates come from git. Clone it: git clone https://github.com/carolinacherry/batavia batavia");
line("ok", "A git clone, so updates can come in");
if (!which("brew")) stop("Homebrew is missing", '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"');
line("ok", "Homebrew");
if (which("cloudflared")) line("ok", "cloudflared (the tunnel that brings mail in)");
else if (check) line("todo", "cloudflared", "brew install cloudflared");
else { console.log(dim("    Installing cloudflared...")); if (!run("brew", ["install", "--quiet", "cloudflared"], { env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ENV_HINTS: "1" } })) stop("brew install cloudflared failed", "Try it by hand to see why: brew install cloudflared"); line("made", "cloudflared"); }

// 2. This checkout: packages and the one secret the app needs to start.
if (existsSync(resolve(ROOT, "node_modules"))) line("ok", "Packages");
else if (check) line("todo", "Packages", "npx -y pnpm@10.20.0 install");
else { console.log(dim("    Installing packages (a minute or two)...")); if (!run("npx", ["-y", "pnpm@10.20.0", "install", "--frozen-lockfile"])) stop("Installing packages failed"); line("made", "Packages"); }
const envFile = resolve(ROOT, ".env");
if (existsSync(envFile)) line("ok", ".env");
else if (check) line("todo", ".env", "a random owner token for the app's proxy");
else {
  // The app's proxy adds this token to every request from this Mac (apps/web/vite.config.ts). Random, never shown.
  writeFileSync(envFile, "# Written by pnpm start. The app's proxy adds HUMAN_TOKEN to every request from this Mac; keep it private.\nHUMAN_TOKEN=" + randomBytes(32).toString("base64url") + "\n", { mode: 0o600 });
  line("made", ".env", "a random owner token, readable only by you");
}

// 3. The mail server, then your address on it. The services need the mailbox to exist before they start.
if (existsSync(resolve(ROOT, ".stalwart/bin/stalwart")) && existsSync(resolve(ROOT, ".stalwart/secrets.json"))) line("ok", "Mail server (Stalwart)");
else if (check) line("todo", "Mail server (Stalwart)", "node scripts/stalwart.mjs setup");
else { console.log(dim("    Installing the mail server (Stalwart, checksum checked)...")); if (!run(process.execPath, [resolve(ROOT, "scripts/stalwart.mjs"), "setup"])) stop("Installing the mail server failed"); line("made", "Mail server (Stalwart)"); }

let address = inboundAddress(), madeAddress = false;
if (address) line("ok", "Your address: " + address);
else if (check) line("todo", "Your address", "asked when you run pnpm start");
else {
  console.log("\n  " + bold("Your address") + dim("  on a domain whose DNS is on Cloudflare, like you@yourdomain.com"));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let typed = "";
  while (!/^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(typed)) typed = (await rl.question("  Address: ")).trim().toLowerCase();
  rl.close();
  console.log("");
  // Checks the domain is on Cloudflare, makes the mailbox and makes it the address mail goes out from.
  run(process.execPath, [resolve(ROOT, "scripts/setup-address.mjs"), typed, "--apply", "--before-services"]);
  address = inboundAddress();
  // A step that failed halfway can leave the mailbox's login in place of the address you typed.
  if (address !== typed) stop("Your address isn't set up yet", "Fix what it says above. The usual cause: the domain's nameservers aren't Cloudflare's yet.");
  line("made", "Your address: " + address);
  madeAddress = true;
}

// 4. The always-on copy and the login services: Stalwart, the API, the app, the tunnel, and the one that keeps the Mac awake.
const live = existsSync(resolve(homedir(), "batavia-live")) && existsSync(resolve(homedir(), "Library/LaunchAgents/dev.batavia.api.plist"));
// Installed isn't the same as running: after a Node upgrade the services can point at a folder that's gone. Starting them again fixes that.
let up = false;
for (let i = 0; live && i < 10 && !(up = await answers(APP)); i++) await new Promise(r => setTimeout(r, 500));
// A new address reaches the app when the API restarts, which starting the services does.
if (up && !madeAddress) line("ok", "Always-on services");
else if (check) line("todo", "Always-on services", live ? "installed, but the app isn't answering; pnpm start starts them again" : "built in ~/batavia-live and started at login");
else {
  console.log(dim(up ? "    Restarting the services so the app uses your address (a few minutes)..." : live ? "    The app isn't answering. Rebuilding the always-on copy and starting the services again (a few minutes)..." : "    Building the always-on copy in ~/batavia-live and starting the services (a few minutes)..."));
  if (!run(process.execPath, [resolve(ROOT, "scripts/deploy.mjs")])) stop("Starting the services failed", "See node scripts/services.mjs status and the logs in ~/Library/Logs/batavia/");
  line("made", "Always-on services", "they start at login and restart if one stops");
}

if (check) { console.log("\n  Nothing changed. Run " + bold("pnpm start") + " to do the steps marked " + mark.todo + "\n"); process.exit(0); }

// 5. Open it: the setup page until mail flows both ways, then the app.
for (let i = 0; i < 60 && !(await answers(APP)); i++) await new Promise(r => setTimeout(r, 500));
if (!(await answers(APP))) stop("The app isn't answering on " + APP, "node scripts/services.mjs status shows what's running; logs are in ~/Library/Logs/batavia/");
let setup = null;
try { setup = await (await fetch(APP + "/api/ui/setup", { headers: { "sec-fetch-site": "same-origin" }, signal: AbortSignal.timeout(4000) })).json(); } catch { /* the page works it out */ }
const ready = !!setup?.test?.repliedAt;
const url = APP + (ready ? "/#/inbox" : "/#/setup/2");
line("ok", "Batavia is running at " + APP);
console.log("\n  " + (ready ? "Opening your inbox." : "Opening Batavia in your browser. On the setup page: let Cloudflare bring mail in, add your Resend key to send, then send yourself a test.") + "\n  " + dim(url) + "\n");
execFileSync("open", [url]);
