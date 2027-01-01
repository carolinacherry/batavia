/** Local date-times ("2026-12-17T10:00:00", no offset) moved between IANA time zones with Intl, no library. */

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatter = (tz: string) => {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(tz, f);
  }
  return f;
};
const pad = (n: number) => String(n).padStart(2, "0");

/** Is this an IANA zone the runtime knows? */
export function isTimeZone(tz: string): boolean {
  try { formatter(tz); return true; } catch { return false; }
}

/** The wall clock in `tz` at an instant, as a local date-time. */
export function localAt(ms: number, tz: string): string {
  const p = Object.fromEntries(formatter(tz).formatToParts(new Date(ms)).map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

/** Minutes `tz` is ahead of UTC at an instant (New York in winter: -300). */
export function offsetMinutes(ms: number, tz: string): number {
  const wall = localAt(ms, tz);
  return Math.round((Date.parse(wall + "Z") - Math.floor(ms / 1000) * 1000) / 60000);
}

/**
 * The instant a wall-clock time in `tz` names. A time skipped by a spring-forward gap lands an hour later, and one that
 * happens twice in the autumn takes the first, as calendars do.
 */
export function instantOf(local: string, tz: string): number {
  const wall = local.length === 16 ? local + ":00" : local;
  const asUtc = Date.parse(wall + "Z");
  // The offsets a day either side cover any transition near this time; try the earlier one first.
  const before = asUtc - offsetMinutes(asUtc - 864e5, tz) * 60000;
  const after = asUtc - offsetMinutes(asUtc + 864e5, tz) * 60000;
  for (const ms of [Math.min(before, after), Math.max(before, after)]) if (localAt(ms, tz) === wall) return ms;
  // A time the clocks skip: read it with the offset from before the change, which moves it forward by the gap.
  return before;
}

/** A wall-clock time in one zone, as the wall clock in another: 10:00 in Tokyo is 20:00 the evening before in New York. */
export function convertLocal(local: string, from: string, to: string): string {
  if (from === to) return local.length === 16 ? local + ":00" : local;
  return localAt(instantOf(local, from), to);
}

/** "(GMT-05:00) New York", as Google Calendar lists zones; the offset is the one in force at `at`. */
export function zoneLabel(tz: string, at = Date.now()): string {
  const m = offsetMinutes(at, tz), sign = m < 0 ? "-" : "+", a = Math.abs(m);
  const city = tz.split("/").pop()!.replace(/_/g, " ");
  return "(GMT" + sign + pad(Math.floor(a / 60)) + ":" + pad(a % 60) + ") " + (tz === "UTC" ? "Coordinated Universal Time" : city);
}
