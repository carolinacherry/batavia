import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DATA, ROOT } from "./env";

/**
 * The setup page's cards run the same scripts a person or agent runs from the Terminal (scripts/setup-address.mjs,
 * scripts/setup-cloudflare.mjs), one line of JSON per step, so the page ticks each row as it finishes. One run per
 * card at a time. Nothing here holds a secret: the scripts read the Keychain themselves and never print it.
 */
export type SetupRow = { step: string; state: "ok" | "missing" | "unknown"; detail?: string; changed?: boolean; byHand?: boolean };
type Run = { running: boolean; applied: boolean; rows: SetupRow[]; startedAt: string; finishedAt?: string; error?: string };
export type SetupCard = "address" | "receive" | "send";

const runs: Partial<Record<SetupCard, Run>> = {};
let signIn: { url?: string; state: "starting" | "waiting" | "done" | "failed"; detail?: string; process?: ChildProcess } | null = null;

/** The address this Mac already sends from, if setup has made one. Read from the mail server's settings, never its password. */
export function currentAddress(): string | null {
  const file = resolve(DATA, ".stalwart/secrets.json");
  if (!existsSync(file)) return null;
  const inbound = JSON.parse(readFileSync(file, "utf8")).inbound;
  return inbound ? (inbound.address ?? inbound.email) : null;
}

export function setupState() {
  const view = (r?: Run) => r && { running: r.running, applied: r.applied, rows: r.rows, startedAt: r.startedAt, finishedAt: r.finishedAt, error: r.error };
  return { address: currentAddress(), runs: { address: view(runs.address), receive: view(runs.receive), send: view(runs.send) }, signIn: signIn && { url: signIn.url, state: signIn.state, detail: signIn.detail } };
}

/** When the Receive step last finished making things, so the status sheet doesn't call a minutes-old Worker missing. */
export const receiveSetUpAt = () => { const r = runs.receive; return r?.applied && !r.running && !r.error ? r.finishedAt ?? null : null; };

const ADDRESS = /^[a-z0-9._-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

/** Starts a card's script: a check (changes nothing) or, with apply, making what's missing. */
export function startSetup(card: SetupCard, apply: boolean, address?: string) {
  if (runs[card]?.running) throw new Error("That step is already running.");
  const who = (address ?? currentAddress() ?? "").toLowerCase();
  if (!ADDRESS.test(who)) throw new Error(card === "address" ? "Enter an address like you@yourdomain.com." : "Set up your address first.");
  const script = { address: "setup-address.mjs", receive: "setup-cloudflare.mjs", send: "setup-sending.mjs" }[card];
  const target = card === "receive" ? [who.split("@")[1]!, who] : [who];
  const run: Run = { running: true, applied: apply, rows: [], startedAt: new Date().toISOString() };
  runs[card] = run;
  // Arguments go straight to node, never through a shell, and the address was checked above.
  const child = spawn(process.execPath, [resolve(ROOT, "scripts", script), ...target, "--jsonl", ...(apply ? ["--apply"] : [])],
    { cwd: ROOT, env: { ...process.env, BATAVIA_DATA: DATA }, stdio: ["ignore", "pipe", "pipe"] });
  let buffer = "", errors = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) { try { run.rows.push(JSON.parse(line) as SetupRow); } catch { /* a usage line, not a step */ } }
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { errors = (errors + chunk).slice(-2000); });
  // A command that can't start at all reports here, not on close. Unheard, it would end the whole API.
  child.on("error", e => { run.running = false; run.finishedAt = new Date().toISOString(); run.error = "The setup script couldn't start: " + e.message; });
  child.on("close", code => {
    run.running = false;
    run.finishedAt = new Date().toISOString();
    if (code === 1 || (code !== 0 && !run.rows.length)) run.error = errors.trim().split("\n").pop() || "The setup script stopped unexpectedly.";
  });
}

/**
 * Cloudflare's own sign-in, for the steps the stored API token can't do (Email Routing). wrangler prints a link
 * instead of opening the default browser, which may not be the one signed in to Cloudflare; the page opens it, or
 * offers it to copy. wrangler keeps waiting for the approval and stores the sign-in in the Keychain.
 */
export function startSignIn(): Promise<{ url?: string; state: string; detail?: string }> {
  if (signIn?.state === "waiting" && signIn.url) return Promise.resolve({ url: signIn.url, state: signIn.state });
  signIn?.process?.kill();
  const current: NonNullable<typeof signIn> = { state: "starting" };
  signIn = current;
  const child = spawn("npx", ["wrangler", "login", "--browser=false", "--use-keyring"],
    { cwd: resolve(ROOT, "apps/inbound-worker"), env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  current.process = child;
  return new Promise(done => {
    let out = "";
    const settle = () => done({ url: current.url, state: current.state, detail: current.detail });
    const timer = setTimeout(() => { if (current.state === "starting") { current.state = "failed"; current.detail = "Cloudflare's sign-in didn't start."; child.kill(); } settle(); }, 30_000);
    const read = (chunk: string) => {
      out += chunk;
      const url = /https:\/\/dash\.cloudflare\.com\/oauth2\/auth\S+/.exec(out)?.[0];
      if (url && current.state === "starting") { current.url = url; current.state = "waiting"; clearTimeout(timer); settle(); }
    };
    child.stdout.setEncoding("utf8").on("data", read);
    child.stderr.setEncoding("utf8").on("data", read);
    child.on("error", () => { clearTimeout(timer); current.process = undefined; current.state = "failed"; current.detail = "Cloudflare's sign-in couldn't start on this Mac (npx wasn't found)."; settle(); });
    child.on("close", code => {
      clearTimeout(timer);
      current.process = undefined;
      if (code === 0) current.state = "done";
      else { current.state = "failed"; current.detail = /timed out/i.test(out) ? "The link expired before it was approved. Try again." : "Cloudflare's sign-in didn't finish."; }
      settle();
    });
  });
}

/**
 * Saves the Resend key the owner pasted into the Keychain, where scripts/stalwart.mjs and setup-sending.mjs read it.
 * It goes to the Keychain tool on stdin, never as an argument other programs on the Mac could list.
 */
export function saveResendKey(key: string): Promise<void> {
  if (!/^re_[A-Za-z0-9_]{10,200}$/.test(key)) return Promise.reject(new Error("That doesn't look like a Resend API key. It starts with re_."));
  return new Promise((done, fail) => {
    const child = spawn("security", ["-i"], { stdio: ["pipe", "ignore", "ignore"] });
    child.on("close", code => code === 0 ? done() : fail(new Error("The key couldn't be saved in the Keychain.")));
    child.stdin.end("add-generic-password -U -a batavia -s batavia-resend -w " + key + "\n");
  });
}
