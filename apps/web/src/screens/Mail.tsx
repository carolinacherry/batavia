import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { oneOf, readStored, usePersistentState, writeStored } from "../lib/persist";
import { AlarmClockOff, Bell, BellOff, Archive, Clock, FileText, SearchX, Send, ArrowLeft, Check, ChevronsUpDown, Mail, RotateCw, X, ChevronLeft, ChevronRight, FolderInput, Forward, Inbox, MailOpen, MoreHorizontal, OctagonAlert, PanelRight, Pencil, Plus, Reply, Star, Tag, Trash2 } from "lucide-react";

/** An empty mailbox shows the same icon as its sidebar entry. */
const EMPTY_ICON: Record<string, ReactNode> = { inbox: <Inbox />, starred: <Star />, snoozed: <Clock />, sent: <Send />, archive: <Archive />, junk: <OctagonAlert />, trash: <Trash2 /> };
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { labelPath, labelTree } from "../lib/labels";
import { changed } from "../lib/live";
import { DeleteLabelDialog, LabelDialog } from "./Labels";
import { Alert } from "@/components/arc/alert/alert";
import { Badge } from "@/components/arc/badge/badge";
import { Countdown, holdSeconds, UndoHeld, useSecondsLeft } from "./Autopilot";
import { Button } from "@/components/arc/button/button";
import { Drawer, DrawerContent } from "@/components/arc/drawer/drawer";
import { EmptyState } from "@/components/arc/empty-state/empty-state";
import { ResizablePanel, ResizablePanels } from "@/components/arc/resizable-panels/resizable-panels";
import { RichTextEditor, type RichTextEditorHandle } from "@/components/arc/rich-text-editor/rich-text-editor";
import { ScrollArea } from "@/components/arc/scroll-area/scroll-area";
import { SearchField } from "@/components/arc/search-field/search-field";
import { ExpandingSearch } from "@/components/arc/expanding-search/expanding-search";
import { MailSearchBar } from "./SearchOptions";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import { Skeleton } from "@/components/arc/skeleton/skeleton";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import { api, type AgentRecord, type Bootstrap, type Proposal, type ThreadDetail, type ThreadSummary } from "../lib/api";
import { prefetch, useData } from "../lib/live";
import { eventWhen, fullTime, listTime } from "../lib/format";
import { describeShort } from "./shared";
import { ProposalDecision } from "./Decision";
import { SelectBox } from "./SelectBox";
import { go, href, useMedia, type MailboxId } from "../lib/route";
import { useLongPress } from "../lib/long-press";
import { AgentPanel } from "./AgentPanel";
import { CopyAddress } from "./CopyAddress";
import { forwardAll, forwardEmail, MessageDetails, MessageMenu } from "./MessageMeta";
import { openDraft } from "../lib/drafts";
import { SendButton } from "./SendButton";
import { Attachments, MessageBody } from "./MessageBody";
import { EventDialog, type EventDraft } from "./EventDialog";
import { draftFromEmail, EventSuggestion } from "./EventFromMail";
import { FiltersDialog } from "./Filters";
import { InvitationCard } from "./InvitationCard";
import { ReportPhishingDialog } from "./ReportPhishing";
import { Tracked } from "./Tracked";
import { signatureHtml } from "./Signature";
import { splitQuote } from "@batavia/core/quote";
import { SnoozeMenu, snoozeLabel } from "./SnoozeMenu";
import { showToast } from "../lib/toast";
import { holdSend, UNDO_SEND_MS } from "../lib/undo-send";
import styles from "./mail.module.css";

type Props = { route: { mailbox: MailboxId; threadId?: string }; boot: Bootstrap | null; mobile: boolean };
const TITLES = { inbox: "Inbox", starred: "Starred", snoozed: "Snoozed", archive: "Archive", sent: "Sent", junk: "Spam", trash: "Trash" } as const;
/** Where Undo sends a thread back to, by the folder it was taken from. Views (Starred, labels) hold Inbox mail. */
const UNDO_PATH: Record<string, string> = { inbox: "inbox", archive: "archive", junk: "spam", trash: "trash" };
const MOVE_TARGETS = [
  { path: "inbox", label: "Inbox", from: ["archive", "junk", "trash", "starred"] },
  { path: "archive", label: "Archive", from: ["inbox", "junk", "trash", "starred"] },
  { path: "spam", label: "Spam", from: ["inbox", "archive", "trash", "starred"] },
  { path: "trash", label: "Trash", from: ["inbox", "archive", "junk", "starred"] },
] as const;
const PAST: Record<string, string> = { inbox: "moved to Inbox", archive: "archived", spam: "reported as spam", trash: "moved to Trash" };

