import { convertLocal } from "./timezone";
import type { CalendarEvent, EventOverride, OverridableField, RecurrenceRule } from "./types";

/** The repeat choices the app offers, as in Google Calendar's menu. */
export type RepeatPreset = "none" | "daily" | "weekly" | "monthly" | "yearly" | "weekdays";
export type WeekDay = "mo" | "tu" | "we" | "th" | "fr" | "sa" | "su";
/** Google Calendar's Custom repeat: every n days, weeks, months or years, which days, and when it ends. */
export interface CustomRepeat {
  frequency: "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  /** Weekly: the days it falls on. */
  days?: WeekDay[];
  /** Monthly: on the same date ("day") or the same weekday of the month ("nth"). */
  monthly?: "day" | "nth";
  /** Ends on this date (YYYY-MM-DD), or after this many occurrences; neither means never. */
  until?: string;
  count?: number;
}

const DAYS = ["su", "mo", "tu", "we", "th", "fr", "sa"] as const;
const DAY_MS = 864e5;
/** A local date (YYYY-MM-DD) as a UTC-noon timestamp, so day arithmetic never trips on daylight saving. */
const dayOf = (ymd: string) => Date.parse(ymd.slice(0, 10) + "T12:00:00Z");
const ymdOf = (t: number) => new Date(t).toISOString().slice(0, 10);
const parts = (t: number) => { const d = new Date(t); return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), wd: d.getUTCDay() }; };
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
/** Which week of its month a day falls in (1 to 5), and whether it is the last such weekday. */
const nthOf = (d: number) => Math.ceil(d / 7);

/** The JSCalendar rules for a preset, anchored on the event's start (local date-time). */
export function rulesFor(preset: RepeatPreset, start: string): RecurrenceRule[] | undefined {
  const p = parts(dayOf(start));
  const day = DAYS[p.wd]!;
  switch (preset) {
    case "none": return undefined;
    case "daily": return [{ "@type": "RecurrenceRule", frequency: "daily" }];
    case "weekly": return [{ "@type": "RecurrenceRule", frequency: "weekly", byDay: [{ "@type": "NDay", day }] }];
    case "monthly": {
      // As Google does: the fifth Thursday of a month is "the last Thursday", so it lands every month.
      const n = nthOf(p.d);
      return [{ "@type": "RecurrenceRule", frequency: "monthly", byDay: [{ "@type": "NDay", day, nthOfPeriod: n === 5 ? -1 : n }] }];
    }
    case "yearly": return [{ "@type": "RecurrenceRule", frequency: "yearly" }];
    case "weekdays": return [{ "@type": "RecurrenceRule", frequency: "weekly", byDay: (["mo", "tu", "we", "th", "fr"] as const).map(d => ({ "@type": "NDay" as const, day: d })) }];
  }
}

/** The JSCalendar rule for a custom repeat, anchored on the event's start. */
export function customRules(c: CustomRepeat, start: string): RecurrenceRule[] {
  const p = parts(dayOf(start)), n = nthOf(p.d);
  const rule: RecurrenceRule = { "@type": "RecurrenceRule", frequency: c.frequency };
  if (c.interval > 1) rule.interval = c.interval;
  if (c.frequency === "weekly") rule.byDay = (c.days?.length ? c.days : [DAYS[p.wd]!]).map(day => ({ "@type": "NDay", day }));
  if (c.frequency === "monthly" && c.monthly === "nth") rule.byDay = [{ "@type": "NDay", day: DAYS[p.wd]!, nthOfPeriod: n === 5 ? -1 : n }];
  if (c.until) rule.until = c.until + "T23:59:59";
  else if (c.count) rule.count = c.count;
  return [rule];
}

