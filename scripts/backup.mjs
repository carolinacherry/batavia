// Encrypted backups of the mail store and the app database to Cloudflare R2.
//   node scripts/backup.mjs run                      back up now (creates the encryption key on first use)
//   node scripts/backup.mjs list                     show the backups in R2
//   node scripts/backup.mjs restore [latest|<name>] [folder]   download, decrypt and check one into a new folder
//   node scripts/backup.mjs schedule | unschedule    nightly at 3:30 under launchd (runs on wake if the Mac slept)
//
// Everything is in SQLite (Stalwart keeps mail and attachments in one database), so copies are taken online with
// SQLite's backup API: no downtime. The archive is encrypted with AES-256-GCM as it is made (backup-archive.mjs); the key
// lives in the Keychain (batavia-backup) and must also be saved somewhere off this Mac, or the backups cannot be
// opened after losing it. Restore never writes over the live data.
import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { open, seal, sha256 } from "./backup-archive.mjs";
import { saveSecret } from "./keychain.mjs";
import { nodePath } from "./node-path.mjs";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const DATA = process.env.BATAVIA_DATA ? resolve(process.env.BATAVIA_DATA) : ROOT;
const BUCKET = "batavia-backups";
const KEEP = 14;
const LABEL = "dev.batavia.backup";
const PLIST = resolve(homedir(), "Library/LaunchAgents", LABEL + ".plist");
const LOGS = resolve(homedir(), "Library/Logs/batavia");