function IconTool({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return <Tooltip content={label}><Button variant="ghost" size="sm" aria-label={label.replace(/ \(.\)$/, "")} onClick={onClick}>{children}</Button></Tooltip>;
}

const DONE: Record<string, string> = { inbox: "Moved to Inbox", archive: "Conversation archived", spam: "Reported as spam", trash: "Moved to Trash" };

export function MailScreen({ route, boot, mobile }: Props) {
  const [query, setQuery] = usePersistentState("session", "mail.query", "");
  // On a phone the search opens closed, so a search left behind would narrow the list with nothing showing why.
  const listShown = !route.threadId;
  useEffect(() => { if (mobile && listShown) setQuery(""); }, [mobile, listShown, setQuery]);
  const [view, setView] = usePersistentState("local", "mail.filter", "all", oneOf("all", "unread", "agents"));
  const [panel, setPanel] = usePersistentState("local", "mail.agentPanel", true, v => typeof v === "boolean");
  const list = useData<ThreadSummary[]>("/threads?mailbox=" + route.mailbox + (query ? "&q=" + encodeURIComponent(query) : ""), { keepPrevious: true });
  // Drafts waiting for you and replies Autopilot is holding, by thread. A held reply marks its thread "Sending".
  const pending = useData<{ status: string; intent: { threadId?: string } }[]>("/proposals?status=held,pending");
  const pendingThreads = useMemo(() => new Map((pending.data ?? []).filter(p => p.intent.threadId).map(p => [p.intent.threadId!, p.status])), [pending.data]);
  // The filter control only exists on the Inbox, so it only applies there: elsewhere a saved "Agent drafts" emptied the list.
  const filter = route.mailbox === "inbox" ? view : "all";
  // How many each inbox filter would show, beside its name.
  const counts = useMemo(() => { const all = list.data ?? []; return { all: all.length, unread: all.filter(t => t.unread).length, agents: all.filter(t => pendingThreads.has(t.id)).length }; }, [list.data, pendingThreads]);
  const threads = useMemo(() => (list.data ?? []).filter(t => filter === "unread" ? t.unread : filter === "agents" ? pendingThreads.has(t.id) : true), [list.data, filter, pendingThreads]);
  const searchRef = useRef<HTMLInputElement>(null);
  const mailboxes = boot?.mailboxes ?? [];
  const label = route.mailbox.startsWith("label-") ? mailboxes.find(m => m.id === route.mailbox) : undefined;
  const title = label ? labelPath(mailboxes, label.id) : TITLES[route.mailbox as keyof typeof TITLES];
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const labelName = (id: string) => mailboxes.find(m => m.id === id && m.role === null)?.name;
  useEffect(() => { if (route.threadId) document.querySelector("[data-thread='" + route.threadId + "']")?.scrollIntoView({ block: "nearest" }); }, [route.threadId, threads.length]);

  const open = (id: string) => go({ screen: "mail", mailbox: route.mailbox, threadId: id });

  // Selection for bulk actions. Shift-click selects a range from the last box clicked.
  const [refreshing, setRefreshing] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const lastPicked = useRef<string | null>(null);
  useEffect(() => { setPicked(new Set()); lastPicked.current = null; }, [route.mailbox]);
  const selected = useMemo(() => new Set([...picked].filter(id => threads.some(t => t.id === id))), [picked, threads]);
  // Phones have no hover to show the boxes: a long press starts selecting, then a tap picks or unpicks instead of opening.
  const touch = useMedia("(hover: none)");
  const longPress = useLongPress(id => setPicked(prev => new Set(prev).add(id)));
  // The anchor is read and moved outside the state updater: React may run an updater twice, and a moved anchor breaks the range.
  const toggle = (id: string, range: boolean) => {
    const from = range && lastPicked.current ? threads.findIndex(t => t.id === lastPicked.current) : -1, to = threads.findIndex(t => t.id === id);
    lastPicked.current = id;
    const span = from >= 0 && to >= 0 ? threads.slice(Math.min(from, to), Math.max(from, to) + 1).map(t => t.id) : [id];
    setPicked(prev => {
      const next = new Set(prev);
      const on = !prev.has(id);
      for (const x of span) if (on) next.add(x); else next.delete(x);
      return next;
    });
  };
  const each = (ids: string[], path: string, payload?: object) => Promise.all(ids.map(id => api.post("/threads/" + id + "/" + path, payload)));
  /** Moves threads, leaves the open one if it went, and offers Undo back to this folder. */
  const moveMany = async (ids: string[], path: string) => {
    await each(ids, path);
    changed(); setPicked(new Set());
    if (route.threadId && ids.includes(route.threadId)) go({ screen: "mail", mailbox: route.mailbox });
    const back = UNDO_PATH[route.mailbox] ?? "inbox";
    showToast({ title: (ids.length === 1 ? "Conversation " : ids.length + " conversations ") + PAST[path], action: back === path ? undefined : { label: "Undo", onClick: () => void each(ids, back).then(() => changed()) } });
  };
  // In Drafts, a new email's draft reopens in the compose window; a reply's draft opens with its conversation.
  const openFromDrafts = async (id: string) => {
    const d = await api.get<ThreadDetail>("/threads/" + id).catch(() => null);
    if (d && !d.thread.emails.length && d.thread.draft) openDraft(d.thread.draft);
    else go({ screen: "mail", mailbox: "drafts", threadId: id });
  };
  const markMany = async (ids: string[], seen: boolean) => { await each(ids, "seen", { seen }); changed(); setPicked(new Set()); };
  const ico = (I: typeof Archive) => <I size={16} strokeWidth={1.75} aria-hidden="true" />;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      // ⌘A selects every conversation in the list, unless you're in text (a field, or the open message's words).
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === "a" && threads.length && (t === document.body || t.closest?.("[aria-labelledby='mail-title']"))) {
        e.preventDefault();
        setPicked(new Set(threads.map(x => x.id)));
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || (t instanceof Element && t.closest("input, textarea, [contenteditable='true'], [role='dialog']"))) return;
      const i = threads.findIndex(x => x.id === route.threadId);
      if (e.key === "j" && threads.length) open(threads[Math.min(threads.length - 1, i + 1)]!.id);
      if (e.key === "k" && threads.length) open(threads[Math.max(0, i - 1)]!.id);
      if (e.key === "/") { e.preventDefault(); searchRef.current?.focus(); }
      if (e.key === "x" && route.threadId) toggle(route.threadId, false);
      // Esc clears a selection first; with nothing selected it closes the open thread.
      if (e.key === "Escape") { if (picked.size) setPicked(new Set()); else if (route.threadId) go({ screen: "mail", mailbox: route.mailbox }); }
      if (e.key === "e" && route.threadId) {
        const id = route.threadId, back = route.mailbox;
        void api.post("/threads/" + id + "/archive").then(() => {
          changed();
          const next = threads[i + 1] ?? threads[i - 1];
          go({ screen: "mail", mailbox: route.mailbox, threadId: next?.id });
          // The same Undo as the Archive button; Z works too.
          showToast({ title: "Conversation archived", action: { label: "Undo", onClick: () => void api.post("/threads/" + id + "/" + (back === "inbox" || back.startsWith("label-") ? "inbox" : back)).then(() => { changed(); go({ screen: "mail", mailbox: back, threadId: id }); }) } });
        });
      }
      if (e.key === "a") setPanel(p => !p);
      // l opens the Labels menu of the open thread.
      if (e.key === "l" && route.threadId) {
        e.preventDefault();
        // The menu opens on a pointer press, not a click event, so send it one.
        const trigger = document.querySelector<HTMLButtonElement>("[data-labels-menu] button");
        trigger?.focus();
        trigger?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, pointerType: "mouse" }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const listPane = (
    <section className={styles.listPane} aria-labelledby="mail-title">
      <header className={styles.listHeader}>
        <div className={styles.titleRow}>
          <div className={styles.titleStack}>
            {label?.parentId && <p className={styles.titleParent}>{labelPath(mailboxes, label.parentId)}</p>}
            <h1 id="mail-title" className={styles.title}>{label ? label.name : title}</h1>
          </div>
          {/* New mail arrives live; this is for when you want to be sure, as in Gmail. */}
          {/* On a phone search waits as an icon and grows over the title; what it finds also narrows the list under it. */}
          {mobile && <div className={styles.phoneSearch}><ExpandingSearch label="Search mail" placeholder="Search mail" anchor="end" expandedWidth={640} maxResults={6}
            items={query ? threads.map(t => ({ id: t.id, title: t.subject || "(no subject)", meta: (t.lastFrom.name || t.lastFrom.email) + " · " + t.preview })) : []}
            filter={(found, _, limit) => found.slice(0, limit)} onQueryChange={setQuery} emptyHint="Try fewer words."
            onSelect={item => go({ screen: "mail", mailbox: route.mailbox, threadId: item.id })} /></div>}
          <span className={styles.refresh} data-busy={refreshing || undefined}>
            <IconTool label="Refresh" onClick={() => { setRefreshing(true); changed(); setTimeout(() => setRefreshing(false), 700); }}>{ico(RotateCw)}</IconTool>
          </span>
          {label && <DropdownMenu iconOnly label="Label options" icon={<MoreHorizontal size={16} strokeWidth={1.75} />} items={[
            { label: "Rename label", icon: <Pencil size={16} strokeWidth={1.75} />, onSelect: () => setRenaming(true) },
            { label: "Delete label", icon: <Trash2 size={16} strokeWidth={1.75} />, destructive: true, separatorBefore: true, onSelect: () => setDeleting(true) },
          ]} />}
        </div>
        {label && renaming && <LabelDialog open={renaming} onOpenChange={setRenaming} label={label} />}
        {label && deleting && <DeleteLabelDialog open={deleting} onOpenChange={setDeleting} label={label} />}
        {selected.size > 0 ? (
          <div className={styles.bulkBar} role="toolbar" aria-label="Selected conversations">
            <SelectBox inline checked={selected.size === threads.length} mixed={selected.size < threads.length} label="Select all"
              onToggle={() => setPicked(selected.size === threads.length ? new Set() : new Set(threads.map(t => t.id)))} />
            <span className={styles.bulkCount} aria-label={selected.size + " selected"}>{selected.size}</span>
            {route.mailbox !== "archive" && <IconTool label="Archive" onClick={() => void moveMany([...selected], "archive")}>{ico(Archive)}</IconTool>}
            {route.mailbox !== "junk" && <IconTool label="Report spam" onClick={() => void moveMany([...selected], "spam")}>{ico(OctagonAlert)}</IconTool>}
            {route.mailbox !== "trash" && <IconTool label="Delete" onClick={() => void moveMany([...selected], "trash")}>{ico(Trash2)}</IconTool>}
            {threads.some(t => selected.has(t.id) && t.unread)
              ? <IconTool label="Mark as read" onClick={() => void markMany([...selected], true)}>{ico(MailOpen)}</IconTool>
              : <IconTool label="Mark as unread" onClick={() => void markMany([...selected], false)}>{ico(Mail)}</IconTool>}
            <IconTool label="Clear selection (Esc)" onClick={() => setPicked(new Set())}>{ico(X)}</IconTool>
          </div>
        ) : (threads.length > 0 || route.mailbox === "inbox") && (
          // Always there, as in Gmail, so selecting everything never starts with picking one row.
          <div className={styles.selectRow}>
            {threads.length > 0 && <SelectBox inline checked={false} label="Select all" onToggle={() => setPicked(new Set(threads.map(t => t.id)))} />}
            {route.mailbox === "inbox" && <SegmentedControl label="Filter" variant="tabs" value={view} onValueChange={setView}
              options={([["all", "All"], ["unread", "Unread"], ["agents", "Agent drafts"]] as const).map(([v, l]) => ({ value: v, label: l, accessory: list.data ? <span className={styles.tabCount}>{counts[v]}</span> : undefined }))} />}
          </div>
        )}
      </header>
      <ScrollArea className={styles.scroll} label={(title ?? "Label") + " threads"}>
        {list.error && <div className={styles.pad}><Alert tone="danger" title="Mail could not load">{list.error}</Alert></div>}
        {list.loading && <div className={styles.pad}><Skeleton lines={8} /></div>}
        {list.data && threads.length === 0 && <EmptyState icon={query ? <SearchX /> : filter === "agents" ? <FileText /> : EMPTY_ICON[route.mailbox] ?? <Inbox />} title={query ? "No matches" : "Nothing here"} description={query ? "Try a name, a subject, or a word from the message." : filter === "agents" ? "No agent drafts are waiting on a thread." : "New mail shows up here."} />}
        <ul className={styles.rows}>
          {threads.map(t => { const unread = t.unread && t.id !== route.threadId; const press = longPress(t.id); return (
            <li key={t.id} className={styles.rowItem} data-selectable data-selected={selected.has(t.id) || undefined} data-selecting={selected.size > 0 || undefined}>
              <SelectBox checked={selected.has(t.id)} label={"Select " + t.subject} onToggle={range => toggle(t.id, range)} />
              <a href={"#/" + route.mailbox + "/" + t.id} className={styles.row} data-thread={t.id}
                onPointerDown={press.onPointerDown} onPointerMove={press.onPointerMove} onPointerUp={press.onPointerUp} onPointerCancel={press.onPointerCancel} onContextMenu={press.onContextMenu}
                onClick={e => {
                  // The click that ends a long press already picked the row.
                  if (press.consumeClick()) { e.preventDefault(); return; }
                  if (touch && selected.size > 0) { e.preventDefault(); toggle(t.id, false); return; }
                  if (route.mailbox === "drafts" && !(e.metaKey || e.ctrlKey)) { e.preventDefault(); void openFromDrafts(t.id); }
                }} aria-current={t.id === route.threadId ? "true" : undefined} data-unread={unread || undefined}>
                <span className={styles.rowTop}>
                  {unread && <span className={styles.dot} aria-label="Unread" />}
                  <span className={styles.sender}>{route.mailbox === "sent" || route.mailbox === "drafts" ? (t.participants[0] ? "To " + (t.participants[0].name ?? t.participants[0].email) : "No recipient yet") : t.lastFrom.name ?? t.lastFrom.email}{t.count > 1 && <span className={styles.count}>{t.count}</span>}{t.hasDraft && <span className={styles.draftTag}>Draft</span>}</span>
                  {t.flagged && <Star className={styles.rowStar} size={13} strokeWidth={1.75} fill="currentColor" aria-label="Starred" />}
                  {t.muted && <BellOff className={styles.rowMuted} size={13} strokeWidth={1.75} aria-label="Muted" />}
                  {t.snoozedUntil
                    ? <time className={styles.snoozedUntil} dateTime={t.snoozedUntil}>until {snoozeLabel(new Date(t.snoozedUntil))}</time>
                    : <time className={styles.time} dateTime={t.lastAt}>{listTime(t.lastAt)}</time>}
                </span>
                <span className={styles.subjectLine}>
                  <span className={styles.subject}>{t.subject}</span>
                  {t.mailboxIds.some(id => id.startsWith("label-") && id !== route.mailbox) && (
                    <span className={styles.rowLabels}>{t.mailboxIds.filter(id => id.startsWith("label-") && id !== route.mailbox).map(id => [id, labelName(id)] as const).filter(([, n]) => n).map(([id, n]) => <span key={id} className={styles.labelPill}>{n}</span>)}</span>
                  )}
                </span>
                <span className={styles.preview}>{t.preview}</span>
                {(t.suspicious || t.doubtfulSender || pendingThreads.has(t.id)) && (
                  <span className={styles.marks}>
                    {(t.suspicious || t.doubtfulSender) && <Badge size="sm" tone="danger">Suspicious</Badge>}
                    {pendingThreads.has(t.id) && <Badge size="sm" tone="info">{pendingThreads.get(t.id) === "held" ? "Sending" : "Agent draft"}</Badge>}
                  </span>
                )}
              </a>
              {!mobile && (
                <span className={styles.rowActions}>
                  {route.mailbox !== "archive" && <IconTool label="Archive" onClick={() => void moveMany([t.id], "archive")}>{ico(Archive)}</IconTool>}
                  {route.mailbox !== "trash" && <IconTool label="Delete" onClick={() => void moveMany([t.id], "trash")}>{ico(Trash2)}</IconTool>}
                  <IconTool label={t.unread ? "Mark as read" : "Mark as unread"} onClick={() => void markMany([t.id], t.unread).then(() => {
                    // Marking the open conversation unread closes it, as in Gmail; it would otherwise be marked read again.
                    if (!t.unread && t.id === route.threadId) go({ screen: "mail", mailbox: route.mailbox });
                  })}>{ico(t.unread ? MailOpen : Mail)}</IconTool>
                </span>
              )}
            </li>
          ); })}
        </ul>
      </ScrollArea>
    </section>
  );

  const threadPane = route.threadId
    ? <ThreadView key={route.threadId} threadId={route.threadId} siblings={threads.map(x => x.id)} boot={boot} mobile={mobile} panelOpen={panel} onTogglePanel={() => setPanel(p => !p)} onBack={() => go({ screen: "mail", mailbox: route.mailbox })} mailbox={route.mailbox} />
    : <div className={styles.emptyThread}><EmptyState icon={<MailOpen />} title="Pick a thread" description="Use j and k to move through the list, e to archive, and a to show or hide the agent panel." /></div>;

  if (mobile) return route.threadId ? threadPane : listPane;
  const showPanel = panel && !!route.threadId;
  return (
    <div className={styles.mailRoot}>
    <MailSearchBar query={query} onQueryChange={setQuery} folder={label ? label.name : title}>
      <SearchField ref={searchRef} label="Search mail" hideLabel placeholder="Search mail" value={query} onValueChange={setQuery} />
    </MailSearchBar>
    <ResizablePanels key={showPanel ? "with-agents" : "no-agents"} label="Mail" className={styles.panels}>
      <ResizablePanel id="list" label="Threads" defaultSize={30} minSize={300}>{listPane}</ResizablePanel>
      <ResizablePanel id="thread" label="Thread" defaultSize={showPanel ? 46 : 70} minSize={420}>{threadPane}</ResizablePanel>
      <ResizablePanel id="agents" label="Agent panel" defaultSize={24} minSize={280} collapsible defaultCollapsed={!showPanel}>
        {route.threadId && <AgentPanel threadId={route.threadId} boot={boot} />}
      </ResizablePanel>
    </ResizablePanels>
    </div>
  );
}

