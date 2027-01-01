import { CalendarClock, Clock } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/arc/button/button";
import { DatePicker } from "@/components/arc/date-picker/date-picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover";
import { TimePicker } from "@/components/arc/time-picker/time-picker";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import styles from "./snooze-menu.module.css";

const at = (base: Date, days: number, hour: number) => { const d = new Date(base); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d; };
export const snoozeLabel = (d: Date) => new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" }).format(d);

/** Gmail's presets: later today at 6 PM (until 5 PM), tomorrow, the coming Saturday and next Monday, all at 8 AM. */
function presets(now = new Date()) {
  const day = now.getDay();
  const list: { label: string; when: Date }[] = [];
  if (now.getHours() < 17) list.push({ label: "Later today", when: at(now, 0, 18) });
  list.push({ label: "Tomorrow", when: at(now, 1, 8) });
  if (day >= 1 && day <= 4) list.push({ label: "This weekend", when: at(now, 6 - day, 8) });
  list.push({ label: "Next week", when: at(now, ((8 - day) % 7) || 7, 8) });
  return list;
}

/** Snooze, anchored to its toolbar button. Choosing a time hands it back; the caller moves the thread and offers Undo. */
export function SnoozeMenu({ onSnooze }: { onSnooze: (until: Date) => void }) {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [date, setDate] = useState<Date | undefined>(() => at(new Date(), 1, 0));
  const [time, setTime] = useState("08:00");
  const choose = (when: Date) => { setOpen(false); setPicking(false); onSnooze(when); };
  const custom = () => {
    if (!date) return;
    const [h, m] = time.split(":").map(Number);
    const when = new Date(date); when.setHours(h ?? 8, m ?? 0, 0, 0);
    if (when.getTime() > Date.now()) choose(when);
  };
  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (!o) setPicking(false); }}>
      <Tooltip content="Snooze">
        <PopoverTrigger asChild>
          <Button variant="ghost" size="sm" aria-label="Snooze"><Clock size={16} strokeWidth={1.75} aria-hidden="true" /></Button>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className={styles.panel}>
        <p className={styles.heading}>Snooze until</p>
        {presets().map(p => (
          <button key={p.label} type="button" className={styles.option} onClick={() => choose(p.when)}>
            <span>{p.label}</span><span className={styles.when}>{snoozeLabel(p.when)}</span>
          </button>
        ))}
        {!picking ? (
          <button type="button" className={styles.option} onClick={() => setPicking(true)}>
            <span className={styles.pick}><CalendarClock size={15} strokeWidth={1.75} aria-hidden="true" />Pick date and time</span>
          </button>
        ) : (
          <div className={styles.custom}>
            <DatePicker label="Date" value={date} onChange={setDate} minDate={new Date()} />
            <TimePicker label="Time" value={time} onChange={setTime} minuteStep={15} />
            <Button size="sm" onClick={custom} disabled={!date}>Snooze</Button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
