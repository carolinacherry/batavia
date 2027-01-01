import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "./api";
import { checkForUpdate } from "./update";

export interface LiveEvent { kind: string; subject: string }
/** The latest batch of changes, numbered so the same events arriving twice can be told apart. events null: anything may
 *  have changed (the app's own change, a first connect, or a gap in the stream), so every screen reloads. */
export interface LiveBatch { n: number; events: LiveEvent[] | null }
export interface LiveState { version: number; batch: LiveBatch; pending: number; latest: { id: string; agentId: string; summary: string; createdAt: string } | null; connected: boolean }
const LiveContext = createContext<LiveState>({ version: 0, batch: { n: 0, events: null }, pending: 0, latest: null, connected: false });

/** Which events can change a path's response. Anything not listed here reloads on every change, so a missing entry costs
 *  a request, never a stale screen. */
function watchFor(path: string): { kind: string; subject?: string }[] | null {
  const room = /^\/rooms\/([\w-]+)\/(?:messages|typing)/.exec(path);
  if (room) return [{ kind: "room", subject: room[1] }];
  const kinds = (...k: string[]) => k.map(kind => ({ kind }));
  // What was asked beside an email lives in a room, so it refreshes with rooms, not with the mailbox.
  if (/^\/threads\/[\w-]+\/asks$/.test(path)) return kinds("room");
  if (path.startsWith("/threads?")) return kinds("mail", "proposal", "setting");
  if (path.startsWith("/threads/")) return kinds("mail", "proposal", "audit", "setting");
  if (path.startsWith("/proposals")) return kinds("proposal", "agent");
  if (path.startsWith("/agents")) return kinds("agent", "photo", "proposal", "audit");
  if (path.startsWith("/bootstrap")) return kinds("agent", "photo", "setting", "room", "proposal", "mail");
  if (path.startsWith("/events")) return kinds("mail", "proposal", "audit", "setting");
  if (path.startsWith("/filters")) return kinds("setting");
  return null;
}
/** Whether a batch of changes can affect what a path returns. */
export function affects(batch: LiveBatch, path: string) {
  const watch = watchFor(path);
  return !batch.events || !watch || batch.events.some(e => watch.some(w => w.kind === e.kind && (w.subject === undefined || w.subject === e.subject)));
}

const listeners = new Set<() => void>();
/** The app changed something itself (a room, an agent): refetch now instead of waiting for the server's push. */
export function changed() { listeners.forEach(f => f()); }

/** How long the stream may stay silent (the server pings every 15 s) before the page reopens it. */
const SILENCE_MS = 45_000;

/**
 * One EventSource for the app. The server pushes a change event whenever the agent layer changes. A stream that ends
 * with an error response (the API restarting behind the dev proxy, a laptop waking) is closed for good by the browser,
 * so it is reopened here with a growing delay; until then the app would silently stop updating.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<LiveState>({ version: 0, batch: { n: 0, events: null }, pending: 0, latest: null, connected: false });
  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 1000;
    // The last event seen, so a reopened stream picks up from there instead of reloading every screen.
    let seen = -1;
    // The server pings every 15 seconds. Three missed pings means the stream is dead even if it looks open
    // (the API restarted behind a proxy that kept the browser's side alive, a phone woke from sleep), so reopen it.
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    const alive = () => { clearTimeout(watchdog); watchdog = setTimeout(() => { es?.close(); setState(s => ({ ...s, connected: false })); open(); }, SILENCE_MS); };
    const open = () => {
      es = new EventSource("/api/ui/stream" + (seen >= 0 ? "?since=" + seen : ""));
      alive();
      // A deploy restarts the servers, so the stream reopens: the moment to ask whether this tab runs old code.
      es.addEventListener("open", () => void checkForUpdate());
      es.addEventListener("ping", alive);
      es.addEventListener("change", e => {
        delay = 1000;
        alive();
        const d = JSON.parse((e as MessageEvent<string>).data) as { version: number; events: LiveEvent[] | null; pending: number; latest: LiveState["latest"] };
        seen = d.version;
        setState(s => ({ version: d.version, batch: { n: s.batch.n + 1, events: d.events }, pending: d.pending, latest: d.latest, connected: true }));
      });
      es.onerror = () => {
        setState(s => ({ ...s, connected: false }));
        if (es?.readyState === EventSource.CLOSED) { retry = setTimeout(open, delay); delay = Math.min(delay * 2, 30_000); }
      };
    };
    open();
    const bump = () => setState(s => ({ ...s, batch: { n: s.batch.n + 1, events: null } }));
    listeners.add(bump);
    return () => { es?.close(); clearTimeout(retry); clearTimeout(watchdog); listeners.delete(bump); };
  }, []);
  return <LiveContext.Provider value={state}>{children}</LiveContext.Provider>;
}
export const useLive = () => useContext(LiveContext);

/** Last successful response per path, shared by every hook, so a path that was loaded before renders at once when it comes back.
 *  It is kept in sessionStorage too, so a reload paints the last screen in its first frame and refreshes behind it.
 *  sessionStorage, not localStorage: it lives only as long as the tab, so mail does not sit on disk between sessions. */
