import { useEffect, useState } from "react";
import { Check, Plane, Undo2, X } from "lucide-react";
import type { AutopilotCheck } from "@batavia/core";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { api, type ProposalWithSummary } from "../lib/api";
import { CHECK_IDS, CHECK_LABELS, setAutopilot, setAutopilotHold } from "../lib/autopilot";
import { changed } from "../lib/live";
import { showToast } from "../lib/toast";
import { describeShort, rsvpMeta } from "./shared";
import { InfoHint } from "@/components/InfoHint";
import styles from "./autopilot.module.css";

export const AutopilotIcon = Plane;

/** Turns Autopilot on, or, when it is already on, changes the time to undo. */
export function AutopilotDialog({ open, onOpenChange, on: onNow = false, hold: saved = 60 }: { open: boolean; onOpenChange: (open: boolean) => void; on?: boolean; hold?: 10 | 60 }) {
  const [busy, setBusy] = useState(false);
  const [hold, setHold] = useState<"10" | "60">(String(saved) as "10" | "60");
  // Fixed when it opens, so turning it on doesn't retitle the dialog while it closes.
  const [on, setOn] = useState(onNow);
  useEffect(() => { if (open) { setHold(String(saved) as "10" | "60"); setOn(onNow); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    const seconds = hold === "10" ? 10 : 60;
    setBusy(true);
    try { await (on ? setAutopilotHold(seconds) : setAutopilot(true, seconds)); onOpenChange(false); }
    catch (e) { showToast({ title: on ? "Time to undo didn't change" : "Autopilot didn't turn on", description: e instanceof Error ? e.message : String(e) }); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={on ? "Autopilot" : "Turn on Autopilot"} description={on ? "On. Agents send replies that pass every check without asking you first." : "Agents can send some replies without asking you first."} info={<InfoHint label="What happens to other replies"><p>Anything else waits in Approvals, with the reason. Each reply waits {hold} seconds before it leaves, so you can undo it, and Pause all agents stops them all.</p></InfoHint>} className={styles.dialog}>
        <div className={styles.dialogBody}>
          <div>
            <p className={styles.label}>A reply or an RSVP goes out on its own only when</p>
            <ul className={styles.checks}>{CHECK_IDS.map(id => <li key={id}><Check size={14} strokeWidth={2} aria-hidden="true" />{CHECK_LABELS[id]}</li>)}</ul>
          </div>
          <div className={styles.hold}>
            <p className={styles.label}>Time to undo</p>
            <SegmentedControl label="Time to undo" variant="tabs" value={hold} onValueChange={v => setHold(v as "10" | "60")} options={[{ value: "60", label: "60 seconds" }, { value: "10", label: "10 seconds" }]} />
          </div>
          <p className={styles.note}>Autopilot looks for known tricks aimed at agents. It can’t catch every one.</p>
          <div className={styles.actions}>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button disabled={busy || (on && hold === String(saved))} onClick={() => void save()}>{on ? "Save" : "Turn on"}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** In the rail, under the paused notice: says it's on and turns it off in one click. */
export function AutopilotNotice({ onOpen, onOff, hold = 60 }: { onOpen: () => void; onOff: () => void; hold?: number }) {
  return (
    <div className={styles.notice} role="status">
      <button type="button" className={styles.noticeLabel} onClick={onOpen} aria-label={"Autopilot on, " + hold + " seconds to undo. Change it"}>
        <AutopilotIcon size={14} strokeWidth={2} aria-hidden="true" />Autopilot on<span className={styles.noticeHold}>{hold}s</span>
      </button>
      <button type="button" onClick={onOff}>Turn off</button>
    </div>
  );
}

/** Seconds until a held reply sends, ticking every second. */
export function useSecondsLeft(until?: string) {
  const left = () => until ? Math.max(0, Math.ceil((Date.parse(until) - Date.now()) / 1000)) : 0;
  const [s, setS] = useState(left);
  useEffect(() => { setS(left()); const t = setInterval(() => setS(left()), 1000); return () => clearInterval(t); }, [until]);
  return s;
}

export async function undoHeld(id: string) {
  try {
    await api.post("/proposals/" + id + "/undo");
    changed();
    showToast({ title: "Not sent", description: "The draft is waiting for you in Approvals." });
  } catch (e) { showToast({ title: "Too late to undo", description: e instanceof Error ? e.message : String(e) }); }
}

/** The hold's full length in seconds, from when the reply was proposed to when it sends. */
export const holdSeconds = (p: { createdAt: string; autopilot?: { holdUntil?: string } }) =>
  p.autopilot?.holdUntil ? Math.max(1, (Date.parse(p.autopilot.holdUntil) - Date.parse(p.createdAt)) / 1000) : 60;

/** A small timer ring that empties as the hold runs out, like the Clock app's timer, with the time left beside it. */
export function Countdown({ left, total, label = true }: { left: number; total: number; label?: boolean }) {
  const r = 6, c = 2 * Math.PI * r;
  return (
    <span className={styles.countdown} role="timer" aria-label={left > 0 ? left + " seconds until it sends" : "Sending"}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle className={styles.ringTrack} cx="8" cy="8" r={r} />
        <circle className={styles.ringArc} cx="8" cy="8" r={r} strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, left / total))} transform="rotate(-90 8 8)" />
      </svg>
      {label && <span aria-hidden="true">{left > 0 ? "0:" + String(left).padStart(2, "0") : "Sending"}</span>}
    </span>
  );
}

/** Undo for a held reply, kept out of any link or row click around it. */
export function UndoHeld({ id }: { id: string }) {
  return <Button variant="secondary" size="sm" onClick={e => { e.preventDefault(); e.stopPropagation(); void undoHeld(id); }}><Undo2 size={14} strokeWidth={1.75} aria-hidden="true" />Undo</Button>;
}

/** A reply in its hold: a countdown, a hairline that runs out, and Undo. */
export function HeldRow({ p, agent, current }: { p: ProposalWithSummary; agent: string; current: boolean }) {
  const left = useSecondsLeft(p.autopilot?.holdUntil);
  const hold = holdSeconds(p);
  const i = p.intent;
  return (
    <a href={"#/approvals/" + p.id} className={styles.held} aria-current={current ? "true" : undefined}>
      <span className={styles.top}><span className={styles.agent}>{agent}</span><span className={styles.leaving}><Countdown left={left} total={hold} /></span></span>
      <span className={styles.title}>{describeShort(i)}</span>
      <span className={styles.meta}>{i.type === "send" ? "To " + i.to.map(t => t.name || t.email).join(", ") : i.type === "rsvp" ? rsvpMeta(i) : ""}</span>
      <span className={styles.foot}>
        <Badge size="sm" icon={<AutopilotIcon size={12} strokeWidth={2} />}>Sending on its own</Badge>
        <button type="button" className={styles.undo} onClick={e => { e.preventDefault(); void undoHeld(p.id); }}><Undo2 size={14} strokeWidth={1.75} aria-hidden="true" />Undo</button>
      </span>
      <span className={styles.bar} style={{ transform: "scaleX(" + Math.min(1, left / hold) + ")" }} aria-hidden="true" />
    </a>
  );
}

/** Every check with its result; a failed one says why. */
export function ChecksList({ checks }: { checks: AutopilotCheck[] }) {
  return (
    <section aria-label="Autopilot checks">
      <p className={styles.label}>Autopilot checks</p>
      <ul className={styles.checks}>
        {checks.map(c => (
          <li key={c.id} data-failed={!c.ok || undefined}>
            {c.ok ? <Check size={14} strokeWidth={2} aria-hidden="true" /> : <X size={14} strokeWidth={2} aria-hidden="true" />}
            <span>{CHECK_LABELS[c.id]}{!c.ok && c.why && <span className={styles.why}>{c.why}</span>}{c.ok && c.note && <span className={styles.why}>{c.note}</span>}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
