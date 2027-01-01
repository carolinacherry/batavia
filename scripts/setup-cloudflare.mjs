// Sets up the Cloudflare side of inbound mail: the R2 buckets, the Tunnel and the Worker's private route through it to
// this Mac, the Worker and its secret, Email Routing and its rules. Everything stays on Cloudflare's free plan (docs/cloudflare.md).
//
//   node scripts/setup-cloudflare.mjs <domain> <address>...           show what's there and what's missing; changes nothing
//   node scripts/setup-cloudflare.mjs <domain> <address>... --apply   make what's missing; safe to run again
//   add --redeploy to --apply to upload the Worker's code again when nothing is missing, for after the code changes
//   add --json for all results at the end, for agents; --jsonl for one line per step as it finishes, for the setup page
//
// Sign-in: the API token in the Keychain (batavia-cloudflare) when there is one, else wrangler's own browser
// sign-in (npx wrangler login --browser=false --use-keyring). The stored token covers R2 and Workers only; Email Routing,
// the Tunnel and the private route need the browser sign-in.
// Secrets go from the Keychain straight into wrangler's stdin and are never printed.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { saveSecret } from "./keychain.mjs";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
// The live services run code from their own checkout and point BATAVIA_DATA at the one that holds the data.
const DATA = process.env.BATAVIA_DATA ? resolve(process.env.BATAVIA_DATA) : ROOT;
const WORKER_DIR = resolve(ROOT, "apps/inbound-worker");
const WORKER = "batavia-inbound";
const BUCKETS = ["batavia-spool", "batavia-backups"];
// The Tunnel, and the Workers VPC service that lets the Worker reach one port on this Mac through it.
const TUNNEL = "batavia-ingest";
const ROUTE = "batavia-ingest";
const TUNNEL_PLIST = resolve(homedir(), "Library/LaunchAgents/dev.batavia.tunnel.plist");
const INGEST_PORT = 5299;
const APP_PORT = 5190;
const AGENT_PORT = 5295;

const args = process.argv.slice(2);
const apply = args.includes("--apply"), json = args.includes("--json"), lines = args.includes("--jsonl"), redeploy = args.includes("--redeploy");
const [domain, ...addresses] = args.filter(a => !a.startsWith("--")).map(a => a.toLowerCase());
if (!domain || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) || !addresses.length || addresses.some(a => !a.endsWith("@" + domain))) {
  console.log("Usage: node scripts/setup-cloudflare.mjs <domain> <address>@<domain>... [--apply] [--redeploy] [--json | --jsonl]");
  process.exit(1);
}

