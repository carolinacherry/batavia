import { useLayoutEffect, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { docUrl } from "@batavia/core/brand";
import { Mail as MailIcon, UserRound, Activity, BookOpen, ChartNoAxesColumn, FingerprintPattern, ListFilter, Archive, Bot, Keyboard, Signature, CalendarDays, Image as ImageIcon, Info, Tag, Inbox as InboxIcon, ListChecks, Menu, Hash, OctagonAlert, PenSquare, Plus, Send, File as FileIcon, Search, Star, Trash2, Clock, Sun, Moon, Lightbulb, Pause, Play, ArrowLeftRight, Contrast } from "lucide-react";
import { Badge } from "@/components/arc/badge/badge";
import { Button } from "@/components/arc/button/button";
import { CommandPalette, type CommandItem } from "@/components/arc/command-palette/command-palette";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Drawer, DrawerContent } from "@/components/arc/drawer/drawer";
import { Kbd } from "@/components/arc/kbd/kbd";
import SegmentedControl from "@/components/arc/segmented-control/segmented-control";
import type { Theme } from "@/components/arc/theme-switch/theme-switch";
import Toast from "@/components/arc/toast/toast";
import { UserMenu } from "@/components/arc/user-menu/user-menu";
import { TipLayer } from "./components/TipLayer";
import { TipsDialog } from "./components/TipsDialog";
import { useTips } from "./lib/tips";
import { affects, prefetch, useData, useLive, LiveProvider } from "./lib/live";
import { finishBoot } from "./lib/boot";
import { setTimeZone } from "./lib/format";
import { oneOf, usePersistentState, writeStored } from "./lib/persist";
import { firstRun, go, href, isStop, parse, rememberPlace, useMedia, useRoute, type MailboxId, type Route } from "./lib/route";
import type { Bootstrap, ThreadSummary } from "./lib/api";
import { MailScreen } from "./screens/Mail";
import { CalendarScreen } from "./screens/Calendar";
import { ApprovalsScreen } from "./screens/Approvals";
import { ArchivedRoomsScreen, RoomScreen } from "./screens/Room";
import { AgentScreen, AgentsScreen, WelcomeScreen, isActive, isPaused } from "./screens/Agents";
import { NewRoomDialog } from "./screens/NewRoom";
import { ComposeDock } from "./screens/Compose";
import { SetupScreen } from "./screens/Setup";
import { openCompose } from "./lib/compose";
import { onToast, type ToastMessage } from "./lib/toast";
import { BrandMark } from "./components/BrandMark";
import { checkForUpdate } from "./lib/update";
import { setAgentsPaused } from "./lib/pause";
import { LabelDialog } from "./screens/Labels";
import { labelPath, labelTree } from "./lib/labels";
import { AvatarPicker } from "./screens/AvatarPicker";
import { SignatureDialog } from "./screens/Signature";
import { OwnerNameDialog } from "./screens/OwnerName";
import { TouchIdDialog } from "./screens/TouchId";
import { UsageDialog, stopSharing } from "./screens/UsageCounts";
import { FiltersDialog } from "./screens/Filters";
import { ShortcutsDialog } from "./screens/Shortcuts";
import { useReminders } from "./lib/reminders";
import { MailSetupDialog, StatusNotice } from "./screens/MailSetup";
import { setAutopilot } from "./lib/autopilot";
import { AutopilotDialog, AutopilotIcon, AutopilotNotice } from "./screens/Autopilot";
import { AgentMark } from "./lib/avatars";
import { IntroScreen } from "./screens/Intro";
import { Scene } from "./screens/Scene";
import styles from "./app.module.css";

/** Docs live in the repository: its front page, or one doc from a repo path like docs/cloudflare.md#the-worker. */
const openDocs = (doc?: string | null) => { window.open(docUrl(doc), "_blank", "noopener,noreferrer"); };

export function App() {
  // Parent effects run after children's, so every screen's first request is already in flight here.
  useEffect(() => { void finishBoot(); }, []);
  return <LiveProvider><Shell /></LiveProvider>;
}

/** Where a found thread opens: the first of these it sits in. */
const PLACES = ["inbox", "sent", "drafts", "archive", "junk", "trash"];

