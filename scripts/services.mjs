// Runs Stalwart, the API on the real mailbox, the app and the Cloudflare Tunnel as macOS login services (launchd), so
// mail keeps arriving and the app opens after a restart, with no terminal open. launchd restarts each one if it exits.
// A fifth service keeps the Mac awake while it's on the charger, since a sleeping Mac can't take mail.
//   node scripts/services.mjs install    write the LaunchAgents and start them
//   node scripts/services.mjs uninstall  stop them and remove the LaunchAgents
//   node scripts/services.mjs status     show whether each one is running
// Logs: ~/Library/Logs/batavia/<name>.log
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { missingPrograms, nodePath } from "./node-path.mjs";

/** The code the services run: the checkout this script sits in (the live one when started by scripts/deploy.mjs). */
const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
/** The data they use: .env, .stalwart, data/. Stays in one place whichever checkout runs. */
const DATA = process.env.BATAVIA_DATA ? resolve(process.env.BATAVIA_DATA) : ROOT;
const LIVE_REF = resolve(DATA, ".live-ref.json");
const AGENTS = resolve(homedir(), "Library/LaunchAgents");
const LOGS = resolve(homedir(), "Library/Logs/batavia");
const DOMAIN = "gui/" + process.getuid();
// Same values as scripts/stalwart.mjs, which cannot be imported because it runs its command on load.
const STALWART_BIN = resolve(DATA, ".stalwart/bin/stalwart");
const STALWART_URL = "http://127.0.0.1:18080";

/** Set by `node scripts/stalwart.mjs outbound resend`; the app then allows outside recipients. */
function hasResendKey() {
  try { execFileSync("/usr/bin/security", ["find-generic-password", "-s", "batavia-resend"], { stdio: "ignore" }); return true; } catch { return false; }
}

/** The real mailbox's login address (never its password), once `node scripts/stalwart.mjs inbound` has made it. */
function mailboxLogin() {
  try { return JSON.parse(readFileSync(resolve(DATA, ".stalwart/secrets.json"), "utf8")).inbound?.email ?? null; } catch { return null; }
}
/** Same rule as scripts/stalwart.mjs: mail.<domain> of the real mailbox, localhost without one. */
function mailHostname() {
  const domain = mailboxLogin()?.split("@")[1];
  return domain ? "mail." + domain : "localhost";
}

