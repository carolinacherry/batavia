import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";
import { readStored, writeStored } from "./persist";

export interface Status {
  /** Missing from servers older than this sheet. */
  project?: string;
  running?: string;
  mailStore: { ok: boolean; error?: string };
  /** Null when receiving isn't set up; missing from servers older than these checks. */
  tunnel?: { ok: boolean; connections?: number; error?: string } | null;
  mx?: { ok: boolean; domain: string; hosts: string[]; error?: string } | null;
  /** When the Cloudflare Worker last checked in; it does every five minutes. */
  worker?: { lastSeen: string | null; setUpAt?: string | null } | null;
  inbound: { ready: boolean; lastAt: string | null };
  outbound: { ready: boolean; lastAt: string | null };
  backup: { ok: boolean; at: string; name?: string; error?: string } | null;
}
/** down: mail can't be read or the server is gone. warn: works, but needs attention. off: not set up. */
export type State = "ok" | "warn" | "down" | "off";
/** doc: the page (and section) that explains this part, as a repo path: docs/cloudflare.md#the-worker. */
export interface Row { name: string; state: State; detail: string; error?: string; fix?: string; problem?: string; doc?: string; /** A Terminal command for a step only the owner can do, which they then confirm. */ command?: string; confirm?: "backupKeySaved" }
export interface Assessment { rows: Row[]; problems: string[]; summary: string; worst: State | null; prompt: string }

const DAY = 24 * 3600_000;
const when = (iso: string) => {
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / DAY);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return days < 1 && d.getDate() === new Date().getDate() ? "today at " + time : days < 7 ? d.toLocaleDateString([], { weekday: "long" }) + " at " + time : d.toLocaleDateString([], { month: "short", day: "numeric" });
};
const home = (path: string) => path.replace(/^\/Users\/[^/]+/, "~");

/** Where each part is explained (docs/ in the repo). */
const DOCS: Record<string, string> = {
  "Batavia server": "docs/README.md",
  "Mail storage": "docs/stalwart.md",
  "Cloudflare tunnel": "docs/cloudflare.md#the-tunnel",
  "Mail routing": "docs/cloudflare.md#email-routing",
  "Cloudflare Worker": "docs/cloudflare.md#the-worker",
  "Receiving": "docs/cloudflare.md",
  "Sending": "docs/resend.md",
  "Backups": "docs/cloudflare.md#backups",
};

