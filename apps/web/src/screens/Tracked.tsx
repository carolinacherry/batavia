import { CircleAlert, CircleCheck, Eye, MousePointerClick } from "lucide-react";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import type { Tracking } from "../lib/api";
import styles from "./mail.module.css";

/** Today: just the time. Otherwise the date and time, without the weekday, so it fits on one line. */
const when = (iso: string) => {
  const d = new Date(iso), today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString([], today ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};
const times = (n: number) => n === 1 ? "Once" : n === 2 ? "Twice" : n + " times";
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

/** Beside the time on a message you sent: Not delivered, Clicked, Opened or Delivered, the furthest it got. Details on hover. */
export function Tracked({ t }: { t: Tracking }) {
  const clicked = t.clicks > 0;
  const state = t.bounced ? "Not delivered" : clicked ? "Clicked" : t.opens ? "Opened" : t.deliveredAt ? "Delivered" : null;
  if (!state) return null;
  const Icon = t.bounced ? CircleAlert : clicked ? MousePointerClick : t.opens ? Eye : CircleCheck;
  const rows: [string, string][] = [];
  if (t.bounced) rows.push(["Not delivered", t.bounced.reason]);
  if (t.deliveredAt) rows.push(["Delivered", when(t.deliveredAt)]);
  if (t.opens) rows.push(["Opened", times(t.opens) + (t.firstOpenedAt ? ", first " + when(t.firstOpenedAt) : "")]);
  if (clicked) rows.push(["Clicked", times(t.clicks) + (t.links.length ? ": " + t.links.map(host).join(", ") : "")]);
  // Gmail and Apple Mail fetch images on arrival; those are counted apart (autoOpens), and later ones can still slip through.
  const note = t.autoOpens && !t.opens ? "Their mail app fetched it on arrival. That isn't counted as an open."
    : t.opens && !clicked ? "Mail apps sometimes open messages by themselves." : null;
  return (
    <Tooltip content={
      <span className={styles.trackedTip}>
        <span className={styles.trackedRows}>{rows.map(([k, v]) => <span key={k} className={styles.trackedRow}><span className={styles.trackedKey}>{k}</span><span>{v}</span></span>)}</span>
        {note && <span className={styles.trackedNote}>{note}</span>}
      </span>}>
      <button type="button" className={styles.tracked} data-bounced={t.bounced ? "" : undefined}>
        <Icon size={13} strokeWidth={1.75} aria-hidden="true" />{state}
      </button>
    </Tooltip>
  );
}
