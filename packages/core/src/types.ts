/**
 * Canonical domain model. Mail is JMAP-shaped (RFC 8620/8621), events are JSCalendar-shaped (RFC 8984).
 * Nothing in this package knows about a model vendor, a transport, or a storage engine.
 */

import type { AutopilotCheck } from "./autopilot";

export interface EmailAddress { name?: string; email: string }

export type MailboxRole = "inbox" | "archive" | "sent" | "drafts" | "trash" | "junk";
/**
 * A system mailbox (role set: inbox, sent, archive...) or a label (role null, id "label-..."). Labels are real mailboxes on
 * the server, so a message can carry several, and other mail clients see the same groups. parentId nests a label.
 */
export interface Mailbox { id: string; name: string; role: MailboxRole | null; parentId?: string | null; totalEmails: number; unreadEmails: number }

/** JMAP keywords we use: $seen, $flagged, $draft, $answered, and $muted (RFC 8457) on a muted conversation. */
export type Keywords = Partial<Record<"$seen" | "$flagged" | "$draft" | "$answered" | "$muted", true>>;

export interface Email {
  id: string;
  threadId: string;
  mailboxIds: Record<string, true>;
  keywords: Keywords;
  from: EmailAddress[];
  to: EmailAddress[];
  cc?: EmailAddress[];
  /** Only on the owner's own drafts, to reopen them as written. */
  bcc?: EmailAddress[];
  replyTo?: EmailAddress[];
  subject: string;
  receivedAt: string;
  preview: string;
  textBody: string;
  /** Files attached to the message (not inline images that the HTML part shows). */
  attachments?: Attachment[];
  /** The HTML part as sent, unsanitized; only on the thread detail. Render it only through the sandboxed reader. */
  htmlBody?: string;
  /** What the receiving edge (Cloudflare) verified about the sender. Absent when nothing trustworthy was recorded. */
  auth?: MessageAuth;
  /** Sent by a machine, going by its headers: an out-of-office or other auto-reply, or a mailing list. Autopilot never answers these. */
  automated?: "auto-reply" | "list";
}

export interface Attachment { blobId: string; name: string; type: string; size: number }
/** A file uploaded for an outgoing message (uploadFile), attached by blob. */
export interface OutgoingFile { blobId: string; name: string; type: string }

export interface MessageAuth { spf?: string; dkim?: string; dmarc?: string; mailedBy?: string; signedBy?: string }

export interface ThreadSummary {
  id: string;
  subject: string;
  participants: EmailAddress[];
  lastFrom: EmailAddress;
  lastAt: string;
  preview: string;
  count: number;
  unread: boolean;
  flagged: boolean;
  /** Muted: new replies skip the Inbox. */
  muted?: boolean;
  /** The owner has an unsent draft in this conversation. */
  hasDraft?: boolean;
  /** When a snoozed thread comes back to the Inbox. */
  snoozedUntil?: string;
  mailboxIds: string[];
  /** Set when any message in the thread carries instructions aimed at agents. */
  suspicious: boolean;
  /** A received message here may not be from who it says (phishingWarning), so the list can mark it before it is opened. */
  doubtfulSender?: boolean;
}

/** emails leaves out the owner's unsent drafts; draft is the latest of them, for the reply box to reopen. */
export interface Thread { id: string; subject: string; emails: Email[]; suspicious: boolean; injectionMarkers: string[]; draft?: Email }

/** A draft as the compose window or reply box has it. replaceId is the copy it supersedes (drafts are rewritten whole). */
export interface DraftInput { replaceId?: string; threadId?: string; from: EmailAddress; to: EmailAddress[]; cc?: EmailAddress[]; bcc?: EmailAddress[]; subject: string; body: string; html?: string; attachments?: OutgoingFile[] }

export interface JSCalendarParticipant { name?: string; email: string; roles: Partial<Record<"owner" | "attendee" | "chair", true>>; participationStatus?: "needs-action" | "accepted" | "declined" | "tentative" }
/** JSCalendar RecurrenceRule, the parts the app writes and reads (RFC 8984 4.3.3). */
export interface RecurrenceRule {
  "@type": "RecurrenceRule";
  frequency: "yearly" | "monthly" | "weekly" | "daily" | "hourly" | "minutely" | "secondly";
  interval?: number;
  byDay?: { "@type": "NDay"; day: "mo" | "tu" | "we" | "th" | "fr" | "sa" | "su"; nthOfPeriod?: number }[];
  count?: number;
  /** Local date-time the series ends on. */
  until?: string;
}

