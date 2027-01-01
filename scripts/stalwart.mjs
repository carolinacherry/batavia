// The local Stalwart mail server: install, configure, start, stop.
//
//   node scripts/stalwart.mjs install   download the pinned release and check its checksum
//   node scripts/stalwart.mjs setup     configure listeners and routes (idempotent)
//   node scripts/stalwart.mjs inbound <domain>   add the mail domain and its mailbox
//   node scripts/stalwart.mjs address <email>    make an address on that domain the one mail goes out from
//   node scripts/stalwart.mjs hostname [name]    the name the server greets other servers with
//   node scripts/stalwart.mjs samples   development: three sample accounts on example.local
//   node scripts/stalwart.mjs start     start the server
//   node scripts/stalwart.mjs stop      stop it
//   node scripts/stalwart.mjs status    what is listening, and where
//   node scripts/stalwart.mjs outbound resend|off   send outside mail through Resend (key from the Keychain), or not
//   node scripts/stalwart.mjs queue     outgoing mail still waiting, with the route it takes and its last error
//   node scripts/stalwart.mjs inspect x:Mta<Something>   print one mail-transfer settings object
//
// Everything lives in .stalwart/ (gitignored). Passwords are generated into .stalwart/secrets.json
// (mode 600) and are never printed. Nothing listens beyond 127.0.0.1. Until outbound is set to resend, mail to any
// address outside the server's own domains goes to a closed local port, so it bounces instead of leaving the machine.
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "v1.3.2";
const SHA256 = {
  arm64: ["stalwart-aarch64-apple-darwin.tar.gz", "1277ffd56ecaca0fa1a5cb4848f4688d8fa66902c22b6655b09a11652667a854"],
  x64: ["stalwart-x86_64-apple-darwin.tar.gz", "442bcebd684ab6913c4fa8e768cfcdb6cf0dc884074c7f206a3f6c43ca957308"],
};
export const HTTP_PORT = 18080;
const SMTP_PORT = 2525;
/** Loopback-only port for mail arriving from the Cloudflare Tunnel. No login, so it accepts mail only for this
 * server's own addresses: Stalwart lets only logged-in senders relay elsewhere. */
export const INBOUND_PORT = 2526;
/** The login of a real mailbox, <login>@<domain>. The address mail goes out from is added to it by `address`. */
const MAILBOX_LOGIN = "owner";
/** Development only (`samples`): a made-up domain with an owner and two counterparts, so delivery and invites can be proven between local accounts. */
export const DOMAIN = "example.local";
const USERS = [
  { name: "jackson", description: "Sample owner" },
  { name: "hana", description: "Hana Sato (test counterpart)" },
  { name: "marcus", description: "Marcus Bell (test counterpart)" },
];

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
// The live services run code from their own checkout and point BATAVIA_DATA at the one that holds the mail.
const DATA = process.env.BATAVIA_DATA ? resolve(process.env.BATAVIA_DATA) : ROOT;
const DIR = resolve(DATA, ".stalwart");
const BIN = resolve(DIR, "bin/stalwart");
const CONFIG = resolve(DIR, "config.json");
const SECRETS = resolve(DIR, "secrets.json");
const LOG = resolve(DIR, "logs/stalwart.log");
const BASE = "http://127.0.0.1:" + HTTP_PORT;
// When scripts/services.mjs runs Stalwart under launchd, launchd must stop and start it, or it restarts the old one.
const SERVICE = "gui/" + process.getuid() + "/dev.batavia.stalwart";
const SERVICE_PLIST = resolve(homedir(), "Library/LaunchAgents/dev.batavia.stalwart.plist");
const serviceLoaded = () => { try { execFileSync("launchctl", ["print", SERVICE], { stdio: "ignore" }); return true; } catch { return false; } };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const secret = () => randomBytes(18).toString("base64url");

