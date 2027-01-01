import { useState } from "react";
import { CalendarCheck2, CalendarPlus, X } from "lucide-react";
import type { Email } from "@batavia/core";
import { findCallLink, findWhen, type FoundWhen } from "@batavia/core/when";
import { readStored, writeStored } from "../lib/persist";
import { splitQuote } from "@batavia/core/quote";
import { TZ } from "../lib/format";
import type { EventDraft } from "./EventDialog";
import styles from "./event-from-mail.module.css";

const pad = (n: number) => String(n).padStart(2, "0");
const tomorrowAtNine = () => { const d = new Date(Date.now() + 864e5); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T09:00"; };

/** The event an email suggests: its subject, the date it names (or tomorrow at 9), its call link and its own words. */
export function draftFromEmail(e: Email): { draft: EventDraft; found: FoundWhen | null } {
  const text = splitQuote(e.textBody)[0].trim();
  const found = findWhen(text, e.receivedAt, TZ);
  return {
    found,
    draft: {
      title: e.subject.replace(/^(?:\s*(?:re|fwd?|aw|sv)\s*:\s*)+/i, "").trim(),
      start: found?.start ?? tomorrowAtNine(),
      allDay: found?.allDay ?? false,
      minutes: found?.minutes ?? 60,
      location: findCallLink(text) ?? undefined,
      notes: text.slice(0, 2000) || undefined,
    },
  };
}

const clock = (m: number) => { m %= 1440; const h = Math.floor(m / 60); return (h % 12 || 12) + (m % 60 ? ":" + pad(m % 60) : "") + (h < 12 ? "am" : "pm"); };
/** "Thu, Dec 24 · 3 – 4pm", "Thu, Jan 14 · All day". */
function whenLabel(f: FoundWhen) {
  const day = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" }).format(new Date(f.start.slice(0, 10) + "T12:00:00"));
  if (f.allDay) return day + " · All day";
  const s = Number(f.start.slice(11, 13)) * 60 + Number(f.start.slice(14, 16)), e = s + f.minutes;
  const sameHalf = (s < 720) === (e % 1440 < 720);
  return day + " · " + (sameHalf ? clock(s).replace(/[ap]m$/, "") : clock(s)) + " – " + clock(e);
}

/**
 * As Apple Mail shows a found event: one quiet line under the sender with the date it read, and Add. Ignoring it is
 * remembered for that message, and so is adding it.
 */
export function EventSuggestion({ email, onAdd }: { email: Email; onAdd: (draft: EventDraft, done: () => void) => void }) {
  const key = "eventHint." + email.id;
  const [state, setState] = useState(() => readStored<string | null>("local", key, null, v => v === "added" || v === "dismissed"));
  const { draft, found } = draftFromEmail(email);
  // An invitation or a guest's reply carries its own calendar file: the event is already settled, so no suggestion.
  const isCalendarMail = (email.attachments ?? []).some(a => /calendar/i.test(a.type) || /\.ics$/i.test(a.name ?? ""));
  if (!found || state === "dismissed" || isCalendarMail) return null;
  const remember = (v: "added" | "dismissed") => { writeStored("local", key, v); setState(v); };

  return (
    <div className={styles.found} data-added={state === "added" || undefined}>
      {state === "added" ? <CalendarCheck2 size={16} strokeWidth={1.75} aria-hidden="true" /> : <CalendarPlus size={16} strokeWidth={1.75} aria-hidden="true" />}
      <span className={styles.when} title={"From “" + found.text + "”"}>{whenLabel(found)}</span>
      <span className={styles.note}>{state === "added" ? "Added to your calendar" : ""}</span>
      {state !== "added" && (
        <>
          <button type="button" className={styles.add} onClick={() => onAdd(draft, () => remember("added"))}>Add to calendar</button>
          <button type="button" className={styles.dismiss} aria-label="Ignore this date" onClick={() => remember("dismissed")}><X size={14} strokeWidth={1.75} /></button>
        </>
      )}
    </div>
  );
}
