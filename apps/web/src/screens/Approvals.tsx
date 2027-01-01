import { useEffect, useMemo, useRef, useState } from "react";
import { oneOf, usePersistentState } from "../lib/persist";
import { ArrowLeft, CircleX, Undo2, X } from "lucide-react";
import { Alert } from "@/components/arc/alert/alert";
import { Avatar } from "@/components/arc/avatar/avatar";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { InfoHint } from "@/components/InfoHint";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { HoldToConfirm } from "@/components/arc/hold-to-confirm/hold-to-confirm";
import { ScrollArea } from "@/components/arc/scroll-area/scroll-area";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { Textarea } from "@/components/arc/textarea/textarea";
import { Timeline } from "@/components/arc/timeline/timeline";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import { Check, CircleCheck, History, ListChecks } from "lucide-react";
import { api, type Bootstrap, type EmailAddress, type ProposalDetail, type ProposalWithSummary } from "../lib/api";
import { affects, changed, prefetch, useData, useLive } from "../lib/live";
import { diffLines } from "../lib/diff";
import { clock, eventWhen, fullTime, listTime, TZ } from "../lib/format";
import { go, type MailboxId } from "../lib/route";
import { actionIcon, describeShort, RiskBadge, rsvpMeta, StatusBadge } from "./shared";
import { avatarSrc } from "../lib/avatars";
import styles from "./approvals.module.css";
import { AutopilotIcon, ChecksList, Countdown, HeldRow, holdSeconds, undoHeld, useSecondsLeft } from "./Autopilot";
import { CHECK_SHORT } from "../lib/autopilot";
import { WaitedAlert } from "./Decision";
import { SelectBox } from "./SelectBox";
import { showToast } from "../lib/toast";
import autopilotStyles from "./autopilot.module.css";

const PENDING = "/proposals?status=held,pending";
const DECIDED = "?status=approved,executed,rejected,failed";

