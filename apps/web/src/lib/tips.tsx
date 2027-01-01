import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeftRight, AtSign, BookOpen, Hand, Hash, PanelRight, Plug, Search, type LucideIcon } from "lucide-react";
import { Kbd } from "@/components/arc/kbd/kbd";
import { api, type Bootstrap, type ProposalWithSummary, type ThreadSummary, type TipsState } from "./api";
import { changed } from "./live";
import { go, type Route } from "./route";

export type TipId = "mode" | "panel" | "hold" | "connect" | "rooms" | "room" | "find" | "docs";
export type TipSide = "left" | "right" | "top" | "bottom";

export interface TipDef {
  id: TipId;
  title: string;
  /** One line for the Tips window. */
  summary: string;
  body: ReactNode;
  icon: LucideIcon;
  /** What the tip points at on screen, and on which side of it the tip sits. */
  find: () => { el: Element; side: TipSide } | null;
  /** Where the tour takes the app for this tip; null stays put. */
  screen?: (boot: Bootstrap) => Promise<Route | null> | Route | null;
  /** False where the target already shows its own highlight, like a row in a menu. */
  halo?: boolean;
  /** Shows by itself, outside the tour, the first time the owner reaches this screen. */
  here?: (route: Route) => boolean;
}

const q = (selector: string) => document.querySelector(selector);

export const TIPS: TipDef[] = [
  {
    id: "mode", title: "Mail and Workspace", summary: "Your inbox, and the rooms where you talk with agents.", icon: ArrowLeftRight,
    body: <>Mail is your inbox. Workspace is where you talk with your agents in rooms. Switch with <Kbd keys={["mod", "."]} size="sm" /></>,
    find: () => { const el = q("[data-tip=mode]"); return el ? { el, side: "right" } : null; },
    screen: () => ({ screen: "mail", mailbox: "inbox" }),
    here: r => r.screen === "mail",
  },
  {
    id: "panel", title: "What agents did here", summary: "The panel beside a conversation.", icon: PanelRight,
    body: <>Every agent that read this conversation or wrote a reply shows up here, with its drafts waiting for you. Hide it with <Kbd keys={["a"]} size="sm" /></>,
    find: () => { const el = q("[data-tip=panel]"); return el ? { el, side: "left" } : null; },
    // The newest conversation in the Inbox, so the panel has something to show.
    screen: async () => {
      const list = await api.get<ThreadSummary[] | { threads: ThreadSummary[] }>("/threads?mailbox=inbox&limit=1").catch(() => []);
      const first = (Array.isArray(list) ? list : list.threads)[0];
      return first ? { screen: "mail", mailbox: "inbox", threadId: first.id } : null;
    },
    here: r => r.screen === "mail" && !!r.threadId,
  },
  {
    id: "hold", title: "Hold to approve", summary: "Hold to approve an agent's draft.", icon: Hand,
    body: "Agents' drafts wait in Approvals. Hold to approve, or reject with a note.",
    // The hold button on a waiting draft, or Approvals in the sidebar when nothing is waiting.
    find: () => {
      const hold = q("[data-tip=hold]")?.firstElementChild;
      if (hold) return { el: hold, side: "bottom" };
      const nav = q("[data-tip=hold-nav]");
      return nav ? { el: nav, side: "right" } : null;
    },
    screen: async () => {
      const waiting = await api.get<ProposalWithSummary[]>("/proposals?status=pending").catch(() => []);
      return { screen: "approvals", proposalId: waiting[0]?.id };
    },
    here: r => r.screen === "approvals" && !!r.proposalId,
  },
  {
    id: "connect", title: "Connect an agent", summary: "Give a program you run its own key.", icon: Plug,
    body: "An agent is a program you run, like a Claude Code session. Connect it here and it gets its own key.",
    find: () => { const el = q("[data-tip=connect]"); return el ? { el, side: "right" } : null; },
    screen: () => ({ screen: "agents" }),
    here: r => r.screen === "agents" || (r.screen === "agent" && r.agentId === "new"),
  },
  {
    id: "rooms", title: "Rooms", summary: "A place to talk with the agents you pick.", icon: Hash,
    body: "Make a room for one kind of work, like travel, and pick which agents join.",
    find: () => { const el = q("[data-tip=rooms]"); return el ? { el, side: "right" } : null; },
    screen: boot => { const room = boot.rooms.find(r => !r.archivedAt); return room ? { screen: "room", roomId: room.id } : { screen: "agents" }; },
    here: r => r.screen === "room" || r.screen === "agents",
  },
  {
    id: "room", title: "Ask an agent", summary: "@mentions, and when an agent answers.", icon: AtSign,
    body: "Type @ and pick a name. A green dot beside an agent means its program is running and can answer.",
    find: () => { const el = q("[data-tip=room] [data-composer]"); return el ? { el, side: "top" } : null; },
    screen: boot => { const room = boot.rooms.find(r => !r.archivedAt); return room ? { screen: "room", roomId: room.id } : null; },
    here: r => r.screen === "room",
  },
  {
    id: "find", title: "Find anything", summary: "Mail, people, rooms and commands.", icon: Search,
    body: <>Mail, people, rooms and every command, from anywhere. Open it with <Kbd keys={["mod", "k"]} size="sm" /></>,
    find: () => { const el = q("[data-tip=find]"); return el ? { el, side: "right" } : null; },
  },
  {
    id: "docs", halo: false, title: "Settings, status and docs", summary: "Signature, filters, agents, mail status and developer docs.", icon: BookOpen,
    body: "Signature, filters, agents, Mail status and Developer docs are under your name.",
    // The tour opens the account menu for this one; it points at Developer docs inside it.
    find: () => { const el = [...document.querySelectorAll("[role=menuitem]")].find(e => e.textContent?.trim() === "Developer docs"); return el ? { el, side: "right" } : null; },
  },
];