const keychain = service => {
  try { return execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-w"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return null; }
};

function backupKey({ create }) {
  const stored = keychain("batavia-backup");
  if (stored) return Buffer.from(stored, "base64");
  if (!create) throw new Error("No backup key in the Keychain (batavia-backup). Restore it from where you saved it.");
  const key = randomBytes(32);
  saveSecret({ service: "batavia-backup", account: "batavia", secret: key.toString("base64") });
  console.log("Created the backup key in the Keychain (batavia-backup).");
  console.log("Save a copy off this Mac now, for example in your password manager. Copy it with:");
  console.log("  security find-generic-password -s batavia-backup -w | pbcopy");
  return key;
}

/** The domain this install receives mail for, from the mail server's settings. */
const ownDomain = () => { try { const i = JSON.parse(readFileSync(resolve(DATA, ".stalwart/secrets.json"), "utf8")).inbound; return (i?.address ?? i?.email)?.split("@")[1]?.toLowerCase() ?? null; } catch { return null; } };

// npx sits beside node, and the nightly job's PATH has neither.
const NODE_BIN = dirname(process.execPath);
/** An API token stored by hand, or the sign-in the setup page made with wrangler, which renews itself. */
function cloudflareToken() {
  const stored = keychain("batavia-cloudflare");
  if (stored) return stored;
  const r = spawnSync(resolve(NODE_BIN, "npx"), ["wrangler", "auth", "token", "--json"], { cwd: resolve(ROOT, "apps/inbound-worker"), env: { ...process.env, PATH: NODE_BIN + ":" + (process.env.PATH ?? ""), FORCE_COLOR: "0", NO_COLOR: "1" }, encoding: "utf8", timeout: 60_000 });
  try { const { token } = JSON.parse(r.stdout); if (token) return token; } catch { /* not signed in: wrangler printed an error, not a token */ }
  throw new Error("Not signed in to Cloudflare. Do the Receive step on the setup page, or store an API token in the Keychain as batavia-cloudflare.");
}

async function r2() {
  const token = cloudflareToken();
  const headers = { authorization: "Bearer " + token };
  // One login can hold several accounts (a product domain in its own account, for example), so use the one with the bucket.
  const accounts = (await (await fetch("https://api.cloudflare.com/client/v4/accounts", { headers })).json()).result ?? [];
  const holding = [];
  for (const a of accounts) {
    if ((await fetch("https://api.cloudflare.com/client/v4/accounts/" + a.id + "/r2/buckets/" + BUCKET, { headers })).ok) holding.push(a);
  }
  if (!holding.length) throw new Error("No Cloudflare account on this token has the " + BUCKET + " bucket (looked in: " + accounts.map(a => a.name).join(", ") + ").");
  let account = holding[0];
  // A second install on the same login has a bucket of the same name in its own account. Ours is in the account that
  // holds this install's domain; guessing would put one install's backups among another's, where each prunes the rest.
  if (holding.length > 1) {
    const domain = ownDomain();
    const zone = domain ? (await (await fetch("https://api.cloudflare.com/client/v4/zones?name=" + encodeURIComponent(domain), { headers })).json()).result?.[0] : null;
    account = holding.find(a => a.id === zone?.account?.id);
    if (!account) throw new Error("More than one Cloudflare account on this sign-in has the " + BUCKET + " bucket (" + holding.map(a => a.name).join(", ") + "), and none could be matched to " + (domain ?? "this install's domain") + ". Nothing was backed up.");
  }
  const base = "https://api.cloudflare.com/client/v4/accounts/" + account.id + "/r2/buckets/" + BUCKET + "/objects";
  const ok = async (res, what) => { if (!res.ok) throw new Error(what + " failed: " + res.status + " " + (await res.text()).slice(0, 200)); return res; };
  return {
    // Both go between R2 and a file on disk, a piece at a time. The length is sent so the upload isn't chunked.
    put: async (name, file) => ok(await fetch(base + "/" + encodeURIComponent(name), { method: "PUT", headers: { ...headers, "content-length": String(statSync(file).size) }, body: Readable.toWeb(createReadStream(file)), duplex: "half" }), "Upload"),
    get: async (name, file) => pipeline(Readable.fromWeb((await ok(await fetch(base + "/" + encodeURIComponent(name), { headers }), "Download")).body), createWriteStream(file, { mode: 0o600 })),
    del: async name => ok(await fetch(base + "/" + encodeURIComponent(name), { method: "DELETE", headers }), "Delete"),
    list: async () => {
      const j = await (await ok(await fetch(base + "?per_page=1000", { headers }), "List")).json();
      return j.result.filter(o => o.key.endsWith(".ambk")).map(o => ({ name: o.key, size: o.size, at: o.last_modified })).sort((a, b) => a.name.localeCompare(b.name));
    },
  };
}

const sqlite = (...args) => execFileSync("/usr/bin/sqlite3", args, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

async function run() {
  let backedUp = null;
  const key = backupKey({ create: true });
  // Two folders only the owner can open: the copies to pack, and the encrypted file made from them.
  const stage = mkdtempSync(resolve(tmpdir(), "batavia-backup-"));
  const out = mkdtempSync(resolve(tmpdir(), "batavia-backup-"));
  try {
    const files = [];
    // SQLite's online backup gives a consistent copy while Stalwart and the API keep writing.
    const dbs = [resolve(DATA, ".stalwart/data/stalwart.db"), ...readdirSync(resolve(DATA, "data")).filter(f => f.endsWith(".db")).map(f => resolve(DATA, "data", f))];
    for (const db of dbs) {
      const rel = db.slice(DATA.length + 1);
      mkdirSync(resolve(stage, rel, ".."), { recursive: true });
      sqlite(db, ".backup '" + resolve(stage, rel).replace(/'/g, "''") + "'");
      files.push(rel);
    }
    for (const rel of [".stalwart/config.json", ".stalwart/secrets.json", ".stalwart/seed-map.json"]) {
      if (!existsSync(resolve(DATA, rel))) continue;
      copyFileSync(resolve(DATA, rel), resolve(stage, rel));
      files.push(rel);
    }
    const sums = {};
    for (const f of files) sums[f] = await sha256(resolve(stage, f));
    const manifest = { version: 1, created: new Date().toISOString(), host: hostname(), files: sums };
    writeFileSync(resolve(stage, "manifest.json"), JSON.stringify(manifest, null, 2));

    const name = "backup-" + manifest.created.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z") + ".ambk";
    const sealed = resolve(out, name);
    await seal(stage, key, sealed);
    const size = statSync(sealed).size;

    const store = await r2();
    await store.put(name, sealed);
    const listed = (await store.list()).find(o => o.name === name);
    if (!listed || listed.size !== size) throw new Error("Uploaded " + name + " but R2 reports a different size.");
    console.log("Backed up " + files.length + " files to " + BUCKET + "/" + name + " (" + (size / 1e6).toFixed(1) + " MB)");
    backedUp = name;

    const all = await store.list();
    for (const old of all.slice(0, Math.max(0, all.length - KEEP))) { await store.del(old.name); console.log("Removed old " + old.name); }
  } finally { for (const dir of [stage, out]) rmSync(dir, { recursive: true, force: true }); }
  return backedUp;
}

async function list() {
  const all = await (await r2()).list();
  if (!all.length) console.log("No backups yet.");
  for (const o of all) console.log(o.name.padEnd(34) + (o.size / 1e6).toFixed(1).padStart(7) + " MB   " + o.at);
}

async function restore(which = "latest", folder) {
  const key = backupKey({ create: false });
  const store = await r2();
  const all = await store.list();
  const pick = which === "latest" ? all.at(-1) : all.find(o => o.name === which);
  if (!pick) throw new Error(which === "latest" ? "No backups in R2." : "No backup named " + which + ". See: node scripts/backup.mjs list");
  const target = resolve(folder ?? resolve(homedir(), "batavia-restore-" + pick.name.replace(/^backup-|\.ambk$/g, "")));
  if (existsSync(target) && readdirSync(target).length) throw new Error(target + " is not empty. Restore only goes into a new folder.");
  // The restored mail is readable by the owner only, like the live copy's folder should be.
  mkdirSync(target, { recursive: true, mode: 0o700 });
  chmodSync(target, 0o700);

  const work = mkdtempSync(resolve(tmpdir(), "batavia-restore-"));
  try {
    const sealed = resolve(work, pick.name), tgz = resolve(work, "archive.tgz");
    await store.get(pick.name, sealed);
    // Nothing is unpacked until the whole file has passed its tag.
    await open(sealed, key, tgz);
    execFileSync("/usr/bin/tar", ["-xzf", tgz, "-C", target]);
  } finally { rmSync(work, { recursive: true, force: true }); }

  const manifest = JSON.parse(readFileSync(resolve(target, "manifest.json"), "utf8"));
  const bad = [];
  for (const [f, hash] of Object.entries(manifest.files)) if (await sha256(resolve(target, f)) !== hash) bad.push(f);
  if (bad.length) throw new Error("Checksum mismatch: " + bad.join(", "));
  for (const f of Object.keys(manifest.files).filter(f => f.endsWith(".db"))) {
    const result = sqlite(resolve(target, f), "PRAGMA integrity_check;");
    if (result !== "ok") throw new Error(f + " failed its integrity check: " + result);
  }
  console.log("Restored " + pick.name + " (made " + manifest.created + ") into " + target);
  console.log("All " + Object.keys(manifest.files).length + " files match their checksums and every database passed its integrity check.");
  console.log("Nothing live was touched. To use it, stop the services and copy .stalwart/ and data/ from there into place.");
}

function schedule() {
  mkdirSync(LOGS, { recursive: true });
  const log = resolve(LOGS, "backup.log");
  const xml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  writeFileSync(PLIST, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(nodePath())}</string><string>${xml(resolve(ROOT, "scripts/backup.mjs"))}</string><string>run</string></array>
  <key>WorkingDirectory</key><string>${xml(DATA)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin</string><key>BATAVIA_DATA</key><string>${xml(DATA)}</string></dict>
  <key>StartCalendarInterval</key><dict><key>Hour</key><integer>3</integer><key>Minute</key><integer>30</integer></dict>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`);
  const domain = "gui/" + process.getuid();
  try { execFileSync("launchctl", ["bootout", domain + "/" + LABEL], { stdio: "ignore" }); } catch { /* not loaded */ }
  execFileSync("launchctl", ["bootstrap", domain, PLIST]);
  console.log("Nightly backup scheduled for 3:30 (" + LABEL + "). Log: " + log);
}

function unschedule() {
  try { execFileSync("launchctl", ["bootout", "gui/" + process.getuid() + "/" + LABEL], { stdio: "ignore" }); } catch { /* not loaded */ }
  rmSync(PLIST, { force: true });
  console.log("Nightly backup removed.");
}

const [cmd, ...args] = process.argv.slice(2);
/** The last backup run, read by the app's Mail setup page. */
const STATUS = resolve(DATA, "data", "backup-status.json");
/** lastOk outlives a failed night, so setup can tell "never backed up" from "last night's run failed". */
const lastOk = () => { try { const s = JSON.parse(readFileSync(STATUS, "utf8")); return s.lastOk ?? (s.ok ? s.at : undefined); } catch { return undefined; } };
const record = status => { const at = new Date().toISOString(); try { writeFileSync(STATUS, JSON.stringify({ ...status, at, lastOk: status.ok ? at : lastOk() })); } catch { /* the status page just shows no backup */ } };
const runAndRecord = () => run().then(name => record({ ok: true, name }), e => { record({ ok: false, error: e.message }); throw e; });
const commands = { run: runAndRecord, list, restore: () => restore(...args), schedule, unschedule };
if (!commands[cmd]) { console.log("Usage: node scripts/backup.mjs run | list | restore [latest|<name>] [folder] | schedule | unschedule"); process.exitCode = 1; }
else Promise.resolve(commands[cmd]()).catch(e => { console.error(e.message); process.exitCode = 1; });
