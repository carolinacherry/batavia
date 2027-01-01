import { useEffect } from "react";
import { instantOf } from "@batavia/core/timezone";
import { api, type CalendarEvent } from "./api";
import { durationMinutes, TZ } from "./format";
import { showToast } from "./toast";

const CHECK_MS = 30_000;
/** A reminder found up to this late still shows (the tab was asleep, or the check just missed it). */
const GRACE_MS = 5 * 60_000;
const day = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

const shown = new Set<string>();
const seen = (key: string) => { try { return shown.has(key) || sessionStorage.getItem("reminded." + key) === "1"; } catch { return shown.has(key); } };
const mark = (key: string) => { shown.add(key); try { sessionStorage.setItem("reminded." + key, "1"); } catch { /* the in-memory set still stops repeats */ } };

/**
 * Shows each event's reminders as a toast while Batavia is open. The server posts the same reminders as notifications
 * on the Mac (apps/mcp/src/reminders.ts), open tab or not, so the browser doesn't post its own.
 */
export function useReminders() {
  useEffect(() => {
    let stop = false;
    const check = async () => {
      const now = Date.now();
      let events: CalendarEvent[];
      try { events = await api.get<CalendarEvent[]>("/events?from=" + day(now - 864e5) + "T00:00:00&to=" + day(now + 9 * 864e5) + "T00:00:00"); }
      catch { return; }
      if (stop) return;
      for (const ev of events) {
        if (!ev.alerts || ev.showWithoutTime) continue;
        const startsAt = instantOf(ev.start, TZ);
        for (const alert of Object.values(ev.alerts)) {
          const before = durationMinutes(alert.trigger.offset.replace(/^-/, ""));
          const due = startsAt - before * 60_000;
          const key = ev.id + "|" + ev.start + "|" + before;
          if (due > now || now - due > GRACE_MS || seen(key)) continue;
          mark(key);
          const when = before === 0 ? "Now" : new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(startsAt);
          const minutesLeft = Math.max(0, Math.round((startsAt - now) / 60_000));
          const text = minutesLeft === 0 ? "Starting now" : "In " + (minutesLeft < 60 ? minutesLeft + " min" : Math.round(minutesLeft / 60) + " h") + " · " + when;
          showToast({ title: ev.title, description: text, duration: 15_000 });
        }
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), CHECK_MS);
    return () => { stop = true; window.clearInterval(timer); };
  }, []);
}