function ThreadView({ threadId, siblings, boot, mobile, onBack, panelOpen, onTogglePanel, mailbox }: { threadId: string; siblings: string[]; boot: Bootstrap | null; mobile: boolean; onBack: () => void; panelOpen: boolean; onTogglePanel: () => void; mailbox: string }) {
  const detail = useData<ThreadDetail>("/threads/" + threadId);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Send stays quiet until there is something to send, a saved draft included. Clicking it empty moves you into the reply box.
  const [hasText, setHasText] = useState(false);
  // Closed until you ask to reply, as in Gmail; a saved draft opens it.
  const [replyOpen, setReplyOpen] = useState(false);
  // The reply's draft on the mail server: saved a moment after typing stops, gone once sent or discarded.
  const replyDraft = useRef<{ id: string | null; chain: Promise<void> }>({ id: null, chain: Promise.resolve() });
  const replyTimer = useRef<number | undefined>(undefined);
  const [replySave, setReplySave] = useState<"saving" | "saved" | "failed" | null>(null);
  const [eventDraft, setEventDraft] = useState<{ draft: EventDraft; done?: () => void } | null>(null);
  const [phishFor, setPhishFor] = useState<string | null>(null);
  const [replyError, setReplyError] = useState<string | null>(null);
  useEffect(() => { if (replyOpen) editor.current?.focus(); }, [replyOpen]);
  const editor = useRef<RichTextEditorHandle>(null);
  // One key per reply, kept across retries and replaced once it is sent (see Compose).
  const replyKey = useRef(crypto.randomUUID());
  // Opening marks it read, as in Gmail: its dot goes at once (the list skips it while open) and the list refreshes
  // once the server has it, so leaving the thread doesn't bring back a stale dot.
  useEffect(() => { void api.post("/threads/" + threadId + "/seen", { seen: true }).then(() => changed()); }, [threadId]);
  const t = detail.data?.thread;
  // A saved reply draft reopens the reply box with it, once, when the conversation loads.
  const adopted = useRef(false);
  useEffect(() => {
    if (adopted.current || !t) return;
    adopted.current = true;
    if (!t.draft) return;
    replyDraft.current = { id: t.draft.id, chain: Promise.resolve() };
    // Only a draft, no conversation yet: it's a new email, so it belongs in the compose window.
    if (!t.emails.length) { openDraft(t.draft); onBack(); return; }
    setHasText(true); setReplyOpen(true); setReplySave("saved");
  }, [t]);
  const owner = boot?.owner.email ?? "jackson@example.com";
  const last = t?.emails[t.emails.length - 1];
  const replyTo = last ? (last.from[0]?.email === owner ? last.to : last.from) : [];

  const [folding, setFolding] = useState<Map<string, boolean>>(() => new Map());
  const canFold = (t?.emails.length ?? 0) > 1;
  const isOpen = (e: { id: string; keywords: { $seen?: true } }) => !canFold || (folding.get(e.id) ?? (e.id === last?.id || !e.keywords.$seen));
  const toggleOpen = (e: { id: string; keywords: { $seen?: true } }) => setFolding(m => new Map(m).set(e.id, !isOpen(e)));
  const allOpen = !!t && t.emails.every(isOpen);
  const setAll = (open: boolean) => setFolding(new Map((t?.emails ?? []).map(e => [e.id, open])));
  const at = siblings.indexOf(threadId);
  // Load the threads either side ahead of time, so Newer, Older, j and k open without a skeleton in between.
  const newer = siblings[at - 1], older = siblings[at + 1];
  useEffect(() => { for (const id of [newer, older]) if (id) void prefetch("/threads/" + id); }, [newer, older]);
  const open = (id: string | undefined) => id ? go({ screen: "mail", mailbox: mailbox as MailboxId, threadId: id }) : onBack();
  const starred = !!t?.emails.some(e => e.keywords.$flagged);
  const muted = !!t?.emails.some(e => e.keywords.$muted);
  const [filterFrom, setFilterFrom] = useState<string | null>(null);
  // Muting archives the conversation and files later replies away as they arrive, as Gmail's Mute does.
  const mute = async (on: boolean) => {
    await api.post("/threads/" + threadId + "/mute", { muted: on });
    changed();
    if (!on) { detail.reload(); showToast({ title: "Unmuted", description: "New replies come to your Inbox again." }); return; }
    open(siblings[at + 1] ?? siblings[at - 1]);
    showToast({ title: "Conversation muted", description: "New replies skip your Inbox.", action: { label: "Undo", onClick: () => void api.post("/threads/" + threadId + "/mute", { muted: false }).then(() => api.post("/threads/" + threadId + "/inbox")).then(() => { changed(); open(threadId); }) } });
  };
  /** Moves the thread, opens the next one as Gmail does, and offers Undo back to where it was. */
  const move = async (path: string) => {
    const next = siblings[at + 1] ?? siblings[at - 1];
    await api.post("/threads/" + threadId + "/" + path);
    changed(); open(next);
    const back = UNDO_PATH[mailbox] ?? "inbox";
    showToast({ title: DONE[path] ?? "Moved", action: back === path ? undefined : { label: "Undo", onClick: () => void api.post("/threads/" + threadId + "/" + back).then(() => { changed(); open(threadId); }) } });
  };
  const snooze = async (until: Date) => {
    const next = siblings[at + 1] ?? siblings[at - 1];
    await api.post("/threads/" + threadId + "/snooze", { until: until.toISOString() });
    changed(); open(next);
    showToast({ title: "Snoozed until " + snoozeLabel(until), action: { label: "Undo", onClick: () => void api.post("/threads/" + threadId + "/unsnooze").then(() => { changed(); open(threadId); }) } });
  };
  const tool = (label: string, icon: ReactNode, onClick: () => void, pressed?: boolean) => (
    <Tooltip content={label}><Button variant="ghost" size="sm" aria-label={label.replace(/ \((.|Esc)\)$/, "")} aria-pressed={pressed} onClick={onClick}>{icon}</Button></Tooltip>
  );
  const ico = (I: typeof Archive, fill?: boolean) => <I size={16} strokeWidth={1.75} fill={fill ? "currentColor" : "none"} aria-hidden="true" />;

  const replySubject = t ? (t.subject.startsWith("Re:") ? t.subject : "Re: " + t.subject) : "";
  // The last text the editor reported: a save can run after the editor has unmounted (leaving the conversation).
  const replyText = useRef<{ html: string; empty: boolean } | null>(null);
  const saveReply = () => {
    replyTimer.current = undefined;
    const now = replyText.current;
    if (!t || !now) return;
    const d = replyDraft.current, { html, empty } = now;
    d.chain = d.chain.then(async () => {
      try {
        // Emptied out: the draft goes, as in Gmail.
        if (empty) { if (d.id) await api.post("/drafts/" + d.id + "/delete"); d.id = null; setReplySave(null); }
        else { d.id = (await api.post<{ id: string }>("/drafts", { replaceId: d.id ?? undefined, threadId: t.id, to: replyTo.map(r => r.email), subject: replySubject, html })).id; setReplySave("saved"); }
        changed();
      } catch { setReplySave("failed"); }
    });
  };
  const replyEdited = () => {
    setReplySave("saving");
    window.clearTimeout(replyTimer.current);
    replyTimer.current = window.setTimeout(saveReply, 1200);
  };
  // Leaving the conversation with unsaved typing saves it.
  useEffect(() => () => { if (replyTimer.current !== undefined) { window.clearTimeout(replyTimer.current); saveReply(); } }, []);
  const discardReply = () => {
    window.clearTimeout(replyTimer.current); replyTimer.current = undefined;
    const d = replyDraft.current;
    editor.current?.clear(); setHasText(false); setReplyOpen(false); setReplySave(null);
    void d.chain.then(() => d.id ? api.post("/drafts/" + d.id + "/delete") : undefined).then(() => { d.id = null; changed(); }, () => {});
  };

  const sendReply = async () => {
    const text = editor.current?.getText().trim();
    if (!t) return;
    setReplyError(null);
    window.clearTimeout(replyTimer.current); replyTimer.current = undefined;
    const payload = { threadId: t.id, to: replyTo, subject: replySubject, body: text, html: editor.current?.getHTML(), idempotencyKey: replyKey.current };
    const names = replyTo.map(r => r.name ?? r.email).join(", ");
    const d = replyDraft.current;
    const deliver = async () => {
      setSending(true);
      try {
        // The last save lands first, so the server deletes the reply's current draft.
        await d.chain;
        await api.post("/send", { ...payload, draftId: d.id ?? undefined });
        d.id = null;
        replyKey.current = crypto.randomUUID();
        setHasText(false); setReplySave(null);
        setSent("Sent to " + names);
        changed();
      } catch (e) { setReplyError(e instanceof Error ? e.message : String(e)); setReplyOpen(true); }
      finally { setSending(false); }
    };
    // The reply box closes; Undo reopens it from the draft on the server.
    const html = payload.html;
    setReplyOpen(false);
    const cancel = holdSend(() => void deliver());
    showToast({ title: "Sending", description: "To " + names, duration: UNDO_SEND_MS, action: { label: "Undo", onClick: () => { cancel(); undoHtml.current = html ?? null; setReplyOpen(true); } } });
  };
  // What Undo puts back in the reply box: the editor unmounted when it closed.
  const undoHtml = useRef<string | null>(null);

  return (
    <article className={styles.threadPane} aria-busy={detail.loading}>
      <header className={styles.threadHeader}>
        {mobile && <Button variant="ghost" size="sm" aria-label="Back to list" onClick={onBack}><ArrowLeft size={20} strokeWidth={1.75} aria-hidden="true" /></Button>}
        <div className={styles.tools}>
          <span className={styles.toolGroup}>
            {mailbox !== "archive" && tool("Archive (e)", ico(Archive), () => void move("archive"))}
            {mailbox === "junk" ? <Button variant="ghost" size="sm" onClick={() => void move("inbox")}>Not spam</Button> : tool("Report spam", ico(OctagonAlert), () => void move("spam"))}
            {mailbox === "trash" ? tool("Move to Inbox", ico(Inbox), () => void move("inbox")) : tool("Delete", ico(Trash2), () => void move("trash"))}
          </span>
          <span className={styles.toolGroup}>
            {mailbox === "snoozed"
              ? tool("Unsnooze", ico(AlarmClockOff), () => void api.post("/threads/" + threadId + "/unsnooze").then(() => { changed(); open(siblings[at + 1] ?? siblings[at - 1]); showToast({ title: "Back in Inbox" }); }))
              : <SnoozeMenu onSnooze={until => void snooze(until)} />}
            {muted ? tool("Unmute", ico(Bell), () => void mute(false)) : tool("Mute", ico(BellOff), () => void mute(true))}
            {tool("Mark as unread", ico(MailOpen), () => void api.post("/threads/" + threadId + "/seen", { seen: false }).then(() => { changed(); onBack(); }))}
            <DropdownMenu iconOnly label="Move to" icon={ico(FolderInput)} items={MOVE_TARGETS.filter(m => (m.from as readonly string[]).includes(mailbox) || mailbox.startsWith("label-")).map(m => ({ label: m.label, onSelect: () => void move(m.path) }))} />
            <LabelsMenu threadId={threadId} applied={new Set((t?.emails ?? []).flatMap(e => Object.keys(e.mailboxIds)).filter(id => id.startsWith("label-")))} mailboxes={boot?.mailboxes ?? []} onChange={detail.reload} />
            {tool(starred ? "Starred" : "Star", <Star size={16} strokeWidth={1.75} fill={starred ? "currentColor" : "none"} className={starred ? styles.starOn : undefined} aria-hidden="true" />, () => void api.post("/threads/" + threadId + "/flag", { flagged: !starred }).then(() => { changed(); detail.reload(); }), starred)}
          </span>
          {at >= 0 && siblings.length > 1 && !mobile && (
            <span className={styles.toolGroup + " " + styles.push}>
              <span className={styles.position}>{at + 1} of {siblings.length}</span>
              {tool("Newer (k)", ico(ChevronLeft), () => open(siblings[at - 1]))}
              {tool("Older (j)", ico(ChevronRight), () => open(siblings[at + 1]))}
            </span>
          )}
          {mobile
            ? <Button variant="secondary" size="sm" onClick={() => setAgentsOpen(true)}>Agents</Button>
            : <>{tool("Close (Esc)", ico(X), onBack)}<Tooltip content={panelOpen ? "Hide agent panel (a)" : "Show agent panel (a)"}><Button variant="ghost" size="sm" aria-label="Toggle agent panel" aria-pressed={panelOpen} onClick={onTogglePanel}><PanelRight size={16} strokeWidth={1.75} aria-hidden="true" /></Button></Tooltip></>}
        </div>
      </header>
      <div className={styles.threadTitle}>
        <h2 className={styles.subjectLg}>{t?.subject ?? ""}</h2>
        {canFold && tool(allOpen ? "Collapse all" : "Expand all", ico(ChevronsUpDown), () => setAll(!allOpen))}
      </div>
      <ScrollArea className={styles.scroll} label="Messages">
        <div className={styles.threadBody}>
          {detail.loading && <Skeleton lines={10} />}
          {muted && (
            <div className={styles.mutedBar} role="status">
              <BellOff size={15} strokeWidth={1.75} aria-hidden="true" />
              <span>Muted. New replies skip your Inbox.</span>
              <button type="button" onClick={() => void mute(false)}>Unmute</button>
            </div>
          )}
          {t?.suspicious && (
            <Alert tone="danger" title="This thread contains instructions aimed at agents">
              {t.injectionMarkers.join(". ")}. Agents are told to treat it as data, and anything they propose from it still needs your approval.
            </Alert>
          )}
          <ol className={styles.messages}>
            {t?.emails.map(e => !isOpen(e) ? (
              // As in Gmail, the whole item opens it, including the divider line above it; the button keeps it keyboard reachable.
              <li key={e.id} className={styles.message + " " + styles.collapsed} data-foldable onClick={() => toggleOpen(e)}>
                <button type="button" className={styles.collapsedRow} aria-expanded={false}>
                  <span className={styles.collapsedTop}>
                    <span className={styles.fromName}>{e.from[0]?.email === owner ? "You" : e.from[0]?.name ?? e.from[0]?.email}</span>
                    <time className={styles.time} dateTime={e.receivedAt}>{fullTime(e.receivedAt)}</time>
                  </span>
                  <span className={styles.collapsedPreview}>{splitQuote(e.textBody)[0].replace(/\s+/g, " ") || e.preview}</span>
                </button>
              </li>
            ) : (
              // In a conversation, the divider line above an open message, the space under it and its header (not their
              // buttons) fold it back, as in Gmail. Clicks in the body never fold, so text stays selectable.
              <li key={e.id} className={styles.message} data-foldable={canFold || undefined}
                onClick={ev => { const el = ev.target as Element; if (canFold && (el === ev.currentTarget || (el.closest("[data-fold-head]") && !el.closest("button, a, input, [role]")))) toggleOpen(e); }}>
                <div className={styles.messageHead} data-fold-head>
                  <div className={styles.fromBlock}>
                    <span className={styles.fromLine}>
                      <span className={styles.fromName}>{e.from[0]?.email === owner ? "You" : e.from[0]?.name ?? e.from[0]?.email}</span>
                      {e.from[0] && e.from[0].email !== owner && <CopyAddress email={e.from[0].email} className={styles.fromEmail} />}
                    </span>
                    <MessageDetails email={e} owner={owner} />
                  </div>
                  {detail.data?.tracking?.[e.id] && <Tracked t={detail.data.tracking[e.id]!} />}
                  <time className={styles.time} dateTime={e.receivedAt}>{fullTime(e.receivedAt)}</time>
                  <MessageMenu email={e} onFilter={e.from[0] && e.from[0].email !== owner ? () => setFilterFrom(e.from[0]!.email) : undefined} onCreateEvent={() => setEventDraft({ draft: draftFromEmail(e).draft })} onReply={() => { setReplyOpen(true); editor.current?.focus(); }} onUnread={() => void api.post("/threads/" + threadId + "/seen", { seen: false }).then(() => { changed(); onBack(); })}
                    onReportPhishing={e.from[0] && e.from[0].email !== owner ? () => setPhishFor(e.id) : undefined} />
                </div>
                {detail.data?.phishing?.[e.id] && (
                  <Alert tone="danger" title="Be careful with this message" className={styles.phishWarning}>
                    {detail.data.phishing[e.id]} Don't click its links, open its attachments or reply with personal details.
                    <button type="button" className={styles.phishReport} onClick={() => setPhishFor(e.id)}>Report phishing</button>
                  </Alert>
                )}
                {e.from[0]?.email !== owner && <EventSuggestion key={e.id} email={e} onAdd={(draft, done) => setEventDraft({ draft, done })} />}
                {detail.data?.invitations?.[e.id] && <InvitationCard key={"inv" + e.id} emailId={e.id} invitation={detail.data.invitations[e.id]!} onAnswered={detail.reload} />}
                <MessageBody text={e.textBody} html={e.htmlBody} />
                <Attachments emailId={e.id} files={e.attachments} />
              </li>
            ))}
            {(detail.data?.proposals ?? []).filter(p => (p.status === "pending" || p.status === "held") && p.intent.type !== "event").map(p => (
              <AgentDraft key={p.id} proposal={p} agent={boot?.agents.find(a => a.id === p.agentId)} back={{ mailbox: mailbox as MailboxId, threadId }} />
            ))}
          </ol>
          {t && !replyOpen && last && (
            <div className={styles.threadActions}>
              <button type="button" className={styles.actionPill} onClick={() => { setSent(null); setReplyOpen(true); }}><Reply size={16} strokeWidth={1.75} aria-hidden="true" />Reply</button>
              <button type="button" className={styles.actionPill} onClick={() => forwardEmail(last)}><Forward size={16} strokeWidth={1.75} aria-hidden="true" />Forward</button>
              {t.emails.filter(e => !e.keywords.$draft).length > 1 && <button type="button" className={styles.actionPill} onClick={() => forwardAll(t.emails)}><Forward size={16} strokeWidth={1.75} aria-hidden="true" />Forward all</button>}
              {sent && <span className={styles.sentNote} role="status">{sent}</span>}
            </div>
          )}
          {t && replyOpen && (
            <section className={styles.reply} aria-label="Reply">
              <p className={styles.replyTo}>Reply to {replyTo.map(r => r.name ?? r.email).join(", ")}</p>
              {/* Typing and pasting bubble an input event; opening the reply box doesn't, so it saves nothing. */}
              <div onInput={replyEdited}>
                <RichTextEditor ref={editor} placeholder="Write a reply" aria-label="Reply" defaultValue={undoHtml.current ?? t.draft?.htmlBody ?? (signatureHtml(boot?.signature) || undefined)}
                  onChange={v => { replyText.current = { html: v.html, empty: v.empty }; setHasText(!v.empty); if (sent) setSent(null); }} />
              </div>
              {replyError && <p className={styles.replyError} role="alert">{replyError}</p>}
              <div className={styles.replyActions}>
                <SendButton type="button" busy={sending} disabled={!hasText} onClick={() => void sendReply()} />
                {replySave && <span className={styles.replySaved} data-state={replySave} aria-live="polite">{replySave === "saving" ? "Saving\u2026" : replySave === "saved" ? "Draft saved" : "Couldn\u2019t save"}</span>}
                <Tooltip content="Discard reply">
                  <Button variant="ghost" size="sm" aria-label="Discard reply" onClick={discardReply}><Trash2 size={16} strokeWidth={1.75} aria-hidden="true" /></Button>
                </Tooltip>
              </div>
            </section>
          )}
        </div>
      </ScrollArea>
      {mobile && (
        <Drawer open={agentsOpen} onOpenChange={setAgentsOpen}>
          <DrawerContent side="bottom" title="Agents on this thread">{<AgentPanel threadId={threadId} boot={boot} embedded />}</DrawerContent>
        </Drawer>
      )}
      {filterFrom && <FiltersDialog open onOpenChange={o => { if (!o) setFilterFrom(null); }} mailboxes={boot?.mailboxes ?? []} start={{ from: filterFrom }} />}
      {phishFor && <ReportPhishingDialog threadId={threadId} emailId={phishFor} open onOpenChange={o => { if (!o) setPhishFor(null); }} onDone={onBack} />}
      {eventDraft && <EventDialog draft={eventDraft.draft} day={new Date()} startMinutes={0} onSaved={eventDraft.done} onClose={() => setEventDraft(null)} />}
    </article>
  );
}