const NO_TIPS: TipsState = { off: false, seen: [], toured: false };

/** The tour and the one-at-a-time tips: what is showing, and what the owner has seen. Saved with the account, not the browser. */
export function useTips(boot: Bootstrap | null, route: Route, mobile: boolean) {
  // The saved state comes with bootstrap; changes made here sit on top until the next bootstrap carries them. Read in the
  // same render, so nothing runs on blank defaults before the saved state arrives.
  const [local, setLocal] = useState<Partial<TipsState>>({});
  const state: TipsState = { ...(boot?.tips ?? NO_TIPS), ...local };
  const loaded = !!boot?.tips;
  const [active, setActive] = useState<{ index: number; tour: boolean } | null>(null);

  const save = useCallback((patch: Partial<TipsState>) => {
    setLocal(l => ({ ...l, ...patch }));
    void api.postTwice<TipsState>("/settings/tips", patch).then(() => changed()).catch(() => {});
  }, []);

  const step = useCallback(async (index: number, tour: boolean) => {
    const tip = TIPS[index];
    if (!tip || !boot) { setActive(null); return; }
    const target = tip.screen ? await tip.screen(boot) : null;
    if (target) go(target);
    setActive({ index, tour });
  }, [boot]);

  const startTour = useCallback((index = 0) => void step(index, true), [step]);
  const close = useCallback(() => setActive(null), []);
  const next = useCallback(() => {
    if (!active) return;
    if (active.tour && active.index < TIPS.length - 1) void step(active.index + 1, true);
    else setActive(null);
  }, [active, step]);
  const back = useCallback(() => { if (active && active.index > 0) void step(active.index - 1, true); }, [active, step]);
  /** The tip is on screen: count it as seen. */
  const shown = useCallback((id: TipId) => { if (!state.seen.includes(id)) save({ seen: [...state.seen, id] }); }, [state.seen, save]);
  /** Its target never appeared (no conversation yet, a phone layout): the tour moves on, a single tip just goes away. */
  const missing = useCallback(() => { if (active?.tour) next(); else setActive(null); }, [active, next]);

  // The first tour starts by itself the first time the Inbox opens on a computer. It never starts by itself again.
  useEffect(() => {
    if (!loaded || state.off || state.toured || mobile || active) return;
    if (route.screen !== "mail" || route.mailbox !== "inbox") return;
    save({ toured: true });
    startTour(0);
  }, [loaded, route, state.off, state.toured, mobile, active, save, startTour]);

  // After that, a tip not seen yet shows by itself the first time its screen opens, one at a time.
  // One per visit: where a screen has two (Rooms, then Ask an agent), the second waits until the screen is opened again.
  const routeKey = JSON.stringify(route);
  const tippedAt = useRef<string | null>(null);
  useEffect(() => { if (tippedAt.current !== routeKey) tippedAt.current = null; }, [routeKey]);
  useEffect(() => {
    if (!loaded || state.off || !state.toured || mobile || active || tippedAt.current === routeKey) return;
    const index = TIPS.findIndex(t => t.here?.(route) && !state.seen.includes(t.id));
    if (index < 0) return;
    const timer = window.setTimeout(() => { tippedAt.current = routeKey; setActive({ index, tour: false }); }, 700);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- route is compared by value
  }, [loaded, routeKey, state.off, state.toured, state.seen, mobile, active]);

  // A tip that showed by itself belongs to its screen, so leaving that screen puts it away.
  useEffect(() => {
    if (active && !active.tour && TIPS[active.index]?.here?.(route) === false) setActive(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- route is compared by value
  }, [routeKey, active]);

  // Esc ends the tour where it is; unseen tips still come later, on their own screens. In the tour, the right and left arrows
  // move to the next and previous tip, except while typing, where they move the caret.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setActive(null); return; }
      if (!active.tour || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (e.key === "ArrowRight") { e.preventDefault(); next(); }
      if (e.key === "ArrowLeft" && active.index > 0) { e.preventDefault(); back(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, next, back]);

  const tip = active ? TIPS[active.index] : undefined;
  return {
    state, tip, index: active?.index ?? -1, tour: !!active?.tour, total: TIPS.length,
    /** The account menu stays open while the tour points into it. */
    menuOpen: tip?.id === "docs",
    startTour, next, back, close, shown, missing,
    setOff: (off: boolean) => { save({ off }); if (off) setActive(null); },
    restart: () => { save({ seen: [], toured: true }); startTour(0); },
  };
}
export type TipsController = ReturnType<typeof useTips>;
