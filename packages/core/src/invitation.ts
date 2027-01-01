/**
 * An invitation someone else sent (iTIP REQUEST or CANCEL by email), read into the app's terms so the owner can answer
 * it: Google writes UTC times, Outlook Windows zone names with a VTIMEZONE, Apple IANA names; all-day events are dates.
 */
import { calendarPart, edgeVouches, senderOf } from "./calendar-reply";
import { durationToMinutes } from "./ics";
import { addMinutes, minutesBetween } from "./recurrence";
import { instantOf, isTimeZone, localAt } from "./timezone";
import type { RecurrenceRule } from "./types";

export type InvitationStatus = "accepted" | "declined" | "tentative" | "needs-action";
export interface Invitation {
  method: "REQUEST" | "CANCEL";
  uid: string;
  sequence: number;
  title: string;
  /** Local date-time on timeZone's clock ("2026-12-21T15:00:00"); midnight for all-day. */
  start: string;
  timeZone: string;
  allDay: boolean;
  minutes: number;
  location?: string;
  description?: string;
  organizer: { name?: string; email: string };
  attendees: { name?: string; email: string; status: InvitationStatus }[];
  recurrenceRules?: RecurrenceRule[];
}

/** The Windows zone names Outlook writes, for the zones people meet in most. Anything else falls back to the owner's zone. */
const WINDOWS_ZONES: Record<string, string> = {
  "Eastern Standard Time": "America/New_York", "Central Standard Time": "America/Chicago", "Mountain Standard Time": "America/Denver",
  "US Mountain Standard Time": "America/Phoenix", "Pacific Standard Time": "America/Los_Angeles", "Alaskan Standard Time": "America/Anchorage",
  "Hawaiian Standard Time": "Pacific/Honolulu", "GMT Standard Time": "Europe/London", "W. Europe Standard Time": "Europe/Berlin",
  "Romance Standard Time": "Europe/Paris", "Central Europe Standard Time": "Europe/Budapest", "E. Europe Standard Time": "Europe/Bucharest",
  "India Standard Time": "Asia/Kolkata", "China Standard Time": "Asia/Shanghai", "Tokyo Standard Time": "Asia/Tokyo",
  "Korea Standard Time": "Asia/Seoul", "Singapore Standard Time": "Asia/Singapore", "AUS Eastern Standard Time": "Australia/Sydney",
  "UTC": "UTC", "Coordinated Universal Time": "UTC",
};

interface Prop { name: string; params: Record<string, string>; value: string }

/** One content line: NAME;PARAM=a;PARAM="b:c":value. Quoted parameter values may hold : and ;. */
function parseLine(line: string): Prop | null {
  let i = 0, inQuote = false;
  for (; i < line.length; i++) { const c = line[i]; if (c === '"') inQuote = !inQuote; else if (c === ":" && !inQuote) break; }
  if (i >= line.length) return null;
  const head = line.slice(0, i), value = line.slice(i + 1);
  const parts: string[] = []; let cur = ""; inQuote = false;
  for (const c of head) { if (c === '"') inQuote = !inQuote; if (c === ";" && !inQuote) { parts.push(cur); cur = ""; } else cur += c; }
  parts.push(cur);
  const params: Record<string, string> = {};
  for (const p of parts.slice(1)) { const eq = p.indexOf("="); if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, ""); }
  return { name: parts[0]!.toUpperCase(), params, value };
}

const unescape = (v: string) => v.replace(/\\[nN]/g, "\n").replace(/\\([,;\\])/g, "$1");
const mailto = (v: string) => v.replace(/^mailto:/i, "").trim().toLowerCase();
const STATUS: Record<string, InvitationStatus> = { ACCEPTED: "accepted", DECLINED: "declined", TENTATIVE: "tentative", "NEEDS-ACTION": "needs-action" };

/** A DTSTART/DTEND value as a local date-time and its zone; UTC and floating times land on the owner's clock. */
function dateTime(p: Prop, ownerZone: string): { local: string; zone: string; date: boolean } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(p.value.trim());
  if (!m) return null;
  const [, y, mo, d, h = "00", mi = "00", s = "00", z] = m;
  const local = y + "-" + mo + "-" + d + "T" + h + ":" + mi + ":" + s;
  if (p.params.VALUE === "DATE" || m[4] === undefined) return { local: y + "-" + mo + "-" + d + "T00:00:00", zone: ownerZone, date: true };
  if (z) return { local: localAt(Date.parse(local + "Z"), ownerZone), zone: ownerZone, date: false };
  const tzid = p.params.TZID?.replace(/^\//, "");
  const zone = tzid && isTimeZone(tzid) ? tzid : tzid && WINDOWS_ZONES[tzid] ? WINDOWS_ZONES[tzid]! : ownerZone;
  return { local, zone, date: false };
}