/** Each part's state, what is true now and the fix, plus the top line and the prompt for a coding agent. */
export function assess(status: Status | null, error: string | null, folder: string | null, keySaved = true): Assessment {
  const dir = folder ? home(folder) : "the Batavia folder";
  const run = (cmd: string, after = "") => "In " + dir + ", run " + cmd + after + ".";
  const b = status?.backup, late = !!b?.ok && Date.now() - Date.parse(b.at) > 2 * DAY;
  // The Worker checks in every five minutes; three missed check-ins means it isn't running or can't reach this Mac.
  // A Worker deployed a moment ago hasn't had its first scheduled run yet; Cloudflare can take several minutes to start them.
  const workerRow = (lastSeen: string | null, setUpAt?: string | null): Row => lastSeen && Date.now() - Date.parse(lastSeen) < 15 * 60_000
    ? { name: "Cloudflare Worker", state: "ok", detail: "Checked in " + when(lastSeen) + "." }
    : !lastSeen && setUpAt && Date.now() - Date.parse(setUpAt) < 15 * 60_000
    ? { name: "Cloudflare Worker", state: "ok", detail: "Set up " + when(setUpAt) + ". Its first check-in can take up to 15 minutes." }
    : { name: "Cloudflare Worker", state: "down", detail: lastSeen ? "Last checked in " + when(lastSeen) + ", so new mail may be waiting at Cloudflare." : "Hasn't checked in yet, so new mail may be waiting at Cloudflare.",
      // A sleeping Mac is the usual cause: the Worker can't reach it, and it catches up within five minutes of waking.
      fix: "If this Mac was asleep, it catches up within five minutes of waking; pmset -g log shows sleep and wake times. If it was awake, check ~/Library/Logs/batavia/tunnel.log, then in " + dir + "/apps/inbound-worker, with export CLOUDFLARE_API_TOKEN=$(security find-generic-password -s batavia-cloudflare -w), run npx wrangler deploy and re-send the Worker's secret without printing it: security find-generic-password -s batavia-ingest -w | npx wrangler secret put INGEST_SECRET.",
      problem: "The Cloudflare Worker isn't checking in." };
  const rows: Row[] = error ? [
    { name: "Batavia server", state: "down", detail: "Not answering.", error, fix: run("node scripts/services.mjs status"), problem: "Batavia's server isn't answering." },
  ] : !status ? [] : [
    status.mailStore.ok
      ? { name: "Mail storage", state: "ok", detail: "Running." }
      : { name: "Mail storage", state: "down", detail: "Not answering.", error: status.mailStore.error, fix: run("node scripts/services.mjs status"), problem: "Mail storage isn't working." },
    ...(status.tunnel ? [status.tunnel.ok
      ? { name: "Cloudflare tunnel", state: "ok" as const, detail: "Connected (" + status.tunnel.connections + " links)." }
      : { name: "Cloudflare tunnel", state: "down" as const, detail: "Not connected, so new mail can't reach this Mac.", error: status.tunnel.error, fix: run("node scripts/services.mjs status", " and check the tunnel log in ~/Library/Logs/batavia/tunnel.log"), problem: "The Cloudflare tunnel is down." }] : []),
    ...(status.mx ? [status.mx.ok
      ? { name: "Mail routing", state: "ok" as const, detail: "MX records for " + status.mx.domain + " are set up." }
      : { name: "Mail routing", state: "down" as const, detail: "MX records for " + status.mx.domain + " aren't set up, so new mail can't arrive.", error: status.mx.error, fix: "In the Cloudflare dashboard, open Email Routing for " + status.mx.domain + " and add its MX records.", problem: "MX records for " + status.mx.domain + " need fixing." }] : []),
    ...(status.worker ? [workerRow(status.worker.lastSeen, status.worker.setUpAt)] : []),
    !status.inbound.ready
      ? { name: "Receiving", state: "off", detail: "Not set up.", fix: run("node scripts/ingest-secret.mjs", ", then restart") }
      : { name: "Receiving", state: "ok", detail: status.inbound.lastAt ? "Last mail came in " + when(status.inbound.lastAt) + "." : "Ready. No mail yet." },
    !status.outbound.ready
      ? { name: "Sending", state: "off", detail: "Only to your own domain.", fix: run("node scripts/stalwart.mjs outbound resend", " to send to anyone") }
      : { name: "Sending", state: "ok", detail: status.outbound.lastAt ? "Last sent " + when(status.outbound.lastAt) + "." : "Ready. Nothing sent yet." },
    !b ? { name: "Backups", state: "off", detail: "No backup yet.", fix: run("node scripts/backup.mjs run") }
      : !b.ok ? { name: "Backups", state: "warn", detail: "Last backup failed " + when(b.at) + ".", error: b.error, fix: run("node scripts/backup.mjs run", " to try again"), problem: "Backups aren't working." }
      : late ? { name: "Backups", state: "warn", detail: "Last backup " + when(b.at) + ", over two days ago.", fix: run("node scripts/backup.mjs schedule", " to check the nightly job"), problem: "Backups are late." }
      : { name: "Backups", state: "ok", detail: "Last backup " + when(b.at) + ". Nightly at 3:30, encrypted, the last 14 kept.",
          // Only the owner can put the key somewhere else, and without it a lost Mac takes the backups with it.
          ...(keySaved ? {} : { fix: "Save the backup key somewhere off this Mac, such as a password manager. Without it the backups can't be opened. This Terminal command copies the key:", command: "security find-generic-password -s batavia-backup -w | pbcopy", confirm: "backupKeySaved" as const }) },
  ];
  for (const r of rows) r.doc = DOCS[r.name];
  const broken = rows.filter(r => r.problem);
  const worst: State | null = broken.some(r => r.state === "down") ? "down" : broken.length ? "warn" : status ? "ok" : null;
  const summary = broken.length ? broken.map(r => r.problem).join(" ") : !status ? "Checking…" : rows.some(r => r.state === "off") ? "Working. Some parts aren't set up yet." : "Everything is working.";
  const prompt = [
    "Batavia, the self-hosted mail app on this Mac, reports a problem on its Mail status sheet:", "",
    ...broken.map(r => "- " + r.name + ": " + r.detail + (r.error ? " Error: " + r.error : "") + (r.fix ? "\n  Where to start: " + r.fix : "") + (r.doc ? "\n  Read first: " + dir + "/" + r.doc : "")), "",
    "Project folder (source, settings and stored mail): " + dir + (status?.running ? ". The running services use a copy built from git in " + home(status.running) + "; change code in the project folder, commit, then run node scripts/deploy.mjs to put it live." : "."),
    "Logs: ~/Library/Logs/batavia/. What's running: node scripts/services.mjs status. How it fits together: " + dir + "/AGENTS.md, then docs/README.md.", "",
    "Find the cause, fix it and bring the service back. Don't delete or reset anything in .stalwart/ or data/ (that is the mail), and don't print keys or passwords (they're in the Keychain; pipe them into commands instead). Before any risky step, back up with node scripts/backup.mjs run.",
    "Tell me what you changed. Then check the status the app shows with curl -s http://localhost:5190/api/ui/status and confirm each part is working.",
  ].join("\n");
  return { rows, problems: broken.map(r => r.problem!), summary, worst, prompt };
}

