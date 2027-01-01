import { useState } from "react";
import { Check, CircleHelp, Clock3, Users, X } from "lucide-react";
import styles from "./calendar.module.css";

export interface Guest { email: string; name?: string; status?: "accepted" | "declined" | "tentative" | "needs-action" }
const VALID = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;
const ANSWER = { accepted: "Going", declined: "Not going", tentative: "Maybe", "needs-action": "Waiting" } as const;

/**
 * Google Calendar's guest list: type an address and press Enter or a comma; each guest shows whether they're going.
 * The organizer (you) leads the list once there are guests. New guests get an invitation by email when you save.
 */
export function GuestsRow({ value, organizer, onChange }: { value: Guest[]; organizer: { name?: string; email: string }; onChange: (next: Guest[]) => void }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  const add = (raw: string) => {
    const parts = raw.split(/[\s,;]+/).map(s => s.trim().replace(/^<|>$/g, "").toLowerCase()).filter(Boolean);
    if (!parts.length) return;
    const bad = parts.find(p => !VALID.test(p));
    if (bad) { setError("“" + bad + "” isn't an email address."); return; }
    const fresh = parts.filter(p => p !== organizer.email.toLowerCase() && !value.some(g => g.email === p));
    if (fresh.length) onChange([...value, ...fresh.map(email => ({ email, status: "needs-action" as const }))]);
    setText(""); setError(null);
  };

  return (
    <div className={styles.eventRow} data-top>
      <Users size={18} strokeWidth={1.75} aria-hidden="true" />
      <div className={styles.guests}>
        <input className={styles.eventField} value={text} placeholder="Add guests" aria-label="Add guests" type="email" multiple autoComplete="email"
          onChange={e => { setText(e.target.value); setError(null); }}
          onKeyDown={e => { if ((e.key === "Enter" || e.key === "," || e.key === "Tab") && text.trim()) { e.preventDefault(); add(text); } else if (e.key === "Backspace" && !text && value.length) onChange(value.slice(0, -1)); }}
          onBlur={() => { if (text.trim()) add(text); }}
          onPaste={e => { const t = e.clipboardData.getData("text"); if (/[\s,;]/.test(t.trim())) { e.preventDefault(); add(t); } }} />
        {error && <p className={styles.guestError} role="alert">{error}</p>}
        {value.length > 0 && (
          <ul className={styles.guestList} aria-label="Guests">
            <li className={styles.guest}>
              <span className={styles.guestMark} data-status="accepted"><Check size={11} strokeWidth={2.5} aria-hidden="true" /></span>
              <span className={styles.guestName}>{organizer.name || organizer.email}<small>Organizer</small></span>
            </li>
            {value.map(g => {
              const status = g.status ?? "needs-action";
              const Icon = status === "accepted" ? Check : status === "declined" ? X : status === "tentative" ? CircleHelp : Clock3;
              return (
                <li key={g.email} className={styles.guest}>
                  <span className={styles.guestMark} data-status={status} title={ANSWER[status]}><Icon size={11} strokeWidth={2.5} aria-hidden="true" /></span>
                  <span className={styles.guestName}>{g.name || g.email}<small>{ANSWER[status]}</small></span>
                  <button type="button" className={styles.callRemove} aria-label={"Remove " + g.email} onClick={() => onChange(value.filter(x => x.email !== g.email))}><X size={15} strokeWidth={1.75} /></button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