/** What one occurrence of a series changes; null removes the series' value for that occurrence. */
export type EventOverride = { excluded?: boolean } & Partial<Record<OverridableField, unknown>>;
export type OverridableField = "title" | "description" | "start" | "timeZone" | "duration" | "locations" | "virtualLocations" | "alerts" | "showWithoutTime";

export interface CalendarEvent {
  "@type": "Event";
  id: string;
  uid: string;
  title: string;
  description?: string;
  /** Local date-time without offset, as JSCalendar does. Interpreted in timeZone. */
  start: string;
  timeZone: string;
  /** ISO 8601 duration, for example PT30M, or P1D for an all-day event. */
  duration: string;
  /** JSCalendar: an all-day event (start at midnight, no time shown). */
  showWithoutTime?: boolean;
  /** JSCalendar alerts: reminders before the start, e.g. offset "-PT10M". */
  alerts?: Record<string, { "@type": "Alert"; trigger: { "@type": "OffsetTrigger"; offset: string; relativeTo?: "start" | "end" }; action?: "display" | "email" }>;
  /** JSCalendar repeat rules; absent for a one-off event. */
  recurrenceRules?: RecurrenceRule[];
  /**
   * JSCalendar: changes to single occurrences, keyed by the start the occurrence would have had (on the event's own
   * clock). A value lists the properties that differ, or { excluded: true } for an occurrence that was deleted.
   */
  recurrenceOverrides?: Record<string, EventOverride>;
  /** Set on an occurrence the app expanded from a series: the series' own first start. Not stored. */
  seriesStart?: string;
  /** Set on an occurrence: its key in recurrenceOverrides, the start the series gives it on its own clock. Not stored. */
  recurrenceId?: string;
  /** Set when the event is in another zone than the one it is shown in: its start on its own zone's clock. Not stored. */
  zonedStart?: string;
  status: "confirmed" | "tentative" | "cancelled";
  participants: Record<string, JSCalendarParticipant>;
  locations?: Record<string, { name: string }>;
  virtualLocations?: Record<string, { name: string; uri: string }>;
}

export interface Contact { id: string; name: string; email: string; org?: string }

export type ActorKind = "human" | "agent" | "system";
export interface Actor { kind: ActorKind; id: string }

export interface Agent { id: string; name: string; description: string }

/** Where an agent runs, which decides the setup instructions the owner sees. */
export type AgentRuntime = "claude-code" | "mcp" | "hosted" | "http";
export type ReadableMailbox = "inbox" | "sent" | "archive" | `label-${string}`;
/** What an agent may read. Writes are always proposals, whatever it can read. */
export interface AgentAccess { mailboxes: ReadableMailbox[]; calendar: boolean; contacts: boolean }
/**
 * How an agent looks, chosen by the owner. Unset means the default: the official mark for an agent type that has one
 * (Claude Code), otherwise nothing. "none" switches a default mark off. A photo is stored separately; v busts caches.
 */
export type AgentAvatar = { kind: "logo"; id: "claude" } | { kind: "shape"; shape: string; color: string } | { kind: "photo"; v: number } | { kind: "none" };

export interface AgentRecord extends Agent {
  runtime: AgentRuntime;
  access: AgentAccess;
  avatar?: AgentAvatar | null;
  /** First and last characters of the current key, for recognising it. The key itself is never stored. */
  keyHint: string;
  createdAt: string;
  lastSeenAt?: string;
  revokedAt?: string;
  /** When the current key stops working. Missing: never. */
  keyExpiresAt?: string;
}
/** What changed: mail (a thread, a delivery, a snooze), a proposal, an audit entry (subject: its thread), a room or its
 * messages, an agent, a photo, or a setting (subject: its key). */
export type EventKind = "mail" | "proposal" | "audit" | "room" | "agent" | "photo" | "setting";
export interface StoredEvent { seq: number; at: string; kind: EventKind; subject: string }

/** email: the address the owner sends from. aliases: older addresses that still reach the same mailbox. */
export interface Human { id: string; name: string; email: string; aliases?: string[] }

/** archivedAt: archived rooms are read-only for the owner and invisible to agents, until restored. */
export interface Room { id: string; name: string; topic: string; memberIds: string[]; archivedAt?: string }
export interface RoomMessage { id: string; roomId: string; author: Actor; text: string; createdAt: string; editedAt?: string;
  /** Set when an edit @mentions agents the message didn't mention before: those agents hear the message again. */
  mentionAdded?: { at: string; ids: string[] }; reactions?: RoomReaction[]; mentions?: string[]; proposalIds?: string[]; replyTo?: string;
  /** The email conversation the message is about, when asked from beside it; an agent's reply to it carries the same. */
  threadId?: string }