export function ApprovalsScreen({ proposalId, back, boot, mobile }: { proposalId?: string; back?: ThreadPlace; boot: Bootstrap | null; mobile: boolean }) {
  const [view, setView] = usePersistentState("local", "approvals.view", "pending", oneOf("pending", "decided"));
  const list = useData<ProposalWithSummary[]>(view === "pending" ? PENDING : "/proposals" + DECIDED, { keepPrevious: true });
  const { batch } = useLive();
  // Keep both tabs warm so switching between Waiting and Decided never waits on the network.
  useEffect(() => { for (const path of [PENDING, "/proposals" + DECIDED]) if (affects(batch, path)) void prefetch(path); }, [batch]);
  const agentName = (id: string) => boot?.agents.find(a => a.id === id)?.name ?? id;
  const agentSrc = (id: string) => { const a = boot?.agents.find(x => x.id === id); return a ? avatarSrc(a) ?? undefined : undefined; };
  const items = list.data ?? [];
  const autopilotOn = !!boot?.autopilotSince;
  const held = items.filter(p => p.status === "held");
  const rest = items.filter(p => p.status !== "held");

  // Several waiting proposals approved or rejected together. High-risk ones can't be picked: they stay one at a time.
  const pickable = useMemo(() => view === "pending" ? rest.filter(p => p.status === "pending" && p.risk.level !== "high") : [], [view, rest]);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const lastPicked = useRef<string | null>(null);
  useEffect(() => { setPicked(new Set()); lastPicked.current = null; }, [view]);
  const selected = useMemo(() => new Set([...picked].filter(id => pickable.some(p => p.id === id))), [picked, pickable]);
  // Shift-click picks a range from the last box clicked, as in Inbox.
  const toggle = (id: string, range: boolean) => {
    const from = range && lastPicked.current ? pickable.findIndex(p => p.id === lastPicked.current) : -1, to = pickable.findIndex(p => p.id === id);
    lastPicked.current = id;
    const span = from >= 0 && to >= 0 ? pickable.slice(Math.min(from, to), Math.max(from, to) + 1).map(p => p.id) : [id];
    setPicked(prev => { const next = new Set(prev); const on = !prev.has(id); for (const x of span) if (on) next.add(x); else next.delete(x); return next; });
  };

  const listPane = (
    <section className={styles.listPane} aria-labelledby="ap-title">
      <header className={styles.listHeader}>
        <h1 className={styles.title}><span id="ap-title">Approvals</span><InfoHint label="About approvals" size={18}><p>{autopilotOn ? "Replies that pass every Autopilot check send on their own after " + (boot?.autopilotHold ?? 60) + " seconds; the rest wait for you here." : "Nothing is sent until you approve it here."}</p></InfoHint></h1>
        {selected.size > 0
          ? <BatchBar picked={pickable.filter(p => selected.has(p.id))} total={pickable.length} agentName={agentName} onAll={() => setPicked(selected.size === pickable.length ? new Set() : new Set(pickable.map(p => p.id)))} onDone={() => setPicked(new Set())} />
          : <SegmentedControl label="Show" variant="tabs" value={view} onValueChange={setView} options={[{ value: "pending", label: "Waiting" }, { value: "decided", label: "Decided" }]} />}
      </header>
      <ScrollArea className={styles.scroll} label="Proposals">
        {list.loading && <div className={styles.pad}><Skeleton lines={6} /></div>}
        {list.data && items.length === 0 && <EmptyState icon={view === "pending" ? <CircleCheck /> : <History />} title={view === "pending" ? "You are all caught up" : "No decisions yet"} description={view === "pending" ? "Agent proposals show up here." : "Approved and rejected proposals are kept here with their audit trail."} />}
        {view === "pending" && held.map(p => <HeldRow key={p.id} p={p} agent={agentName(p.agentId)} current={p.id === proposalId} />)}
        <ul className={styles.rows}>
          {rest.map(p => {
            const canPick = pickable.some(x => x.id === p.id);
            return (
            <li key={p.id} className={styles.rowItem} data-selectable={canPick || undefined} data-selected={selected.has(p.id) || undefined} data-selecting={selected.size > 0 || undefined}>
              {canPick && <SelectBox checked={selected.has(p.id)} label={"Select " + describeShort(p.intent)} onToggle={range => toggle(p.id, range)} />}
              <a href={"#/approvals/" + p.id} className={styles.row} data-pick={view === "pending" || undefined} aria-current={p.id === proposalId ? "true" : undefined}>
                <span className={styles.rowTop}>
                  <span className={styles.agent}>{agentName(p.agentId)}</span>
                  <time className={styles.time} dateTime={p.createdAt}>{listTime(p.createdAt)}</time>
                </span>
                <span className={styles.rowTitle}>{describeShort(p.intent)}</span>
                <span className={styles.rowMeta}>
                  {p.intent.type === "send" ? "To " + p.intent.to.map(t => t.email).join(", ") : p.intent.type === "rsvp" ? rsvpMeta(p.intent) : eventWhen(p.intent.start, p.intent.durationMinutes)}
                </span>
                <span className={styles.marks}><AutopilotMark p={p} /><RiskBadge risk={p.risk} />{view === "decided" && p.decidedBy?.kind !== "policy" && <StatusBadge status={p.status} />}</span>
              </a>
            </li>
            );
          })}
        </ul>
      </ScrollArea>
    </section>
  );

  const detailPane = proposalId
    ? <ProposalView key={proposalId} id={proposalId} back={back} agentName={agentName} agentSrc={agentSrc} ownerSrc={boot?.ownerPhoto ? "/api/ui/photos/owner?v=" + encodeURIComponent(boot.ownerPhoto) : undefined} mobile={mobile} />
    : <div className={styles.empty}><EmptyState icon={<ListChecks />} title="Select a proposal" description="See what goes out and who receives it." /></div>;

  if (mobile) return proposalId ? detailPane : listPane;
  return <div className={styles.split}>{listPane}{detailPane}</div>;
}

/** What a batch of proposals is, for the hold and the toast: "3 answers", "1 email", "4 proposals". */
function batchNoun(list: ProposalWithSummary[]) {
  const kinds = new Set(list.map(p => p.intent.type));
  const [one, many] = kinds.size > 1 ? ["proposal", "proposals"] : kinds.has("rsvp") ? ["answer", "answers"] : kinds.has("event") ? ["invite", "invites"] : ["email", "emails"];
  return list.length + " " + (list.length === 1 ? one : many);
}

