import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * Usage counts, opt-in like iPhone setup's Share Analytics: the owner is asked once per Mac, in setup or `pnpm demo`,
 * and can change it in the account menu. Nothing is sent until they choose Share. Only four events go out, each with a
 * random ID made on this Mac, the commit the app runs and the macOS version: never mail, addresses, the domain or
 * agent names. docs/README.md "Usage counts" and SECURITY.md G29 list it; scripts in apps/mcp/scripts/usage-check.ts.
 */

/** One choice per Mac, shared by the app and `pnpm demo` (scripts/demo.mjs writes the same file). */
export const USAGE_FILE = process.env.BATAVIA_USAGE_FILE || join(homedir(), "Library", "Application Support", "Batavia", "usage.json");
/** PostHog project "Batavia" (US Cloud, IP data discarded): a public, write-only key that can only add events, never read them. */
const POSTHOG_KEY = "phc_ux2J9uevsLbnSwFtxLekFGXWPf7T9787A7edETWpzT9W";
const ENDPOINT = "https://us.i.posthog.com/i/v0/e/";
const WEEK_MS = 7 * 24 * 3600_000;

export type UsageChoice = "share" | "none";
export type UsageEvent = "installed" | "setup_finished" | "demo_started" | "still_running";
interface UsageFile { choice?: UsageChoice; chosenAt?: string; installId?: string; installedSent?: boolean; setupSent?: boolean; lastWeekly?: string }

/** Off for this run whatever the owner chose: the checks and test instances, and the common DO_NOT_TRACK switch. */
export const usageOff = () => process.env.BATAVIA_USAGE_COUNTS === "off" || process.env.DO_NOT_TRACK === "1";
const read = (): UsageFile => { try { return JSON.parse(readFileSync(USAGE_FILE, "utf8")) as UsageFile; } catch { return {}; } };
const write = (f: UsageFile) => { mkdirSync(dirname(USAGE_FILE), { recursive: true }); writeFileSync(USAGE_FILE, JSON.stringify(f, null, 2) + "\n"); };

export const usageState = () => ({ choice: read().choice ?? null, off: usageOff() });

const once = <T,>(f: () => T) => { let v: { value: T } | undefined; return () => (v ??= { value: f() }).value; };
const commit = once(() => { try { return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: process.cwd(), stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return "unknown"; } });
const macos = once(() => { try { return execFileSync("sw_vers", ["-productVersion"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return "unknown"; } });

/** Exactly what one event carries. Nothing about the owner can reach it: every field is fixed here. */
export function usagePayload(event: UsageEvent, installId: string, key: string) {
  return {
    api_key: key, event, distinct_id: installId,
    // No person profile, no location from the address the request came from (the project also discards IPs).
    properties: { app_version: commit(), macos: macos(), $process_person_profile: false, $geoip_disable: true, $ip: null },
  };
}

/** Sends one event if, and only if, the owner chose Share. Returns whether the service took it. Never throws. */
export async function sendUsage(event: UsageEvent, opts: { fetcher?: typeof fetch; key?: string } = {}): Promise<boolean> {
  const key = opts.key ?? POSTHOG_KEY;
  const f = read();
  if (usageOff() || !key || f.choice !== "share" || !f.installId) return false;
  try {
    const res = await (opts.fetcher ?? fetch)(ENDPOINT, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(usagePayload(event, f.installId, key)), signal: AbortSignal.timeout(5000) });
    return res.ok;
  } catch { return false; }
}

/** Records the owner's choice. Share makes the random ID and sends "installed" once; Don't share stops sending at once. */
export async function setUsageChoice(choice: UsageChoice, opts: { fetcher?: typeof fetch; key?: string } = {}) {
  const f = read();
  write({ ...f, choice, chosenAt: new Date().toISOString(), installId: f.installId ?? randomUUID() });
  if (choice === "share" && !f.installedSent && await sendUsage("installed", opts)) write({ ...read(), installedSent: true });
}

/**
 * Once: the setup test's reply has arrived, so mail works end to end. The reply comes before setup asks about sharing,
 * so the API calls this again when Share is chosen and when it starts, until the event has gone out.
 */
export async function noteSetupFinished(opts: { fetcher?: typeof fetch; key?: string } = {}) {
  if (read().setupSent) return;
  if (await sendUsage("setup_finished", opts)) write({ ...read(), setupSent: true });
}

/** On the API's start: a demo says so, an install says it's still running once a week. */
export function startUsage(opts: { demo: boolean }) {
  if (usageOff()) return;
  // A choice made in pnpm demo is only written there; "installed" goes out from here, once.
  void (async () => { const f = read(); if (f.choice === "share" && !f.installedSent && await sendUsage("installed")) write({ ...read(), installedSent: true }); })();
  if (opts.demo) void sendUsage("demo_started");
  const weekly = async () => {
    const f = read();
    if (f.choice !== "share" || (f.lastWeekly && Date.now() - Date.parse(f.lastWeekly) < WEEK_MS)) return;
    if (await sendUsage("still_running")) write({ ...read(), lastWeekly: new Date().toISOString() });
  };
  if (!opts.demo) { void weekly(); setInterval(() => void weekly(), 6 * 3600_000).unref(); }
}

export const usageFileExists = () => existsSync(USAGE_FILE);
