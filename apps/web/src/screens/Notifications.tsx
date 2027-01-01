import { Bell, X } from "lucide-react";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { durationMinutes } from "../lib/format";
import type { CalendarEvent } from "../lib/api";
import styles from "./calendar.module.css";

export type Unit = "minutes" | "hours" | "days" | "weeks";
export interface Reminder { amount: number; unit: Unit }
const PER: Record<Unit, number> = { minutes: 1, hours: 60, days: 1440, weeks: 10080 };

export const reminderMinutes = (r: Reminder) => r.amount * PER[r.unit];
/** A count of minutes in the largest whole unit, as Google shows it: 60 is "1 hours" → 1 hour. */
const toReminder = (m: number): Reminder => {
  for (const unit of ["weeks", "days", "hours"] as const) if (m >= PER[unit] && m % PER[unit] === 0) return { amount: m / PER[unit], unit };
  return { amount: m, unit: "minutes" };
};
/** An event's reminders, from its JSCalendar alerts ("-PT10M" is 10 minutes before). */
export const remindersOf = (ev?: CalendarEvent): Reminder[] =>
  Object.values(ev?.alerts ?? {}).map(a => toReminder(durationMinutes(a.trigger.offset.replace(/^-/, "")))).sort((a, b) => reminderMinutes(a) - reminderMinutes(b));
const unitLabel = (u: Unit, n: number) => n === 1 ? u.slice(0, -1) : u;

/** Google Calendar's Notification rows: "10 minutes before", each editable, one more with Add notification. */
export function NotificationRows({ value, onChange }: { value: Reminder[]; onChange: (next: Reminder[]) => void }) {
  const set = (i: number, patch: Partial<Reminder>) => onChange(value.map((r, j) => j === i ? { ...r, ...patch } : r));
  return (
    <div className={styles.eventRow} data-top>
      <Bell size={18} strokeWidth={1.75} aria-hidden="true" />
      <div className={styles.notifyList}>
        {value.map((r, i) => (
          <div key={i} className={styles.notifyLine}>
            <input className={styles.customNumber} type="number" min={0} max={999} value={r.amount} aria-label="Notify before"
              onChange={e => set(i, { amount: Math.max(0, Math.min(999, Number(e.target.value) || 0)) })} />
            <div className={styles.eventLength}>
              <DropdownMenu align="start" label={unitLabel(r.unit, r.amount)} items={(Object.keys(PER) as Unit[]).map(u => ({ label: unitLabel(u, r.amount), onSelect: () => set(i, { unit: u }) }))} />
            </div>
            <span className={styles.customLabel}>before</span>
            <button type="button" className={styles.callRemove} aria-label="Remove notification" onClick={() => onChange(value.filter((_, j) => j !== i))}><X size={16} strokeWidth={1.75} /></button>
          </div>
        ))}
        {value.length < 5 && <button type="button" className={styles.rowAction} onClick={() => onChange([...value, { amount: 10, unit: "minutes" }])}>Add notification</button>}
      </div>
    </div>
  );
}
