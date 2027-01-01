import { useEffect, useState } from "react";
import { CalendarCheck2, CalendarDays, CalendarX2 } from "lucide-react";
import { convertLocal } from "@batavia/core/timezone";
import { api, type InvitationView } from "../lib/api";
import { changed } from "../lib/live";
import { TZ } from "../lib/format";
import { showToast } from "../lib/toast";
import styles from "./invitation-card.module.css";


const pad = (n: number) => String(n).padStart(2, "0");
const clock = (local: string) => { const h = Number(local.slice(11, 13)), m = Number(local.slice(14, 16)); return (h % 12 || 12) + (m ? ":" + pad(m) : "") + (h < 12 ? "am" : "pm"); };
const addMin = (local: string, n: number) => new Date(Date.parse(local.slice(0, 19) + "Z") + n * 60_000).toISOString().slice(0, 19);
const day = (local: string) => new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(Date.parse(local.slice(0, 10) + "T12:00:00Z"));
const zoneShort = (zone: string, local: string) => new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" }).formatToParts(Date.parse(local.slice(0, 19) + "Z")).find(p => p.type === "timeZoneName")?.value ?? zone;

/** "Mon, Dec 21 · 3 – 3:45pm", on the owner's clock; for an event set in another zone, its own time too. */
function when(i: InvitationView) {
  if (i.allDay) return day(i.start) + (i.minutes > 1440 ? " – " + day(addMin(i.start, i.minutes - 1440)) : "") + " · All day";
  const mineStart = i.timeZone === TZ ? i.start : convertLocal(i.start, i.timeZone, TZ);
  const mine = day(mineStart) + " · " + clock(mineStart) + " – " + clock(addMin(mineStart, i.minutes));
  return i.timeZone === TZ ? mine : mine + " (" + clock(i.start) + " " + zoneShort(i.timeZone, i.start) + " for them)";
}

/** A place that is a link (a video call) shows as the service's name, not the URL. */
function placeOf(location?: string) {
  if (!location) return null;
  if (!/^https?:\/\//i.test(location.trim())) return { text: location };
  let host = "";
  try { host = new URL(location.trim()).hostname.replace(/^www\./, ""); } catch { return { text: location }; }
  const name = /meet\.google\.com$/.test(host) ? "Google Meet" : /zoom\.us$/.test(host) ? "Zoom" : /teams\.(microsoft|live)\.com$/.test(host) ? "Microsoft Teams" : /meet\.jit\.si$/.test(host) ? "Jitsi" : host;
  return { text: name, href: location.trim() };
}

const ANSWERS = [["accepted", "Yes"], ["tentative", "Maybe"], ["declined", "No"]] as const;

/** Gmail's invitation card, flat: the event, who invited you, and Yes / Maybe / No that also reply to the organizer. */
export function InvitationCard({ emailId, invitation: i, onAnswered }: { emailId: string; invitation: InvitationView; onAnswered: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [mine, setMine] = useState(i.mine);
  // An answer sent elsewhere (an agent's RSVP, another tab) arrives with the thread's next refresh.
  useEffect(() => { setMine(i.mine); }, [i.mine]);
  const from = i.organizer.name || i.organizer.email;

  const answer = async (status: "accepted" | "tentative" | "declined") => {
    setBusy(status);
    try {
      await api.post("/invitations/respond", { emailId, status });
      setMine(i.cancelled ? null : status);
      changed(); onAnswered();
      showToast({ title: i.cancelled ? "Removed from your calendar" : status === "declined" ? "Declined" : status === "tentative" ? "Said maybe" : "Accepted", description: i.cancelled ? i.title : "Your answer went to " + from + "." });
    } catch (e) { showToast({ title: "Couldn't answer", description: e instanceof Error ? e.message : String(e) }); }
    finally { setBusy(null); }
  };

  if (i.cancelled) return (
    <div className={styles.card} data-cancelled>
      <CalendarX2 size={18} strokeWidth={1.75} aria-hidden="true" />
      <div className={styles.text}>
        <span className={styles.title}>{i.title}</span>
        <span className={styles.meta}>Cancelled by {from} · {when(i)}</span>
      </div>
      {i.inCalendar && <button type="button" className={styles.action} disabled={!!busy} onClick={() => void answer("declined")}>Remove from calendar</button>}
    </div>
  );

  return (
    <div className={styles.card}>
      {mine === "accepted" ? <CalendarCheck2 size={18} strokeWidth={1.75} aria-hidden="true" /> : <CalendarDays size={18} strokeWidth={1.75} aria-hidden="true" />}
      <div className={styles.text}>
        <span className={styles.title}>{i.title}</span>
        <span className={styles.meta}>{when(i)}</span>
        {(() => { const p = placeOf(i.location); return p ? <span className={styles.meta}>{p.href ? <a href={p.href} target="_blank" rel="noopener noreferrer" className={styles.link}>{p.text}</a> : p.text}</span> : null; })()}
        <span className={styles.meta}>Invited by {from}{i.attendees.length > 1 ? " · " + i.attendees.length + "\u00a0guests" : ""}</span>
      </div>
      <div className={styles.answers} role="group" aria-label="Going?">
        {ANSWERS.map(([status, label]) => (
          <button key={status} type="button" className={styles.answer} aria-pressed={mine === status} disabled={!!busy} onClick={() => void answer(status)}>{busy === status ? "…" : label}</button>
        ))}
      </div>
    </div>
  );
}
