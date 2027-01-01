import { Avatar } from "@/components/arc/avatar/avatar";
import { isActive } from "./Agents";
import { readStored, writeStored } from "../lib/persist";
import { AvatarGroup } from "@/components/arc/avatar-group/avatar-group";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { ChatComposer } from "@/components/arc/chat-thread/chat-thread";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { ScrollArea } from "@/components/arc/scroll-area/scroll-area";
import { Timeline } from "@/components/arc/timeline/timeline";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { ChevronDown, ChevronsUpDown, CircleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, type Bootstrap, type Proposal, type RoomMessage, type ThreadDetail } from "../lib/api";
import { Countdown, holdSeconds, UndoHeld, useSecondsLeft } from "./Autopilot";
import { changed, useData } from "../lib/live";
import { fullTime, TZ } from "../lib/format";
import { actionIcon, describeShort, RiskBadge } from "./shared";
import { avatarSrc } from "../lib/avatars";
import { go, parse } from "../lib/route";
import styles from "./agentPanel.module.css";

/** "1 sending, 2 waiting": held replies leave on their own, the rest wait for you. */
const paneNote = (ps: Proposal[]) => {
  const held = ps.filter(p => p.status === "held").length, waiting = ps.length - held;
  return [held && held + " sending", waiting && waiting + " waiting"].filter(Boolean).join(", ") || undefined;
};

/** A reply Autopilot is holding: who wrote it, the countdown, and Undo. */
function HeldItem({ p, name, src }: { p: Proposal; name: string; src?: string }) {
  const left = useSecondsLeft(p.autopilot?.holdUntil);
  return (
    <li className={styles.item}>
      <Avatar name={name} src={src} size="sm" />
      <div className={styles.itemText}>
        <span className={styles.itemTitle}>{describeShort(p.intent)}</span>
        <span className={styles.itemMeta}><Countdown left={left} total={holdSeconds(p)} /></span>
      </div>
      <UndoHeld id={p.id} />
    </li>
  );
}

/** Review goes to the draft's card in the open thread, where it can be approved; without one, to Approvals with the way back. */
function review(id: string) {
  const card = document.querySelector<HTMLElement>('[data-proposal="' + id + '"]');
  if (card) { card.scrollIntoView({ behavior: "smooth", block: "center" }); card.querySelector<HTMLElement>("button")?.focus({ preventScroll: true }); return; }
  const here = parse(window.location.hash);
  go({ screen: "approvals", proposalId: id, back: here.screen === "mail" && here.threadId ? { mailbox: here.mailbox, threadId: here.threadId } : undefined });
}

