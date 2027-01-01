import { useCallback, useEffect, useMemo, useState } from "react";
import { Archive, CalendarCheck2, ChevronRight, Mail, MessageSquareOff, MoreHorizontal, Pencil, UserPlus } from "lucide-react";
import { EmojiPanel } from "../components/EmojiPanel";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { HoldToConfirm } from "@/components/arc/hold-to-confirm/hold-to-confirm";
import { go } from "../lib/route";
import { NewRoomDialog } from "./NewRoom";
import { agentStatus, isActive, isPaused } from "./Agents";
import { PRODUCT_NAME } from "@batavia/core/brand";
import { avatarSrc } from "../lib/avatars";
import { readStored, writeStored } from "../lib/persist";
import { Avatar } from "@/components/arc/avatar/avatar";
import { AvatarGroup } from "@/components/arc/avatar-group/avatar-group";
import { Button } from "@/components/arc/button/button";
import { ChatThread, highlightMentions, type ChatDraft, type ChatMessage, type ChatParticipant, type SendPrompt } from "@/components/arc/chat-thread/chat-thread";
import { ResizablePanel, ResizablePanels } from "@/components/arc/resizable-panels/resizable-panels";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { api, type Bootstrap, type ProposalWithSummary, type Room, type RoomMessage } from "../lib/api";
import { changed, useData } from "../lib/live";
import { showToast } from "../lib/toast";
import { listTime } from "../lib/format";
import { describeShort, RiskBadge, rsvpMeta } from "./shared";
import styles from "./room.module.css";

/** What became of a draft, in the room's words. */
const DRAFT_STATE: Record<ProposalWithSummary["status"], string> = { pending: "Waiting for you", held: "Sending on its own", approved: "Approved", executed: "Sent", rejected: "Rejected", failed: "Didn't go out" };

/** A draft an agent linked from its message: what it is, where it stands, and one click to the approval. */
function DraftCard({ proposal }: { proposal: ProposalWithSummary }) {
  const i = proposal.intent;
  const sent = proposal.status === "executed" && i.type === "event" ? "Invite sent" : proposal.status === "executed" && i.type === "rsvp" ? "Answered" : DRAFT_STATE[proposal.status];
  const who = i.type === "send" ? "To " + i.to.map(a => a.name || a.email).join(", ") : i.type === "rsvp" ? rsvpMeta(i) : new Date(i.start).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <a className={styles.draft} href={"#/approvals/" + proposal.id} data-state={proposal.status}>
      <span className={styles.draftIcon} aria-hidden="true">{i.type === "send" ? <Mail size={16} strokeWidth={1.75} /> : <CalendarCheck2 size={16} strokeWidth={1.75} />}</span>
      <span className={styles.draftText}>
        <span className={styles.draftTitle}>{i.type === "send" ? i.subject : i.type === "rsvp" ? describeShort(i) : i.title}</span>
        <span className={styles.draftMeta}>{who} · <span className={styles.draftState}>{sent}</span></span>
      </span>
      <span className={styles.draftAction}>{proposal.status === "pending" ? "Review" : "Open"}<ChevronRight size={14} strokeWidth={2} aria-hidden="true" /></span>
    </a>
  );
}

/** The quick reactions before you have used any. */
const QUICK = ["👍", "❤️", "😂", "🎉", "👀", "🙏"];