const keychain = service => { try { return execFileSync("security", ["find-generic-password", "-s", service, "-w"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return null; } };
const token = keychain("batavia-cloudflare");
const browserEnv = { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1" };
delete browserEnv.CLOUDFLARE_API_TOKEN;
const env = { ...browserEnv, ...(token ? { CLOUDFLARE_API_TOKEN: token } : {}) };
/**
 * One wrangler command from the Worker's folder, with no colour codes so the output reads line by line. If the stored
 * token is refused (it has no Email Routing permission), the command runs again on wrangler's own browser sign-in.
 * browserOnly skips the token: it answers a tunnel list with "none" where it should refuse.
 */
function wrangler(cmd, input, browserOnly) {
  const run = e => { const r = spawnSync("npx", ["wrangler", ...cmd], { cwd: WORKER_DIR, env: e, input, encoding: "utf8", timeout: 180_000 }); const out = ((r.stdout ?? "") + (r.stderr ?? "")).replace(/\x1b\[[0-9;]*m/g, ""); return { ok: r.status === 0, out, denied: /code: 10000\]|Not logged in|not authenticated/i.test(out) }; };
  if (browserOnly) return run(browserEnv);
  const r = run(env);
  if (!r.denied || !token) return r;
  // No browser sign-in either: keep the token's answer, which says what's missing.
  const again = run(browserEnv);
  return again.ok ? again : r;
}
// --browser=false prints the link instead of opening the default browser, which may not be the one signed in to Cloudflare.
const browserSignIn = "Run npx wrangler login --browser=false --use-keyring in apps/inbound-worker, open the link in the browser you use for Cloudflare and click Authorize within a few minutes; the stored API token covers R2 and Workers only.";

/** wrangler's JSON answers can follow a notice line. */
const parsed = out => JSON.parse(out.slice(out.search(/[[{]/)));

// The Tunnel and the private route are read from Cloudflare's API with the browser sign-in, which wrangler hands over
// (and renews) on request. It stays in this process and is never printed.
let signIn;
async function cloudflare(path, init) {
  if (signIn === undefined) {
    const r = spawnSync("npx", ["wrangler", "auth", "token", "--json"], { cwd: WORKER_DIR, env: browserEnv, encoding: "utf8", timeout: 60_000 });
    try { const t = parsed(r.stdout ?? ""); signIn = t.type === "oauth" && t.token ? t.token : null; } catch { signIn = null; }
  }
  if (!signIn) throw new Error(browserSignIn);
  const res = await fetch("https://api.cloudflare.com/client/v4" + path, { ...init, headers: { authorization: "Bearer " + signIn, ...(init?.body ? { "content-type": "application/json" } : {}) } });
  const body = await res.json().catch(() => null);
  if (!body?.success) throw new Error(res.status === 401 || res.status === 403 ? browserSignIn : body?.errors?.[0]?.message ?? "Cloudflare answered " + res.status);
  return body.result;
}
let account;
/** The account that holds the domain, in case the sign-in can see several. */
async function accountPath() {
  account ??= (await cloudflare("/zones?name=" + domain))[0]?.account?.id;
  if (!account) throw new Error(domain + " isn't on this Cloudflare account.");
  return "/accounts/" + account;
}
const findTunnel = async () => (await cloudflare(await accountPath() + "/cfd_tunnel?is_deleted=false&name=" + TUNNEL))[0] ?? null;
/**
 * A new Cloudflare account has no workers.dev subdomain until someone opens Workers in the dashboard, and without one
 * Cloudflare refuses a Worker's schedule. The Worker never uses the address (workers_dev = false); any free name does.
 */
async function ensureWorkersSubdomain() {
  const at = await accountPath() + "/workers/subdomain";
  if (await cloudflare(at).then(r => !!r?.subdomain, () => false)) return;
  const base = domain.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  let last;
  for (const name of [base, base + "-" + randomBytes(3).toString("hex")]) {
    try { await cloudflare(at, { method: "PUT", body: JSON.stringify({ subdomain: name }) }); return; } catch (e) { last = e; }
  }
  throw new Error("Cloudflare Workers isn't switched on for this account yet. Open Workers & Pages once in the dashboard, then run this again (" + (last instanceof Error ? last.message : last) + ")");
}
/** The Worker's five-minute run: it retries the spool and checks in. */
const CRON = "*/5 * * * *";
const scheduled = async () => ((await cloudflare(await accountPath() + "/workers/scripts/" + WORKER + "/schedules"))?.schedules ?? []).some(s => s.cron === CRON);
const findRoute = async () => (await cloudflare(await accountPath() + "/connectivity/directory/services")).find(s => s.name === ROUTE) ?? null;
/** A tunnel token is base64 JSON that names its tunnel (t). */
const tunnelOf = tunnelToken => { try { return JSON.parse(Buffer.from(tunnelToken, "base64").toString("utf8")).t ?? null; } catch { return null; } };
/** A check that asks Cloudflare's API: when the sign-in is missing or refused, the row says so. */
const asking = check => async () => { try { return await check(); } catch (e) { return unknown(e instanceof Error ? e.message : String(e)); } };

/** cloudflared on this Mac: what it answers on its metrics port, or null when none is running. */
async function localTunnel() {
  for (const port of [20241, 20242, 20243, 20244, 20245]) {
    // One connection per question: a kept-alive one goes stale while a wrangler command blocks this process, and the next question on it fails.
    const at = path => fetch("http://127.0.0.1:" + port + path, { headers: { connection: "close" } }).then(r => r.json(), () => null);
    const ready = await at("/ready");
    if (ready) return { connections: ready.readyConnections ?? 0, rules: (await at("/config"))?.config?.ingress ?? [] };
  }
  return null;
}

/** What the deployed Worker is bound to, or null when there is no Worker. Read once: two steps ask. */
let deployed;
function deployedBindings() {
  if (deployed !== undefined) return deployed;
  const r = wrangler(["deployments", "list", "--name", WORKER, "--json"]);
  if (!r.ok) { if (/not found|10007/i.test(r.out)) return deployed = null; throw new Error(firstError(r.out)); }
  let bindings;
  try { bindings = parsed(wrangler(["versions", "view", parsed(r.out).at(-1).versions[0].version_id, "--name", WORKER, "--json"]).out).resources.bindings; }
  catch { throw new Error("couldn't read what the deployed Worker is bound to"); }
  return deployed = bindings;
}
/**
 * An install set up by hand with a public route (docs/cloudflare.md): the Worker posts to a public
 * ingest.<domain> on the tunnel, behind the inbound secret. That works, so setup leaves it alone; moving it replaces
 * the live Worker and is the owner's call. Only counts when both halves are in place and nothing is half moved.
 */
async function publicRoute() {
  const bindings = deployedBindings();
  if (!bindings || bindings.some(b => b.name === "MAC")) return null;
  const host = "ingest." + domain;
  let url; try { url = new URL(bindings.find(b => b.name === "INGEST_URL" && b.type === "plain_text")?.text ?? ""); } catch { return null; }
  if (url.protocol !== "https:" || url.hostname !== host) return null;
  const rule = (await localTunnel())?.rules.find(r => r.hostname === host);
  return rule?.service === "http://localhost:" + INGEST_PORT ? host : null;
}

/** Each step: check() says ok, missing or unknown (with why); fix() makes it, or manual says what to do by hand. A check may also say skip: the step doesn't apply to this install and isn't listed. */
const BACKUP_PLIST = resolve(homedir(), "Library/LaunchAgents/dev.batavia.backup.plist");
const backupStatus = () => { try { return JSON.parse(readFileSync(resolve(DATA, "data/backup-status.json"), "utf8")); } catch { return null; } };
function backup(cmd) {
  const r = spawnSync(process.execPath, [resolve(ROOT, "scripts/backup.mjs"), cmd], { cwd: ROOT, env: { ...process.env, BATAVIA_DATA: DATA }, encoding: "utf8", timeout: 600_000 });
  if (r.status !== 0) throw new Error(((r.stdout ?? "") + (r.stderr ?? "")).trim().split("\n").pop() || "backup.mjs " + cmd + " failed");
}

const steps = [
  { name: "Signed in to Cloudflare", stop: true,
    check: () => { const r = wrangler(["whoami"]); return r.ok && /Account ID/.test(r.out) ? ok(token ? "with the API token in the Keychain" : "with wrangler's browser sign-in") : missing("not signed in"); },
    manual: "Run npx wrangler login --browser=false --use-keyring in apps/inbound-worker and open the link in the browser you use for Cloudflare, or store an API token in the Keychain as batavia-cloudflare (docs/cloudflare.md)." },
  // A domain's mail and DNS can only be set up once the domain itself is on this Cloudflare account.
  { name: domain + " is on this Cloudflare account", stop: true,
    check: () => { const r = wrangler(["email", "routing", "settings", domain]); return /Could not find zone|More than one account/i.test(r.out) ? missing() : r.ok || r.denied ? ok() : unknown(firstError(r.out)); },
    manual: "In the Cloudflare dashboard, Add a domain, then change its nameservers at your registrar to the two Cloudflare shows. That can take a few hours; run this again once the domain shows Active" },
  ...BUCKETS.map(bucket => ({ name: "R2 bucket " + bucket,
    check: () => { const r = wrangler(["r2", "bucket", "list"]); if (!r.ok) return unknown(firstError(r.out)); return new RegExp("^name:\\s+" + bucket + "$", "m").test(r.out) ? ok() : missing(); },
    fix: () => { const r = wrangler(["r2", "bucket", "create", bucket]); if (!r.ok) throw new Error(/enable R2|10042/i.test(r.out) ? "R2 isn't turned on for this account yet. Turn it on once in the dashboard (R2, Get started), wait a minute, and run this again." : firstError(r.out)); } })),
  { name: "Inbound secret in the Keychain",
    check: () => keychain("batavia-ingest") ? ok("batavia-ingest") : missing(),
    fix: () => saveSecret({ service: "batavia-ingest", account: "batavia", secret: randomBytes(32).toString("base64url"), update: true }) },
  { name: "Tunnel " + TUNNEL,
    check: asking(async () => await findTunnel() ? ok() : missing()),
    fix: () => { const r = wrangler(["tunnel", "create", TUNNEL], undefined, true); if (!r.ok) throw new Error(firstError(r.out)); } },
  // The tunnel service on this Mac waits for this token and connects within a few seconds of it being stored.
  { name: "Tunnel token in the Keychain",
    check: asking(async () => {
      const tunnel = await findTunnel();
      if (!tunnel) return missing("the tunnel isn't made yet");
      const stored = keychain("batavia-tunnel");
      if (!stored) return missing();
      return tunnelOf(stored) === tunnel.id ? ok("batavia-tunnel") : unknown("the token in the Keychain is for another tunnel. Remove it (security delete-generic-password -s batavia-tunnel) and run this again");
    }),
    fix: async () => {
      const tunnel = await findTunnel();
      if (!tunnel) throw new Error("The tunnel isn't made yet.");
      saveSecret({ service: "batavia-tunnel", account: "batavia", secret: await cloudflare(await accountPath() + "/cfd_tunnel/" + tunnel.id + "/token"), update: true });
    } },
  // A Workers VPC service: it names one address and port behind the Tunnel, and only a Worker bound to it can ask.
  { name: "Private route from the Worker to this Mac",
    check: asking(async () => {
      const route = await findRoute();
      if (!route) return await publicRoute() ? { state: "skip" } : missing();
      const tunnel = await findTunnel();
      const right = route.type === "http" && route.host?.ipv4 === "127.0.0.1" && route.http_port === INGEST_PORT && !!tunnel && route.host?.network?.tunnel_id === tunnel.id;
      return right ? ok() : unknown("a route named " + ROUTE + " exists but doesn't go to port " + INGEST_PORT + " on this Mac through the tunnel. Delete it in the dashboard (Workers VPC) and run this again");
    }),
    fix: async () => {
      const tunnel = await findTunnel();
      if (!tunnel) throw new Error("The tunnel isn't made yet.");
      const r = wrangler(["vpc", "service", "create", ROUTE, "--type", "http", "--tunnel-id", tunnel.id, "--ipv4", "127.0.0.1", "--http-port", String(INGEST_PORT)], undefined, true);
      if (!r.ok) throw new Error(firstError(r.out));
    } },
  { name: "Worker " + WORKER,
    check: asking(async () => {
      const bindings = deployedBindings();
      if (!bindings) return missing();
      const route = await findRoute();
      const through = !route && await publicRoute();
      if (!through && (!route || bindings.find(b => b.name === "MAC")?.service_id !== route.service_id)) return missing("deployed without the private route to this Mac");
      return await scheduled() ? ok(through ? "through " + through : undefined) : missing("its five-minute run isn't scheduled, so it can't retry or check in");
    }),
    // wrangler.toml can't name the route, whose id differs per account, so the deploy reads a copy that does.
    fix: async () => {
      const route = await findRoute();
      if (!route) throw new Error("The private route isn't made yet.");
      await ensureWorkersSubdomain();
      const main = resolve(WORKER_DIR, "src/index.ts");
      const config = readFileSync(resolve(WORKER_DIR, "wrangler.toml"), "utf8").replace('main = "src/index.ts"', "main = " + JSON.stringify(main));
      if (!config.includes(JSON.stringify(main))) throw new Error("apps/inbound-worker/wrangler.toml no longer names src/index.ts as its main file.");
      const dir = mkdtempSync(join(tmpdir(), "batavia-worker-"));
      try {
        writeFileSync(join(dir, "wrangler.toml"), config + '\n[[vpc_services]]\nbinding = "MAC"\nservice_id = ' + JSON.stringify(route.service_id) + "\n");
        const r = wrangler(["deploy", "--config", join(dir, "wrangler.toml")]);
        if (!r.ok) throw new Error(firstError(r.out));
        deployed = undefined;
      } finally { rmSync(dir, { recursive: true, force: true }); }
    } },
  { name: "Worker has the inbound secret",
    check: () => { const r = wrangler(["secret", "list", "--name", WORKER]); if (!r.ok) return /not found|10007/i.test(r.out) ? missing("the Worker isn't deployed yet") : unknown(firstError(r.out)); return /"INGEST_SECRET"/.test(r.out) ? ok() : missing(); },
    fix: () => { const secret = keychain("batavia-ingest"); if (!secret) throw new Error("No inbound secret in the Keychain yet."); const r = wrangler(["secret", "put", "INGEST_SECRET", "--name", WORKER], secret); if (!r.ok) throw new Error(firstError(r.out)); } },
  { name: "Email Routing on for " + domain,
    check: () => { const r = wrangler(["email", "routing", "settings", domain]); if (r.denied) return unknown(browserSignIn); if (!r.ok) return unknown(firstError(r.out)); return /Enabled:\s+true/.test(r.out) ? ok(/Status:\s+(\S+)/.exec(r.out)?.[1]) : missing(); },
    // Turning it on also adds Cloudflare's MX and SPF records to the zone.
    fix: () => { const r = wrangler(["email", "routing", "enable", domain]); if (!r.ok) throw new Error(r.denied ? browserSignIn : firstError(r.out)); } },
  ...addresses.map(address => ({ name: "Mail to " + address + " goes to the Worker",
    check: () => {
      const r = wrangler(["email", "routing", "rules", "list", domain]);
      if (r.denied) return unknown(browserSignIn);
      if (!r.ok) return unknown(firstError(r.out));
      const rule = r.out.split(/\n(?=Rule: )/).find(b => b.includes("Matchers: to:" + address));
      if (!rule) return missing();
      if (!rule.includes("worker:" + WORKER)) return unknown("a rule for " + address + " exists but sends it somewhere else; change it in the dashboard");
      return /Enabled:\s+true/.test(rule) ? ok() : unknown("the rule exists but is turned off");
    },
    fix: () => { const r = wrangler(["email", "routing", "rules", "create", domain, "--name", address, "--match-type", "literal", "--match-field", "to", "--match-value", address, "--action-type", "worker", "--action-value", WORKER]); if (!r.ok) throw new Error(r.denied ? browserSignIn : firstError(r.out)); } })),
  // Checked on this Mac. The Worker's private route needs no rule here. Rules are only for the public hostnames someone
  // added in the dashboard, and those may reach nothing but the app and the agents' door, each behind Cloudflare Access.
  { name: "Tunnel connected from this Mac",
    check: async () => {
      const tunnel = await localTunnel();
      if (!tunnel) return missing(existsSync(TUNNEL_PLIST) ? "the tunnel service is waiting for its token" : "the tunnel service isn't installed. Run pnpm start");
      const { rules } = tunnel;
      // Left from a setup by hand, and only for Resend's delivery events (docs/resend.md): ingest may keep its public name.
      const ingest = rules.find(r => r.hostname === "ingest." + domain);
      if (ingest && ingest.service !== "http://localhost:" + INGEST_PORT) return unknown("ingest." + domain + " goes to " + ingest.service + ", not http://localhost:" + INGEST_PORT);
      // app.<domain> to the app, and only once the app knows the Access application (data/access.json), so its own lock
      // checks every request (apps/web/access-gate.ts).
      const app = rules.find(r => r.hostname === "app." + domain);
      // And agents.<domain> to the hosted agents' door (never the API itself), only once its Access application is known.
      const agents = rules.find(r => r.hostname === "agents." + domain);
      const others = rules.filter(r => r.hostname && ![ "ingest.", "app.", "agents." ].some(h => r.hostname === h + domain));
      // The last rule has no hostname and catches every other name pointed at the tunnel: it must refuse, not reach a port.
      const catchAll = rules.filter(r => !r.hostname && !/^http_status:\d+$/.test(r.service));
      if (catchAll.length) return unknown("the tunnel's catch-all rule sends every other hostname to " + catchAll.map(r => r.service).join(", ") + "; it must be http_status:404");
      if (others.length) return unknown("the tunnel also serves " + others.map(r => r.hostname).join(", "));
      if (app && app.service !== "http://localhost:" + APP_PORT) return unknown("app." + domain + " goes to " + app.service + ", not http://localhost:" + APP_PORT);
      if (app && !existsSync(resolve(DATA, "data/access.json"))) return unknown("app." + domain + " is on the tunnel but data/access.json is missing, so the app refuses every outside request (docs/cloudflare.md)");
      if (agents && agents.service !== "http://localhost:" + AGENT_PORT) return unknown("agents." + domain + " goes to " + agents.service + ", not the hosted agents' door http://localhost:" + AGENT_PORT);
      if (agents && !existsSync(resolve(DATA, "data/access-agents.json"))) return unknown("agents." + domain + " is on the tunnel but data/access-agents.json is missing, so the door refuses every request (docs/cloudflare.md)");
      if (!tunnel.connections) return missing("cloudflared is running but hasn't connected yet");
      const extra = [app && "app." + domain, agents && "agents." + domain].filter(Boolean);
      return ok(extra.length ? "and " + extra.join(" and ") + " behind Cloudflare Access" : undefined);
    },
    // Nothing to make: the service picks the token up within five seconds and takes a few more to connect.
    fix: async () => {
      if (!existsSync(TUNNEL_PLIST)) throw new Error("The tunnel service isn't installed on this Mac. Run pnpm start, then this again.");
      for (let i = 0; i < 20; i++) {
        if ((await localTunnel())?.connections) return;
        await new Promise(r => setTimeout(r, 2000));
      }
      throw new Error("The tunnel hasn't connected after 40 seconds. Look at ~/Library/Logs/batavia/tunnel.log, then run this again.");
    } },
  // Backups need nothing more than the bucket above and this sign-in, so setup turns them on (scripts/backup.mjs).
  { name: "Nightly backup scheduled",
    check: () => existsSync(BACKUP_PLIST) ? ok("3:30 every night") : missing(),
    fix: () => backup("schedule") },
  { name: "First backup made",
    check: () => { const s = backupStatus(); return s?.ok || s?.lastOk ? ok() : missing(s?.error); },
    fix: () => backup("run") },
];

function ok(detail) { return { state: "ok", detail }; }
function missing(detail) { return { state: "missing", detail }; }
function unknown(detail) { return { state: "unknown", detail }; }
function firstError(out) { return (out.split("\n").find(l => /ERROR|✘|error/i.test(l)) ?? out.trim().split("\n").pop() ?? "failed").replace(/^[✘\s[\]A-Z]*ERROR\]?\s*/, "").trim(); }

// A sign-in that covers several accounts makes wrangler stop and ask which one, and nobody is there to answer. The
// account that holds the domain is the answer. Without a browser sign-in there is nothing to look up, and the steps say so.
try { await accountPath(); env.CLOUDFLARE_ACCOUNT_ID = browserEnv.CLOUDFLARE_ACCOUNT_ID = account; } catch { /* the steps report what's missing */ }

const results = [];
for (const step of steps) {
  let r = await step.check();
  if (r.state === "skip") continue;
  const again = redeploy && apply && r.state === "ok" && step.name === "Worker " + WORKER;
  if ((r.state === "missing" || again) && apply && step.fix) {
    try { await step.fix(); r = { ...(await step.check()), changed: true }; }
    catch (e) { r = { state: "missing", detail: e instanceof Error ? e.message : String(e) }; }
  }
  if (r.state === "missing" && !step.fix && step.manual) r = { ...r, detail: [r.detail, step.manual].filter(Boolean).join(". ") };
  results.push({ step: step.name, ...r, ...(r.state === "missing" ? { byHand: !step.fix } : {}) });
  if (lines && !json) console.log(JSON.stringify(results.at(-1)));
  else if (!json) console.log((r.state === "ok" ? (r.changed ? "made " : "ok   ") : r.state === "missing" ? (apply || !step.fix ? "todo " : "will ") : "?    ") + step.name + (r.detail ? " (" + r.detail + ")" : ""));
  if (step.stop && r.state !== "ok") break;
}

// The API opens its inbound listener only when it finds the inbound secret at start, so a secret made just now needs a
// restart. It runs on its own, so it outlives the API that started this script (the setup page).
if (results.some(r => r.step === "Inbound secret in the Keychain" && r.changed) && existsSync(resolve(homedir(), "Library/LaunchAgents/dev.batavia.api.plist")))
  spawn(process.execPath, [resolve(ROOT, "scripts/services.mjs"), "install", "--restart", "api"], { cwd: ROOT, env: { ...process.env, BATAVIA_DATA: DATA }, detached: true, stdio: "ignore" }).unref();

const todo = results.filter(r => r.state !== "ok");
if (json) console.log(JSON.stringify({ domain, addresses, applied: apply, results }, null, 2));
else if (!lines) console.log(
  !todo.length ? "\nCloudflare is set up for " + domain + "."
  : !apply && todo.some(r => r.state === "missing" && !r.byHand) ? "\nNothing was changed. Run again with --apply to make the steps marked \"will\"."
  : todo.some(r => r.state === "missing") ? "\nNothing was changed by this run for the steps marked \"todo\": do them by hand, then run this again."
  : "\nSome steps couldn't be checked (marked ?). Fix what they say, then run this again.");
process.exitCode = todo.length ? 2 : 0;