/** A stored rule as a custom repeat, for the Custom panel; undefined when it is beyond what the panel can show. */
export function customOf(rules: RecurrenceRule[] | undefined): CustomRepeat | undefined {
  const r = rules?.length === 1 ? rules[0]! : undefined;
  if (!r || !["daily", "weekly", "monthly", "yearly"].includes(r.frequency)) return undefined;
  const c: CustomRepeat = { frequency: r.frequency as CustomRepeat["frequency"], interval: r.interval ?? 1 };
  if (r.frequency === "weekly") c.days = (r.byDay ?? []).map(b => b.day);
  if (r.frequency === "monthly") c.monthly = r.byDay?.length ? "nth" : "day";
  if (r.until) c.until = r.until.slice(0, 10);
  if (r.count) c.count = r.count;
  return c;
}

const DAY_NAMES: Record<WeekDay, string> = { mo: "Monday", tu: "Tuesday", we: "Wednesday", th: "Thursday", fr: "Friday", sa: "Saturday", su: "Sunday" };
/** A custom repeat in words, as Google writes it: "Every 2 weeks on Monday, Wednesday, 10 times". */
export function describeCustom(c: CustomRepeat, start: string): string {
  const unit = { daily: "day", weekly: "week", monthly: "month", yearly: "year" }[c.frequency];
  let text = c.interval > 1 ? "Every " + c.interval + " " + unit + "s" : { daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Annually" }[c.frequency];
  const t = dayOf(start), p = parts(t);
  if (c.frequency === "weekly") {
    const order: WeekDay[] = ["mo", "tu", "we", "th", "fr", "sa", "su"];
    const days = order.filter(d => (c.days?.length ? c.days : [DAYS[p.wd]!]).includes(d));
    text += " on " + (days.length === 5 && !days.includes("sa") && !days.includes("su") ? "weekdays" : days.length === 7 ? "every day" : days.map(d => DAY_NAMES[d]).join(", "));
  }
  if (c.frequency === "monthly") text += c.monthly === "nth" ? " on the " + ["first", "second", "third", "fourth", "last"][Math.min(nthOf(p.d), 5) - 1] + " " + new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(t) : " on day " + p.d;
  if (c.frequency === "yearly") text += " on " + new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" }).format(t);
  if (c.until) text += ", until " + new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(dayOf(c.until));
  else if (c.count) text += ", " + c.count + (c.count === 1 ? " time" : " times");
  return text;
}

/** The preset a stored rule matches, or "custom" for anything the menu does not offer (kept as it is). */
export function presetOf(rules: RecurrenceRule[] | undefined, start: string): RepeatPreset | "custom" {
  if (!rules?.length) return "none";
  const want = JSON.stringify(rules.map(normal));
  for (const p of ["daily", "weekly", "monthly", "yearly", "weekdays"] as const) if (JSON.stringify(rulesFor(p, start)!.map(normal)) === want) return p;
  return "custom";
}
const normal = (r: RecurrenceRule) => ({ f: r.frequency, i: r.interval ?? 1, d: (r.byDay ?? []).map(b => b.day + ":" + (b.nthOfPeriod ?? "")).sort().join(","), c: r.count ?? null, u: r.until ?? null });

/** The words Google Calendar uses for a preset on a given start: "Weekly on Thursday", "Monthly on the third Thursday". */
export function presetLabel(preset: RepeatPreset | "custom", start: string): string {
  const t = dayOf(start), p = parts(t);
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(t);
  const ordinal = ["first", "second", "third", "fourth", "last"][Math.min(nthOf(p.d), 5) - 1];
  switch (preset) {
    case "none": return "Does not repeat";
    case "daily": return "Daily";
    case "weekly": return "Weekly on " + weekday;
    case "monthly": return "Monthly on the " + ordinal + " " + weekday;
    case "yearly": return "Annually on " + new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" }).format(t);
    case "weekdays": return "Every weekday (Monday to Friday)";
    case "custom": return "Custom";
  }
}

/** Does `t` (a day) match one rule, counted from the series' first day `t0`? */
function matches(r: RecurrenceRule, t0: number, t: number): boolean {
  const a = parts(t0), b = parts(t), every = r.interval ?? 1;
  const byDay = r.byDay?.length ? r.byDay : undefined;
  switch (r.frequency) {
    case "daily": return Math.round((t - t0) / DAY_MS) % every === 0 && (!byDay || byDay.some(x => x.day === DAYS[b.wd]));
    case "weekly": {
      // Weeks counted Monday to Sunday, as calendars show them.
      const monday = (x: number) => x - ((parts(x).wd + 6) % 7) * DAY_MS;
      if (Math.round((monday(t) - monday(t0)) / (7 * DAY_MS)) % every !== 0) return false;
      return byDay ? byDay.some(x => x.day === DAYS[b.wd]) : b.wd === a.wd;
    }
    case "monthly": {
      if (((b.y - a.y) * 12 + b.m - a.m) % every !== 0) return false;
      if (!byDay) return b.d === a.d;
      return byDay.some(x => x.day === DAYS[b.wd] && (x.nthOfPeriod === undefined || (x.nthOfPeriod > 0 ? nthOf(b.d) === x.nthOfPeriod : b.d + 7 > daysInMonth(b.y, b.m))));
    }
    case "yearly": return (b.y - a.y) % every === 0 && b.m === a.m && b.d === a.d;
    default: return false;
  }
}

/**
 * The starts a series gives its occurrences, in order, up to (not including) `to`, counting from its first: these are
 * the recurrence ids. Deleted occurrences are included, since they still count toward a rule's count.
 */
function* recurrenceIds(ev: CalendarEvent, to: string): Generator<string> {
  const rules = ev.recurrenceRules;
  if (!rules?.length) { if (ev.start < to) yield ev.start; return; }
  const time = ev.start.slice(10);
  const t0 = dayOf(ev.start), end = dayOf(to);
  let seen = 0;
  // Walk day by day from the first occurrence; counts need every earlier occurrence. Capped at 30 years of days.
  for (let t = t0, i = 0; t <= end && i < 366 * 30; t += DAY_MS, i++) {
    const hit = t === t0 || rules.some(r => matches(r, t0, t));
    if (!hit) continue;
    if (rules.some(r => r.count !== undefined && seen >= r.count)) return;
    const id = ymdOf(t) + time;
    if (rules.some(r => r.until !== undefined && id > r.until)) return;
    if (id >= to) return;
    seen++;
    yield id;
  }
}

/** An occurrence with its override laid over the series: null clears a property, paths into a property are skipped. */
function occurrence(ev: CalendarEvent, id: string): CalendarEvent | null {
  const o = ev.recurrenceOverrides?.[id];
  if (o?.excluded) return null;
  const out: Record<string, unknown> = { ...ev, start: id, seriesStart: ev.start, recurrenceId: id };
  for (const [k, v] of Object.entries(o ?? {})) {
    if (k.includes("/") || k === "excluded") continue;
    if (v === null) delete out[k]; else out[k] = v;
  }
  return out as unknown as CalendarEvent;
}

/**
 * The occurrences of an event whose start falls in [from, to), with each occurrence's own changes applied and deleted
 * ones left out. An occurrence moved into the range from up to a week later is still found.
 */
export function expand(ev: CalendarEvent, from: string, to: string): CalendarEvent[] {
  if (!ev.recurrenceRules?.length) return ev.start >= from && ev.start < to ? [ev] : [];
  const out: CalendarEvent[] = [];
  const reach = ev.recurrenceOverrides ? new Date(Date.parse(to + "Z") + 7 * DAY_MS).toISOString().slice(0, 19) : to;
  for (const id of recurrenceIds(ev, reach)) {
    const occ = occurrence(ev, id);
    if (occ && occ.start >= from && occ.start < to) out.push(occ);
  }
  return out;
}

/** A local date-time moved by some minutes, and the minutes between two of them. */
export const addMinutes = (local: string, minutes: number) => new Date(Date.parse(local.slice(0, 19) + "Z") + minutes * 60_000).toISOString().slice(0, 19);
export const minutesBetween = (a: string, b: string) => Math.round((Date.parse(b.slice(0, 19) + "Z") - Date.parse(a.slice(0, 19) + "Z")) / 60_000);

const OVERRIDABLE: OverridableField[] = ["title", "description", "start", "timeZone", "duration", "locations", "virtualLocations", "alerts", "showWithoutTime"];
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * "This event": the series' overrides with occurrence `id` set to what differs between `next` and the series (its
 * start against `id`). Nothing differing removes the override, so the occurrence follows the series again.
 */
