import { touchIdFor } from "./touch-id";
import type { EmailAddress, AuditEntry, CalendarEvent, Mailbox, Proposal, Room, RoomMessage, Thread, ThreadSummary, Agent, AgentRecord, AgentAccess, AgentAvatar, AgentRuntime, Human, Intent } from "@batavia/core";

export type { EmailAddress, AuditEntry, CalendarEvent, Mailbox, Proposal, Room, RoomMessage, Thread, ThreadSummary, Agent, AgentRecord, AgentAccess, AgentAvatar, AgentRuntime, Human, Intent };
export type ProposalWithSummary = Proposal & { summary: string };
/** ownerPhoto: when the owner's photo last changed, or null when there is none. */
export interface Bootstrap { owner: Human; ownerPhoto: string | null; agents: AgentRecord[]; mcpUrl: string; apiUrl: string; mailboxes: Mailbox[]; rooms: Room[]; timeZone: string; pending: number; outbound: boolean; snoozed: number; starred: number; drafts?: number; signature: string; tips?: TipsState; introSeen?: boolean; agentsPausedAt?: string | null; agentsUrl?: string | null; pausedAgents?: Record<string, string>;
  /** When the owner turned Autopilot on, or null while it is off. */
  autopilotSince?: string | null;
  /** Seconds a reply that passed every check waits for Undo: 10 or 60. */
  autopilotHold?: 10 | 60;
  /** Whether approving and the like ask for Touch ID (a passkey is added and the switch is on). */
  touchId?: boolean;
  /** Opt-in usage counts: the owner's choice (null until asked), and whether they're off for this run. */
  usage?: { choice: "share" | "none" | null; off: boolean } }
/** Which in-app tips the owner has seen, whether they show at all, and whether the first tour has started. */
export interface TipsState { off: boolean; seen: string[]; toured: boolean }
export interface ThreadDetail { thread: Thread; proposals: Proposal[]; audit: AuditEntry[]; invitations?: Record<string, InvitationView>; tracking?: Record<string, Tracking>;
  /** Received messages whose sender may be forged, with why (sender checks or a display name showing another address). */
  phishing?: Record<string, string> }
/** What Resend reported for a message you sent: delivered or bounced, then opens and clicks. */
export interface Tracking { deliveredAt?: string; bounced?: { at: string; reason: string }; opens: number; autoOpens?: number; firstOpenedAt?: string; lastOpenedAt?: string; clicks: number; lastClickedAt?: string; links: string[] }
/** An invitation someone else sent, as a message shows it, with the owner's answer so far. */
export interface InvitationView {
  method: "REQUEST" | "CANCEL";
  title: string;
  start: string;
  timeZone: string;
  allDay: boolean;
  minutes: number;
  location?: string;
  organizer: { name?: string; email: string };
  attendees: { name?: string; email: string }[];
  mine: "accepted" | "declined" | "tentative" | null;
  inCalendar: boolean;
  /** The organizer cancelled it, in this message or a later one. */
  cancelled: boolean;
}
export interface ProposalDetail {
  /** The room where the agent posted this draft, if it did. */
  room?: { id: string; name: string; messageId: string } | null;
  /** For an approved send: what Resend reported, and whether it went only to the owner's own domain (delivered here, no Resend). */
  delivery?: (Partial<Tracking> & { local: boolean }) | null;
  proposal: ProposalWithSummary;
  baseline: { proposalId: string; status: Proposal["status"]; reason?: string; intent: Intent } | null;
  thread: Thread | null;
  audit: AuditEntry[];
}

async function handle<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText })) as { error?: string };
    throw new Error(body.error ?? res.statusText);
  }
  return res.json() as Promise<T>;
}
/** A write. When the server answers 428, the action needs Touch ID: this device signs for it and the same request goes again. */
async function write<T>(method: "POST" | "PATCH", path: string, body: unknown): Promise<T> {
  const go = (extra: Record<string, string>) => fetch("/api/ui" + path, { method, headers: { "content-type": "application/json", ...extra }, body: JSON.stringify(body) });
  let res = await go({});
  if (res.status === 428) {
    const { passkey } = await res.clone().json().catch(() => ({})) as { passkey?: string };
    if (passkey) res = await go(await touchIdFor(passkey));
  }
  return handle<T>(res);
}
export const api = {
  get: <T,>(path: string) => fetch("/api/ui" + path).then(r => handle<T>(r)),
  post: <T,>(path: string, body: unknown = {}) => write<T>("POST", path, body),
  patch: <T,>(path: string, body: unknown) => write<T>("PATCH", path, body),
  /** For small records of what the owner has seen: a save that fails (the app restarting) is tried once more. */
  postTwice: <T,>(path: string, body: unknown = {}) => write<T>("POST", path, body).catch(() => new Promise(r => setTimeout(r, 3000)).then(() => write<T>("POST", path, body))),
};