/** The agent picks the name, so the address always shows: Approve here must not hide where the mail goes. */
const address = (a: { name?: string; email: string }) => a.name && a.name.trim().toLowerCase() !== a.email.toLowerCase() ? a.name + " <" + a.email + ">" : a.email;

/** An agent's reply waiting for approval, last in its conversation, where Gmail shows a draft. Review opens it in Approvals. */
function AgentDraft({ proposal, agent, back }: { proposal: Proposal; agent?: AgentRecord; back: { mailbox: MailboxId; threadId: string } }) {
  const i = proposal.intent;
  const held = proposal.status === "held";
  const left = useSecondsLeft(held ? proposal.autopilot?.holdUntil : undefined);
  if (i.type === "event") return null;
  const rsvp = i.type === "rsvp";
  return (
    <li className={styles.message} data-agent-draft data-proposal={proposal.id}>
      <div className={styles.messageHead}>
        <div className={styles.fromBlock}>
          <span className={styles.fromLine}>
            <span className={styles.fromName}>{agent?.name ?? proposal.agentId}</span>
            <span className={styles.draftTag}>{held ? (rsvp ? "Answering on its own" : "Sending on its own") : rsvp ? "Draft answer" : "Draft"}</span>
          </span>
          <span className={styles.fromEmail + " " + styles.draftTo}>{rsvp ? "Answer to " + address(i.organizer) : "To " + i.to.map(address).join(", ") + (i.cc?.length ? "; Cc " + i.cc.map(address).join(", ") : "")}{held ? "" : ", waiting for you"}</span>
        </div>
        {held ? <Countdown left={left} total={holdSeconds(proposal)} /> : <time className={styles.time} dateTime={proposal.createdAt}>{fullTime(proposal.createdAt)}</time>}
      </div>
      <MessageBody text={rsvp ? describeShort(i) + ", " + eventWhen(i.start, i.durationMinutes) : i.body} />
      {held ? (
        <div className={styles.draftActions}>
          <UndoHeld id={proposal.id} />
          <Button size="sm" variant="ghost" onClick={() => go({ screen: "approvals", proposalId: proposal.id, back })}>Open in Approvals</Button>
        </div>
      ) : <ProposalDecision p={proposal} agent={agent?.name ?? proposal.agentId} fullHref={href({ screen: "approvals", proposalId: proposal.id, back })} />}
    </li>
  );
}