export function overrideOne(series: CalendarEvent, id: string, next: Partial<Record<OverridableField, unknown>>): Record<string, EventOverride> {
  const o: EventOverride = {};
  for (const k of OVERRIDABLE) {
    const was = k === "start" ? id : series[k as keyof CalendarEvent];
    if (k in next && !same(next[k], was)) o[k] = next[k] ?? null;
  }
  const rest = { ...series.recurrenceOverrides };
  if (Object.keys(o).length) rest[id] = o; else delete rest[id];
  return rest;
}

/** "This event" deleted: the occurrence stays in the series' count but is not shown. */
export const excludeOne = (series: CalendarEvent, id: string): Record<string, EventOverride> => ({ ...series.recurrenceOverrides, [id]: { excluded: true } });

/**
 * "All events" changed from an occurrence: the series moves by as much as that occurrence did, and so do the keys of
 * its overrides, so a deleted or changed occurrence stays with the same meeting.
 */
export function shiftSeries(series: CalendarEvent, id: string, newStart: string): { start: string; recurrenceOverrides?: Record<string, EventOverride> } {
  const by = minutesBetween(id, newStart);
  const start = addMinutes(series.start, by);
  if (!series.recurrenceOverrides || !by) return { start, recurrenceOverrides: series.recurrenceOverrides };
  return { start, recurrenceOverrides: Object.fromEntries(Object.entries(series.recurrenceOverrides).map(([k, v]) => [addMinutes(k, by), v])) };
}

