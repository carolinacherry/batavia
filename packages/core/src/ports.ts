import type { MailSearch } from "./search-query";
import type { StoredEvent, AgentRecord, AuditEntry, AuditAction, Actor, CalendarEvent, Contact, Email, EmailAddress, Mailbox, Proposal, ProposalStatus, Room, RoomMessage, Thread, ThreadSummary, OutgoingFile, DraftInput } from "./types";

/** A mail backend. The mock speaks JMAP shapes; a real JMAP or IMAP adapter implements the same port. */
export interface MailProvider {
  listMailboxes(): Promise<Mailbox[]>;
  searchThreads(query: MailSearch & { mailbox?: string; limit?: number }): Promise<ThreadSummary[]>;
  getThread(threadId: string): Promise<Thread | null>;
  /** bcc recipients get the message without appearing in its headers. */
  submit(message: { threadId?: string; from: EmailAddress; to: EmailAddress[]; cc?: EmailAddress[]; bcc?: EmailAddress[]; subject: string; body: string; html?: string; messageId?: string; attachments?: OutgoingFile[] }): Promise<Email>;
  setKeywords(threadId: string, keywords: { seen?: boolean; flagged?: boolean; muted?: boolean }): Promise<void>;
  /** The Message-IDs (without brackets) of messages in muted conversations, newest first, for the filter script. */
  mutedMessageIds(): Promise<string[]>;
  /**
   * Conversations with a received message matching the filter's criteria, newest first, leaving out Trash, Spam, Sent
   * and drafts: what "Also apply to matching conversations" acts on. Looks at the newest `scan` messages.
   */
  matchingThreads(criteria: import("./filters").FilterCriteria, scan?: number): Promise<string[]>;
  /** Sends a whole message the app built (an invitation) from the owner to these envelope recipients; nothing kept in Sent. */
  /** from: which of the owner's addresses sends it; the main one when left out. */
  sendRaw(raw: string, rcptTo: string[], from?: string): Promise<void>;
  /** Saves the owner's unsent message in Drafts, replacing the previous copy; returns the new copy's id. */
  saveDraft(d: DraftInput): Promise<{ id: string; threadId: string }>;
  /** Deletes one of the owner's drafts; anything that isn't a draft is left alone. */
  deleteDraft(id: string): Promise<void>;
  /** Makes this Sieve script the one the server runs on arriving mail, replacing the app's previous one. */
  setFilterScript(script: string): Promise<void>;
  /** The Message-ID of the latest message sent to `to` whose subject, without Re/Fwd, is `subject` (lowercase). */
  findSentMessageId(q: { subject: string; to: string }): Promise<string | null>;
  /** The newest sent message to this address with this conversation subject, sent no later than `before`. */
  findSentEmail(q: { subject: string; to: string; before?: string }): Promise<{ id: string; threadId: string } | null>;
  /** A message submitted since `since` with this Message-ID (without brackets), or null. Drafts left by an interrupted send are removed. */
  findSubmitted(messageId: string, since: string): Promise<Email | null>;
  /** The message as received (RFC 5322), for Show original and Download. */
  getRaw(emailId: string): Promise<{ raw: string; subject: string } | null>;
  /** Stores a file for a message about to be sent; returns its blob id. */
  uploadFile(data: Uint8Array, type: string): Promise<string>;
  /** One attachment's bytes, only if it belongs to that message. */
  getAttachment(emailId: string, blobId: string): Promise<{ data: Uint8Array; name: string; type: string } | null>;
  /** Moves the thread's received messages to a system mailbox. Labels stay on them. */
  move(threadId: string, mailbox: string): Promise<void>;
  /** Creates a label; "Clients/Acme" creates Clients if needed and Acme inside it. Returns the deepest one. */
  createLabel(path: string): Promise<Mailbox>;
  renameLabel(id: string, name: string): Promise<void>;
  /** Deletes a label without deleting mail: a message only under that label moves to Archive. Refuses a label with sublabels. */
  deleteLabel(id: string): Promise<void>;
  setLabels(threadId: string, change: { add?: string[]; remove?: string[] }): Promise<void>;
}

/** What the owner edits on an event; people stay as they are. */
export type EventFields = Pick<CalendarEvent, "title" | "description" | "start" | "timeZone" | "duration" | "locations" | "virtualLocations" | "showWithoutTime" | "recurrenceRules" | "alerts" | "recurrenceOverrides"> & Partial<Pick<CalendarEvent, "participants">>;