function secrets() {
  mkdirSync(DIR, { recursive: true });
  const s = existsSync(SECRETS) ? JSON.parse(readFileSync(SECRETS, "utf8")) : {};
  s.admin ??= { user: "admin", password: secret() };
  writeFileSync(SECRETS, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
  chmodSync(SECRETS, 0o600);
  return s;
}

function install() {
  const [asset, sum] = SHA256[process.arch] ?? [];
  if (!asset) throw new Error("No pinned Stalwart build for " + process.platform + "/" + process.arch);
  if (existsSync(BIN) && execFileSync(BIN, ["--version"]).toString().trim() === VERSION.slice(1)) return console.log("Stalwart " + VERSION + " already installed");
  mkdirSync(resolve(DIR, "dl"), { recursive: true });
  mkdirSync(resolve(DIR, "bin"), { recursive: true });
  const tgz = resolve(DIR, "dl", asset);
  execFileSync("curl", ["-sSL", "--fail", "-o", tgz, "https://github.com/stalwartlabs/stalwart/releases/download/" + VERSION + "/" + asset]);
  const got = createHash("sha256").update(readFileSync(tgz)).digest("hex");
  if (got !== sum) throw new Error("Checksum mismatch for " + asset + ": got " + got);
  execFileSync("tar", ["xzf", tgz, "-C", resolve(DIR, "bin")]);
  chmodSync(BIN, 0o755);
  console.log("Installed Stalwart " + VERSION + " (checksum verified)");
}

function pids() {
  try { return execFileSync("pgrep", ["-f", BIN]).toString().trim().split("\n").filter(Boolean).map(Number); } catch { return []; }
}

async function stop() {
  if (serviceLoaded()) execFileSync("launchctl", ["bootout", SERVICE]);
  for (const pid of pids()) process.kill(pid);
  for (let i = 0; i < 40 && pids().length; i++) await sleep(250);
  if (pids().length) throw new Error("Stalwart did not stop");
}

/** Recovery mode serves only the admin HTTP listener, used here to apply configuration. */
async function start({ recovery = false } = {}) {
  if (pids().length) throw new Error("Stalwart is already running. Run stop first.");
  const s = secrets();
  if (!existsSync(CONFIG)) writeFileSync(CONFIG, JSON.stringify({ "@type": "Sqlite", path: resolve(DIR, "data") }, null, 2) + "\n", { mode: 0o600 });
  mkdirSync(resolve(DIR, "logs"), { recursive: true });
  mkdirSync(resolve(DIR, "data"), { recursive: true });
  const env = { ...process.env, STALWART_PUBLIC_URL: BASE, STALWART_HOSTNAME: mailHostname() };
  if (recovery) Object.assign(env, { STALWART_RECOVERY_MODE: "true", STALWART_RECOVERY_MODE_BIND: "127.0.0.1", STALWART_RECOVERY_MODE_PORT: String(HTTP_PORT), STALWART_RECOVERY_ADMIN: s.admin.user + ":" + s.admin.password });
  if (!recovery && existsSync(SERVICE_PLIST)) execFileSync("launchctl", ["bootstrap", "gui/" + process.getuid(), SERVICE_PLIST]);
  else {
    const out = openSync(LOG, "a");
    spawn(BIN, ["--config", CONFIG], { env, detached: true, stdio: ["ignore", out, out] }).unref();
  }
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(BASE + "/.well-known/jmap", { redirect: "manual" })).status) break; } catch { await sleep(250); }
  }
  await checkLoopbackOnly();
}

