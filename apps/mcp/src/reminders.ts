import { execFile } from "node:child_process";
import { instantOf, OWNER_TIME_ZONE, type CalendarEvent, type CalendarProvider } from "@batavia/core";

const CHECK_MS = 30_000;
/** A reminder found up to this late still shows: the Mac was asleep, or a check just missed it. Later ones are dropped. */
const GRACE_MS = 5 * 60_000;
const SENT_KEY = "reminders.sent";

/** Minutes in an ISO 8601 duration such as PT10M, PT1H30M, P1D or P1W. */
export function offsetMinutes(duration: string): number {
  const m = /^-?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?$/.exec(duration);
  if (!m) return 0;
  return Number(m[1] ?? 0) * 10080 + Number(m[2] ?? 0) * 1440 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
}

const local = (ms: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: OWNER_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(ms).replace(" ", "T");
const clock = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: OWNER_TIME_ZONE, hour: "numeric", minute: "2-digit" }).format(ms);

/** The reminders due at `now`: each alert whose time has come within the grace window, with what the notification says. */
export function dueReminders(events: CalendarEvent[], now: number): { key: string; title: string; body: string }[] {
  const out: { key: string; title: string; body: string }[] = [];
  for (const ev of events) {
    if (!ev.alerts || ev.showWithoutTime || ev.status === "cancelled") continue;
    const startsAt = instantOf(ev.start, OWNER_TIME_ZONE);
    for (const alert of Object.values(ev.alerts)) {
      const before = offsetMinutes(alert.trigger.offset);
      const due = startsAt - before * 60_000;
      if (due > now || now - due > GRACE_MS) continue;
      const left = Math.max(0, Math.round((startsAt - now) / 60_000));
      const body = left === 0 ? "Starting now" : "In " + (left < 60 ? left + " min" : Math.round(left / 60) + " h") + " · " + clock(startsAt);
      const where = ev.locations ? Object.values(ev.locations)[0]?.name : undefined;
      out.push({ key: ev.id + "|" + ev.start + "|" + before, title: ev.title || "Event", body: where ? body + " · " + where : body });
    }
  }
  return out;
}

/**
 * A macOS notification. The text goes in as arguments to a fixed script, never into the script itself: titles come
 * from invitations other people send.
 */
export function notifyMac(title: string, body: string): Promise<void> {
  if (process.platform !== "darwin") return Promise.resolve();
  const script = "on run argv\ndisplay notification (item 2 of argv) with title \"Batavia\" subtitle (item 1 of argv) sound name \"Glass\"\nend run";
  return new Promise(done => execFile("/usr/bin/osascript", ["-e", script, title.slice(0, 200), body.slice(0, 200)], () => done()));
}

interface KV { get(key: string): string | null; set(key: string, value: string): void }

/**
 * Shows calendar reminders as notifications on this Mac whether or not Batavia is open in a browser. Reminders
 * already shown are remembered in the store, so a restart never repeats one.
 */
export function startReminders(opts: { calendar: CalendarProvider; store: KV; notify?: typeof notifyMac; log: (line: string) => void }) {
  const notify = opts.notify ?? notifyMac;
  let running = false;
  const check = async () => {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      const events = await opts.calendar.listEvents({ from: local(now - 864e5), to: local(now + 29 * 864e5) });
      const due = dueReminders(events, now);
      if (!due.length) return;
      let sent: Record<string, number> = {};
      try { sent = JSON.parse(opts.store.get(SENT_KEY) ?? "{}") as Record<string, number>; } catch { /* start over */ }
      const fresh = due.filter(d => !(d.key in sent));
      if (!fresh.length) return;
      for (const d of fresh) { await notify(d.title, d.body); sent[d.key] = now; }
      // Keep two days of keys: enough to never repeat, small enough to stay one row.
      opts.store.set(SENT_KEY, JSON.stringify(Object.fromEntries(Object.entries(sent).filter(([, at]) => now - at < 2 * 864e5))));
      opts.log("Reminders: showed " + fresh.length);
    } catch (e) { opts.log("Reminders: check failed: " + (e instanceof Error ? e.message : String(e))); }
    finally { running = false; }
  };
  void check();
  const timer = setInterval(() => void check(), CHECK_MS);
  return () => clearInterval(timer);
}