/** A calendar backend. Events are JSCalendar shaped. */
export interface CalendarProvider {
  listEvents(range: { from: string; to: string }): Promise<CalendarEvent[]>;
  getEvent(id: string): Promise<CalendarEvent | null>;
  /** uid is set only for an invitation someone else sent, so their updates and the owner's answer match it. */
  createEvent(event: Omit<CalendarEvent, "id" | "uid" | "@type"> & { uid?: string }): Promise<CalendarEvent>;
  deleteEvent(id: string): Promise<void>;
  updateEvent(id: string, fields: EventFields): Promise<CalendarEvent>;
  /** The stored event with this iCalendar UID (an invitation's event), or null. */
  findEventByUid(uid: string): Promise<CalendarEvent | null>;
  /** A guest's answer, found by the event's UID and the guest's address. No scheduling mail goes out. Null when no such guest. */
  recordReply(uid: string, attendee: string, status: "accepted" | "declined" | "tentative" | "needs-action"): Promise<CalendarEvent | null>;
}

export interface ContactsProvider { search(text?: string): Promise<Contact[]> }

/** Where a meeting link comes from. Jitsi links today, JaaS or a self-hosted bridge later. */
export interface MeetingProvider { createLink(title: string): { name: string; uri: string } }

/** The agent layer's own storage (SQLite). */
export interface AgentStore {
  outboxEntry(messageId: string): { email: Email | null; startedAt: string } | null;
  outboxStart(messageId: string, at: string): void;
  outboxDone(messageId: string, email: Email): void;
  insertProposal(p: Proposal): void;
  updateProposal(id: string, patch: Partial<Pick<Proposal, "status" | "decidedAt" | "decidedBy" | "reason" | "result" | "autopilot">>): void;
  getProposal(id: string): Proposal | null;
  listProposals(filter?: { agentId?: string; status?: ProposalStatus[]; threadId?: string }): Proposal[];
  /** Proposals this agent made at or after since (ISO time). */
  countProposalsSince(agentId: string, since: string): number;
  appendAudit(entry: { at: string; actor: Actor; action: AuditAction; proposalId?: string; threadId?: string; summary: string }): AuditEntry;
  listAudit(filter?: { threadId?: string; proposalId?: string; limit?: number }): AuditEntry[];
  listRooms(): Room[];
  getRoom(id: string): Room | null;
  listRoomMessages(roomId: string, limit?: number): RoomMessage[];
  insertRoomMessage(m: RoomMessage): void;
  getRoomMessage(id: string): (RoomMessage & { deletedAt?: string }) | null;
  editRoomMessage(id: string, text: string, at: string, mentions?: string[], added?: string[]): void;
  setRoomMessageDeleted(id: string, at: string | null): void;
  toggleRoomReaction(messageId: string, emoji: string, by: Actor, at: string): boolean;
  touchRoom(roomId: string): void;
  roomMessagesAfter(roomIds: string[], after: string, limit?: number): RoomMessage[];
  /** Room messages about one email conversation, oldest first: what the owner asked beside it and the answers. */
  roomMessagesAbout(threadId: string, limit?: number): RoomMessage[];
  /** The first room message that links this proposal, if an agent posted it in a room. */
  roomMessageLinking(proposalId: string): RoomMessage | null;
  listAgents(): AgentRecord[];
  getAgent(id: string): AgentRecord | null;
  insertAgent(agent: AgentRecord, keyHash: string): void;
  updateAgent(id: string, patch: Partial<Pick<AgentRecord, "name" | "description" | "runtime" | "access" | "keyHint" | "revokedAt" | "avatar">> & { keyHash?: string }): void;
  /** The agent holding this key hash, unless its key was revoked. */
  agentForKeyHash(keyHash: string): AgentRecord | null;
  /** Records that the agent called in. Open pages are told at most once every two minutes, so connecting shows up live without every request causing a refresh. */
  touchAgent(id: string, at: string): void;
  setRoomMembers(roomId: string, memberIds: string[]): void;
  /** Removes the agent's record. Its proposals keep its id, and the audit keeps the record that it existed. */
  deleteAgent(id: string): void;
  /** The newest event's number: it grows with every change above. Drives live updates. */
  version(): number;
  /** Events after seq, oldest first; gap when some were already trimmed (the reader should reload everything). */
  eventsSince(seq: number, limit?: number): { events: StoredEvent[]; gap: boolean };
}
