// Checks invitation emails and their calendar: pnpm --filter @batavia/mcp exec tsx scripts/invitations-check.ts
import { buildIcs, buildInviteEmail, foldLine, icsText, vtimezone, type CalendarEvent } from "@batavia/core";
import { MockJmapProvider } from "@batavia/providers";
import { InvitingCalendar } from "../src/invitations";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const owner = { name: "Sam Rivera", email: "owner@ours.test" };
const ev = (extra: Partial<CalendarEvent> = {}): CalendarEvent => ({ "@type": "Event", id: "e1", uid: "uid-1", title: "Design review", start: "2026-12-21T15:00:00", timeZone: "America/New_York", duration: "PT45M", status: "confirmed",
  participants: { owner: { name: "Sam Rivera", email: owner.email, roles: { owner: true }, participationStatus: "accepted" }, g1: { email: "guest@gmail.test", roles: { attendee: true }, participationStatus: "needs-action" } }, ...extra });
const ics = (e: CalendarEvent, method: "REQUEST" | "CANCEL" = "REQUEST") => buildIcs({ method, event: e, organizer: owner, sequence: 3, now: Date.parse("2026-12-18T17:00:00Z") });
const unfold = (s: string) => s.replace(/\r\n /g, "");

// The calendar itself.
const one = unfold(ics(ev()));
check("a one-off event is in UTC: 3pm New York is 20:00Z", one.includes("DTSTART:20261221T200000Z") && one.includes("DTEND:20261221T204500Z"));
check("method, uid, sequence and status", one.includes("METHOD:REQUEST") && one.includes("UID:uid-1") && one.includes("SEQUENCE:3") && one.includes("STATUS:CONFIRMED"));
check("organizer and guest, the guest asked to reply", one.includes('ORGANIZER;CN="Sam Rivera":mailto:owner@ours.test') && one.includes("PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:guest@gmail.test"));
check("lines end in CRLF", ics(ev()).split("\n").every((l, i, a) => i === a.length - 1 || l.endsWith("\r")));
check("long lines fold at 75 octets", ics(ev({ title: "x".repeat(200) })).split("\r\n").every(l => new TextEncoder().encode(l).length <= 75));
check("folding never splits a character", foldLine("SUMMARY:" + "é".repeat(60)).split("\r\n ").join("") === "SUMMARY:" + "é".repeat(60));
check("text is escaped", icsText("a,b;c\\d\ne") === "a\\,b\\;c\\\\d\\ne");
check("a title can't start a new property", !unfold(ics(ev({ title: "Hi\r\nATTENDEE:mailto:evil@x.test" }))).split("\r\n").some(l => l.startsWith("ATTENDEE:mailto:evil")));
check("all-day uses dates", unfold(ics(ev({ showWithoutTime: true, start: "2026-12-21T00:00:00", duration: "P1D" }))).includes("DTSTART;VALUE=DATE:20261221") && unfold(ics(ev({ showWithoutTime: true, start: "2026-12-21T00:00:00", duration: "P1D" }))).includes("DTEND;VALUE=DATE:20261222"));
const weekly = unfold(ics(ev({ recurrenceRules: [{ "@type": "RecurrenceRule", frequency: "weekly", byDay: [{ "@type": "NDay", day: "mo" }], until: "2027-03-01T23:59:59" }],
  recurrenceOverrides: { "2026-12-28T15:00:00": { excluded: true }, "2027-01-04T15:00:00": { start: "2027-01-04T16:00:00", title: "Moved review" } } })));
check("a series keeps its zone", weekly.includes("DTSTART;TZID=America/New_York:20261221T150000"));
check("the rule, with its end in UTC", weekly.includes("RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270302T045959Z"), weekly.match(/RRULE:[^\r]*/)?.[0]);
check("a deleted occurrence is an EXDATE", weekly.includes("EXDATE;TZID=America/New_York:20261228T150000"));
check("a changed occurrence has its own entry", weekly.includes("RECURRENCE-ID;TZID=America/New_York:20270104T150000") && weekly.includes("DTSTART;TZID=America/New_York:20270104T160000") && weekly.includes("SUMMARY:Moved review"));
const zone = vtimezone("America/New_York", 2026).join("\n");
check("New York's daylight saving: second Sunday of March at 2am", zone.includes("BEGIN:DAYLIGHT\nDTSTART:20260308T020000\nTZOFFSETFROM:-0500\nTZOFFSETTO:-0400\nRRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU"), zone);
check("...back on the first Sunday of November", zone.includes("DTSTART:20261101T020000\nTZOFFSETFROM:-0400\nTZOFFSETTO:-0500\nRRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU"));
check("a zone without daylight saving has one part", vtimezone("Asia/Tokyo", 2026).join("\n").includes("TZOFFSETTO:+0900") && !vtimezone("Asia/Tokyo", 2026).join("\n").includes("DAYLIGHT"));
check("last-Sunday rules for Europe", vtimezone("Europe/Berlin", 2026).join("\n").includes("BYMONTH=3;BYDAY=-1SU") && vtimezone("Europe/Berlin", 2026).join("\n").includes("BYMONTH=10;BYDAY=-1SU"));
const cancel = unfold(ics(ev(), "CANCEL"));
check("a cancellation", cancel.includes("METHOD:CANCEL") && cancel.includes("STATUS:CANCELLED"));

