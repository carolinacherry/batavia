import { useMemo, useState } from "react";
import { Globe } from "lucide-react";
import { offsetMinutes, zoneLabel } from "@batavia/core/timezone";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover";
import styles from "./calendar.module.css";

/** Every zone the browser knows, labelled as Google Calendar lists them: "(GMT+09:00) Tokyo", ordered by offset. */
function allZones() {
  const names = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : ["UTC"];
  const now = Date.now();
  return names.map(tz => ({ tz, offset: offsetMinutes(now, tz), label: zoneLabel(tz, now), search: (tz + " " + zoneLabel(tz, now)).toLowerCase().replace(/_/g, " ") }))
    .sort((a, b) => a.offset - b.offset || a.label.localeCompare(b.label));
}

/** A quiet button showing the event's zone; it opens a searchable list over the page. */
export function TimeZonePicker({ value, onChange }: { value: string; onChange: (tz: string) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const zones = useMemo(allZones, []);
  const q = query.trim().toLowerCase();
  const shown = q ? zones.filter(z => z.search.includes(q)) : zones;

  return (
    <Popover open={open} onOpenChange={o => { setOpen(o); if (!o) setQuery(""); }}>
      <PopoverTrigger asChild>
        <button type="button" className={styles.zoneButton} aria-label={"Time zone: " + zoneLabel(value)}>
          <Globe size={14} strokeWidth={1.75} aria-hidden="true" />{zoneLabel(value)}
        </button>
      </PopoverTrigger>
      <PopoverContent className={styles.zonePop} align="start">
        <input className={styles.zoneSearch} value={query} onChange={e => setQuery(e.target.value)} placeholder="Search a city or zone" aria-label="Search time zones" autoFocus />
        <div className={styles.zoneList} role="listbox" aria-label="Time zones">
          {shown.slice(0, 200).map(z => (
            <button key={z.tz} type="button" role="option" aria-selected={z.tz === value} className={styles.zoneOption}
              onClick={() => { onChange(z.tz); setOpen(false); setQuery(""); }}>{z.label}</button>
          ))}
          {shown.length === 0 && <p className={styles.zoneEmpty}>No time zone matches “{query}”.</p>}
        </div>
      </PopoverContent>
    </Popover>
  );
}