/** An RRULE value as the JSCalendar rule the app uses; parts the app can't show are dropped. */
function rule(value: string, zone: string, ownerZone: string): RecurrenceRule | null {
  const kv = Object.fromEntries(value.split(";").map(x => x.split("=") as [string, string]));
  const freq = kv.FREQ?.toLowerCase();
  if (!freq || !["daily", "weekly", "monthly", "yearly"].includes(freq)) return null;
  const r: RecurrenceRule = { "@type": "RecurrenceRule", frequency: freq as RecurrenceRule["frequency"] };
  if (kv.INTERVAL && Number(kv.INTERVAL) > 1) r.interval = Number(kv.INTERVAL);
  if (kv.COUNT) r.count = Number(kv.COUNT);
  if (kv.BYDAY) r.byDay = kv.BYDAY.split(",").flatMap(b => { const bm = /^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/.exec(b); return bm ? [{ "@type": "NDay" as const, day: bm[2]!.toLowerCase() as "mo", ...(bm[1] ? { nthOfPeriod: Number(bm[1]) } : {}) }] : []; });
  if (kv.UNTIL) { const u = dateTime({ name: "UNTIL", params: {}, value: kv.UNTIL }, ownerZone); if (u) r.until = u.date ? u.local.slice(0, 10) + "T23:59:59" : u.zone === zone ? u.local : localAt(Date.parse(kv.UNTIL.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, "$1-$2-$3T$4:$5:$6Z")), zone); }
  return r;
}

/**
 * The invitation in a raw message (METHOD:REQUEST or CANCEL), or null. Reads the main event, not single changed
 * occurrences (RECURRENCE-ID). Times outside a known zone are read on `ownerZone`'s clock.
 */
export function readInvitation(raw: string, ownerZone: string): Invitation | null {
  const ics = calendarPart(raw);
  if (!ics) return null;
  const lines = ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  const method = lines.find(l => /^METHOD:/i.test(l))?.slice(7).trim().toUpperCase();
  if (method !== "REQUEST" && method !== "CANCEL") return null;
  // The first VEVENT that isn't a single changed occurrence.
  let props: Prop[] = [], inEvent = false, isOverride = false;
  for (const line of lines) {
    if (/^BEGIN:VEVENT$/i.test(line)) { inEvent = true; isOverride = false; props = []; continue; }
    if (/^END:VEVENT$/i.test(line)) { if (!isOverride) break; inEvent = false; continue; }
    if (!inEvent) continue;
    const p = parseLine(line);
    if (!p) continue;
    if (p.name === "RECURRENCE-ID") isOverride = true;
    props.push(p);
  }
  if (!props.length || isOverride) return null;
  const one = (name: string) => props.find(p => p.name === name);
  const uid = one("UID")?.value.trim();
  const startP = one("DTSTART");
  const organizerP = one("ORGANIZER");
  if (!uid || !startP || !organizerP) return null;
  const start = dateTime(startP, ownerZone);
  if (!start) return null;
  const endP = one("DTEND");
  const end = endP ? dateTime(endP, ownerZone) : null;
  const minutes = end
    ? Math.max(start.date ? 1440 : 1, start.date ? minutesBetween(start.local, end.local) : Math.round((instantOf(end.local, end.zone) - instantOf(start.local, start.zone)) / 60_000))
    : one("DURATION") ? durationToMinutes(one("DURATION")!.value) || 60 : start.date ? 1440 : 60;
  const rules = props.filter(p => p.name === "RRULE").flatMap(p => { const r = rule(p.value, start.zone, ownerZone); return r ? [r] : []; });
  return {
    method, uid, sequence: Number(one("SEQUENCE")?.value ?? 0) || 0,
    title: unescape(one("SUMMARY")?.value ?? "(No title)"),
    start: start.local, timeZone: start.zone, allDay: start.date, minutes,
    location: one("LOCATION") ? unescape(one("LOCATION")!.value) || undefined : undefined,
    description: one("DESCRIPTION") ? unescape(one("DESCRIPTION")!.value) || undefined : undefined,
    organizer: { name: organizerP.params.CN, email: mailto(organizerP.value) },
    attendees: props.filter(p => p.name === "ATTENDEE").map(p => ({ name: p.params.CN, email: mailto(p.value), status: STATUS[(p.params.PARTSTAT ?? "").toUpperCase()] ?? "needs-action" })),
    ...(rules.length ? { recurrenceRules: rules } : {}),
  };
}

/**
 * A cancellation the organizer really sent: the edge passed DMARC for the sender, and the sender is the event's
 * organizer. Only these remove an event on arrival; anyone can write CANCEL into an email.
 */
export function readCancellation(raw: string): { uid: string; sequence: number; title: string; organizer: string } | null {
  if (!edgeVouches(raw)) return null;
  const inv = readInvitation(raw, "UTC");
  if (!inv || inv.method !== "CANCEL") return null;
  const from = senderOf(raw);
  return from && from === inv.organizer.email ? { uid: inv.uid, sequence: inv.sequence, title: inv.title, organizer: from } : null;
}

/** The end of an invitation as a local date-time, for display. */
export const invitationEnd = (i: Invitation) => addMinutes(i.start, i.minutes);
