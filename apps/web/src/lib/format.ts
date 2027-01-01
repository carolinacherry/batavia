/** The owner's time zone. The browser's until the server sends its own, which differs when the owner opens the app on a phone abroad. */
export let TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
export const setTimeZone = (zone: string) => { TZ = zone; };
const dayKey = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

export function listTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (dayKey(d) === dayKey(now)) return new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(d);
  const days = (now.getTime() - d.getTime()) / 86_400_000;
  if (days < 6) return new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(d);
  return new Intl.DateTimeFormat("en-US", { timeZone: TZ, month: "short", day: "numeric" }).format(d);
}
export const fullTime = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
export const clock = (iso: string) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(new Date(iso));

/** JSCalendar local start ("2026-12-16T09:30:00") to minutes after midnight. */
export const localMinutes = (start: string) => Number(start.slice(11, 13)) * 60 + Number(start.slice(14, 16));
export const durationMinutes = (d: string) => { const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/.exec(d); return m && (m[1] || m[2] || m[3]) ? Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) : 30; };
export function hhmm(minutes: number) {
  minutes = ((minutes % 1440) + 1440) % 1440;
  const h = Math.floor(minutes / 60), m = minutes % 60, ap = h >= 12 ? "PM" : "AM", h12 = h % 12 || 12;
  return h12 + (m ? ":" + String(m).padStart(2, "0") : "") + " " + ap;
}
export function eventWhen(start: string, minutes: number) {
  const d = new Date(start.slice(0, 10) + "T12:00:00Z");
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "long", day: "numeric" }).format(d);
  const s = localMinutes(start);
  return day + ", " + hhmm(s) + " to " + hhmm(s + minutes);
}
export const nowInZone = () => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date());
  const g = (t: string) => p.find(x => x.type === t)?.value ?? "00";
  return { date: g("year") + "-" + g("month") + "-" + g("day"), minutes: Number(g("hour")) % 24 * 60 + Number(g("minute")) };
};