/**
 * "This and following": the series ends the day before occurrence `id` (a series has one occurrence a day at most, and
 * the rule then reads "until" its real last day), keeping only the overrides before it, and the
 * count left for a new series from `id` on (undefined when the rule has no count).
 */
export function endBefore(series: CalendarEvent, id: string): { rules: RecurrenceRule[]; recurrenceOverrides?: Record<string, EventOverride>; remaining?: number } {
  let before = 0;
  for (const _ of recurrenceIds(series, id)) before++;
  const total = series.recurrenceRules?.find(r => r.count !== undefined)?.count;
  const rules = (series.recurrenceRules ?? []).map(r => { const { count: _c, ...rest } = r; return { ...rest, until: ymdOf(dayOf(id) - DAY_MS) + "T23:59:59" }; });
  const kept = Object.fromEntries(Object.entries(series.recurrenceOverrides ?? {}).filter(([k]) => k < id));
  return { rules, recurrenceOverrides: Object.keys(kept).length ? kept : undefined, remaining: total !== undefined ? Math.max(total - before, 0) : undefined };
}

/** The overrides from occurrence `id` on, for the new series "This and following" starts there; moved with its start. */
export function overridesFrom(series: CalendarEvent, id: string, newStart: string): Record<string, EventOverride> | undefined {
  const by = minutesBetween(id, newStart);
  const later = Object.entries(series.recurrenceOverrides ?? {}).filter(([k]) => k > id).map(([k, v]) => [addMinutes(k, by), v] as const);
  return later.length ? Object.fromEntries(later) : undefined;
}

/**
 * The occurrences of an event that start in [from, to) on `zone`'s clock. An event kept in another zone is repeated on
 * its own clock, then each occurrence is moved to `zone` (keeping its own start as zonedStart). All-day events float:
 * they keep their date wherever they are seen.
 */
export function occurrencesIn(ev: CalendarEvent, from: string, to: string, zone: string): CalendarEvent[] {
  if (ev.showWithoutTime || !ev.timeZone || ev.timeZone === zone) return expand(ev, from, to);
  const day = 864e5, shift = (local: string, by: number) => new Date(Date.parse(local + "Z") + by).toISOString().slice(0, 19);
  return expand(ev, shift(from, -day), shift(to, day))
    .map(o => ({ ...o, zonedStart: o.start, start: convertLocal(o.start, ev.timeZone, zone) }))
    .filter(o => o.start >= from && o.start < to);
}
