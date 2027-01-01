import { useSyncExternalStore } from "react";

/** A system mailbox, or a label by its id. */
export type MailboxId = "inbox" | "starred" | "snoozed" | "archive" | "sent" | "drafts" | "junk" | "trash" | `label-${string}`;

export type Route =
  | { screen: "mail"; mailbox: MailboxId; threadId?: string }
  | { screen: "calendar" }
  /** back: the thread it was opened from, so Approvals can offer the way back to it. */
  | { screen: "approvals"; proposalId?: string; back?: { mailbox: MailboxId; threadId: string } }
  | { screen: "room"; roomId: string }
  | { screen: "agents" }
  | { screen: "agent"; agentId: string }
  | { screen: "welcome" }
  | { screen: "intro"; step?: number }
  | { screen: "setup"; step?: number }
  | { screen: "archivedRooms" };

const WELCOME_STEP = 1;
export function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const [a, b] = parts;
  if (a === "inbox" || a === "starred" || a === "snoozed" || a === "archive" || a === "sent" || a === "drafts" || a === "junk" || a === "trash") return { screen: "mail", mailbox: a, threadId: b };
  if (a?.startsWith("label-")) return { screen: "mail", mailbox: a as MailboxId, threadId: b };
  if (a === "calendar") return { screen: "calendar" };
  if (a === "approvals") return { screen: "approvals", proposalId: b, ...(b && parts[2] === "from" && parts[3] && parts[4] ? { back: { mailbox: parts[3] as MailboxId, threadId: parts[4] } } : {}) };
  if (a === "rooms" && b) return { screen: "room", roomId: b };
  if (a === "archived-rooms") return { screen: "archivedRooms" };
  if (a === "agents") return b ? { screen: "agent", agentId: b } : { screen: "agents" };
  if (a === "welcome") return { screen: "welcome" };
  // Welcome is the first step of the intro and the four cards follow it, so it carries the first address. #/welcome opens it too.
  if (a === "intro") return !b || Number(b) === WELCOME_STEP ? { screen: "welcome" } : { screen: "intro", step: Number(b) || undefined };
  if (a === "setup") return { screen: "setup", step: b ? Number(b) || undefined : undefined };
  return { screen: "mail", mailbox: "inbox" };
}
export function href(r: Route): string {
  switch (r.screen) {
    case "mail": return "#/" + r.mailbox + (r.threadId ? "/" + r.threadId : "");
    case "calendar": return "#/calendar";
    case "approvals": return "#/approvals" + (r.proposalId ? "/" + r.proposalId + (r.back ? "/from/" + r.back.mailbox + "/" + r.back.threadId : "") : "");
    case "room": return "#/rooms/" + r.roomId;
    case "agents": return "#/agents";
    case "agent": return "#/agents/" + r.agentId;
    case "welcome": return "#/intro/" + WELCOME_STEP;
    case "intro": return "#/intro" + (r.step ? "/" + r.step : "");
    case "setup": return "#/setup" + (r.step ? "/" + r.step : "");
    case "archivedRooms": return "#/archived-rooms";
  }
}
export const go = (r: Route) => { window.location.hash = href(r); };

/** The intro, Welcome and setup are full-screen stops on the way somewhere, not places. Closing one returns to the last real screen. */
export const isStop = (r: Route) => r.screen === "intro" || r.screen === "welcome" || r.screen === "setup";
const RETURN_KEY = "batavia:return";
/** Called on every route change: remembers the last screen that is not the intro or Welcome, for this tab. */
export function rememberPlace(r: Route) {
  if (isStop(r)) return;
  try { sessionStorage.setItem(RETURN_KEY, href(r)); } catch { /* storage unavailable: closing falls back to Inbox */ }
}
/** Leaves the intro or Welcome for the screen the owner came from, or Inbox when there is none (first launch). */
export function goBackToApp() {
  let back: string | null = null;
  try { back = sessionStorage.getItem(RETURN_KEY); } catch { /* storage unavailable */ }
  const r = back ? parse(back) : null;
  go(r && !isStop(r) ? r : { screen: "mail", mailbox: "inbox" });
}
/** Where a browser with no record of the intro was headed when main.tsx sent it there, until the account says whether it has been seen. */
export const firstRun: { from: string | null } = { from: null };
const subscribe = (cb: () => void) => { window.addEventListener("hashchange", cb); return () => window.removeEventListener("hashchange", cb); };
export const useRoute = () => parse(useSyncExternalStore(subscribe, () => window.location.hash, () => ""));

export function useMedia(query: string) {
  return useSyncExternalStore(cb => { const m = window.matchMedia(query); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); }, () => window.matchMedia(query).matches, () => false);
}
