/**
 * iCalendar for invitations sent by email (iTIP over iMIP: RFC 5545, 5546, 6047), built from the app's JSCalendar
 * events. One-off timed events are written in UTC, which every client reads; repeating events keep their zone, with a
 * VTIMEZONE worked out from the runtime's zone data, so a weekly 9:00 stays 9:00 across daylight saving.
 */
import { addMinutes } from "./recurrence";
import { instantOf, offsetMinutes } from "./timezone";
import type { CalendarEvent, RecurrenceRule } from "./types";

export type InviteMethod = "REQUEST" | "CANCEL";

/** Minutes in a duration such as PT1H30M, P1D or P1W. */
export function durationToMinutes(d: string): number {
  const m = /^-?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:\d+S)?)?$/.exec(d);
  return m ? Number(m[1] ?? 0) * 10080 + Number(m[2] ?? 0) * 1440 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : 0;
}

/** TEXT values: backslash, semicolon, comma and line breaks escaped (RFC 5545 3.3.11). */
export const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
/** A parameter value (CN): quoted, with the characters a quoted value can't hold removed. */
const param = (s: string) => '"' + s.replace(/["\r\n]/g, "") + '"';

/** Lines longer than 75 octets continue on the next line after a space; never splits a UTF-8 character. */
export function foldLine(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = "", size = 0, limit = 75;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > limit) { out.push(cur); cur = ""; size = 0; limit = 74; }
    cur += ch; size += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const pad = (n: number) => String(n).padStart(2, "0");
const utc = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const local = (l: string) => l.slice(0, 19).replace(/[-:]/g, "");
const dateOnly = (l: string) => l.slice(0, 10).replace(/-/g, "");
const offset = (min: number) => (min < 0 ? "-" : "+") + pad(Math.floor(Math.abs(min) / 60)) + pad(Math.abs(min) % 60);

/**
 * A VTIMEZONE for `tz` as it stands in `year`: its daylight-saving changes found from the runtime's zone data, written
 * as yearly rules (second Sunday of March, last Sunday of October, ...). A zone without daylight saving gets one part.
 */
export function vtimezone(tz: string, year: number): string[] {
  const day = 864e5, start = Date.UTC(year, 0, 1);
  const changes: { at: number; from: number; to: number }[] = [];
  let prev = offsetMinutes(start, tz);
  for (let t = start + day; t < Date.UTC(year + 1, 0, 1); t += day) {
    const cur = offsetMinutes(t, tz);
    if (cur === prev) continue;
    let lo = t - day, hi = t; // the change happened in between: narrow it to the minute
    while (hi - lo > 60_000) { const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000; if (offsetMinutes(mid, tz) === prev) lo = mid; else hi = mid; }
    changes.push({ at: hi, from: prev, to: cur });
    prev = cur;
  }
  if (!changes.length) {
    const o = offset(prev);
    return ["BEGIN:VTIMEZONE", "TZID:" + tz, "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:" + o, "TZOFFSETTO:" + o, "END:STANDARD", "END:VTIMEZONE"];
  }
  const parts = changes.map(c => {
    // The wall clock at the moment of change, read with the offset in force before it (02:00 when clocks go forward).
    const wall = new Date(c.at + c.from * 60_000);
    const d = wall.getUTCDate(), month = wall.getUTCMonth() + 1;
    const last = d + 7 > new Date(Date.UTC(year, month, 0)).getUTCDate();
    const byday = (last ? "-1" : String(Math.ceil(d / 7))) + ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][wall.getUTCDay()];
    const kind = c.to > c.from ? "DAYLIGHT" : "STANDARD";
    return ["BEGIN:" + kind, "DTSTART:" + utc(wall.getTime()).slice(0, 15),
      "TZOFFSETFROM:" + offset(c.from), "TZOFFSETTO:" + offset(c.to), "RRULE:FREQ=YEARLY;BYMONTH=" + month + ";BYDAY=" + byday, "END:" + kind];
  });
  return ["BEGIN:VTIMEZONE", "TZID:" + tz, ...parts.flat(), "END:VTIMEZONE"];
}

/** A JSCalendar repeat rule as an RRULE value; a series end is written in UTC (or as a date for all-day events). */
export function rrule(r: RecurrenceRule, tz: string, allDay: boolean): string {
  const parts = ["FREQ=" + r.frequency.toUpperCase()];
  if (r.interval && r.interval > 1) parts.push("INTERVAL=" + r.interval);
  if (r.byDay?.length) parts.push("BYDAY=" + r.byDay.map(b => (b.nthOfPeriod ?? "") + b.day.toUpperCase()).join(","));
  if (r.count !== undefined) parts.push("COUNT=" + r.count);
  else if (r.until) parts.push("UNTIL=" + (allDay ? dateOnly(r.until) : utc(instantOf(r.until.slice(0, 19), tz))));
  return parts.join(";");
}

export interface InviteOptions {
  method: InviteMethod;
  event: CalendarEvent;
  organizer: { name?: string; email: string };
  /** Increases with every update sent, so clients replace the old copy instead of adding a second. */
  sequence: number;
  /** For DTSTAMP; tests pass a fixed time. */
  now?: number;
}

/** The calendar for one invitation (METHOD:REQUEST) or cancellation (METHOD:CANCEL), CRLF lines, folded. */
export function buildIcs(o: InviteOptions): string {
  const ev = o.event, tz = ev.timeZone || "UTC", allDay = !!ev.showWithoutTime;
  const repeating = !!ev.recurrenceRules?.length;
  const minutes = durationToMinutes(ev.duration) || 60;
  const stamp = "DTSTAMP:" + utc(o.now ?? Date.now());
  // Repeating timed events keep their zone so the series follows daylight saving; others are UTC.
  const when = (start: string, len: number, prop: "DTSTART" | "DTEND" | "RECURRENCE-ID" | "EXDATE") => {
    if (allDay) return prop + ";VALUE=DATE:" + dateOnly(prop === "DTEND" ? addMinutes(start.slice(0, 10) + "T00:00:00", Math.max(1440, len)) : start);
    if (repeating) return prop + ";TZID=" + tz + ":" + local(prop === "DTEND" ? addMinutes(start, len) : start);
    return prop + ":" + utc(instantOf(start.slice(0, 19), tz) + (prop === "DTEND" ? len * 60_000 : 0));
  };
  const people = Object.values(ev.participants ?? {});
  const attendees = people.filter(p => !p.roles.owner).map(p =>
    "ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=" + (p.participationStatus ?? "needs-action").toUpperCase() + ";RSVP=TRUE" + (p.name ? ";CN=" + param(p.name) : "") + ":mailto:" + p.email);
  const organizer = "ORGANIZER" + (o.organizer.name ? ";CN=" + param(o.organizer.name) : "") + ":mailto:" + o.organizer.email;
  const place = ev.locations ? Object.values(ev.locations)[0]?.name : undefined;
  const call = ev.virtualLocations ? Object.values(ev.virtualLocations)[0]?.uri : undefined;
  const description = [ev.description, call && "Join the video call: " + call].filter(Boolean).join("\n\n");
  const common = (title: string, desc: string, where?: string) => [
    "SUMMARY:" + icsText(title),
    ...(where ? ["LOCATION:" + icsText(where)] : call ? ["LOCATION:" + icsText(call)] : []),
    ...(desc ? ["DESCRIPTION:" + icsText(desc)] : []),
    ...(call ? ["URL:" + call] : []),
    organizer, ...attendees,
    "SEQUENCE:" + o.sequence, "STATUS:" + (o.method === "CANCEL" ? "CANCELLED" : "CONFIRMED"), "TRANSP:OPAQUE",
  ];

  const series = [
    "BEGIN:VEVENT", "UID:" + ev.uid, stamp,
    when(ev.start, minutes, "DTSTART"), when(ev.start, minutes, "DTEND"),
    ...(ev.recurrenceRules ?? []).map(r => "RRULE:" + rrule(r, tz, allDay)),
    ...Object.entries(ev.recurrenceOverrides ?? {}).filter(([, v]) => v.excluded).map(([id]) => when(id, 0, "EXDATE")),
    ...common(ev.title, description, place),
    "END:VEVENT",
  ];
  // One occurrence changed on its own: its own VEVENT, tied to the series by RECURRENCE-ID.
  const changed = o.method === "CANCEL" ? [] : Object.entries(ev.recurrenceOverrides ?? {}).filter(([, v]) => !v.excluded).flatMap(([id, v]) => {
    const start = typeof v.start === "string" ? v.start : id;
    const len = typeof v.duration === "string" ? durationToMinutes(v.duration) : minutes;
    return ["BEGIN:VEVENT", "UID:" + ev.uid, stamp, when(id, 0, "RECURRENCE-ID"), when(start, len, "DTSTART"), when(start, len, "DTEND"),
      ...common(typeof v.title === "string" ? v.title : ev.title, typeof v.description === "string" ? v.description : description, place), "END:VEVENT"];
  });
  const zone = repeating && !allDay && tz !== "UTC" ? vtimezone(tz, Number(ev.start.slice(0, 4))) : [];
  const lines = ["BEGIN:VCALENDAR", "PRODID:-//Batavia//Invitations//EN", "VERSION:2.0", "CALSCALE:GREGORIAN", "METHOD:" + o.method, ...zone, ...series, ...changed, "END:VCALENDAR"];
  return lines.map(foldLine).join("\r\n") + "\r\n";
}

/** The wall-clock start of an event on the organizer's clock, for the email text ("Saturday, December 19 · 3–3:30pm"). */
export function inviteWhen(ev: CalendarEvent, zone: string): string {
  const minutes = durationToMinutes(ev.duration) || 60;
  const startMs = ev.showWithoutTime ? Date.parse(ev.start.slice(0, 10) + "T12:00:00Z") : instantOf(ev.start.slice(0, 19), ev.timeZone || zone);
  const dayFmt = new Intl.DateTimeFormat("en-US", { timeZone: ev.showWithoutTime ? "UTC" : zone, weekday: "long", month: "long", day: "numeric", year: "numeric" });
  if (ev.showWithoutTime) return dayFmt.format(startMs) + " · All day";
  const t = (ms: number) => new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }).format(ms).replace(":00", "").replace(" AM", "am").replace(" PM", "pm");
  const tzName = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" }).formatToParts(startMs).find(p => p.type === "timeZoneName")?.value ?? zone;
  return dayFmt.format(startMs) + " · " + t(startMs) + " – " + t(startMs + minutes * 60_000) + " (" + tzName + ")";
}