function Shell() {
  const route = useRoute();
  const place = href(route);
  useEffect(() => { rememberPlace(parse(place)); }, [place]);
  const boot = useData<Bootstrap>("/bootstrap");
  if (boot.data) setTimeZone(boot.data.timeZone);
  const live = useLive();
  const mobile = useMedia("(max-width: 760px)");
  // Warm the screens behind the mode switch and the mailboxes, so switching modes or mailboxes paints from cache instead of a skeleton.
  // After a change, only the paths it can affect are fetched again.
  useEffect(() => {
    if (!boot.data) return;
    const paths = ["/threads?mailbox=inbox", "/threads?mailbox=sent", "/threads?mailbox=archive", ...(boot.data.rooms ?? []).map(r => "/rooms/" + r.id + "/messages"),
      "/proposals?status=pending", "/proposals?status=approved,executed,rejected,failed"];
    for (const path of paths) if (affects(live.batch, path)) void prefetch(path);
  }, [boot.data, live.batch]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newRoomOpen, setNewRoomOpen] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const [nameOpen, setNameOpen] = useState(false);
  const [touchIdOpen, setTouchIdOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [tipsOpen, setTipsOpen] = useState(false);
  // Pause all agents. The switch shows at once; the saved value takes over when the next bootstrap carries it.
  const savedPause = !!boot.data?.agentsPausedAt;
  const [pauseShown, setPauseShown] = useState<boolean | null>(null);
  const paused = pauseShown ?? savedPause;
  useEffect(() => { if (pauseShown === savedPause) setPauseShown(null); }, [pauseShown, savedPause]);
  // Autopilot: off shows at once (it is a stop, like Pause); on goes through the confirm dialog and shows once saved.
  const savedAutopilot = !!boot.data?.autopilotSince;
  const [autopilotShown, setAutopilotShown] = useState<boolean | null>(null);
  const autopilot = autopilotShown ?? savedAutopilot;
  useEffect(() => { if (autopilotShown === savedAutopilot) setAutopilotShown(null); }, [autopilotShown, savedAutopilot]);
  const [autopilotOpen, setAutopilotOpen] = useState(false);
  const autopilotOff = () => { setAutopilotShown(false); setAutopilot(false).catch(() => setAutopilotShown(null)); };
  const setPaused = (on: boolean) => {
    setPauseShown(on);
    setAgentsPaused(on, { anyConnected: !!boot.data?.agents.some(a => isActive(a)) }).catch(() => setPauseShown(null));
  };
  const tips = useTips(boot.data ?? null, route, mobile);
  // main.tsx opened the intro because this browser had no record of it. The intro is held back until bootstrap says
  // whether the account has one: if so the first run is long over, and the browser gets the record and goes where it
  // was headed. A bootstrap that fails lets the intro through.
  const [introHeld, setIntroHeld] = useState(firstRun.from !== null);
  useEffect(() => {
    if (firstRun.from === null || (!boot.data && !boot.error)) return;
    const from = firstRun.from;
    firstRun.from = null;
    setIntroHeld(false);
    if (!boot.data?.introSeen) return;
    writeStored("local", "onboarding.seen", true);
    window.location.replace(from || href({ screen: "mail", mailbox: "inbox" }));
  }, [boot.data, boot.error]);
  const [setupOpen, setSetupOpen] = useState(false);
  // Unread mail shows in the tab title, so it is visible from another tab.
  const inboxUnread = boot.data?.mailboxes.find(m => m.id === "inbox")?.unreadEmails ?? 0;
  useEffect(() => { document.title = (inboxUnread ? "(" + inboxUnread + ") " : "") + "Batavia"; }, [inboxUnread]);
  const [newLabelOpen, setNewLabelOpen] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  // index.html already applied the saved theme (or the system one) before first paint; start from that.
  const [theme, setTheme] = usePersistentState<Theme>("local", "theme", () => document.documentElement.dataset.theme === "light" ? "light" : "dark", oneOf("light", "dark"));
  const lastMail = useRef<Route>({ screen: "mail", mailbox: "inbox" });
  const lastRoom = useRef<Route>({ screen: "room", roomId: "triage" });
  const mode = route.screen === "room" || route.screen === "archivedRooms" || route.screen === "agents" || route.screen === "agent" ? "workspace" : "mail";
  // Stops such as Welcome are not remembered, so the Mail toggle never leads back to one.
  useEffect(() => { if (isStop(route)) return; if (mode === "mail") lastMail.current = route; else lastRoom.current = route; }, [route, mode]);
  // Swap the theme in one frame: transitions are off while the tokens change, so nothing fades through in-between colors.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (root.dataset.theme !== theme) {
      root.setAttribute("data-theme-switching", "");
      root.dataset.theme = theme;
    }
    root.style.colorScheme = theme;
    const probe = document.createElement("span");
    probe.style.color = "var(--background)";
    document.body.appendChild(probe);
    const bg = getComputedStyle(probe).color;
    probe.remove();
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach(m => { m.content = bg; });
    if (!root.hasAttribute("data-theme-switching")) return;
    void root.offsetHeight; // commit the new colors with transitions disabled before they come back
    const id = requestAnimationFrame(() => requestAnimationFrame(() => root.removeAttribute("data-theme-switching")));
    return () => { cancelAnimationFrame(id); root.removeAttribute("data-theme-switching"); };
  }, [theme]);
  // The address, not the route object: that is a new object on every render, which closed the menu the moment it opened.
  useEffect(() => { setNavOpen(false); }, [place]);

  const toggleMode = useCallback(() => go(mode === "mail" ? lastRoom.current : lastMail.current), [mode]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); setPaletteOpen(o => !o); }
      if (mod && e.key === ".") { e.preventDefault(); toggleMode(); }
      const typing = e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable='true'], [role='dialog']");
      if (!mod && !e.altKey && !typing && e.key === "c") { e.preventDefault(); openCompose(); }
      if (!mod && !typing && e.key === "?") { e.preventDefault(); setShortcutsOpen(true); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleMode]);

  // Coming back to the tab is the other moment to ask whether it runs old code (the live stream asks when it reopens).
  useEffect(() => {
    const onVisibility = () => void checkForUpdate();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  // A toast for background work: an agent proposal that arrived while you were elsewhere.
  const [toast, setToast] = useState<ToastMessage | null>(null);
  useEffect(() => onToast(setToast), []);
  // Z undoes what the toast offers, as in Gmail, so Undo never needs a trip to the toast.
  useEffect(() => {
    const action = toast?.action;
    if (!action) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key !== "z" || e.metaKey || e.ctrlKey || e.altKey || (t instanceof Element && t.closest("input, textarea, [contenteditable='true'], [role='dialog']"))) return;
      e.preventDefault(); action.onClick(); setToast(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toast]);
  useReminders();
  const seen = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!live.connected) return;
    const id = live.latest?.id ?? null;
    if (seen.current === undefined) { seen.current = id; return; }
    if (id && id !== seen.current) {
      const agent = boot.data?.agents.find(a => a.id === live.latest!.agentId)?.name ?? "An agent";
      const proposalId = id;
      setToast({ title: agent + " needs your approval", description: live.latest!.summary, action: { label: "Review", onClick: () => go({ screen: "approvals", proposalId }) } });
    }
    seen.current = id;
  }, [live, boot.data]);

  const allRooms = boot.data?.rooms ?? [];
  const rooms = allRooms.filter(r => !r.archivedAt);
  const archivedCount = allRooms.length - rooms.length;
  // Mail and people are looked up as you type; the palette matches on keywords, so each found item carries the typed words.
  const [typed, setTyped] = useState("");
  const [lookup, setLookup] = useState("");
  useEffect(() => { const t = setTimeout(() => setLookup(typed.trim().length >= 2 ? typed.trim() : ""), 150); return () => clearTimeout(t); }, [typed]);
  const foundMail = useData<ThreadSummary[]>(paletteOpen && lookup ? "/threads?q=" + encodeURIComponent(lookup) : null, { keepPrevious: true });
  const foundPeople = useData<{ name?: string; email: string }[]>(paletteOpen && lookup ? "/people?q=" + encodeURIComponent(lookup.split(/\s+/)[0]) : null, { keepPrevious: true });
  const found: CommandItem[] = useMemo(() => {
    if (!lookup) return [];
    const keywords = lookup.split(/\s+/);
    return [
      ...(foundMail.data ?? []).slice(0, 6).map(t => ({ id: "thread:" + (PLACES.find(p => t.mailboxIds.includes(p)) ?? "inbox") + ":" + t.id, label: t.subject || "(no subject)", description: t.lastFrom.name || t.lastFrom.email, group: "Messages", keywords, icon: <MailIcon size={16} strokeWidth={1.75} aria-hidden="true" /> })),
      ...(foundPeople.data ?? []).map(p => ({ id: "person:" + p.email, label: p.name || p.email, description: "Write to " + p.email, group: "People", keywords, icon: <UserRound size={16} strokeWidth={1.75} aria-hidden="true" /> })),
    ];
  }, [lookup, foundMail.data, foundPeople.data]);
  const commands: CommandItem[] = useMemo(() => [
    ...found,
    { id: "inbox", label: "Go to Inbox", group: "Mail", shortcut: "" },
    { id: "calendar", label: "Go to Calendar", group: "Mail" },
    { id: "approvals", label: "Review approvals", group: "Mail" },
    { id: "starred", label: "Go to Starred", group: "Mail" },
    { id: "snoozed", label: "Go to Snoozed", group: "Mail" },
    { id: "archive", label: "Go to Archive", group: "Mail" },
    { id: "junk", label: "Go to Spam", group: "Mail" },
    { id: "trash", label: "Go to Trash", group: "Mail" },
    { id: "sent", label: "Go to Sent", group: "Mail" },
    { id: "drafts", label: "Go to Drafts", group: "Mail" },
    ...rooms.map(r => ({ id: "room:" + r.id, label: r.name, description: r.topic, group: "Workspace" })),
    { id: "new-label", label: "New label", description: "Group mail beyond Inbox, Sent and Archive", group: "Mail" },
    ...labelTree(boot.data?.mailboxes ?? []).map(({ label }) => ({ id: "label:" + label.id, label: labelPath(boot.data?.mailboxes ?? [], label.id), description: "Label", group: "Mail" })),
    { id: "new-email", label: "New email", description: "Write a message (c)", group: "Mail" },
    { id: "new-room", label: "New room", description: "Talk things through with the agents you pick", group: "Workspace" },
    { id: "agents", label: "Agents", description: "Connected agents, keys and access", group: "Workspace" },
    { id: "connect", label: "Connect an agent", group: "Workspace" },
    paused ? { id: "resume", label: "Resume agents", description: "Let agents read and propose again", group: "Workspace" } : { id: "pause", label: "Pause all agents", description: "Stop every agent until you resume", group: "Workspace" },
    ...(autopilot
      ? [{ id: "autopilot-off", label: "Turn off Autopilot", description: "Every draft waits for you again", group: "Workspace" },
        { id: "autopilot-hold", label: "Autopilot time to undo", description: (boot.data?.autopilotHold ?? 60) + " seconds now. Change it to 10 or 60", group: "Workspace" }]
      : [{ id: "autopilot-on", label: "Turn on Autopilot", description: "Agents send replies that pass every check on their own", group: "Workspace" }]),
    { id: "mode", label: mode === "mail" ? "Switch to workspace" : "Switch to mail", group: "App" },
    { id: "theme", label: theme === "light" ? "Use dark theme" : "Use light theme", group: "App" },
    { id: "intro", label: "About Batavia", description: "Why it exists, what it is built on, who made it", group: "App" },
    { id: "tips", label: "Tips", description: "Turn tips on or off, or take the tour again", group: "App" },
  ], [found, rooms, mode, theme, paused, autopilot, boot.data?.autopilotHold]);
  const onCommand = (item: CommandItem) => {
    setPaletteOpen(false);
    if (item.id === "mode") return toggleMode();
    if (item.id.startsWith("thread:")) { const [, mailbox, threadId] = item.id.split(":"); return go({ screen: "mail", mailbox: mailbox as MailboxId, threadId }); }
    if (item.id.startsWith("person:")) return openCompose({ to: item.id.slice(7) });
    if (item.id === "theme") return setTheme(t => t === "light" ? "dark" : "light");
    if (item.id.startsWith("room:")) return go({ screen: "room", roomId: item.id.slice(5) });
    if (item.id === "calendar") return go({ screen: "calendar" });
    if (item.id === "agents") return go({ screen: "agents" });
    if (item.id === "new-room") return setNewRoomOpen(true);
    if (item.id === "new-email") return openCompose();
    if (item.id === "new-label") return setNewLabelOpen(true);
    if (item.id.startsWith("label:")) return go({ screen: "mail", mailbox: item.id.slice(6) as MailboxId });
    if (item.id === "connect") return go({ screen: "agent", agentId: "new" });
    if (item.id === "approvals") return go({ screen: "approvals" });
    if (item.id === "tips") return setTipsOpen(true);
    if (item.id === "pause" || item.id === "resume") return setPaused(item.id === "pause");
    if (item.id === "autopilot-off") return autopilotOff();
    if (item.id === "autopilot-on" || item.id === "autopilot-hold") return setAutopilotOpen(true);
    if (item.id === "intro") return go({ screen: "intro" });
    go({ screen: "mail", mailbox: item.id as "inbox" | "starred" | "snoozed" | "archive" | "sent" | "drafts" | "junk" | "trash" });
  };

  const rail = (
    <nav className={styles.rail} aria-label="Main">
      {!mobile && <div className={styles.brand}><BrandMark />Batavia</div>}
      <div data-tip="mode" className={styles.mode}>
        <SegmentedControl label="Mode" variant="tabs" value={mode} onValueChange={v => v !== mode && toggleMode()}
          options={[{ value: "mail", label: "Mail" }, { value: "workspace", label: "Workspace" }]} />
      </div>
      {mode === "mail" ? (
        <>
        <ul className={styles.nav}>
          <li><button type="button" className={styles.navItem + " " + styles.navCompose} onClick={() => openCompose()}><PenSquare size={16} strokeWidth={1.75} aria-hidden="true" /><span className={styles.navLabel}>New email</span></button></li>
          <NavItem route={{ screen: "mail", mailbox: "inbox" }} active={route.screen === "mail" && route.mailbox === "inbox"} icon={<InboxIcon size={16} strokeWidth={1.75} aria-hidden="true" />} label="Inbox"
            count={boot.data?.mailboxes.find(m => m.id === "inbox")?.unreadEmails} />
          <NavItem route={{ screen: "approvals" }} active={route.screen === "approvals"} icon={<ListChecks size={16} strokeWidth={1.75} aria-hidden="true" />} label="Approvals" count={live.connected ? live.pending : boot.data?.pending} strong tip="hold-nav" />
          <NavItem route={{ screen: "calendar" }} active={route.screen === "calendar"} icon={<CalendarDays size={16} strokeWidth={1.75} aria-hidden="true" />} label="Calendar" />
          <NavItem route={{ screen: "mail", mailbox: "starred" }} active={route.screen === "mail" && route.mailbox === "starred"} icon={<Star size={16} strokeWidth={1.75} aria-hidden="true" />} label="Starred" count={boot.data?.starred} />
          <NavItem route={{ screen: "mail", mailbox: "snoozed" }} active={route.screen === "mail" && route.mailbox === "snoozed"} icon={<Clock size={16} strokeWidth={1.75} aria-hidden="true" />} label="Snoozed" count={boot.data?.snoozed} />
          <NavItem route={{ screen: "mail", mailbox: "sent" }} active={route.screen === "mail" && route.mailbox === "sent"} icon={<Send size={16} strokeWidth={1.75} aria-hidden="true" />} label="Sent" />
          <NavItem route={{ screen: "mail", mailbox: "drafts" }} active={route.screen === "mail" && route.mailbox === "drafts"} icon={<FileIcon size={16} strokeWidth={1.75} aria-hidden="true" />} label="Drafts" count={boot.data?.drafts} />
          <NavItem route={{ screen: "mail", mailbox: "archive" }} active={route.screen === "mail" && route.mailbox === "archive"} icon={<Archive size={16} strokeWidth={1.75} aria-hidden="true" />} label="Archive" />
          <NavItem route={{ screen: "mail", mailbox: "junk" }} active={route.screen === "mail" && route.mailbox === "junk"} icon={<OctagonAlert size={16} strokeWidth={1.75} aria-hidden="true" />} label="Spam"
            count={boot.data?.mailboxes.find(m => m.id === "junk")?.unreadEmails} />
          <NavItem route={{ screen: "mail", mailbox: "trash" }} active={route.screen === "mail" && route.mailbox === "trash"} icon={<Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />} label="Trash" />
        </ul>
        <div className={styles.navGroup}>
          <p className={styles.navHeading}>Labels</p>
          <ul className={styles.nav} aria-label="Labels">
            {labelTree(boot.data?.mailboxes ?? []).map(({ label, depth }) => (
              <li key={label.id} style={{ paddingLeft: depth * 14 }}>
                <a href={href({ screen: "mail", mailbox: label.id as MailboxId })} className={styles.navItem} aria-current={route.screen === "mail" && route.mailbox === label.id ? "page" : undefined}>
                  <Tag size={16} strokeWidth={1.75} aria-hidden="true" /><span className={styles.navLabel}>{label.name}</span>
                  {label.unreadEmails > 0 && <span className={styles.navCount}>{label.unreadEmails}</span>}
                </a>
              </li>
            ))}
            <li><button type="button" className={styles.navItem + " " + styles.navAction} onClick={() => setNewLabelOpen(true)}><Plus size={16} strokeWidth={1.75} aria-hidden="true" /><span className={styles.navLabel}>New label</span></button></li>
          </ul>
        </div>
        </>
      ) : (
        <>
          <ul className={styles.nav} aria-label="Rooms">
            {rooms.map(r => <NavItem key={r.id} route={{ screen: "room", roomId: r.id }} active={route.screen === "room" && route.roomId === r.id} icon={<Hash size={16} strokeWidth={1.75} aria-hidden="true" />} label={r.name} />)}
            <li data-tip="rooms"><button type="button" className={styles.navItem + " " + styles.navAction} onClick={() => setNewRoomOpen(true)}><Plus size={16} strokeWidth={1.75} aria-hidden="true" /><span className={styles.navLabel}>New room</span></button></li>
            {archivedCount > 0 && <li><a href={href({ screen: "archivedRooms" })} className={styles.navItem + " " + styles.navAction} aria-current={route.screen === "archivedRooms" ? "page" : undefined}><Archive size={16} strokeWidth={1.75} aria-hidden="true" /><span className={styles.navLabel}>Archived</span><span className={styles.navCount}>{archivedCount}</span></a></li>}
          </ul>
          <div className={styles.navGroup}>
            <a href={href({ screen: "agents" })} className={styles.navHeading + " " + styles.navHeadingLink}>Agents</a>
            <ul className={styles.agents}>
              {boot.data?.agents.filter(a => !a.revokedAt).map(a => (
                <li key={a.id}>
                  <a href={href({ screen: "agent", agentId: a.id })} className={styles.navItem + " " + styles.navAgent} aria-current={route.screen === "agent" && route.agentId === a.id ? "page" : undefined}>
                    <AgentMark agent={a} size={18} /><span className={styles.navLabel}>{a.name}</span>{isActive(a) && !isPaused(boot.data, a.id) && !paused && <span className={styles.liveDot} role="img" aria-label="Connected" />}
                  </a>
                </li>
              ))}
              <NavItem route={{ screen: "agent", agentId: "new" }} active={route.screen === "agent" && route.agentId === "new"} icon={<Plus size={16} strokeWidth={1.75} aria-hidden="true" />} label="Connect an agent" tip="connect" />
            </ul>
          </div>
        </>
      )}
      <div className={styles.railFoot}>
        {paused && (
          <div className={styles.pausedNotice} role="status">
            <Pause size={14} strokeWidth={2} aria-hidden="true" /><span>Agents paused</span>
            <button type="button" onClick={() => setPaused(false)}>Resume</button>
          </div>
        )}
        {autopilot && <AutopilotNotice onOpen={() => setAutopilotOpen(true)} onOff={autopilotOff} hold={boot.data?.autopilotHold} />}
        <StatusNotice onOpen={() => setSetupOpen(true)} />
        <button type="button" className={styles.searchHint} data-tip="find" onClick={() => setPaletteOpen(true)}>
          <Search size={16} strokeWidth={1.75} aria-hidden="true" /><span>Search</span>{!mobile && <Kbd keys={["mod", "k"]} size="sm" />}
        </button>
        {!mobile && <div className={styles.modeHint}><ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" /><span>Switch mode</span><Kbd keys={["mod", "."]} size="sm" /></div>}
        {/* A compact sun and moon switch, lined up with the shortcut keys above it. */}
        <div className={styles.modeHint}>
          <Contrast size={16} strokeWidth={1.75} aria-hidden="true" /><span id="theme-label">Theme</span>
          <button type="button" role="switch" aria-checked={theme === "dark"} aria-labelledby="theme-label" className={styles.themeToggle}
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            <Sun size={12} strokeWidth={2} className={styles.themeSun} aria-hidden="true" />
            <Moon size={12} strokeWidth={2} className={styles.themeMoon} aria-hidden="true" />
            <span className={styles.themeThumb} aria-hidden="true" />
          </button>
        </div>
        <div className={styles.owner}>
          {/* The owner's menu. No sign out: one owner per instance; the theme has its own switch above. */}
          <UserMenu className={styles.ownerMenu} user={{ name: boot.data?.owner.name ?? "", email: boot.data?.owner.email ?? "", avatarSrc: boot.data?.ownerPhoto ? "/api/ui/photos/owner?v=" + encodeURIComponent(boot.data.ownerPhoto) : undefined }} showName showTheme={false} align="start" open={tips.menuOpen || undefined} still={tips.menuOpen}
            items={[
              { label: "Name", icon: <UserRound size={16} strokeWidth={1.75} />, onSelect: () => setNameOpen(true) },
              { label: boot.data?.ownerPhoto ? "Change photo" : "Add a photo", icon: <ImageIcon size={16} strokeWidth={1.75} />, onSelect: () => setPhotoOpen(true) },
              { label: "Signature", icon: <Signature size={16} strokeWidth={1.75} />, onSelect: () => setSignatureOpen(true) },
              { label: "Filters", icon: <ListFilter size={16} strokeWidth={1.75} />, onSelect: () => setFiltersOpen(true) },
              { label: "Agents", icon: <Bot size={16} strokeWidth={1.75} />, onSelect: () => go({ screen: "agents" }) },
              { label: "Touch ID", icon: <FingerprintPattern size={16} strokeWidth={1.75} />, checked: !!boot.data?.touchId, onSelect: () => setTouchIdOpen(true) },
              paused
                ? { label: "Resume agents", icon: <Play size={16} strokeWidth={1.75} />, onSelect: () => setPaused(false) }
                : { label: "Pause all agents", icon: <Pause size={16} strokeWidth={1.75} />, onSelect: () => setPaused(true) },
              { label: "Autopilot", icon: <AutopilotIcon size={16} strokeWidth={1.75} />, checked: autopilot, onSelect: () => autopilot ? autopilotOff() : setAutopilotOpen(true) },
              { label: "Mail status", icon: <Activity size={16} strokeWidth={1.75} />, onSelect: () => setSetupOpen(true) },
              { label: "Analytics", icon: <ChartNoAxesColumn size={16} strokeWidth={1.75} />, checked: boot.data?.usage?.choice === "share", onSelect: () => boot.data?.usage?.choice === "share" ? void stopSharing() : setUsageOpen(true) },
              { label: "Developer docs", icon: <BookOpen size={16} strokeWidth={1.75} />, onSelect: () => openDocs() },
              { label: "Keyboard shortcuts", icon: <Keyboard size={16} strokeWidth={1.75} />, onSelect: () => setShortcutsOpen(true) },
              { label: "Tips", icon: <Lightbulb size={16} strokeWidth={1.75} />, onSelect: () => setTipsOpen(true) },
              { label: "About Batavia", icon: <Info size={16} strokeWidth={1.75} />, onSelect: () => go({ screen: "intro" }) },
            ]} />
        </div>
      </div>
    </nav>
  );

  // Onboarding is full screen, without navigation.
  // One Scene around both, so going between the intro and Welcome keeps the same video playing.
  // Setup is a plain page: the night scene belongs to the intro and Welcome only.
  if (route.screen === "setup") return <SetupScreen step={route.step} />;
  if (introHeld && (route.screen === "welcome" || route.screen === "intro")) return null;
  if (route.screen === "welcome" || route.screen === "intro") return <Scene>{route.screen === "intro" ? <IntroScreen key="intro" step={route.step} boot={boot.data ?? null} /> : <WelcomeScreen key="welcome" boot={boot.data} />}</Scene>;

  return (
    <div className={styles.shell} data-mobile={mobile || undefined}>
      {mobile ? (
        <header className={styles.topbar}>
          <Button variant="ghost" size="sm" aria-label="Open navigation" onClick={() => setNavOpen(true)}><Menu size={20} strokeWidth={1.75} aria-hidden="true" /></Button>
          <span className={styles.brand}><BrandMark />Batavia</span>
          {/* A mail folder's list has its own search beside the title; the menu still opens this one. */}
          {!(route.screen === "mail" && !route.threadId) && <Button variant="ghost" size="sm" aria-label="Search" onClick={() => setPaletteOpen(true)}><Search size={20} strokeWidth={1.75} aria-hidden="true" /></Button>}
          <Drawer open={navOpen} onOpenChange={setNavOpen}>
            <DrawerContent side="left" title="Batavia" description="Mail, calendar and agents">{rail}</DrawerContent>
          </Drawer>
        </header>
      ) : rail}
      {mobile && route.screen === "mail" && !route.threadId && (
        <button type="button" className={styles.fab} aria-label="New email" onClick={() => openCompose()}><PenSquare size={20} strokeWidth={1.75} aria-hidden="true" /></button>
      )}
      <main className={styles.main}>
        {route.screen === "mail" && <MailScreen route={route} boot={boot.data} mobile={mobile} />}
        {route.screen === "calendar" && <CalendarScreen boot={boot.data} mobile={mobile} />}
        {route.screen === "approvals" && <ApprovalsScreen proposalId={route.proposalId} back={route.back} boot={boot.data} mobile={mobile} />}
        {route.screen === "room" && <RoomScreen roomId={route.roomId} boot={boot.data} mobile={mobile} />}
        {route.screen === "archivedRooms" && <ArchivedRoomsScreen rooms={allRooms.filter(r => r.archivedAt)} />}
        {route.screen === "agents" && <AgentsScreen boot={boot.data} />}
        {route.screen === "agent" && <AgentScreen key={route.agentId} agentId={route.agentId} boot={boot.data} />}
      </main>
      {newLabelOpen && <LabelDialog open={newLabelOpen} onOpenChange={setNewLabelOpen} />}
      {photoOpen && <AvatarPicker open={photoOpen} onOpenChange={setPhotoOpen} agent={null} />}
      {setupOpen && <MailSetupDialog open={setupOpen} onOpenChange={setSetupOpen} onOpenSetup={() => { setSetupOpen(false); go({ screen: "setup" }); }} onOpenDocs={openDocs} />}
      {shortcutsOpen && <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />}
      {tipsOpen && <TipsDialog open={tipsOpen} onOpenChange={setTipsOpen} tips={tips} />}
      <TipLayer tips={tips} mobile={mobile} />
      {filtersOpen && <FiltersDialog open={filtersOpen} onOpenChange={setFiltersOpen} mailboxes={boot.data?.mailboxes ?? []} />}
      <AutopilotDialog open={autopilotOpen} onOpenChange={setAutopilotOpen} on={autopilot} hold={boot.data?.autopilotHold} />
      {usageOpen && <UsageDialog open={usageOpen} onOpenChange={setUsageOpen} current={boot.data?.usage?.choice ?? null} />}
      {touchIdOpen && <TouchIdDialog open={touchIdOpen} onOpenChange={setTouchIdOpen} owner={{ name: boot.data?.owner.name ?? "", email: boot.data?.owner.email ?? "" }} />}
      {nameOpen && <OwnerNameDialog open={nameOpen} onOpenChange={setNameOpen} current={boot.data?.owner.name ?? ""} />}
      {signatureOpen && <SignatureDialog open={signatureOpen} onOpenChange={setSignatureOpen} current={boot.data?.signature ?? ""} />}
      <ComposeDock boot={boot.data ?? null} onSent={to => setToast({ title: "Sent", description: "To " + to.join(", ") })} />
      <NewRoomDialog open={newRoomOpen} onOpenChange={setNewRoomOpen} agents={boot.data?.agents ?? []} />
      <Dialog open={paletteOpen} onOpenChange={setPaletteOpen}>
        <DialogContent title="Search" className={styles.palette}>
          <CommandPalette items={commands} onSelect={onCommand} onClose={() => setPaletteOpen(false)} onQueryChange={setTyped} autoFocus placeholder="Search mail, people and commands" />
        </DialogContent>
      </Dialog>
      {toast && <div className={styles.toastSlot}><Toast key={toast.title + (toast.description ?? "")} title={toast.title} description={toast.description} action={toast.action} duration={toast.duration} icon={toast.icon} edge="top" open onOpenChange={o => { if (!o) setToast(null); }} /></div>}
    </div>
  );
}

function NavItem({ route, active, icon, label, count, strong, tip }: { route: Route; active: boolean; icon: React.ReactNode; label: string; count?: number; strong?: boolean; tip?: string }) {
  return (
    <li data-tip={tip}>
      <a href={href(route)} className={styles.navItem} aria-current={active ? "page" : undefined}>
        {icon}<span className={styles.navLabel}>{label}</span>
        {!!count && (strong ? <Badge size="sm" tone="info" className={styles.navBadge}>{count}</Badge> : <span className={styles.navCount}>{count}</span>)}
      </a>
    </li>
  );
}
