import { useState } from "react";
import { CalendarDays } from "lucide-react";
import { Calendar } from "@/components/arc/calendar/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { describeCustom, type CustomRepeat, type WeekDay } from "@batavia/core/recurrence";
import styles from "./calendar.module.css";

const UNITS = { daily: ["day", "days"], weekly: ["week", "weeks"], monthly: ["month", "months"], yearly: ["year", "years"] } as const;
const WEEK: { day: WeekDay; letter: string; name: string }[] = [
  { day: "su", letter: "S", name: "Sunday" }, { day: "mo", letter: "M", name: "Monday" }, { day: "tu", letter: "T", name: "Tuesday" },
  { day: "we", letter: "W", name: "Wednesday" }, { day: "th", letter: "T", name: "Thursday" }, { day: "fr", letter: "F", name: "Friday" }, { day: "sa", letter: "S", name: "Saturday" },
];
const CODES: WeekDay[] = ["su", "mo", "tu", "we", "th", "fr", "sa"];
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());

/** The weekday of a local start (YYYY-MM-DD...), as a rule's day code. */
export const dayCode = (start: string) => CODES[new Date(start.slice(0, 10) + "T12:00:00Z").getUTCDay()]!;

/** Google Calendar's Custom repeat, inline: every n units, on which days, and when it ends. */
export function CustomRepeatPanel({ value, start, onChange }: { value: CustomRepeat; start: string; onChange: (next: CustomRepeat) => void }) {
  const set = (patch: Partial<CustomRepeat>) => onChange({ ...value, ...patch });
  const [dateOpen, setDateOpen] = useState(false);
  const days = value.days?.length ? value.days : [dayCode(start)];
  const ends = value.until ? "on" : value.count ? "after" : "never";
  const monthly = (m: "day" | "nth") => describeCustom({ frequency: "monthly", interval: 1, monthly: m }, start);

  return (
    <div className={styles.customRepeat} role="group" aria-label="Custom repeat">
      <div className={styles.customMain}>
      <div className={styles.customLine}>
        <span className={styles.customLabel}>Repeat every</span>
        <input className={styles.customNumber} type="number" min={1} max={99} value={value.interval} aria-label="Repeat every"
          onChange={e => set({ interval: Math.max(1, Math.min(99, Number(e.target.value) || 1)) })} />
        <div className={styles.eventLength}>
          <DropdownMenu align="start" label={UNITS[value.frequency][value.interval > 1 ? 1 : 0]}
            items={(Object.keys(UNITS) as CustomRepeat["frequency"][]).map(f => ({ label: UNITS[f][value.interval > 1 ? 1 : 0], onSelect: () => set({ frequency: f, days: f === "weekly" ? days : undefined, monthly: f === "monthly" ? value.monthly ?? "day" : undefined }) }))} />
        </div>
      </div>

      {value.frequency === "weekly" && (
        <div className={styles.customLine}>
          <span className={styles.customLabel}>Repeat on</span>
          <div className={styles.weekDays}>
            {WEEK.map(w => {
              const on = days.includes(w.day);
              return (
                <button key={w.day} type="button" className={styles.weekDay} aria-pressed={on} aria-label={w.name}
                  onClick={() => { const next = on ? days.filter(d => d !== w.day) : [...days, w.day]; if (next.length) set({ days: next }); }}>{w.letter}</button>
              );
            })}
          </div>
        </div>
      )}

      {value.frequency === "monthly" && (
        <div className={styles.customLine}>
          <div className={styles.eventLength}>
            <DropdownMenu align="start" label={monthly(value.monthly ?? "day")}
              items={(["day", "nth"] as const).map(m => ({ label: monthly(m), onSelect: () => set({ monthly: m }) }))} />
          </div>
        </div>
      )}

      </div>
      <div className={styles.customEnds} role="radiogroup" aria-label="Ends">
        <span className={styles.customLabel}>Ends</span>
        <label className={styles.endsOption}>
          <input type="radio" name="ends" checked={ends === "never"} onChange={() => set({ until: undefined, count: undefined })} />Never
        </label>
        <label className={styles.endsOption}>
          <input type="radio" name="ends" checked={ends === "on"} onChange={() => set({ until: value.until ?? ymd(new Date(Date.parse(start.slice(0, 10) + "T12:00:00") + 30 * 864e5)), count: undefined })} />On
          {/* A popover drawn over the page, so the dialog's edges never clip the calendar. */}
          <Popover open={dateOpen} onOpenChange={setDateOpen}>
            <PopoverTrigger asChild>
              <button type="button" className={styles.endsDate} data-off={ends !== "on" || undefined} aria-label="Ends on">
                <CalendarDays size={15} strokeWidth={1.75} aria-hidden="true" />
                {value.until ? new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" }).format(new Date(value.until + "T12:00:00")) : "Pick a date"}
              </button>
            </PopoverTrigger>
            <PopoverContent className={styles.endsPop} align="start">
              <Calendar value={value.until ? new Date(value.until + "T12:00:00") : undefined} locale="en-US"
                onChange={d => { if (d) { set({ until: ymd(d), count: undefined }); setDateOpen(false); } }} />
            </PopoverContent>
          </Popover>
        </label>
        <label className={styles.endsOption}>
          <input type="radio" name="ends" checked={ends === "after"} onChange={() => set({ count: value.count ?? 13, until: undefined })} />After
          <input className={styles.customNumber} type="number" min={1} max={999} value={value.count ?? 13} aria-label="Occurrences" disabled={ends !== "after"}
            onChange={e => set({ count: Math.max(1, Math.min(999, Number(e.target.value) || 1)), until: undefined })} />
          <span className={styles.customLabel}>occurrences</span>
        </label>
      </div>
    </div>
  );
}