/**
 * The picked proposals, approved with one hold or rejected with one note. Each still goes through approve or reject on
 * its own, so each runs its own checks and gets its own audit line; one that fails doesn't stop the rest.
 */
function BatchBar({ picked, total, agentName, onAll, onDone }: { picked: ProposalWithSummary[]; total: number; agentName: (id: string) => string; onAll: () => void; onDone: () => void }) {
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const noun = batchNoun(picked);
  const run = async (how: "approve" | "reject") => {
    setBusy(true);
    // notOut: approved, but the send or answer then failed (the API still answers 200, marked failed). refused: not decided at all.
    let notOut = 0, refused = 0;
    for (const p of picked) {
      try { const out = await api.post<{ status: string }>("/proposals/" + p.id + "/" + how, how === "reject" ? { reason } : undefined); if (out?.status === "failed") notOut++; } catch { refused++; }
    }
    const failed = notOut + refused;
    setBusy(false); setRejectOpen(false); setReason("");
    changed(); onDone();
    const done = picked.length - failed;
    showToast(failed
      ? { title: done + " of " + picked.length + (how === "approve" ? " approved" : " rejected"), description: [notOut ? notOut + " didn't go out; Decided shows why." : "", refused ? refused + " couldn't be " + (how === "approve" ? "approved" : "rejected") + " and " + (refused === 1 ? "is" : "are") + " still waiting." : ""].filter(Boolean).join(" ") }
      : { title: (how === "approve" ? "Approved " : "Rejected ") + noun, description: how === "approve" ? "Each went out on its own, as if approved one by one." : [...new Set(picked.map(p => agentName(p.agentId)))].join(", ") + (reason.trim() ? " sees your note." : " sees that you said no.") });
  };
  return (
    <div className={styles.batch} role="toolbar" aria-label="Selected proposals">
      <div className={styles.batchTop}>
        <SelectBox inline checked={picked.length === total} mixed={picked.length < total} label="Select all" onToggle={onAll} />
        <span className={styles.batchCount}>{picked.length} selected</span>
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => setRejectOpen(true)}>Reject</Button>
      </div>
      <HoldToConfirm label={busy ? "Approving " + noun : "Hold to approve " + noun} confirmedLabel="Approved" tone="accent" icon={<Check strokeWidth={1.75} />} disabled={busy} onConfirm={() => void run("approve")} className={styles.batchHold} />
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent title={"Reject " + noun} description="Nothing is sent. Each agent sees your note and can try again." className={styles.rejectDialog}>
          <div className={styles.dialogBody}>
            <Textarea label="Note" description="Optional, the same for each" value={reason} onChange={e => setReason(e.target.value)} placeholder="Not this week" rows={3} />
            <div className={styles.dialogActions}>
              <Button variant="ghost" onClick={() => setRejectOpen(false)}>Cancel</Button>
              <button type="button" className={styles.rejectButton} disabled={busy} onClick={() => void run("reject")}>
                <CircleX size={16} strokeWidth={1.75} aria-hidden="true" />{busy ? "Rejecting" : "Reject " + noun}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The thread a proposal was opened from. */
type ThreadPlace = { mailbox: MailboxId; threadId: string };

function ProposalView({ id, back, agentName, agentSrc, ownerSrc, mobile }: { id: string; back?: ThreadPlace; agentName: (id: string) => string; agentSrc: (id: string) => string | undefined; ownerSrc?: string; mobile: boolean }) {
  // Closing goes where the back button would: to the thread it was opened from, or to the list. Esc does the same,
  // except while typing or with a dialog open.
  const close = () => back ? go({ screen: "mail", ...back }) : go({ screen: "approvals" });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (e.key !== "Escape" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.querySelector("[role='dialog']") || (t instanceof Element && t.closest("input, textarea, [contenteditable='true']"))) return;
      close();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });
  const d = useData<ProposalDetail>("/proposals/" + id);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The button says it's done only once the server has done it: Touch ID comes between the hold and the send.
  const [approved, setApproved] = useState(false);
  if (d.error) return <div className={styles.detail}><Alert tone="danger" title="This proposal could not load">{d.error}</Alert></div>;
  if (!d.data) return <div className={styles.detail}><Skeleton lines={10} /></div>;
  const { proposal: p, baseline, thread } = d.data;
  const i = p.intent;
  const inThread = new Set((thread?.emails ?? []).flatMap(e => [...e.from, ...e.to, ...(e.cc ?? [])]).map(a => a.email.toLowerCase()));

  const approve = async () => {
    setError(null);
    try { await api.post("/proposals/" + p.id + "/approve"); setApproved(true); d.reload(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const reject = async () => {
    setBusy(true);
    try { await api.post("/proposals/" + p.id + "/reject", { reason }); setRejectOpen(false); d.reload(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const timeline = d.data.audit.map(a => ({ id: String(a.id), at: a.at, actor: a.actor.kind === "human" ? "You" : a.actor.kind === "agent" ? agentName(a.actor.id) : a.actor.id === "autopilot" ? "Autopilot" : "Batavia", title: a.summary,
    avatar: a.actor.kind === "human" ? ownerSrc : a.actor.kind === "agent" ? agentSrc(a.actor.id) : undefined, icon: actionIcon(a.action),
    tone: a.action === "proposal.rejected" || a.action === "proposal.failed" ? "danger" as const : a.action === "proposal.executed" ? "success" as const : "neutral" as const }));

  return (
    <article className={styles.detailPane} aria-labelledby="pv-title">
      {!mobile && <Tooltip content="Close (Esc)"><Button variant="ghost" size="sm" className={styles.close} aria-label="Close" onClick={close}><X size={16} strokeWidth={1.75} aria-hidden="true" /></Button></Tooltip>}
      <ScrollArea className={styles.scroll} label="Proposal">
        <div className={styles.detail}>
          {/* Opened from a thread: the way back is to that thread, on phone and desktop alike. */}
          {back ? <Button variant="ghost" size="sm" className={styles.back} onClick={() => go({ screen: "mail", ...back })}><ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />{thread?.subject || "Back to the thread"}</Button>
            : mobile && <Button variant="ghost" size="sm" onClick={() => go({ screen: "approvals" })}><ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />Approvals</Button>}
          <header className={styles.detailHeader}>
            <div className={styles.byline}>
              <Avatar name={agentName(p.agentId)} src={agentSrc(p.agentId)} size="sm" />
              <span>{agentName(p.agentId)} proposed {i.type === "send" ? "an email" : i.type === "rsvp" ? "an answer to an invitation" : "an invite"}</span>
              <span className={styles.dim}>{fullTime(p.createdAt)}</span>
            </div>
            <h2 id="pv-title" className={styles.detailTitle}>{i.type === "send" ? i.subject : i.type === "rsvp" ? describeShort(i) : i.title}</h2>
            {thread && <a className={styles.source} href={"#/inbox/" + thread.id}>From the thread “{thread.subject}”</a>}
            {d.data?.room && <a className={styles.source} href={"#/rooms/" + d.data.room.id}>Asked in {d.data.room.name}</a>}
          </header>

          {p.status === "executed" && i.type === "event" && <Alert tone="success" title="Added to your calendar">{(p.decidedAt ? "Approved at " + clock(p.decidedAt) + ". " : "") + "Invites went to " + i.attendees.map(t => t.email).join(", ") + "."}</Alert>}
          {p.status === "executed" && i.type === "rsvp" && <Alert tone="success" title={i.answer === "declined" ? "Declined" : "Answered"}>{"Told " + (i.organizer.name || i.organizer.email) + (i.answer === "declined" ? " you can\u2019t make it, and took it off your calendar." : i.answer === "tentative" ? " maybe, and put it on your calendar." : " you\u2019re going, and put it on your calendar.")}</Alert>}
          {p.status === "held" && <HeldAlert id={p.id} until={p.autopilot?.holdUntil} total={holdSeconds(p)} />}
          {p.status === "pending" && p.autopilot && <WaitedAlert autopilot={p.autopilot} />}
          {p.status === "executed" && i.type === "send" && <SendStatus approvedAt={p.decidedAt} onItsOwn={p.decidedBy?.kind === "policy"} to={i.to.map(t => t.email)} delivery={d.data?.delivery ?? null} />}
          {p.status === "rejected" && <Alert tone="info" title="Rejected">{p.reason ? "Your note to the agent: " + p.reason : "No note was left for the agent."}</Alert>}
          {p.status === "failed" && <Alert tone="danger" title="Approved, but the send failed">{p.result?.error}</Alert>}
          {p.status === "pending" && p.risk.flags.length > 0 && (
            <Alert tone={p.risk.level === "high" ? "danger" : "warning"} title={p.risk.level === "high" ? "Read this before approving" : "Check the details"}>
              <ul className={styles.flags}>{p.risk.flags.map(f => <li key={f.code + f.message}>{f.message}</li>)}</ul>
            </Alert>
          )}
          {p.autopilot && <ChecksList checks={p.autopilot.checks} />}
          {i.rationale && <p className={styles.rationale}><span className={styles.dim}>Agent’s note</span>{i.rationale}</p>}

          <section className={styles.sheet} aria-label={i.type === "send" ? "Message" : i.type === "rsvp" ? "Answer" : "Invite"}>
            {i.type === "send" ? (
              <>
                <Field label="To"><Recipients list={i.to} known={inThread} hasThread={!!thread} /></Field>
                {!!i.cc?.length && <Field label="Cc"><Recipients list={i.cc} known={inThread} hasThread={!!thread} /></Field>}
                <Field label="Subject"><span>{i.subject}</span></Field>
                <div className={styles.diffHead}>
                  {baseline && baseline.intent.type === "send"
                    ? <span>Changes since the version you {baseline.status === "rejected" ? "rejected" : "saw"}{baseline.reason ? ": “" + baseline.reason + "”" : ""}</span>
                    : <span>New message</span>}
                  <span className={styles.legend}><span data-kind="add">Added</span>{baseline && <span data-kind="remove">Removed</span>}</span>
                </div>
                <pre className={styles.diff} aria-label="Message body with changes">
                  {diffLines(baseline && baseline.intent.type === "send" ? baseline.intent.body : "", i.body)
                    .filter((l, n, all) => !(l.kind === "remove" && l.text === "" && !baseline) && !(n === 0 && l.kind === "remove" && l.text === "" && all.length > 1))
                    .map((l, n) => <span key={n} className={styles.line} data-kind={l.kind}><span className={styles.sign} aria-hidden="true">{l.kind === "add" ? "+" : l.kind === "remove" ? "−" : " "}</span><span className={styles.sr}>{l.kind === "add" ? "Added: " : l.kind === "remove" ? "Removed: " : ""}</span>{l.text || " "}</span>)}
                </pre>
              </>
            ) : i.type === "rsvp" ? (
              <>
                <Field label="Answer"><span>{RSVP_ANSWER[i.answer]}</span></Field>
                <Field label="Event"><span>{i.title}</span></Field>
                <Field label="When"><span>{eventWhen(i.start, i.durationMinutes)}</span></Field>
                <Field label="Organizer"><Recipients list={[i.organizer]} known={inThread} hasThread={!!thread} /></Field>
              </>
            ) : (
              <>
                <Field label="When"><span>{eventWhen(i.start, i.durationMinutes)}</span></Field>
                <Field label="Invite"><Recipients list={i.attendees} known={inThread} hasThread={!!thread} /></Field>
                <Field label="Video"><span>{i.addVideoLink ? "Jitsi link, created when you approve" : "None"}</span></Field>
                {i.description && <Field label="Notes"><span>{i.description}</span></Field>}
              </>
            )}
          </section>

          {p.status === "pending" && (
            <div className={styles.actions} data-tip="hold">
              <HoldToConfirm label={i.type === "send" ? "Hold to approve and send" : i.type === "rsvp" ? "Hold to approve and answer" : "Hold to approve and invite"} confirmedLabel={i.type === "send" ? "Sent" : i.type === "rsvp" ? "Answered" : "Invited"} confirmed={approved} tone="accent" icon={<Check strokeWidth={1.75} />} onConfirm={() => void approve()} />
              <Button variant="secondary" onClick={() => setRejectOpen(true)}>Reject</Button>
            </div>
          )}
          {error && <Alert tone="danger" title="That did not go through">{error}</Alert>}

          <section className={styles.history} aria-labelledby="pv-history">
            <h3 id="pv-history" className={styles.sectionHeading}>History</h3>
            <Timeline events={timeline} now={Date.now()} label="Proposal history" timeZone={TZ} headingLevel={4} />
          </section>
        </div>
      </ScrollArea>
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent title={"Reject " + agentName(d.data.proposal.agentId) + "'s draft"} description={"Nothing is sent. " + agentName(d.data.proposal.agentId) + " sees your note and can try again."} className={styles.rejectDialog}>
          <div className={styles.dialogBody}>
            <Textarea label="Note" description="Optional" value={reason} onChange={e => setReason(e.target.value)} placeholder="Shorter, and don't commit to a date" rows={3} />
            {/* Cancel stays quiet; Reject is the one clear, deliberate action, in the danger tone but not the loudest thing on screen. */}
            <div className={styles.dialogActions}>
              <Button variant="ghost" onClick={() => setRejectOpen(false)}>Cancel</Button>
              <button type="button" className={styles.rejectButton} disabled={busy} onClick={() => void reject()}>
                <CircleX size={16} strokeWidth={1.75} aria-hidden="true" />{busy ? "Rejecting" : "Reject draft"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </article>
  );
}

/** The answer an RSVP gives, as the organizer will read it. */
const RSVP_ANSWER = { accepted: "Yes, going", tentative: "Maybe", declined: "No, not going" } as const;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className={styles.field}><span className={styles.fieldLabel}>{label}</span><div className={styles.fieldValue}>{children}</div></div>;
}
function Recipients({ list, known, hasThread }: { list: EmailAddress[]; known: Set<string>; hasThread: boolean }) {
  return (
    <span className={styles.recipients}>
      {list.map(r => {
        const outside = hasThread && !known.has(r.email.toLowerCase());
        return <span key={r.email} className={styles.recipient}>{r.name ? r.name + " " : ""}<span className={styles.dim}>{r.email}</span>{outside && <Badge size="sm" tone="danger">Not on thread</Badge>}</span>;
      })}
    </span>
  );
}

/** An approved send: Sent until the recipient's server accepts it, then Delivered. A bounce marks the proposal failed instead. */
function SendStatus({ approvedAt, onItsOwn, to, delivery }: { approvedAt?: string; onItsOwn?: boolean; to: string[]; delivery: ProposalDetail["delivery"] }) {
  const approved = approvedAt ? (onItsOwn ? "Every check passed and nobody pressed Undo. It left at " : "Approved at ") + clock(approvedAt) + ". " : "";
  const sent = onItsOwn ? "Sent on its own" : "Sent";
  const delivered = !!delivery?.deliveredAt || !!delivery?.local;
  return delivered
    ? <Alert tone="success" title="Delivered">{approved + "Delivered to " + to.join(", ") + (delivery?.deliveredAt ? " at " + clock(delivery.deliveredAt) : "") + "."}</Alert>
    : <Alert tone="success" title={sent}>{approved + "Sent to " + to.join(", ") + ". It shows as delivered once their mail server accepts it."}</Alert>;
}

/** On a list row: sent by Autopilot, or why a reply waited instead. */
function AutopilotMark({ p }: { p: ProposalWithSummary }) {
  if (p.decidedBy?.kind === "policy") return <Badge size="sm" className={styles.mark} icon={<AutopilotIcon size={12} strokeWidth={2} />}>{p.status === "failed" ? "Failed on its own" : "Sent on its own"}</Badge>;
  if (p.status !== "pending" || !p.autopilot) return null;
  if (p.autopilot.heldBack) return <Badge size="sm" className={styles.mark}>Not sent on its own</Badge>;
  const failed = p.autopilot.checks.filter(c => !c.ok);
  return failed.length ? <Badge size="sm" className={styles.mark}>{"Waited: " + (failed.length === 1 ? CHECK_SHORT[failed[0]!.id] : failed.length + " checks")}</Badge> : null;
}

function HeldAlert({ id, until, total }: { id: string; until?: string; total: number }) {
  const left = useSecondsLeft(until);
  return (
    <>
      <Alert tone="info" title={until ? "Sends on its own at " + clock(until) : "Sending on its own"}>Every check passed. Undo keeps it here for you to approve, edit or reject.</Alert>
      <div className={autopilotStyles.detailActions}><Button variant="secondary" onClick={() => void undoHeld(id)}><Undo2 size={16} strokeWidth={1.75} aria-hidden="true" />Undo</Button>{until && <Countdown left={left} total={total} />}</div>
    </>
  );
}

