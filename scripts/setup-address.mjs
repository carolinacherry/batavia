// Sets up your address on this Mac: checks the domain is on Cloudflare, makes the mailbox for it in the local Stalwart,
// and makes your address the one the app sends from. The first card of the setup page runs this.
//
//   node scripts/setup-address.mjs <you>@<domain>            show what's there and what's missing; changes nothing
//   node scripts/setup-address.mjs <you>@<domain> --apply    make what's missing; safe to run again
//   add --json for all results at the end, for agents; --jsonl for one line per step as it finishes, for the setup page
//
// Uses scripts/stalwart.mjs for every change to the mail server. Passwords stay in .stalwart/secrets.json and are never printed.
import { spawn, spawnSync } from "node:child_process";
import { resolveNs } from "node:dns/promises";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
// The live services run code from their own checkout and point BATAVIA_DATA at the one that holds the mail.
const DATA = process.env.BATAVIA_DATA ? resolve(process.env.BATAVIA_DATA) : ROOT;
const SECRETS = resolve(DATA, ".stalwart/secrets.json");
const API_SERVICE = resolve(homedir(), "Library/LaunchAgents/dev.batavia.api.plist");

const args = process.argv.slice(2);
const apply = args.includes("--apply"), json = args.includes("--json"), lines = args.includes("--jsonl");
const address = args.find(a => !a.startsWith("--"))?.toLowerCase();
const [local, domain] = address?.split("@") ?? [];
if (!local || !/^[a-z0-9._-]+$/.test(local) || !domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
  console.log("Usage: node scripts/setup-address.mjs <you>@<domain> [--apply] [--json | --jsonl]");
  process.exit(1);
}

/** The real mailbox on this Mac, if there is one: its login address and the address the owner chose, once that step has run. Never the password. */
function mailbox() {
  if (!existsSync(SECRETS)) return null;
  const inbound = JSON.parse(readFileSync(SECRETS, "utf8")).inbound;
  return inbound ? { email: inbound.email, address: inbound.address ?? null } : null;
}
/** One stalwart.mjs command. It stops and restarts the mail server to apply settings, so mail pauses for a few seconds. */
function stalwart(...cmd) {
  const r = spawnSync(process.execPath, [resolve(ROOT, "scripts/stalwart.mjs"), ...cmd], { cwd: ROOT, env: process.env, encoding: "utf8", timeout: 180_000 });
  // A crash ends with Node's version line; the line that says what went wrong starts with "Error:".
  const out = ((r.stdout ?? "") + (r.stderr ?? "")).trim().split("\n");
  if (r.status !== 0) throw new Error((out.find(l => /^\w*Error: /.test(l)) ?? out.pop() ?? "").replace(/^\w*Error: /, "").slice(0, 300) || "stalwart.mjs " + cmd[0] + " failed");
}

const steps = [
  // Inbound mail and the Tunnel both live on Cloudflare, so the domain's DNS has to be there first.
  { name: domain + " uses Cloudflare", stop: true,
    check: async () => {
      const ns = await resolveNs(domain).catch(() => null);
      if (!ns?.length) return missing("no nameservers found; check the spelling");
      return ns.every(n => n.toLowerCase().endsWith(".ns.cloudflare.com")) ? ok() : missing("its nameservers are " + ns.join(", "));
    },
    manual: "In the Cloudflare dashboard, Add a domain (the free plan is fine), then change its nameservers at your registrar to the two Cloudflare shows. That can take a few hours" },
  { name: "Mail server on this Mac", stop: true,
    check: () => existsSync(resolve(DATA, ".stalwart/bin/stalwart")) ? ok() : missing(),
    manual: "Run node scripts/stalwart.mjs install, then node scripts/stalwart.mjs setup" },
  { name: "Mailbox for " + domain, stop: true,
    check: () => {
      const m = mailbox();
      if (!m) return missing();
      // One domain per Mac: the app reads a single mailbox.
      return m.email.endsWith("@" + domain) ? ok() : unknown("this Mac already has a mailbox for " + m.email.split("@")[1]);
    },
    fix: () => { stalwart("inbound", domain); stalwart("hostname", "mail." + domain); } },
  // Not done until it is recorded, even when the address typed is the mailbox's own login (owner@<domain>): the
  // installer and the app read the recorded address, and the step also makes the identity mail goes out from.
  { name: address + " is your address",
    check: () => mailbox()?.address === address ? ok() : missing(),
    fix: () => stalwart("address", address) },
];

function ok(detail) { return { state: "ok", detail }; }
function missing(detail) { return { state: "missing", detail }; }
function unknown(detail) { return { state: "unknown", detail }; }

const results = [];
const report = r => {
  results.push(r);
  if (lines && !json) console.log(JSON.stringify(r));
  else if (!json) console.log((r.state === "ok" ? (r.changed ? "made " : "ok   ") : r.state === "missing" ? (apply || r.byHand ? "todo " : "will ") : "?    ") + r.step + (r.detail ? " (" + r.detail + ")" : ""));
};
let changed = false;
for (const step of steps) {
  let r = await step.check();
  if (r.state === "missing" && apply && step.fix) {
    try { await step.fix(); r = { ...(await step.check()), changed: true }; changed = true; }
    catch (e) { r = { state: "missing", detail: e instanceof Error ? e.message : String(e) }; }
  }
  if (r.state === "missing" && !step.fix && step.manual) r = { ...r, detail: [r.detail, step.manual].filter(Boolean).join(". ") };
  report({ step: step.name, ...r, ...(r.state === "missing" ? { byHand: !step.fix } : {}) });
  if (step.stop && r.state !== "ok") break;
}

// The app picks up a new mailbox or address when the API restarts. The restart runs on its own, so it outlives the API
// that started this script (the setup page), and the page sees the API come back.
// --before-services: pnpm start makes the address first and starts the services right after, so there is nothing to restart.
if (changed && !args.includes("--before-services")) {
  if (existsSync(API_SERVICE)) {
    spawn(process.execPath, [resolve(ROOT, "scripts/services.mjs"), "install", "--restart", "api"], { cwd: ROOT, env: { ...process.env, BATAVIA_DATA: DATA }, detached: true, stdio: "ignore" }).unref();
    report({ step: "App restarted to use it", state: "ok", changed: true });
  } else report({ step: "Restart the app to use it", state: "missing", byHand: true, detail: "Run node scripts/services.mjs install" });
}

const todo = results.filter(r => r.state !== "ok");
if (json) console.log(JSON.stringify({ address, applied: apply, results }, null, 2));
else if (!lines) console.log(
  !todo.length ? "\n" + address + " is set up on this Mac."
  : !apply && todo.some(r => r.state === "missing" && !r.byHand) ? "\nNothing was changed. Run again with --apply to make the steps marked \"will\"."
  : "\nDo the steps marked \"todo\" or \"?\", then run this again.");
process.exitCode = todo.length ? 2 : 0;