function listening() {
  const out = [];
  for (const pid of pids()) {
    try { out.push(...execFileSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"]).toString().split("\n").filter(l => l.startsWith("n")).map(l => l.slice(1))); } catch { /* no sockets yet */ }
  }
  return out;
}

async function checkLoopbackOnly() {
  const addrs = listening();
  const exposed = addrs.filter(a => !a.startsWith("127.0.0.1:"));
  if (exposed.length) { await stop(); throw new Error("Stalwart listened beyond 127.0.0.1 (" + exposed.join(", ") + "). Stopped it."); }
  return addrs;
}

async function admin(methodCalls) {
  const s = secrets();
  const res = await fetch(BASE + "/jmap/", {
    method: "POST",
    headers: { authorization: "Basic " + Buffer.from(s.admin.user + ":" + s.admin.password).toString("base64"), "content-type": "application/json" },
    body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"], methodCalls }),
  });
  if (!res.ok) throw new Error("Admin JMAP call failed: HTTP " + res.status);
  const out = (await res.json()).methodResponses;
  for (const [name, body] of out) {
    if (name === "error") throw new Error("JMAP error: " + JSON.stringify(body));
    for (const k of ["notCreated", "notUpdated"]) if (body[k] && Object.keys(body[k]).length) throw new Error(name + " " + k + ": " + JSON.stringify(body[k]));
  }
  return out;
}

const ACCOUNT = "d333333"; // The recovery admin's account id, where management objects live.
const list = async type => (await admin([[type + "/get", { accountId: ACCOUNT }, "g"]]))[0][1].list;
const one = async type => (await admin([[type + "/get", { accountId: ACCOUNT, ids: ["singleton"] }, "g"]]))[0][1].list[0];
const set = async (type, args) => (await admin([[type + "/set", { accountId: ACCOUNT, ...args }, "s"]]))[0][1];

async function setup() {
  install();
  await stop();
  await start({ recovery: true });

  // Listeners: JMAP, CalDAV and admin over HTTP, plus SMTP for the inbound path later. Loopback only.
  const listeners = await list("x:NetworkListener");
  const wanted = [
    { name: "http", protocol: "http", bind: { ["127.0.0.1:" + HTTP_PORT]: true }, implicitTls: false, useTls: false },
    { name: "smtp", protocol: "smtp", bind: { ["127.0.0.1:" + SMTP_PORT]: true }, implicitTls: false, useTls: false },
    { name: "inbound", protocol: "smtp", bind: { ["127.0.0.1:" + INBOUND_PORT]: true }, implicitTls: false, useTls: false },
  ];
  for (const l of listeners.filter(l => !wanted.some(w => w.name === l.name))) await set("x:NetworkListener", { destroy: [l.id] });
  for (const w of wanted) {
    const have = listeners.find(l => l.name === w.name);
    if (have) { const { name, ...rest } = w; await set("x:NetworkListener", { update: { [have.id]: rest } }); }
    else await set("x:NetworkListener", { create: { [w.name]: w } });
  }

  await inboundNoLogin();

  // Outbound: local domain delivers locally; everything else goes to a closed port on this machine.
  // A route name that does not exist falls back to real MX delivery, so both routes must exist.
  const routes = await list("x:MtaRoute");
  if (!routes.some(r => r.name === "local")) await set("x:MtaRoute", { create: { local: { "@type": "Local", name: "local", description: "Deliver to mailboxes on this server" } } });
  const nowhere = { host: "127.0.0.1", port: 9, protocol: "smtp", implicitTls: false, description: "Development: outside mail never leaves this machine" };
  const haveNowhere = routes.find(r => r.name === "nowhere");
  if (haveNowhere) await set("x:MtaRoute", { update: { [haveNowhere.id]: nowhere } });
  else await set("x:MtaRoute", { create: { nowhere: { "@type": "Relay", name: "nowhere", ...nowhere } } });
  await set("x:MtaOutboundStrategy", { update: { singleton: { route: outboundRoute(routes.some(r => r.name === "resend") ? "resend" : "nowhere") } } });

  // Calendar invites between local accounts stay on; public booking pages, polls and RSVP links are off.
  await set("x:CalendarScheduling", { update: { singleton: { enable: true, bookingEnable: false, pollEnable: false, httpRsvpEnable: false } } });

  // The admin web UI is not used by Batavia, and it downloads itself from GitHub on start.
  for (const app of await list("x:Application")) if (app.enable) await set("x:Application", { update: { [app.id]: { enable: false } } });

  secrets();
  await stop();
  await start();
  const addrs = await checkLoopbackOnly();
  console.log("Stalwart " + VERSION + " configured. Listening on " + addrs.join(", ") + ".");
}

/** Development: the sample domain and its accounts, for the checks that send between mailboxes. Passwords only work from 127.0.0.1. */
async function samples() {
  await stop();
  await start({ recovery: true });
  try {
    let domain = (await list("x:Domain")).find(d => d.name === DOMAIN);
    if (!domain) domain = { id: (await set("x:Domain", { create: { d: { name: DOMAIN, enable: true, description: "Sample domain" } } })).created.d.id };
    const s = secrets();
    s.users ??= {};
    for (const u of USERS) s.users[u.name] ??= { email: u.name + "@" + DOMAIN, password: secret() };
    writeFileSync(SECRETS, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
    const accounts = await list("x:Account");
    for (const u of USERS) {
      const credentials = { 0: { "@type": "Password", secret: s.users[u.name].password, allowedIps: { "127.0.0.1/32": true } } };
      const have = accounts.find(a => a.name === u.name);
      if (have) await set("x:Account", { update: { [have.id]: { credentials, description: u.description } } });
      else await set("x:Account", { create: { [u.name]: { "@type": "User", name: u.name, domainId: domain.id, description: u.description, credentials } } });
    }
  } finally { await stop(); await start(); }
  console.log("Sample accounts on " + DOMAIN + ": " + USERS.map(u => u.name).join(", ") + ".");
}

/** Port 25 and the inbound port take mail without a login; every other port still requires one. */
async function inboundNoLogin() {
  await set("x:MtaStageAuth", { update: { singleton: { require: { match: {}, else: "local_port != 25 && local_port != " + INBOUND_PORT } } } });
  // Mail on the inbound port was already checked by Cloudflare (SPF, DKIM, DMARC) and signed by the Worker. Stalwart only
  // sees a relay from this machine, scores that as suspicious, and would send real mail to Junk, so it skips the filter here.
  await set("x:MtaStageData", { update: { singleton: { enableSpamFilter: { match: {}, else: "is_empty(authenticated_as) && local_port != " + INBOUND_PORT } } } });
}

/**
 * Adds the mail domain and its mailbox account (login owner@<domain>) to the local Stalwart, so mail arriving through
 * the Cloudflare Tunnel has somewhere to land. The `address` command adds the address you send from.
 */
async function inbound(domainName) {
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domainName ?? "")) { console.log("Usage: node scripts/stalwart.mjs inbound <domain>"); process.exitCode = 1; return; }
  await stop();
  await start({ recovery: true });
  const listeners = await list("x:NetworkListener");
  if (!listeners.some(l => l.name === "inbound")) await set("x:NetworkListener", { create: { inbound: { name: "inbound", protocol: "smtp", bind: { ["127.0.0.1:" + INBOUND_PORT]: true }, implicitTls: false, useTls: false } } });
  await inboundNoLogin();
  let domain = (await list("x:Domain")).find(d => d.name === domainName);
  if (!domain) domain = { id: (await set("x:Domain", { create: { d: { name: domainName, enable: true, description: "Mail domain" } } })).created.d.id };
  const s = secrets();
  s.inbound ??= { email: MAILBOX_LOGIN + "@" + domainName, password: secret() };
  const login = s.inbound.email.split("@")[0];
  writeFileSync(SECRETS, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
  const credentials = { 0: { "@type": "Password", secret: s.inbound.password, allowedIps: { "127.0.0.1/32": true } } };
  const have = (await list("x:Account")).find(a => a.name === login);
  if (have) await set("x:Account", { update: { [have.id]: { credentials } } });
  else await set("x:Account", { create: { t: { "@type": "User", name: login, domainId: domain.id, description: "Mailbox login", credentials } } });
  await stop();
  await start();
  console.log("Stalwart now accepts mail for " + domainName + ". Mailbox login: " + s.inbound.email + ".");
}

const RESEND_KEY_SERVICE = "batavia-resend";
const outboundRoute = name => ({ match: { 0: { if: "is_local_domain(rcpt_domain)", then: "'local'" } }, else: "'" + name + "'" });

/** Outside mail through Resend's SMTP relay (key from the Keychain, never printed), or back to the closed port. */
async function outbound(mode) {
  if (mode !== "resend" && mode !== "off") { console.log("Usage: node scripts/stalwart.mjs outbound resend|off"); process.exitCode = 1; return; }
  let key = null;
  if (mode === "resend") {
    try { key = execFileSync("security", ["find-generic-password", "-s", RESEND_KEY_SERVICE, "-w"]).toString().trim(); } catch { /* missing */ }
    if (!key) { console.log("No Resend key in the Keychain (service " + RESEND_KEY_SERVICE + ")."); process.exitCode = 1; return; }
  }
  await stop();
  await start({ recovery: true });
  try {
    const routes = await list("x:MtaRoute");
    if (key) {
      const resend = { host: "smtp.resend.com", port: 465, protocol: "smtp", implicitTls: true,
        // Login is a nested, typed object; flat username/secret fields are ignored and the relay then answers 530.
        auth: { "@type": "Basic", username: "resend", secret: { "@type": "Value", secret: key } }, description: "Outside mail goes out through Resend" };
      const have = routes.find(r => r.name === "resend");
      if (have) await set("x:MtaRoute", { update: { [have.id]: resend } });
      else await set("x:MtaRoute", { create: { resend: { "@type": "Relay", name: "resend", ...resend } } });
    }
    await set("x:MtaOutboundStrategy", { update: { singleton: { route: outboundRoute(key ? "resend" : "nowhere") } } });
  } finally {
    await stop();
    await start();
  }
  // Noted next to the passwords so the setup page can tell without restarting the server to read its routes.
  const saved = secrets();
  saved.outbound = key ? "resend" : "off";
  writeFileSync(SECRETS, JSON.stringify(saved, null, 2) + "\n", { mode: 0o600 });
  console.log(key ? "Outside mail now goes out through Resend." : "Outside mail goes to the closed local port again.");
}

/** What is waiting to go out and why. Secrets (the relay key) are never printed. */
async function queue() {
  await stop();
  await start({ recovery: true });
  try {
    const strategy = await one("x:MtaOutboundStrategy");
    console.log("route for outside mail: " + JSON.stringify(strategy.route));
    const hide = (k, v) => /secret|password/i.test(k) && typeof v === "string" ? "<hidden, " + v.length + " chars>" : v;
    for (const r of await list("x:MtaRoute")) console.log("route " + JSON.stringify(r, hide));
    const queued = await list("x:QueuedMessage");
    console.log(queued.length + " queued");
    for (const m of queued) console.log(JSON.stringify(m, (k, v) => /secret|password/i.test(k) ? "<hidden>" : v).slice(0, 900));
  } finally {
    await stop();
    await start();
  }
}

/** The server name in bounce notices and greetings: mail.<domain> of the real mailbox, localhost for the demo. */
function mailHostname() {
  try { const domain = secrets().inbound?.email?.split("@")[1]; return domain ? "mail." + domain : "localhost"; } catch { return "localhost"; }
}

async function hostname(name = mailHostname()) {
  if (!/^[a-z0-9.-]+$/i.test(name)) { console.log("Usage: node scripts/stalwart.mjs hostname [mail.example.com]"); process.exitCode = 1; return; }
  await stop();
  await start({ recovery: true });
  try {
    const before = await one("x:SystemSettings");
    // A new server's default domain is a placeholder id that matches no domain, and it refuses any change to these
    // settings until that points at a real one.
    const real = secrets().inbound?.email?.split("@")[1];
    const domains = await list("x:Domain");
    const domain = domains.some(d => d.id === before?.defaultDomainId) ? null : domains.find(d => d.name === real) ?? domains.find(d => d.name === DOMAIN);
    await set("x:SystemSettings", { update: { singleton: { defaultHostname: name, ...(domain ? { defaultDomainId: domain.id } : {}) } } });
    console.log("Hostname: " + (before?.defaultHostname || "(unset)") + " -> " + name);
  } finally { await stop(); await start(); }
}

/**
 * Makes another address on the real domain the owner's main one: Stalwart delivers it to the same mailbox (an alias,
 * so mail, drafts and filters stay), the mailbox gets a sending identity for it, and the app sends from it. The login
 * and every earlier address keep working, so replies to mail already sent still arrive.
 */
async function address(email) {
  const s = secrets();
  if (!s.inbound) { console.log("No real mailbox yet. Run node scripts/stalwart.mjs inbound <domain> first."); process.exitCode = 1; return; }
  const [local, domainName] = (email ?? "").toLowerCase().split("@");
  if (!local || !/^[a-z0-9._-]+$/.test(local) || domainName !== s.inbound.email.split("@")[1]) {
    console.log("Usage: node scripts/stalwart.mjs address <name>@" + s.inbound.email.split("@")[1]); process.exitCode = 1; return;
  }
  const login = s.inbound.email.split("@")[0];
  if (local !== login) {
    await stop();
    await start({ recovery: true });
    try {
      const domain = (await list("x:Domain")).find(d => d.name === domainName);
      const account = (await list("x:Account")).find(a => a.name === login);
      if (!domain || !account) throw new Error("No Stalwart account " + s.inbound.email);
      const have = Object.values(account.aliases ?? {}).some(a => a.name === local && a.domainId === domain.id);
      if (!have) await set("x:Account", { update: { [account.id]: { aliases: { ...account.aliases, [Object.keys(account.aliases ?? {}).length]: { name: local, domainId: domain.id } } } } });
    } finally { await stop(); await start(); }
  }
  const auth = "Basic " + Buffer.from(s.inbound.email + ":" + s.inbound.password).toString("base64");
  const call = async (using, methodCalls) => {
    const res = await fetch(BASE + "/jmap/", { method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify({ using: ["urn:ietf:params:jmap:core", ...using], methodCalls }) });
    if (!res.ok) throw new Error("JMAP call failed: HTTP " + res.status);
    const [[name, body]] = (await res.json()).methodResponses;
    if (name === "error" || (body.notCreated && Object.keys(body.notCreated).length)) throw new Error("JMAP error: " + JSON.stringify(body));
    return body;
  };
  const session = await (await fetch(BASE + "/.well-known/jmap", { headers: { authorization: auth } })).json();
  const accountId = session.primaryAccounts["urn:ietf:params:jmap:submission"];
  const identities = (await call(["urn:ietf:params:jmap:submission"], [["Identity/get", { accountId }, "i"]])).list;
  if (!identities.some(i => i.email.toLowerCase() === email.toLowerCase()))
    await call(["urn:ietf:params:jmap:submission"], [["Identity/set", { accountId, create: { i: { name: "", email: email.toLowerCase() } } }, "s"]]);
  s.inbound.address = email.toLowerCase();
  writeFileSync(SECRETS, JSON.stringify(s, null, 2) + "\n", { mode: 0o600 });
  console.log("Mail to " + email.toLowerCase() + " now lands in the same mailbox, and the app sends from it after the API restarts. " + s.inbound.email + " still receives.");
}

/** Prints one settings object (types starting x:Mta only, so never accounts or credentials), for working out a change. */
async function inspect(type) {
  if (!/^x:Mta[A-Za-z]+$/.test(type ?? "")) { console.log("Usage: node scripts/stalwart.mjs inspect x:Mta<Something>"); process.exitCode = 1; return; }
  await stop();
  await start({ recovery: true });
  try { console.log(JSON.stringify(await one(type), null, 2)); }
  finally { await stop(); await start(); }
}

const cmd = process.argv[2];
if (cmd === "install") install();
else if (cmd === "setup") await setup();
else if (cmd === "inbound") await inbound(process.argv[3]);
else if (cmd === "samples") await samples();
else if (cmd === "inspect") await inspect(process.argv[3]);
else if (cmd === "outbound") await outbound(process.argv[3]);
else if (cmd === "queue") await queue();
else if (cmd === "address") await address(process.argv[3]);
else if (cmd === "hostname") await hostname(process.argv[3]);
else if (cmd === "start") { await start(); console.log("Listening on " + listening().join(", ")); }
else if (cmd === "stop") { await stop(); console.log("Stopped"); }
else if (cmd === "status") console.log(pids().length ? "Running (pid " + pids().join(", ") + "), listening on " + listening().join(", ") : "Not running");
else { console.log("Usage: node scripts/stalwart.mjs install | setup | inbound <domain> | address <email> | hostname [name] | samples | outbound resend|off | queue | inspect <type> | start | stop | status"); process.exitCode = 1; }
