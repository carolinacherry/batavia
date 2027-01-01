/**
 * Finds the first date (and time) a message proposes, as Apple Mail's "found an event": "Thursday at 3pm",
 * "Dec 19, 2:30 – 3:15 PM", "tomorrow 10am", "12/19/2026". Dates read against the day the message arrived.
 * Every pattern scans forward without nested repeats, so a hostile message can't make it backtrack.
 */
import { localAt } from "./timezone";

export interface FoundWhen {
  /** Local start, "2026-12-19T15:00", or "2026-12-19T00:00" for a day with no time. */
  start: string;
  allDay: boolean;
  /** From a range such as "3–4:30pm"; one hour when the message gives only a start. */
  minutes: number;
  /** The words it was read from. */
  text: string;
}

const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
// Full weekday names on their own: "sat" and "wed" are also ordinary words.
const WEEKDAY = "(sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
const SHORT_DAY = "(?:sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)\\.?";
const CLOCK = "(noon|midday|(\\d{1,2})(?::(\\d{2}))?\\s?([ap])\\.?m\\.?(?![a-z])|(\\d{1,2}):(\\d{2})(?!\\d))";
const BARE = "(\\d{1,2})(?::(\\d{2}))?";
const DASH = "\\s*(?:-|–|—|to|until|till)\\s*";

const DATE_PATTERNS: { re: RegExp; kind: "relative" | "weekday" | "monthDay" | "dayMonth" | "numeric" | "iso" }[] = [
  { re: new RegExp("\\b(today|tonight|tomorrow)\\b", "i"), kind: "relative" },
  { re: new RegExp("\\b(?:(?:" + WEEKDAY.slice(1, -1) + "|" + SHORT_DAY + "),?\\s+)?" + MONTH + "\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?!\\d)", "i"), kind: "monthDay" },
  { re: new RegExp("\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?" + MONTH + "(?:,?\\s+(\\d{4}))?\\b", "i"), kind: "dayMonth" },
  { re: /\b(\d{4})-(\d{2})-(\d{2})\b/, kind: "iso" },
  { re: /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/, kind: "numeric" },
  { re: new RegExp("\\b(?:(next|this)\\s+)?" + WEEKDAY + "\\b", "i"), kind: "weekday" },
];
// "Monday through Friday", "Mon to Fri": opening hours, not a day anyone is proposing.
const SPAN = "\\s*(?:through|thru|to|until|till|-|–|—)\\s*";
const SPAN_AFTER = new RegExp("^" + SPAN + "(?:" + WEEKDAY.slice(1, -1) + "|" + SHORT_DAY + ")(?![a-z])", "i");
const SPAN_BEFORE = new RegExp("(?:" + WEEKDAY.slice(1, -1) + "|" + SHORT_DAY + ")" + SPAN + "$", "i");
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const pad = (n: number) => String(n).padStart(2, "0");

/** Minutes after midnight from a CLOCK match, or null. A bare 9:30 is read as office hours: 8–11 morning, 1–7 afternoon. */
function clockMinutes(m: RegExpExecArray | string[], at: number): number | null {
  const word = m[at]?.toLowerCase();
  if (word === "noon" || word === "midday") return 720;
  if (m[at + 1] !== undefined) {
    const h = Number(m[at + 1]), min = Number(m[at + 2] ?? 0);
    if (h < 1 || h > 12 || min > 59) return null;
    return (h % 12 + (m[at + 3]!.toLowerCase() === "p" ? 12 : 0)) * 60 + min;
  }
  if (m[at + 4] !== undefined) {
    const h = Number(m[at + 4]), min = Number(m[at + 5]);
    if (h > 23 || min > 59) return null;
    return (h >= 13 || h === 0 ? h : h >= 8 && h <= 11 ? h : h === 12 ? 12 : h + 12) * 60 + min;
  }
  return null;
}

/** A time and optional end right after a date ("at 3pm", ", 2:30 – 4 PM") or right before it ("3pm on"). */
function timeNear(text: string, from: number, to: number): { start: number; end?: number; from: number; to: number; clock24?: number } | null {
  const after = text.slice(to, to + 40);
  // A range whose first time borrows the second's am/pm: "3-4pm", "11:30 – 1pm".
  const range = new RegExp("^\\s*(?:,|at|@|from|from\\s+|,\\s*at)?\\s*" + BARE + DASH + CLOCK, "i").exec(after);
  if (range) {
    const end = clockMinutes(range, 3);
    const h = Number(range[1]), min = Number(range[2] ?? 0);
    if (end !== null && h >= 1 && h <= 23 && min <= 59) {
      let start = h > 12 ? h * 60 + min : (h % 12) * 60 + min + (end >= 720 ? 720 : 0);
      if (start > end) start -= 720; // 11 – 1pm starts at 11am
      if (start >= 0 && start < end) return { start, end, from, to: to + range[0].length };
    }
  }
  const one = new RegExp("^\\s*(?:,|at|@|from)?\\s*(?:at\\s+)?" + CLOCK + "(?:" + DASH + CLOCK + ")?", "i").exec(after);
  if (one) {
    const start = clockMinutes(one, 1), end = one[7] !== undefined ? clockMinutes(one, 7) : null;
    // A time written without am or pm, exactly as given: "01:00 UTC" is one in the morning, not office hours.
    const clock24 = one[5] !== undefined ? Number(one[5]) * 60 + Number(one[6]) : undefined;
    if (start !== null) return { start, end: end !== null && end > start ? end : undefined, from, to: to + one[0].length, clock24 };
  }
  const before = new RegExp(CLOCK + "\\s*(?:on\\s+)?,?\\s*$", "i").exec(text.slice(Math.max(0, from - 20), from));
  if (before) {
    const start = clockMinutes(before, 1);
    if (start !== null) return { start, from: from - (Math.min(20, from) - before.index), to };
  }
  return null;
}

