// Checks which calendar reminders are due: pnpm --filter @batavia/mcp exec tsx scripts/reminders-check.ts
import { instantOf, OWNER_TIME_ZONE, type CalendarEvent } from "@batavia/core";
import { dueReminders, offsetMinutes, startReminders } from "../src/reminders";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const alert = (offset: string) => ({ "@type": "Alert" as const, trigger: { "@type": "OffsetTrigger" as const, offset }, action: "display" as const });
const ev = (start: string, offsets: string[], extra: Partial<CalendarEvent> = {}): CalendarEvent => ({ "@type": "Event", id: "e1", uid: "u", title: "Design review", start, timeZone: OWNER_TIME_ZONE, duration: "PT1H", status: "confirmed", participants: {}, alerts: Object.fromEntries(offsets.map((o, i) => ["a" + i, alert(o)])), ...extra });
const start = "2027-01-05T15:00:00", at = instantOf(start, OWNER_TIME_ZONE), min = 60_000;

check("durations", offsetMinutes("-PT10M") === 10 && offsetMinutes("-PT1H30M") === 90 && offsetMinutes("-P1D") === 1440 && offsetMinutes("-P1W") === 10080 && offsetMinutes("PT0S") === 0);
check("not yet due", dueReminders([ev(start, ["-PT10M"])], at - 11 * min).length === 0);
const due = dueReminders([ev(start, ["-PT10M"], { locations: { main: { name: "Room 4" } } })], at - 10 * min);
check("due at its time, with when and where", due.length === 1 && due[0]!.body === "In 10 min · 3:00 PM · Room 4", due[0]?.body);
check("still shown a few minutes late", dueReminders([ev(start, ["-PT10M"])], at - 6 * min).length === 1);
check("dropped once well past", dueReminders([ev(start, ["-PT10M"])], at - 4 * min).length === 0);
check("at the start", dueReminders([ev(start, ["PT0S"])], at)[0]?.body === "Starting now");
check("all-day and cancelled events stay quiet", dueReminders([ev(start, ["-PT10M"], { showWithoutTime: true }), ev(start, ["-PT10M"], { status: "cancelled" })], at - 10 * min).length === 0);
check("each alert of an event is its own reminder", dueReminders([ev(start, ["-PT10M", "-PT11M"])], at - 10 * min).length === 2);

// Shown once, even across checks and restarts (the store remembers).
const kv = new Map<string, string>();
const store = { get: (k: string) => kv.get(k) ?? null, set: (k: string, v: string) => void kv.set(k, v) };
const shown: string[] = [];
// An event starting in five minutes on the owner's clock, with a title that would run a command if pasted into AppleScript.
const inFive = new Intl.DateTimeFormat("sv-SE", { timeZone: OWNER_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(Date.now() + 5 * min).replace(" ", "T");
const hostile = ev(inFive, ["-PT5M"], { title: "\" & do shell script \"touch /tmp/pwned\" & \"" });
const calendar = { listEvents: async () => [hostile], getEvent: async () => null, createEvent: async () => hostile, deleteEvent: async () => {}, updateEvent: async () => hostile, recordReply: async () => null, findEventByUid: async () => null };
for (let i = 0; i < 2; i++) {
  const stop = startReminders({ calendar, store, notify: async (t, b) => { shown.push(t + " / " + b); }, log: () => {} });
  await new Promise(r => setTimeout(r, 300)); stop();
}
check("shown once across two runs", shown.length === 1, shown.join(" | "));
check("the title reaches the notification as plain text", shown[0]?.startsWith(hostile.title) ?? false);

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