/** Everyone who reacted with one emoji to a room message, in the order they reacted. */
export interface RoomReaction { emoji: string; by: Actor[] }

/** What an agent asks to do. Every write goes through this shape. */
export type Intent = SendIntent | EventIntent | RsvpIntent;
export interface SendIntent {
  type: "send";
  threadId?: string;
  to: EmailAddress[];
  cc?: EmailAddress[];
  subject: string;
  body: string;
  rationale?: string;
}
export interface EventIntent {
  type: "event";
  title: string;
  start: string;
  timeZone: string;
  durationMinutes: number;
  attendees: EmailAddress[];
  description?: string;
  addVideoLink: boolean;
  threadId?: string;
  rationale?: string;
}

/** The owner's answer to someone else's invitation, as the Yes / Maybe / No in a thread gives it. */
export type RsvpAnswer = "accepted" | "tentative" | "declined";
export interface RsvpIntent {
  type: "rsvp";
  threadId: string;
  /** The message that carries the invitation. */
  emailId: string;
  answer: RsvpAnswer;
  /** Read from the invitation itself, never taken from the agent, so the owner sees what is really being answered. */
  title: string;
  start: string;
  durationMinutes: number;
  organizer: EmailAddress;
  rationale?: string;
}

export type RiskFlagCode =
  | "source_has_injection"
  | "recipient_outside_thread"
  | "recipient_unknown"
  | "sensitive_content"
  | "bulk_recipients"
  | "forwards_history";
export interface RiskFlag { code: RiskFlagCode; message: string }
export interface Risk { level: "low" | "medium" | "high"; flags: RiskFlag[] }

/** held: passed every Autopilot check and sends on its own when the hold ends, unless the owner undoes it. */
export type ProposalStatus = "pending" | "held" | "approved" | "rejected" | "executed" | "failed";
/** Who decided: the owner, or the Autopilot rule the owner switched on. */
export type Decider = Actor | { kind: "policy"; rule: "autopilot" };
/** Autopilot's verdict on a send, kept with the proposal. heldBack: why a held reply went back to waiting for the owner. */
export interface ProposalAutopilot { checks: AutopilotCheck[]; holdUntil?: string; heldBack?: string; /** The owner's ask the reply went out on, when it did. */ askId?: string }
export interface Proposal {
  id: string;
  agentId: string;
  intent: Intent;
  status: ProposalStatus;
  risk: Risk;
  createdAt: string;
  decidedAt?: string;
  decidedBy?: Decider;
  reason?: string;
  autopilot?: ProposalAutopilot;
  result?: { emailId?: string; eventId?: string; error?: string };
}

export type AuditAction =
  | "mail.phishing"
  | "agents.paused"
  | "agents.resumed"
  | "passkey.added"
  | "passkey.removed"
  | "touchid.on"
  | "touchid.off"
  | "usage.changed"
  | "mail.muted"
  | "mail.unmuted"
  | "filter.saved"
  | "filter.deleted"
  | "proposal.created"
  | "proposal.approved"
  | "proposal.held"
  | "proposal.undone"
  | "autopilot.on"
  | "autopilot.off"
  | "autopilot.hold"
  | "proposal.rejected"
  | "proposal.executed"
  | "proposal.failed"
  | "room.message"
  | "room.message.edited"
  | "room.message.deleted"
  | "room.message.restored"
  | "mail.sent"
  | "mail.read"
  | "mail.archived"
  | "mail.trashed"
  | "mail.spam"
  | "mail.restored"
  | "mail.snoozed"
  | "mail.unsnoozed"
  | "tool.called"
  | "agent.created"
  | "room.created"
  | "label.created"
  | "label.renamed"
  | "label.deleted"
  | "mail.labeled"
  | "room.updated"
  | "room.archived"
  | "room.restored"
  | "room.deleted"
  | "agent.updated"
  | "event.created"
  | "event.updated"
  | "event.deleted"
  | "agent.key"
  | "agent.revoked"
  | "agent.deleted"
  | "agent.limited";
export interface AuditEntry { id: number; at: string; actor: Actor; action: AuditAction; proposalId?: string; threadId?: string; summary: string }