/** Agent work on the open thread: what is waiting for you, what agents did, and a line to ask them. */
export function AgentPanel({ threadId, boot, embedded }: { threadId: string; boot: Bootstrap | null; embedded?: boolean }) {
  const detail = useData<ThreadDetail>("/threads/" + threadId);
  const asks = useData<RoomMessage[]>("/threads/" + threadId + "/asks");
  const agents = (boot?.agents ?? []).filter(a => !a.revokedAt);
  // Who to ask: agents in Inbox triage, where the question is posted. The one picked last, else one that is running.
  const triage = boot?.rooms.find(r => r.id === "triage");
  const askable = agents.filter(a => triage?.memberIds.includes(a.id));
  const [picked, setPicked] = useState(() => readStored("local", "ask.agent", "", v => typeof v === "string"));
  const target = askable.find(a => a.id === picked) ?? askable.find(a => isActive(a)) ?? askable[0];
  const targetPaused = !!target && (!!boot?.agentsPausedAt || !!boot?.pausedAgents?.[target.id]);
  const running = askable.find(a => a.id !== target?.id && isActive(a) && !boot?.agentsPausedAt && !boot?.pausedAgents?.[a.id]);
  const pick = (id: string) => { setPicked(id); writeStored("local", "ask.agent", id); };
  const name = (id: string) => id === "owner" ? "You" : agents.find(a => a.id === id)?.name ?? id;
  const src = (id: string) => { const a = agents.find(x => x.id === id); return a ? avatarSrc(a) ?? undefined : undefined; };
  const ownerSrc = boot?.ownerPhoto ? "/api/ui/photos/owner?v=" + encodeURIComponent(boot.ownerPhoto) : undefined;
  // Replies Autopilot is holding come first: they leave on their own unless you undo them.
  const pending = (detail.data?.proposals ?? []).filter(p => p.status === "held" || p.status === "pending").sort((a, b) => Number(b.status === "held") - Number(a.status === "held"));
  const events = (detail.data?.audit ?? []).slice(0, 12).map(a => ({
    // System steps (sending an approved draft) carry an internal id; people read them as the app itself, as Approvals does.
    id: String(a.id), at: a.at, actor: a.actor.kind === "system" ? (a.actor.id === "autopilot" ? "Autopilot" : "Batavia") : name(a.actor.id), title: a.summary,
    avatar: a.actor.id === "owner" ? ownerSrc : src(a.actor.id), icon: actionIcon(a.action),
    tone: a.action === "proposal.rejected" || a.action === "proposal.failed" ? "danger" as const : a.action === "proposal.executed" || a.action === "mail.sent" ? "success" as const : "neutral" as const,
  }));
  // The question names the agent, so it is the one that answers, and carries this email, so it reads it and its reply shows here.
  const ask = async (text: string) => {
    if (!text.trim() || !target || targetPaused || !isActive(target)) return;
    await api.post("/rooms/triage/messages", { text: "@" + target.name + " " + text.trim(), threadId });
    writeStored("session", "draft.ask." + threadId, "");
    changed();
  };
  // Your questions read without the leading @name, which the line above them already says.
  const shown = (m: RoomMessage) => {
    if (m.author.kind !== "human") return { text: m.text, to: null };
    const to = agents.find(a => m.text.toLowerCase().startsWith("@" + a.name.toLowerCase() + " "));
    return { text: to ? m.text.slice(to.name.length + 2) : m.text, to: to?.name ?? null };
  };
  // After you ask: who is answering, until an agent replies. Two minutes without one says so instead of waiting forever.
  const last = asks.data?.at(-1);
  const waitingFor = last?.author.kind === "human" ? shown(last).to : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!waitingFor) return; const t = window.setInterval(() => setNow(Date.now()), 15_000); return () => window.clearInterval(t); }, [waitingFor]);
  const stale = !!last && now - Date.parse(last.createdAt) > 2 * 60_000;
  // Activity and Ask fold from their headers; folding one gives the other the full height. Remembered across emails.
  const [folded, setFolded] = useState<{ activity: boolean; ask: boolean }>(() => readStored("local", "panel.folded", { activity: false, ask: false },
    (v): v is { activity: boolean; ask: boolean } => !!v && typeof v === "object" && typeof (v as { activity?: unknown }).activity === "boolean" && typeof (v as { ask?: unknown }).ask === "boolean"));
  const fold = (pane: "activity" | "ask") => setFolded(f => { const next = { ...f, [pane]: !f[pane] }; writeStored("local", "panel.folded", next); return next; });
  // Newest at the bottom, in view.
  const exchangeRef = useRef<HTMLOListElement>(null);
  useEffect(() => { const el = exchangeRef.current; if (el) el.scrollTop = el.scrollHeight; }, [asks.data?.length, waitingFor]);

  const body = (
    <div className={styles.body}>
      <section aria-labelledby="ap-wait" className={styles.section}>
        <h3 id="ap-wait" className={styles.heading}>Waiting for you</h3>
        {pending.length === 0
          ? <p className={styles.muted}>No proposals on this thread.</p>
          : <ul className={styles.list}>
              {pending.map(p => p.status === "held"
                ? <HeldItem key={p.id} p={p} name={name(p.agentId)} src={src(p.agentId)} />
                : (
                <li key={p.id} className={styles.item}>
                  <Avatar name={name(p.agentId)} src={src(p.agentId)} size="sm" />
                  <div className={styles.itemText}>
                    <span className={styles.itemTitle}>{describeShort(p.intent)}</span>
                    <span className={styles.itemMeta}>{name(p.agentId)}<RiskBadge risk={p.risk} /></span>
                  </div>
                  <Button variant="secondary" size="sm" onClick={() => review(p.id)}>Review</Button>
                </li>
              ))}
            </ul>}
      </section>
      <section aria-label="What agents did" className={styles.section}>
        {events.length === 0 ? <p className={styles.muted}>No agent has touched this thread yet.</p>
          : <Timeline events={events} now={Date.now()} label="Agent activity on this thread" timeZone={TZ} headingLevel={4} />}
      </section>
    </div>
  );

  return (
    <aside className={styles.panel} data-embedded={embedded || undefined} data-activity={folded.activity ? "folded" : "open"} aria-label="Agent panel">
      {!embedded && (
        <header className={styles.header} data-tip="panel">
          <h2 className={styles.title}>Agents</h2>
          <AvatarGroup members={agents.map(a => ({ name: a.name, src: avatarSrc(a) ?? undefined, status: isActive(a) ? "online" as const : "offline" as const }))} size="sm" max={4} label="Agents" />
        </header>
      )}
      <PaneHead title="Activity" open={!folded.activity} onToggle={() => fold("activity")} note={paneNote(pending)} first />
      {!folded.activity && (embedded ? body : <ScrollArea className={styles.scroll} label="Agent activity">{body}</ScrollArea>)}
      <section className={styles.askPane} aria-label="Ask an agent">
        <PaneHead title={target ? "Ask " + target.name : "Ask an agent"} open={!folded.ask} onToggle={() => fold("ask")} note={folded.ask && asks.data?.length ? asks.data.length + (asks.data.length === 1 ? " message" : " messages") : undefined}>
          {!folded.ask && target && askable.length > 1 && (
            <DropdownMenu label="Change agent" iconOnly icon={<ChevronsUpDown size={14} strokeWidth={1.75} />} align="end" items={askable.map(a => ({ label: a.name + (isActive(a) ? "" : ", not running"), icon: <span className={styles.liveDot} data-on={isActive(a) || undefined} aria-hidden="true" />, onSelect: () => pick(a.id) }))} />
          )}
        </PaneHead>
        {!folded.ask && <div className={styles.askInner}>
        {!!asks.data?.length && (
          // The exchange sits right above the box, like a chat, so what you asked and the answer are where you are looking.
          <section aria-label="Asked about this email" className={styles.exchange}>
            <ol ref={exchangeRef} className={styles.asks}>
              {asks.data.map(m => {
                const s = shown(m);
                const who = m.author.kind === "human" ? "You" : name(m.author.id);
                return (
                  <li key={m.id} className={styles.askItem}>
                    <Avatar name={who} src={m.author.kind === "human" ? ownerSrc : src(m.author.id)} size="sm" />
                    <div className={styles.askText}>
                      <span className={styles.askMeta}><span className={styles.askWho}>{who}</span>{s.to && <> to {s.to}</>} · <time dateTime={m.createdAt}>{fullTime(m.createdAt)}</time></span>
                      <p className={styles.askBody}>{s.text}</p>
                    </div>
                  </li>
                );
              })}
            </ol>
            {waitingFor && <p className={styles.askNote} role="status">{stale ? "No answer from " + waitingFor + " yet. It may be busy." : "Waiting for " + waitingFor + "\u2026"}</p>}
            <a className={styles.askRoom} href="#/rooms/triage">Open in Inbox triage</a>
          </section>
        )}
        {!agents.length ? (
          <div className={styles.noAgents}>
            <p className={styles.muted}>No agents connected yet.</p>
            <a className={styles.connectLink} href="#/agents/new">Connect an agent</a>
          </div>
        ) : !target ? <p className={styles.muted}>No agent is in Inbox triage. Add one from its page to ask it here.</p>
          : (
            <div className={styles.ask}>
              {targetPaused ? <p className={styles.askNote}>{target.name} is paused, so it wouldn&apos;t see a question now. Resume it from its page or your name menu.</p>
                : !target.lastSeenAt ? <p className={styles.askNote}>{target.name} hasn&apos;t connected yet, so it can&apos;t answer. {running ? <button type="button" className={styles.askSwitch} onClick={() => pick(running.id)}>Ask {running.name} instead</button> : <a href={"#/agents/" + target.id}>Set it up</a>}</p>
                : !isActive(target) ? (
                  // An agent that is off misses what is posted meanwhile (it listens from when it connects), so the box would post into silence.
                  <p className={styles.askNote}>{target.name} isn&apos;t running, so it wouldn&apos;t see a question now.
                    {running && <> <button type="button" className={styles.askSwitch} onClick={() => pick(running.id)}>Ask {running.name} instead</button></>}</p>
                ) : <>
                  <ChatComposer key={target.id} onSend={d => void ask(d.text)} placeholder="Ask about this email" allowAttachments={false}
                    defaultText={readStored("session", "draft.ask." + threadId, "", v => typeof v === "string")} onTextChange={t => writeStored("session", "draft.ask." + threadId, t)} />
                  {/* Asking here is what lets a first reply go out on its own, so say so before the owner sends the ask. */}
                  {boot?.autopilotSince && <p className={styles.askNote}>Autopilot is on. If you ask {target.name} to reply, its reply can send after {boot.autopilotHold ?? 60} seconds when every check passes.</p>}
                </>}
            </div>
          )}
        </div>}
      </section>
      {detail.error && <EmptyState icon={<CircleAlert />} title="Agent activity could not load" description={detail.error} />}
    </aside>
  );
}

/** A pane's header: its name, a chevron to fold it, an optional count while folded, and controls on the right. */
function PaneHead({ title, open, onToggle, note, first, children }: { title: string; open: boolean; onToggle: () => void; note?: string; first?: boolean; children?: React.ReactNode }) {
  return (
    <div className={styles.paneHead} data-first={first || undefined}>
      <button type="button" className={styles.paneToggle} aria-expanded={open} onClick={onToggle}>
        <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" className={styles.paneChevron} />{title}
        {note && <span className={styles.paneNote}>{note}</span>}
      </button>
      {children}
    </div>
  );
}