export function RoomScreen({ roomId, boot, mobile }: { roomId: string; boot: Bootstrap | null; mobile: boolean }) {
  const messages = useData<RoomMessage[]>("/rooms/" + roomId + "/messages", { keepPrevious: true });
  const pending = useData<ProposalWithSummary[]>("/proposals?status=pending");
  // Every proposal, for the Review cards under agents' messages: a card keeps showing what became of its draft.
  const proposals = useData<ProposalWithSummary[]>("/proposals", { keepPrevious: true });
  const [split] = useState<number[]>(() => readStored("local", "room.split", [70, 30], v => Array.isArray(v) && v.length === 2 && v.every(x => typeof x === "number" && x > 0)));
  const typingNow = useData<{ id: string; until: string }[]>("/rooms/" + roomId + "/typing", { keepPrevious: true });
  // Typing ends on its own after a few seconds; the server doesn't announce that, so the screen drops each name on time.
  const [now, setNow] = useState(() => Date.now());
  const typingIds = (typingNow.data ?? []).filter(x => Date.parse(x.until) > now).map(x => x.id);
  const nextEnd = Math.min(...(typingNow.data ?? []).map(x => Date.parse(x.until)).filter(t => t > now));
  useEffect(() => {
    if (!Number.isFinite(nextEnd)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextEnd - Date.now()) + 50);
    return () => window.clearTimeout(timer);
  }, [nextEnd]);
  useEffect(() => setNow(Date.now()), [typingNow.data]);
  // "Connected" lapses after ten quiet minutes with nothing from the server, so the members list rechecks each minute.
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), 60_000); return () => window.clearInterval(timer); }, []);
  const [editing, setEditing] = useState(false);
  const room = boot?.rooms.find(r => r.id === roomId);
  const agents = boot?.agents ?? [];
  const members = room ? agents.filter(a => room.memberIds.includes(a.id)) : [];

  const participants = useMemo<ChatParticipant[]>(() => boot ? [{ id: boot.owner.id, name: boot.owner.name, avatar: boot.ownerPhoto ? "/api/ui/photos/owner?v=" + encodeURIComponent(boot.ownerPhoto) : undefined }, ...boot.agents.map(a => ({ id: a.id, name: a.name, avatar: avatarSrc(a) ?? undefined })), { id: "system", name: PRODUCT_NAME, avatar: "/icon-192.png" }] : [], [boot]);
  const ownerId = boot?.owner.id;
  // A reply shows who and what it answers; a deleted original simply drops the quote.
  const quoteFor = useCallback((id?: string) => {
    const o = id ? messages.data?.find(m => m.id === id) : undefined;
    if (!o) return undefined;
    const who = o.author.kind === "human" ? (boot?.owner.name ?? "You") : boot?.agents.find(a => a.id === o.author.id)?.name ?? o.author.id;
    return { id: o.id, author: who, text: o.text };
  }, [messages.data, boot]);
  const chat = useMemo<ChatMessage[]>(() => (messages.data ?? []).map(m => ({ id: m.id, authorId: m.author.kind === "system" ? "system" : m.author.id, text: m.text, createdAt: m.createdAt, status: "sent", edited: !!m.editedAt,
    reactions: m.reactions?.map(r => ({ emoji: r.emoji, count: r.by.length, mine: r.by.some(b => b.kind === "human" && b.id === ownerId) })),
    replyTo: quoteFor(m.replyTo) })), [messages.data, ownerId, quoteFor]);
  const base = "/rooms/" + roomId + "/messages/";
  // The quick row is your most recent reactions, like Slack's; the full picker sits behind its +. Kept per browser.
  const [recent, setRecent] = useState<string[]>(() => readStored("local", "emoji.recent", QUICK, v => Array.isArray(v) && v.every(x => typeof x === "string")));
  const quick = [...new Set([...recent, ...QUICK])].slice(0, QUICK.length);
  const react = (id: string, emoji: string) => {
    const next = [emoji, ...recent.filter(e => e !== emoji)].slice(0, 24);
    setRecent(next);
    writeStored("local", "emoji.recent", next);
    void api.post(base + id + "/reactions", { emoji }).then(() => messages.reload());
  };
  // Delete hides the message at once; Undo in the toast restores it. After the toast the server purges it.
  const remove = async (id: string) => {
    await api.post(base + id + "/delete", {});
    messages.reload();
    showToast({ title: "Message deleted", duration: 6000, action: { label: "Undo", onClick: () => void api.post(base + id + "/restore", {}).then(() => messages.reload()) } });
  };
  const theirs = (pending.data ?? []).filter(p => room?.memberIds.includes(p.agentId));

  if (!boot) return <div className={styles.pad}><Skeleton lines={8} /></div>;
  if (!room) return <div className={styles.pad}><EmptyState icon={<MessageSquareOff />} title="This room does not exist" description="It may have been renamed. Pick a room from the sidebar." /></div>;

  // With several agents in the room, a message that mentions none and answers none gets no reply. Ask first, with the likely
  // choice first: replying to the agent that spoke last (a reply counts as asking it), then each agent, running ones first.
  const roomAgents = agents.filter(a => !a.revokedAt && room.memberIds.includes(a.id));
  const confirmSend = (d: ChatDraft): SendPrompt | null => {
    if (roomAgents.length < 2 || d.replyTo || !d.text) return null;
    const text = d.text.toLowerCase();
    if (roomAgents.some(a => text.includes("@" + a.name.toLowerCase()))) return null;
    const last = messages.data?.at(-1);
    const lastAgent = last?.author.kind === "agent" ? roomAgents.find(a => a.id === last.author.id) : undefined;
    const others = roomAgents.filter(a => a.id !== lastAgent?.id).sort((a, b) => Number(isActive(b)) - Number(isActive(a)));
    return { message: "No agent will answer this. Ask one:", options: [
      // The tag goes in the text too, so the bubble says who it was for, as with the other choices.
      ...(last && lastAgent ? [{ label: "Reply to " + lastAgent.name, send: (x: ChatDraft) => ({ ...x, replyTo: last.id, text: "@" + lastAgent.name + " " + x.text }) }] : []),
      ...others.map(a => ({ label: "@" + a.name, send: (x: ChatDraft) => ({ ...x, text: "@" + a.name + " " + x.text }) })),
      { label: "Send anyway", send: (x: ChatDraft) => x },
    ] };
  };

  const main = (
      <section className={styles.main} aria-labelledby="room-title" data-tip="room">
        <header className={styles.header}>
          <div className={styles.heading}>
            <h1 id="room-title" className={styles.title}>{room.name}</h1>
            <p className={styles.topic}>{room.topic}</p>
          </div>
          <div className={styles.headerActions}>
            {/* The faces are the way in to who is in the room, as in Slack: they open the member picker. */}
            <button type="button" className={styles.people} disabled={!!room.archivedAt} onClick={() => setEditing(true)} aria-label={"People in " + room.name + ". Add or remove agents"} title="Add or remove agents">
              <AvatarGroup members={[{ name: boot.owner.name, src: boot.ownerPhoto ? "/api/ui/photos/owner?v=" + encodeURIComponent(boot.ownerPhoto) : undefined }, ...members.map(m => ({ name: m.name, src: avatarSrc(m) ?? undefined }))]} size="sm" max={5} label={"People in " + room.name} />
            </button>
            {!room.archivedAt && <DropdownMenu iconOnly label="Room options" icon={<MoreHorizontal size={16} strokeWidth={1.75} />} items={[
              { label: "Add or remove agents", icon: <UserPlus size={16} strokeWidth={1.75} />, onSelect: () => setEditing(true) },
              { label: "Edit room", icon: <Pencil size={16} strokeWidth={1.75} />, onSelect: () => setEditing(true) },
              { label: "Archive room", icon: <Archive size={16} strokeWidth={1.75} />, separatorBefore: true, onSelect: () => void api.post("/rooms/" + room.id + "/archive", {}).then(changed) },
            ]} />}
          </div>
        </header>
        {room.archivedAt && (
          // Archived rooms keep their history but take no new messages, from you or from agents.
          <div className={styles.archived} role="status">
            <p><b>Archived.</b> Agents can no longer see this room. Restore it to talk here again.</p>
            <div className={styles.archivedActions}>
              <Button variant="secondary" onClick={() => void api.post("/rooms/" + room.id + "/restore", {}).then(changed)}>Restore</Button>
              <HoldToConfirm label="Hold to delete room" confirmedLabel="Deleted" tone="danger"
                onConfirm={() => void api.post("/rooms/" + room.id + "/delete", {}).then(() => { changed(); go({ screen: "archivedRooms" }); })} />
            </div>
          </div>
        )}
        {/* Keyed by room: its fields start from the room it opens on, never from the room you were in before. */}
        <NewRoomDialog key={room.id} open={editing} onOpenChange={setEditing} agents={agents} room={room} />
        <div className={styles.thread}>
          {messages.loading ? <div className={styles.pad}><Skeleton lines={6} avatar /></div> : (
            <ChatThread key={roomId} statuses={false} composer={!room.archivedAt} participants={participants} currentUserId={boot.owner.id} messages={chat} allowAttachments={false}
              placeholder={"Message " + room.name} label={room.name + " messages"}
              defaultText={readStored("session", "draft.room." + roomId, "", v => typeof v === "string")} onTextChange={t => writeStored("session", "draft.room." + roomId, t)}
              onSend={async d => { if (d.text.trim()) { await api.post("/rooms/" + roomId + "/messages", { text: d.text.trim(), ...(d.replyTo ? { replyTo: d.replyTo } : {}) }); messages.reload(); } }}
              replies
              confirmSend={confirmSend}
              typing={typingIds}
              reactions={quick}
              morePicker={pick => <EmojiPanel onPick={pick} />}
              onReact={react}
              onEdit={async (id, text) => { await api.patch(base + id, { text }); messages.reload(); }}
              onDelete={id => void remove(id)} deletable="all"
              mentionable={participants.filter(p => room.memberIds.includes(p.id) && p.id !== boot.owner.id)}
              renderText={text => highlightMentions(text, agents.map(a => a.name))}
              renderAfter={id => {
                const ids = messages.data?.find(m => m.id === id)?.proposalIds ?? [];
                const found = ids.map(pid => proposals.data?.find(p => p.id === pid)).filter((p): p is ProposalWithSummary => !!p);
                return found.length ? <div className={styles.drafts}>{found.map(p => <DraftCard key={p.id} proposal={p} />)}</div> : null;
              }} />
          )}
        </div>
      </section>
  );
  const side = (
      <aside className={styles.side} aria-label="Room details">
        <section className={styles.block} aria-labelledby="room-pending">
          <h2 id="room-pending" className={styles.blockHeading}>Waiting for you</h2>
          {theirs.length === 0 ? <p className={styles.muted}>No proposals from this room.</p> : (
            <ul className={styles.list}>
              {theirs.map(p => (
                <li key={p.id} className={styles.item}>
                  <span className={styles.itemTitle}>{describeShort(p.intent)}</span>
                  <span className={styles.muted}>{(agents.find(a => a.id === p.agentId)?.name ?? p.agentId) + ", " + listTime(p.createdAt)}</span>
                  <span className={styles.itemActions}><RiskBadge risk={p.risk} /><Button size="sm" variant="secondary" onClick={() => { window.location.hash = "#/approvals/" + p.id; }}>Review</Button></span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className={styles.block} aria-labelledby="room-members">
          <div className={styles.blockTop}>
            <h2 id="room-members" className={styles.blockHeading}>Agents</h2>
            {!room.archivedAt && <button type="button" className={styles.manage} onClick={() => setEditing(true)}>Add or remove</button>}
          </div>
          <ul className={styles.list}>
            {members.map(a => (
              <li key={a.id} className={styles.member}>
                <Avatar name={a.name} src={avatarSrc(a) ?? undefined} size="sm" />
                <span className={styles.itemTitle}>{a.name}</span>
                <span className={styles.presence} data-on={agentStatus(a, isPaused(boot, a.id)).on || undefined}>{agentStatus(a, isPaused(boot, a.id)).text}</span>
                {a.description && <span className={styles.muted}>{a.description}</span>}
              </li>
            ))}
          </ul>
        </section>
      </aside>
  );
  // On a phone there is no side panel. On a computer the line between the two can be dragged; the split is kept per browser.
  if (mobile) return <div className={styles.page} data-mobile>{main}</div>;
  return (
    <ResizablePanels label="Room" className={styles.panels} onLayoutChange={sizes => writeStored("local", "room.split", sizes)}>
      <ResizablePanel id="conversation" label="Conversation" defaultSize={split[0]!} minSize={420}>{main}</ResizablePanel>
      <ResizablePanel id="details" label="Room details" defaultSize={split[1]!} minSize={260} maxSize={560}>{side}</ResizablePanel>
    </ResizablePanels>
  );
}

/** Archived rooms, newest first: each opens read-only, with Restore and Delete. */
export function ArchivedRoomsScreen({ rooms }: { rooms: Room[] }) {
  const sorted = [...rooms].sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""));
  return (
    <div className={styles.archivePage}>
      <h1 className={styles.title}>Archived rooms</h1>
      {sorted.length ? (
        <ul className={styles.archiveList}>
          {sorted.map(r => (
            <li key={r.id}><a className={styles.archiveRow} href={"#/rooms/" + r.id}>
              <span className={styles.archiveName}>{r.name}</span>
              <span className={styles.archiveMeta}>{r.topic ? r.topic + " · " : ""}archived {listTime(r.archivedAt!)}</span>
            </a></li>
          ))}
        </ul>
      ) : <p className={styles.muted}>Nothing archived.</p>}
    </div>
  );
}