const STORE_KEY = "batavia:data";
const STORE_PATHS = 40;
const cache = new Map<string, unknown>(readStore());
function readStore(): [string, unknown][] {
  try { const raw = sessionStorage.getItem(STORE_KEY); return raw ? Object.entries(JSON.parse(raw) as Record<string, unknown>) : []; } catch { return []; }
}
let saving = false;
function remember(path: string, data: unknown) {
  cache.delete(path);
  cache.set(path, data);
  if (saving) return;
  saving = true;
  setTimeout(() => {
    saving = false;
    const recent = [...cache].slice(-STORE_PATHS);
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify(Object.fromEntries(recent))); } catch { try { sessionStorage.removeItem(STORE_KEY); } catch { /* storage unavailable */ } }
  }, 0);
}

/** Requests made by mounted screens. The first paint waits until there are none (lib/boot.ts). */
let inflight = 0;
let idle: (() => void)[] = [];
function track<T>(p: Promise<T>): Promise<T> {
  inflight++;
  return p.finally(() => {
    inflight--;
    if (!inflight) { const done = idle; idle = []; done.forEach(f => f()); }
  });
}
/** Whether the screens mounted so far are still waiting on a first response. */
export const waiting = () => inflight > 0;
export const whenIdle = () => inflight ? new Promise<void>(r => idle.push(r)) : Promise.resolve();

/** Fetch a resource and refetch whenever a change can affect it (affects). Keeps the last data on screen while refetching.
 *  When the path changes (a tab, mailbox, week or thread switch) it shows that path's cached data if there is any,
 *  otherwise, with keepPrevious, it keeps the previous data until the new response arrives, so lists never drop to a skeleton mid-switch.
 *  Detail views leave keepPrevious off, so one thread or proposal never shows under another's heading. */
export function useData<T>(path: string | null, options?: { keepPrevious?: boolean }) {
  const keepPrevious = !!options?.keepPrevious;
  const { batch } = useLive();
  // Bumped only by changes that can affect this path, so a new room message doesn't reload the inbox.
  const [stamp, setStamp] = useState(0);
  const lastBatch = useRef(batch.n);
  useEffect(() => {
    if (batch.n === lastBatch.current) return;
    lastBatch.current = batch.n;
    if (path && affects(batch, path)) setStamp(s => s + 1);
  }, [batch, path]);
  const cached = <T,>(p: string | null) => (p && cache.has(p) ? (cache.get(p) as T) : null);
  const [data, setData] = useState<T | null>(() => cached<T>(path));
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const pathRef = useRef(path);
  if (pathRef.current !== path) {
    // Adjust state during render so the switch paints the right data in the same frame.
    pathRef.current = path;
    const next = cached<T>(path);
    if (next !== null) setData(next);
    else if (!path || !keepPrevious) setData(null);
  }
  useEffect(() => {
    if (!path) return;
    let alive = true;
    // A screen already showing cached data refreshes in the background: the first paint does not wait for it.
    const request = api.get<T>(path);
    (cache.has(path) ? request : track(request)).then(d => { remember(path, d); if (alive && pathRef.current === path) { setData(d); setError(null); } }, e => { if (alive && pathRef.current === path) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [path, stamp, tick]);
  return { data, error, loading: !data && !error, reload: () => setTick(t => t + 1) };
}

/** Warm the cache for a path the user is likely to switch to, so the first switch is instant too. */
export function prefetch(path: string) {
  return api.get<unknown>(path).then(d => { remember(path, d); }, () => {});
}
