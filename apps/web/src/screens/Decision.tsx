import { useState } from "react";
import { Check, CircleX } from "lucide-react";
import { Alert } from "@/components/arc/alert/alert";
import { Button } from "@/components/arc/button/button";
import { HoldToConfirm } from "@/components/arc/hold-to-confirm/hold-to-confirm";
import { Textarea } from "@/components/arc/textarea/textarea";
import { api, type Proposal } from "../lib/api";
import { changed } from "../lib/live";
import { showToast } from "../lib/toast";
import styles from "./decision.module.css";

/** Why a reply waited for the owner when Autopilot is on: what stopped it, or that every check passed but it was held back. */
export function WaitedAlert({ autopilot }: { autopilot: NonNullable<Proposal["autopilot"]> }) {
  if (autopilot.heldBack) return <Alert tone="info" title={"Not sent on its own: " + autopilot.heldBack}>Every check passed.</Alert>;
  const failed = autopilot.checks.filter(c => !c.ok);
  if (!failed.length) return null;
  return failed.length === 1
    ? <Alert tone="warning" title={"Waited for you: " + failed[0]!.why}>Everything else passed.</Alert>
    : <Alert tone="warning" title={"Waited for you: " + failed.length + " checks didn't pass"}>The reasons are under Autopilot checks in Approvals.</Alert>;
}

/** What the hold says and what the toast reports, per kind of proposal. */
function wording(p: Proposal) {
  const i = p.intent;
  if (i.type === "send") return { hold: "Hold to approve and send", done: "Sent", toast: { title: "Sent", description: "To " + i.to.map(t => t.name || t.email).join(", ") + "." } };
  if (i.type === "rsvp") return { hold: "Hold to approve and answer", done: "Answered", toast: { title: "Answered", description: (i.organizer.name || i.organizer.email) + " got your answer." } };
  return { hold: "Hold to approve and invite", done: "Invited", toast: { title: "Added to your calendar", description: "Invites went to " + i.attendees.map(a => a.name || a.email).join(", ") + "." } };
}

/**
 * Approve or reject an agent's proposal where you're looking at it: the calendar sheet, or its card in the thread. The
 * same calls, warnings and Autopilot reason as Approvals; the full proposal (diff, history) stays one link away.
 */
export function ProposalDecision({ p, agent, onDone, fullHref, showNote = true }: { p: Proposal; agent: string; onDone?: () => void; fullHref: string; showNote?: boolean }) {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  // The button says it's done only once the server has done it: Touch ID comes between the hold and the send.
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const words = wording(p);

  const decide = async (how: "approve" | "reject") => {
    setBusy(true);
    setError(null);
    try {
      const out = await api.post<{ status: string; result?: { error?: string } }>("/proposals/" + p.id + "/" + how, how === "reject" ? { reason } : undefined);
      // Approved but the send or answer then failed: the API still answers 200, with the proposal marked failed.
      // The card leaves the waiting list right after, so the reason goes in a toast too.
      if (out?.status === "failed") {
        const why = out.result?.error ?? "It was approved, but it didn't go out.";
        setError(why); changed();
        showToast({ title: "Approved, but it didn't go out", description: why + " It's under Decided in Approvals." });
        return;
      }
      if (how === "approve") setApproved(true);
      changed();
      onDone?.();
      showToast(how === "approve" ? words.toast : { title: "Rejected", description: agent + (reason.trim() ? " sees your note." : " sees that you said no.") });
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  return (
    <div className={styles.decision}>
      {p.risk.flags.length > 0 && (
        <Alert tone={p.risk.level === "high" ? "danger" : "warning"} title={p.risk.level === "high" ? "Read this before approving" : "Check the details"}>
          <ul className={styles.flags}>{p.risk.flags.map(f => <li key={f.code + f.message}>{f.message}</li>)}</ul>
        </Alert>
      )}
      {p.autopilot && <WaitedAlert autopilot={p.autopilot} />}
      {showNote && p.intent.rationale && <p className={styles.note}><span className={styles.muted}>{agent}’s note</span>{p.intent.rationale}</p>}
      {rejecting ? (
        <div className={styles.rejectForm}>
          <Textarea label="Note" description="Optional" value={reason} onChange={e => setReason(e.target.value)} placeholder="Shorter, and don't commit to a date" rows={3} autoFocus />
          <div className={styles.decisionActions}>
            <Button variant="ghost" onClick={() => setRejecting(false)}>Cancel</Button>
            <button type="button" className={styles.rejectButton} disabled={busy} onClick={() => void decide("reject")}>
              <CircleX size={16} strokeWidth={1.75} aria-hidden="true" />{busy ? "Rejecting" : "Reject"}
            </button>
          </div>
        </div>
      ) : (
        <div className={styles.decisionActions}>
          <HoldToConfirm label={words.hold} confirmedLabel={words.done} confirmed={approved} tone="accent" icon={<Check strokeWidth={1.75} />} disabled={busy} onConfirm={() => void decide("approve")} />
          <Button variant="secondary" onClick={() => setRejecting(true)}>Reject</Button>
        </div>
      )}
      {error && <Alert tone="danger" title="That did not go through">{error}</Alert>}
      <a className={styles.fullProposal} href={fullHref}>Open in Approvals</a>
    </div>
  );
}