const addDays = (ymd: string, n: number) => new Date(Date.parse(ymd + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const weekdayOf = (ymd: string) => new Date(ymd + "T12:00:00Z").getUTCDay();
const valid = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= 31 && new Date(Date.UTC(y, m - 1, d)).getUTCDate() === d;
/** A month and day with no year: this year, or next year once it is two months past ("Jan 5" read in December). */
const nearestYear = (today: string, m: number, d: number) => {
  const y = Number(today.slice(0, 4));
  const ymd = y + "-" + pad(m) + "-" + pad(d);
  return ymd < addDays(today, -60) ? y + 1 + ymd.slice(4) : ymd;
};

/** The first event-like date in `text`, read against `receivedAt` (an ISO instant) on the clock of `zone`. */
export function findWhen(text: string, receivedAt: string, zone: string): FoundWhen | null {
  const today = localAt(Date.parse(receivedAt), zone).slice(0, 10);
  text = text.slice(0, 20_000);
  const hits = DATE_PATTERNS.flatMap(p => [...text.matchAll(new RegExp(p.re.source, p.re.flags + "g"))].map(m => ({ p, m })))
    .sort((a, b) => a.m.index - b.m.index || b.m[0].length - a.m[0].length);
  for (const { p, m } of hits) {
    const end = m.index + m[0].length;
    // "Monday 12/22": the date that follows says more than the weekday.
    if (p.kind === "weekday" && hits.some(h => h.m.index >= end && h.m.index <= end + 3)) continue;
    if (p.kind === "weekday" && (SPAN_AFTER.test(text.slice(end, end + 24)) || SPAN_BEFORE.test(text.slice(Math.max(0, m.index - 24), m.index)))) continue;
    let day: string | null = null;
    if (p.kind === "relative") day = m[1]!.toLowerCase() === "tomorrow" ? addDays(today, 1) : today;
    else if (p.kind === "weekday") {
      const want = DAYS.indexOf(m[2]!.toLowerCase());
      day = addDays(today, ((want - weekdayOf(today) + 7) % 7) || 7);
    } else if (p.kind === "monthDay" || p.kind === "dayMonth") {
      const [mon, d, y] = p.kind === "monthDay" ? [m[1]!, Number(m[2]), m[3]] : [m[2]!, Number(m[1]), m[3]];
      const month = MONTHS.indexOf(mon.slice(0, 3).toLowerCase()) + 1;
      if (y ? valid(Number(y), month, d) : valid(2028, month, d)) day = y ? y + "-" + pad(month) + "-" + pad(d) : nearestYear(today, month, d);
    } else if (p.kind === "iso") {
      if (valid(Number(m[1]), Number(m[2]), Number(m[3]))) day = m[1] + "-" + m[2] + "-" + m[3];
    } else {
      const mo = Number(m[1]), d = Number(m[2]), y = m[3] ? Number(m[3].length === 2 ? "20" + m[3] : m[3]) : undefined;
      if (y ? valid(y, mo, d) : valid(2028, mo, d)) day = y ? y + "-" + pad(mo) + "-" + pad(d) : nearestYear(today, mo, d);
    }
    if (!day) continue;
    const time = timeNear(text, m.index, m.index + m[0].length);
    // "1/2" with no year and no time is more likely a fraction than a date.
    if (p.kind === "numeric" && !m[3] && !time) continue;
    // "tonight" with no time means the evening.
    const start = time?.start ?? (m[1]?.toLowerCase() === "tonight" ? 19 * 60 : null);
    const span = time ? [time.from, time.to] : [m.index, m.index + m[0].length];
    let local = day + "T" + (start === null ? "00:00" : pad(Math.floor(start / 60)) + ":" + pad(start % 60));
    // "14:17 UTC" is that moment on the reader's own clock.
    if (time && /^\s*\(?(?:UTC|GMT)\b/i.test(text.slice(time.to, time.to + 8))) {
      const utc = time.clock24 ?? time.start;
      local = localAt(Date.parse(day + "T" + pad(Math.floor(utc / 60)) + ":" + pad(utc % 60) + ":00Z"), zone).slice(0, 16);
    }
    // A day before the message arrived is when something happened, not a plan.
    if (local.slice(0, 10) < today) continue;
    return {
      start: local,
      allDay: start === null,
      minutes: time?.end !== undefined ? time.end - time.start : 60,
      text: text.slice(span[0], span[1]).trim(),
    };
  }
  return null;
}

/** The first video-call link in a message (Zoom, Google Meet, Teams, Jitsi, Webex), for the event's place. */
export function findCallLink(text: string): string | null {
  return /https:\/\/(?:[\w-]+\.)?(?:zoom\.us\/[jw]\/|meet\.google\.com\/|teams\.microsoft\.com\/l\/meetup-join\/|meet\.jit\.si\/|[\w-]+\.webex\.com\/)[^\s<>"')\]]+/i.exec(text)?.[0].replace(/[.,;:!?]+$/, "") ?? null;
}