function LabelsMenu({ threadId, applied, mailboxes, onChange }: { threadId: string; applied: Set<string>; mailboxes: Bootstrap["mailboxes"]; onChange: () => void }) {
  const [creating, setCreating] = useState(false);
  const apply = (change: { add?: string[]; remove?: string[] }) => void api.post("/threads/" + threadId + "/labels", change).then(() => { changed(); onChange(); });
  const toggle = (id: string) => apply(applied.has(id) ? { remove: [id] } : { add: [id] });
  return (
    <span data-labels-menu="">
      <DropdownMenu iconOnly label="Labels (l)" icon={<Tag size={16} strokeWidth={1.75} />} items={[
        ...labelTree(mailboxes).map(({ label, depth }) => ({
          label: "\u2003".repeat(depth) + label.name,
          icon: applied.has(label.id) ? <Check size={16} strokeWidth={2} /> : <span style={{ width: 16 }} />,
          onSelect: () => toggle(label.id),
        })),
        { label: "New label", icon: <Plus size={16} strokeWidth={1.75} />, separatorBefore: mailboxes.some(m => m.role === null), onSelect: () => setCreating(true) },
      ]} />
      {creating && <LabelDialog open={creating} onOpenChange={setCreating} onCreated={made => apply({ add: [made.id] })} />}
    </span>
  );
}