// The email around it.
const mail = buildInviteEmail({ method: "REQUEST", event: ev(), organizer: owner, to: [{ email: "guest@gmail.test" }], sequence: 0, zone: "America/New_York", messageId: "m1@ours.test" });
check("subject as Google writes it", mail.subject === "Invitation: Design review @ Monday, December 21, 2026 · 3pm – 3:45pm (EST)", mail.subject);
check("the calendar is inline with its method, and attached", mail.raw.includes("Content-Type: text/calendar; charset=UTF-8; method=REQUEST") && mail.raw.includes('filename="invite.ics"'));
check("headers end at one blank line", mail.raw.split("\r\n\r\n")[0]!.split("\r\n").every(l => /^[\w-]+: /.test(l)));
check("a title with a line break can't add a header", !buildInviteEmail({ method: "REQUEST", event: ev({ title: "Hi\r\nBcc: evil@x.test" }), organizer: owner, to: [{ email: "g@x.test" }], sequence: 0, zone: "UTC", messageId: "m@x" }).raw.split("\r\n\r\n")[0]!.includes("\r\nBcc:"));
check("non-ASCII subjects are encoded", buildInviteEmail({ method: "REQUEST", event: ev({ title: "Café ☕" }), organizer: owner, to: [{ email: "g@x.test" }], sequence: 0, zone: "UTC", messageId: "m@x" }).raw.includes("Subject: =?UTF-8?B?"));
check("updates and cancellations say so", buildInviteEmail({ method: "REQUEST", update: true, event: ev(), organizer: owner, to: [], sequence: 1, zone: "UTC", messageId: "m" }).subject.startsWith("Updated invitation: ")
  && buildInviteEmail({ method: "CANCEL", event: ev(), organizer: owner, to: [], sequence: 2, zone: "UTC", messageId: "m" }).subject.startsWith("Cancelled: "));

// Who gets what as an event changes.
const kv = new Map<string, string>(), store = { get: (k: string) => kv.get(k) ?? null, set: (k: string, v: string) => void kv.set(k, v) };
const mock = new MockJmapProvider(store);
const cal = new InvitingCalendar(mock, { mail: mock, store, owner, log: () => {} });
// The subject as a reader sees it (RFC 2047 decoded), up to its colon.
const subjectOf = (raw: string) => { const v = /^Subject: (.*)$/m.exec(raw)?.[1] ?? "?"; const w = /^=\?UTF-8\?B\?(.*)\?=$/.exec(v); return (w ? new TextDecoder().decode(Uint8Array.from(atob(w[1]!), c => c.charCodeAt(0))) : v).split(":")[0]; };
const out = () => mock.rawSent.splice(0).map(m => subjectOf(m.raw) + " -> " + m.rcptTo.join(",") + " seq " + (/SEQUENCE:(\d+)/.exec(atob((/method=\w+\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(m.raw)?.[1] ?? "").replace(/\s/g, "")))?.[1] ?? "?"));
const { id: _i, uid: _u, "@type": _t, ...fresh } = ev();
const made = await cal.createEvent(fresh);
{ const o = out(); check("creating with a guest invites them", JSON.stringify(o) === JSON.stringify(["Invitation -> guest@gmail.test seq 0"]), JSON.stringify(o)); }
const fields = (e: CalendarEvent) => ({ title: e.title, description: e.description, start: e.start, timeZone: e.timeZone, duration: e.duration, locations: e.locations, virtualLocations: e.virtualLocations, showWithoutTime: e.showWithoutTime, recurrenceRules: e.recurrenceRules, alerts: e.alerts, recurrenceOverrides: e.recurrenceOverrides });
await cal.updateEvent(made.id, { ...fields(made), alerts: { a: { "@type": "Alert", trigger: { "@type": "OffsetTrigger", offset: "-PT10M" } } } });
check("changing only a reminder sends nothing", out().length === 0);
await cal.updateEvent(made.id, { ...fields(made), title: "Design review (moved)", participants: { ...made.participants, g2: { email: "new@x.test", roles: { attendee: true }, participationStatus: "needs-action" } } });
check("a change updates guests already invited and invites new ones", JSON.stringify(out().sort()) === JSON.stringify(["Invitation -> new@x.test seq 1", "Updated invitation -> guest@gmail.test seq 1"]));
const now = (await mock.getEvent(made.id))!;
await cal.updateEvent(made.id, { ...fields(now), participants: Object.fromEntries(Object.entries(now.participants).filter(([, p]) => p.email !== "guest@gmail.test")) });
check("a removed guest gets a cancellation", JSON.stringify(out().sort()) === JSON.stringify(["Cancelled -> guest@gmail.test seq 2", "Updated invitation -> new@x.test seq 2"]));
await cal.deleteEvent(made.id);
check("deleting cancels it for everyone left", JSON.stringify(out()) === JSON.stringify(["Cancelled -> new@x.test seq 3"]));
const { participants: _p, ...solo } = fresh;
await cal.createEvent({ ...solo, participants: { owner: fresh.participants.owner! } });
check("an event without guests sends nothing", out().length === 0);

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
