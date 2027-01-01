// Sets up sending through Resend for your address: the key in the Keychain, your domain in Resend with its DNS
// records, and the mail server's relay. The third card of the setup page runs this.
//
//   node scripts/setup-sending.mjs <you>@<domain>            show what's there and what's missing; changes nothing
//   node scripts/setup-sending.mjs <you>@<domain> --apply    make what's missing; safe to run again
//   add --json for all results at the end, for agents; --jsonl for one line per step as it finishes, for the setup page
//
// The key comes from the Keychain (batavia-resend) and is never printed. A full-access key lets this find and verify
// the domain in Resend; a sending-only key can't see domains, so the DNS records stand in for Resend's own answer.
//
// You add the domain in Resend's dashboard, not this script. A domain added through Resend's API gets records that
// its Auto configure can't write (an MX and a TXT on the return path), so they'd have to be typed into Cloudflare.
// One added in the dashboard gets records Auto configure writes in a single Cloudflare approval.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { resolveTxt } from "node:dns/promises";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const DATA = process.env.BATAVIA_DATA ? resolve(process.env.BATAVIA_DATA) : ROOT;
const SECRETS = resolve(DATA, ".stalwart/secrets.json");
const API_SERVICE = resolve(homedir(), "Library/LaunchAgents/dev.batavia.api.plist");
const RESEND = "https://api.resend.com";

const args = process.argv.slice(2);
const apply = args.includes("--apply"), json = args.includes("--json"), lines = args.includes("--jsonl");
const address = args.find(a => !a.startsWith("--"))?.toLowerCase();
const domain = address?.split("@")[1];
if (!address || !/^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(address)) {
  console.log("Usage: node scripts/setup-sending.mjs <you>@<domain> [--apply] [--json | --jsonl]");
  process.exit(1);
}

const key = (() => { try { return execFileSync("security", ["find-generic-password", "-s", "batavia-resend", "-w"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return null; } })();
async function resend(method, path, body) {
  const res = await fetch(RESEND + path, { method, headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
/** What Resend knows about the domain: null when the key can only send, else the domain or undefined. */
let known;
async function inResend() {
  if (known !== undefined) return known;
  const r = await resend("GET", "/domains");
  if (r.status === 401 && r.data?.name === "restricted_api_key") return (known = null);
  if (r.status !== 200) throw new Error("Resend answered " + r.status + (r.data?.message ? ": " + r.data.message : ""));
  return (known = (r.data.data ?? []).find(d => d.name === domain) ?? false);
}
const dkimInDns = async () => (await resolveTxt("resend._domainkey." + domain).catch(() => [])).some(r => /p=[A-Za-z0-9+/]{40,}/.test(r.join(""))); // an empty p= means a revoked key
const relay = () => existsSync(SECRETS) && JSON.parse(readFileSync(SECRETS, "utf8")).outbound === "resend";

const steps = [
  { name: "Resend key in the Keychain", stop: true,
    check: () => key ? ok() : missing(),
    manual: "Paste an API key from Resend (API Keys, Create, Full access) on the setup page, or store it with security add-generic-password -a batavia -s batavia-resend -w" },
  { name: domain + " added in Resend", stop: true,
    check: async () => {
      const d = await inResend();
      if (d === null) return await dkimInDns() ? ok("found by its DNS records") : unknown("this key can only send, so it can't add the domain. Add " + domain + " in Resend, Domains, or use a full-access key");
      return d ? ok() : missing("In Resend, Domains, Add domain: enter " + domain + " and click Add domain. On the next screen choose Auto configure and authorize it in Cloudflare");
    } },
  // The stored Cloudflare access can't write DNS; Resend's Auto configure (Domain Connect) asks Cloudflare once.
  { name: "DNS records for sending",
    check: async () => {
      const d = await inResend();
      if (d) {
        const r = await resend("GET", "/domains/" + d.id);
        const pending = (r.data.records ?? []).filter(x => x.status !== "verified");
        if (!pending.length || r.data.status === "verified") return ok();
        // The records are in DNS and Resend hasn't looked yet: nothing left for the person to do in Resend.
        if (await dkimInDns()) return unknown("Waiting for Resend to check the records. This can take a few minutes");
      } else if (await dkimInDns()) return ok();
      return missing("In Resend, Domains, " + domain + ": in the DNS Records card choose Auto configure and authorize it in Cloudflare");
    },
    manual: "" },
  { name: "Resend verified " + domain,
    check: async () => {
      const d = await inResend();
      if (d === null) return await dkimInDns() ? ok("found by its DNS records") : missing();
      if (!d) return missing();
      return (await resend("GET", "/domains/" + d.id)).data.status === "verified" ? ok() : missing();
    },
    fix: async () => { const d = await inResend(); if (d) await resend("POST", "/domains/" + d.id + "/verify"); else throw new Error("Verify " + domain + " in Resend, Domains"); } },
  { name: "Mail leaves through Resend",
    check: () => relay() ? ok() : missing(),
    fix: () => {
      const r = spawnSync(process.execPath, [resolve(ROOT, "scripts/stalwart.mjs"), "outbound", "resend"], { cwd: ROOT, env: process.env, encoding: "utf8", timeout: 180_000 });
      if (r.status !== 0) throw new Error(((r.stdout ?? "") + (r.stderr ?? "")).trim().split("\n").pop() || "stalwart.mjs outbound failed");
    } },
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
let restart = false;
for (const step of steps) {
  let r;
  try { r = await step.check(); } catch (e) { r = unknown(e instanceof Error ? e.message : String(e)); }
  if (r.state === "missing" && apply && step.fix) {
    try { await step.fix(); r = { ...(await step.check()), changed: true }; if (step.name === "Mail leaves through Resend") restart = true; }
    catch (e) { r = { state: "missing", detail: e instanceof Error ? e.message : String(e) }; }
  }
  if (r.state === "missing" && !step.fix && step.manual) r = { ...r, detail: [r.detail, step.manual].filter(Boolean).join(". ") };
  report({ step: step.name, ...r, ...(r.state === "missing" ? { byHand: !step.fix } : {}) });
  if (step.stop && r.state !== "ok") break;
}

// The app only offers sending once it knows the relay is there (OUTBOUND_READY, set by services.mjs when the key exists).
if (restart) {
  if (existsSync(API_SERVICE)) {
    spawn(process.execPath, [resolve(ROOT, "scripts/services.mjs"), "install", "--restart", "api"], { cwd: ROOT, env: { ...process.env, BATAVIA_DATA: DATA }, detached: true, stdio: "ignore" }).unref();
    report({ step: "App restarted to send", state: "ok", changed: true });
  } else report({ step: "Restart the app to send", state: "missing", byHand: true, detail: "Run node scripts/services.mjs install" });
}

const todo = results.filter(r => r.state !== "ok");
if (json) console.log(JSON.stringify({ address, applied: apply, results }, null, 2));
else if (!lines) console.log(
  !todo.length ? "\nMail from " + address + " goes out through Resend."
  : !apply && todo.some(r => r.state === "missing" && !r.byHand) ? "\nNothing was changed. Run again with --apply to make the steps marked \"will\"."
  : "\nDo the steps marked \"todo\" or \"?\", then run this again.");
process.exitCode = todo.length ? 2 : 0;