// One result for the whole tab: the sidebar notice and the sheet show the same check, and a check from either updates both.
interface Snapshot { status: Status | null; error: string | null; checkedAt: Date | null; checking: boolean }
let snap: Snapshot = { status: null, error: null, checkedAt: null, checking: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<Snapshot>) => { snap = { ...snap, ...patch }; listeners.forEach(l => l()); };
let inFlight: Promise<void> | null = null;

/**
 * Asks /status once (joining a check already running), with one retry after a pause so a restart doesn't flash an
 * outage. `visible` holds the checking state for a moment: the answer takes ~50 ms, too fast to see that it ran.
 */
export function checkMailStatus(visible = false): Promise<void> {
  inFlight ??= (async () => {
    if (visible) set({ checking: true });
    const shown = visible ? new Promise(r => setTimeout(r, 700)) : null;
    const get = () => api.get<Status>("/status");
    try {
      const status = await get().catch(() => new Promise(r => setTimeout(r, 2000)).then(get));
      if (status.project) writeStored("local", "batavia.projectFolder", status.project);
      set({ status, error: null });
    } catch (e) { set({ error: e instanceof Error ? e.message : String(e) }); }
    await shown;
    set({ checkedAt: new Date(), checking: false });
  })().finally(() => { inFlight = null; });
  return inFlight;
}

const KEY_SAVED = "batavia.backupKeySaved";
/** Remembered in this browser; the key itself never leaves the Keychain. */
export function confirmBackupKeySaved() { writeStored("local", KEY_SAVED, true); set({}); }

/**
 * The shared status, checked every `everyMs` while this component is mounted and whenever the tab comes back into view.
 * The project folder is remembered, so the fix prompt can still name it when the server itself is down.
 */
export function useMailStatus(everyMs: number) {
  const s = useSyncExternalStore(l => { listeners.add(l); return () => { listeners.delete(l); }; }, () => snap);
  useEffect(() => {
    if (!snap.checkedAt || Date.now() - snap.checkedAt.getTime() > everyMs) void checkMailStatus();
    const timer = window.setInterval(() => void checkMailStatus(), everyMs);
    const onShow = () => { if (document.visibilityState === "visible") void checkMailStatus(); };
    document.addEventListener("visibilitychange", onShow);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onShow); };
  }, [everyMs]);
  const folder = s.status?.project ?? readStored<string | null>("local", "batavia.projectFolder", null, v => typeof v === "string");
  const keySaved = readStored("local", KEY_SAVED, false, v => v === true);
  return { ...assess(s.status, s.error, folder, keySaved), status: s.status, checkedAt: s.checkedAt, checking: s.checking, check: () => checkMailStatus(true) };
}