/** Also looks in Homebrew's folders: run from a service (the setup page restarting the API), the PATH has no shell additions. */
function which(cmd) {
  try { return execFileSync("/usr/bin/which", [cmd], { env: { ...process.env, PATH: (process.env.PATH ?? "") + ":/opt/homebrew/bin:/usr/local/bin" }, stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return null; }
}

/** Agents connected with scripts/agent-runner.mjs connect: each gets a runner that answers in its rooms. */
function connectedAgents() {
  try { return JSON.parse(readFileSync(resolve(DATA, "data/agent-runners.json"), "utf8")).filter(id => /^[\w-]+$/.test(id)); } catch { return []; }
}

const NODE = nodePath();
// launchd gives a service no shell PATH. Node's own folder goes first: the API runs npx wrangler for the Cloudflare
// steps of setup, and npx lives beside node (Homebrew, nvm and the installer all put it there).
const SERVICE_PATH = dirname(NODE) + ":/usr/bin:/bin:/usr/sbin:/sbin";

const services = () => [
  { name: "stalwart", program: [STALWART_BIN, "--config", resolve(DATA, ".stalwart/config.json")],
    env: { STALWART_PUBLIC_URL: STALWART_URL, STALWART_HOSTNAME: mailHostname() } },
  { name: "api", program: [NODE, resolve(ROOT, "apps/mcp/dist/http.js")],
    env: { BATAVIA_DATA: DATA, MAIL_PROVIDER: "stalwart", STALWART_ACCOUNT: mailboxLogin()?.split("@")[0] ?? "", ...(hasResendKey() ? { OUTBOUND_READY: "1" } : {}) } },
  // The built app on http://localhost:5190, with the proxy that adds the owner token (apps/web/vite.config.ts).
  { name: "web", program: [NODE, resolve(ROOT, "apps/web/node_modules/vite/bin/vite.js"), "preview", resolve(ROOT, "apps/web")],
    env: { BATAVIA_DATA: DATA } },
  // Keeps the Mac from sleeping while it's on the charger, so the Worker can always deliver; on battery it sleeps as usual.
  // The display still turns off. caffeinate -s holds the assertion only while it runs, so removing the service undoes it.
  { name: "awake", program: ["/usr/bin/caffeinate", "-s"], env: {} },
  // The script is copied into the LaunchAgent, so the service keeps working when the checkout changes under it.
  { name: "tunnel", program: ["/bin/bash", "-c", readFileSync(resolve(ROOT, "scripts/tunnel.sh"), "utf8")],
    env: { CLOUDFLARED: which("cloudflared") ?? "" } },
  // One runner per connected agent. Its key stays in the Keychain; the runner reads it at each start.
  ...connectedAgents().map(id => ({ name: "agent-" + id, program: [NODE, resolve(ROOT, "scripts/agent-runner.mjs"), "run", id],
    env: { BATAVIA_DATA: DATA, CLAUDE: which("claude") ?? "", HOME: homedir(), PATH: "/usr/bin:/bin:/usr/sbin:/sbin:" + dirname(which("claude") ?? "/usr/bin/claude") } })),
];

const label = name => "dev.batavia." + name;
const plistPath = name => resolve(AGENTS, label(name) + ".plist");
const xml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function plist({ name, program, env }) {
  const log = resolve(LOGS, name + ".log");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label(name)}</string>
  <key>ProgramArguments</key>
  <array>${program.map(a => `<string>${xml(a)}</string>`).join("")}</array>
  <key>WorkingDirectory</key><string>${xml(DATA)}</string>
  <key>EnvironmentVariables</key>
  <dict>${Object.entries({ PATH: SERVICE_PATH, ...env }).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join("")}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

const loaded = name => pidOf(name) !== undefined;
/** launchctl bootout returns before the service is gone, and a bootstrap in that window fails, so wait it out. */
function bootout(name) {
  if (!loaded(name)) return;
  execFileSync("launchctl", ["bootout", DOMAIN + "/" + label(name)], { stdio: "ignore" });
  for (let i = 0; i < 50 && loaded(name); i++) execFileSync("sleep", ["0.2"]);
}

/** The running pid, null when loaded but not running, undefined when launchd does not know the service. */
function pidOf(name) {
  try {
    const out = execFileSync("launchctl", ["print", DOMAIN + "/" + label(name)], { stdio: ["ignore", "pipe", "ignore"] }).toString();
    return Number(/\bpid = (\d+)/.exec(out)?.[1]) || null;
  } catch { return undefined; }
}

/** Services to restart even when their definition is unchanged (new code behind the same path): --restart api,web,agents ("agents" is every agent runner) */
const restart = new Set(process.argv.includes("--restart") ? process.argv[process.argv.indexOf("--restart") + 1]?.split(",") ?? [] : []);

function install() {
  const list = services();
  if (!existsSync(STALWART_BIN)) throw new Error("Stalwart is not installed. Run node scripts/stalwart.mjs install and setup first.");
  if (!existsSync(resolve(ROOT, "apps/web/dist/index.html"))) throw new Error("The app is not built. Run pnpm build first.");
  if (!existsSync(resolve(ROOT, "apps/mcp/dist/http.js"))) throw new Error("The API is not built. Run pnpm build first.");
  if (!list.find(s => s.name === "tunnel").env.CLOUDFLARED) throw new Error("cloudflared is not installed. Run brew install cloudflared.");
  // A copy started by hand would hold the ports and make the service restart in a loop.
  // Checked by port or exact process name: matching command text also catches shells whose command mentions the file.
  const out = (cmd, args) => { try { return execFileSync(cmd, args, { stdio: ["ignore", "pipe", "ignore"] }).toString(); } catch { return ""; } };
  const holders = port => out("lsof", ["-t", "-iTCP:" + port, "-sTCP:LISTEN"]);
  // On a new Mac, scripts/stalwart.mjs has just started the mail server by hand to configure it, before any login
  // service existed. That copy (this install's own binary, nothing else) stops here so launchd can run it.
  if (pidOf("stalwart") === undefined) {
    const own = () => out("pgrep", ["-x", "stalwart"]).trim().split("\n").filter(Boolean).filter(pid => out("ps", ["-o", "comm=", "-p", pid]).trim() === STALWART_BIN);
    for (const pid of own()) process.kill(Number(pid));
    for (let i = 0; i < 40 && own().length; i++) execFileSync("sleep", ["0.25"]);
  }
  // No check for cloudflared: someone may run their own tunnel for something else, and a second connector for ours is harmless.
  const checks = { stalwart: () => out("pgrep", ["-x", "stalwart"]), api: () => holders(5290) + holders(5299), web: () => holders(5190) };
  for (const [name, find] of Object.entries(checks)) {
    const pids = [...new Set(find().trim().split("\n").filter(Boolean).map(Number))];
    const stray = pids.filter(p => p !== pidOf(name));
    if (stray.length) throw new Error(name + " is already running outside launchd (pid " + stray.join(", ") + "). Stop it first.");
  }
  mkdirSync(AGENTS, { recursive: true });
  mkdirSync(LOGS, { recursive: true });
  // A disconnected agent's runner goes with it.
  for (const file of readdirSync(AGENTS).filter(f => /^dev\.batavia\.agent-[\w-]+\.plist$/.test(f))) {
    const name = file.slice("dev.batavia.".length, -".plist".length);
    if (list.some(s => s.name === name)) continue;
    bootout(name);
    rmSync(plistPath(name), { force: true });
    console.log("Removed " + label(name));
  }
  for (const s of list) {
    const text = plist(s);
    // Only what changed restarts: deploying the API leaves Stalwart and the tunnel running.
    if (pidOf(s.name) && existsSync(plistPath(s.name)) && readFileSync(plistPath(s.name), "utf8") === text && !restart.has(s.name) && !(restart.has("agents") && s.name.startsWith("agent-"))) { console.log("Unchanged " + label(s.name)); continue; }
    bootout(s.name);
    writeFileSync(plistPath(s.name), text);
    execFileSync("launchctl", ["bootstrap", DOMAIN, plistPath(s.name)]);
    console.log("Started " + label(s.name));
  }
}

function uninstall() {
  // The nightly backup isn't one of the services (backup.mjs schedules it), but it goes with them.
  for (const name of [...services().map(s => s.name), ...(existsSync(plistPath("backup")) ? ["backup"] : [])]) {
    bootout(name);
    rmSync(plistPath(name), { force: true });
    console.log("Removed " + label(name));
  }
}

function status() {
  for (const { name } of services()) {
    const state = !existsSync(plistPath(name)) ? "not installed" : pidOf(name) ? "running (pid " + pidOf(name) + ")" : loaded(name) ? "loaded, not running" : "installed, not loaded";
    console.log(label(name).padEnd(24) + state);
  }
  let live = null;
  try { live = JSON.parse(readFileSync(LIVE_REF, "utf8")); } catch { /* never deployed */ }
  console.log("Code: " + (live?.dir ?? ROOT) + (live ? "  (" + live.ref + " at " + live.commit.slice(0, 7) + ", deployed " + live.at + ")" : ""));
  console.log("Data: " + DATA);
  console.log("Logs: " + LOGS);
  // A version manager's Node lives in a folder per version: remove that version and every service pointing at it stops.
  const gone = missingPrograms(resolve(homedir(), "Library/LaunchAgents"));
  for (const g of gone) console.log("\n" + g.service + " can't start: " + g.program + " no longer exists.");
  if (gone.length) console.log("Run node scripts/deploy.mjs" + (gone.some(g => g.service.endsWith(".backup")) ? " and node scripts/backup.mjs schedule" : "") + " to point the services at the Node you have now.");
}

const cmd = process.argv[2];
// After a deploy the services run the always-on copy, not this folder. Installing from here would point them back at
// this folder's build, so hand the command to that copy's script.
const live = !process.env.BATAVIA_DATA && existsSync(LIVE_REF) ? JSON.parse(readFileSync(LIVE_REF, "utf8")).dir : null;
if (cmd === "install" && live && resolve(live) !== ROOT && existsSync(resolve(live, "scripts/services.mjs"))) {
  try { execFileSync(process.execPath, [resolve(live, "scripts/services.mjs"), ...process.argv.slice(2)], { cwd: live, stdio: "inherit", env: { ...process.env, BATAVIA_DATA: DATA } }); }
  catch (e) { process.exitCode = e.status ?? 1; }
}
else if (cmd === "install") install();
else if (cmd === "uninstall") uninstall();
else if (cmd === "status") status();
else { console.log("Usage: node scripts/services.mjs install | uninstall | status"); process.exitCode = 1; }
