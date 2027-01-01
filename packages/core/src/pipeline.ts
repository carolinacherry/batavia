import type { Actor, Agent, Email, EventIntent, Human, OutgoingFile, Intent, Proposal, RoomMessage, RsvpAnswer, SendIntent, Thread } from "./types";
import { PROPOSALS_PER_HOUR, RateLimitError } from "./agent-limits";
import { allPassed, autopilotChecks, AUTOPILOT_HOLD_MS, AUTOPILOT_STALE_MS } from "./autopilot";
import type { AgentStore, CalendarProvider, ContactsProvider, MailProvider, MeetingProvider } from "./ports";
import { evaluate } from "./policy";
import { ownerAddresses } from "./owner";
import { htmlToText } from "./html-text";
import { sanitizeOutgoingHtml } from "./outgoing-html";

export interface PipelineDeps {
  mail: MailProvider;
  calendar: CalendarProvider;
  contacts: ContactsProvider;
  meetings: MeetingProvider;
  store: AgentStore;
  owner: Human;
  /** Read on every call, because agents are added and revoked while the server runs. */
  agents: () => Agent[];
  now: () => Date;
  newId: (prefix: string) => string;
  /** The owner's Autopilot switch and whether an agent is paused, read at proposal time and again when a hold ends. */
  autopilot?: { on: () => boolean; paused: (agentId: string) => boolean; holdMs?: () => number };
  /** Answers someone else's invitation exactly as the owner's Yes / Maybe / No does. Only execute calls it. */
  invitations?: { answer: (emailId: string, answer: RsvpAnswer) => Promise<{ eventId?: string }>;
    /** Titles of the invitations in a thread that someone else sent, for Autopilot's injection scan. */
    titles?: (thread: Thread) => Promise<string[]> };
}

export class ApprovalRequiredError extends Error {}
/** The audit's name for the Autopilot rule when it holds, sends or hands back a reply. */
const AUTOPILOT: Actor = { kind: "system", id: "autopilot" };
/** How long "is typing" lasts after an agent says so. Agents that keep writing say it again. */
const TYPING_MS = 8000;

/** A room action that isn't allowed or points at nothing, with the HTTP status that says which. */
export class RoomError extends Error { constructor(readonly status: 403 | 404 | 409, message: string) { super(message); } }
/** The same message (same idempotency key) is already on its way; the first request will report the result. */
export class SendInProgressError extends Error { constructor() { super("This message is already being sent."); } }

/**
 * propose -> policy -> approve -> execute -> audit.
 * Agents can only call propose. approve, reject and undo take a human actor, and execute runs only from approve or from
 * releaseDue (the server's timer, for replies that passed every Autopilot check), so no agent-facing path can reach the
 * mail or calendar write methods.
 */
export class ActionPipeline {
  /** When each agent last got an audit line for hitting the proposal limit, so a loop can't fill the log. */
  private readonly limitNoted = new Map<string, number>();
  constructor(private readonly d: PipelineDeps) {}
  /** Who is typing in which room, until when. In memory only: it lasts seconds and means nothing after a restart. */
  private typing = new Map<string, Map<string, number>>();

  /** A looping agent would otherwise bury the owner's approval queue. */
  private refuseOverLimit(agent: Agent, now: Date) {
    const agentId = agent.id;
    const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
    if (this.d.store.countProposalsSince(agentId, hourAgo) >= PROPOSALS_PER_HOUR) {
      const oldest = this.d.store.listProposals({ agentId }).map(p => p.createdAt).filter(t => t >= hourAgo).sort()[0];
      const retryAfter = oldest ? Math.max(1, Math.ceil((Date.parse(oldest) + 3_600_000 - now.getTime()) / 1000)) : 3600;
      if (now.getTime() - (this.limitNoted.get(agentId) ?? 0) >= 60_000) {
        this.limitNoted.set(agentId, now.getTime());
        this.d.store.appendAudit({ at: now.toISOString(), actor: { kind: "agent", id: agentId }, action: "agent.limited", summary: agent.name + " hit the " + PROPOSALS_PER_HOUR + " proposals an hour limit" });
      }
      throw new RateLimitError("This agent has made " + PROPOSALS_PER_HOUR + " proposals in the last hour, the most allowed. Try again in " + Math.ceil(retryAfter / 60) + " minutes.", retryAfter);
    }
  }

  async propose(agentId: string, intent: Intent): Promise<Proposal> {
    const agent = this.d.agents().find(a => a.id === agentId);
    if (!agent) throw new Error("Unknown agent " + agentId);
    const now = this.d.now();
    this.refuseOverLimit(agent, now);
    const thread = intent.threadId ? await this.d.mail.getThread(intent.threadId) : null;
    const contacts = await this.d.contacts.search();
    // Only Autopilot reads invitation titles, so they are fetched only while it could act. A failed read is null, and the scan fails on it.
    const scanning = !!this.d.autopilot?.on() && !this.d.autopilot.paused(agentId);
    const titles = scanning && thread ? this.d.invitations?.titles?.(thread) : undefined;
    const invitationTitles = titles ? await titles.catch(() => null) : [];
    // Again, now that nothing more is awaited before the proposal is stored: calls made at the same moment all pass
    // the first count, because none of them has stored anything yet.
    this.refuseOverLimit(agent, now);
    const { risk } = evaluate(intent, { thread: thread ?? undefined, contacts, ownerEmails: ownerAddresses(this.d.owner) });
    const ask = intent.threadId ? this.askFor(agentId, intent.threadId) : null;
    const checks = scanning && this.d.autopilot?.on() && !this.d.autopilot.paused(agentId)
      ? autopilotChecks(intent, { thread, ownerEmails: ownerAddresses(this.d.owner), sentOnOwn: this.sentOnOwn(agentId), agentName: agent.name, ask, sentByAutopilot: this.sentByAutopilot(thread), now, risk, invitationTitles }) : null;
    const held = allPassed(checks);
    const usedAsk = held && checks.find(c => c.id === "thread")?.note ? ask?.id : undefined;
    const holdMs = this.d.autopilot?.holdMs?.() ?? AUTOPILOT_HOLD_MS;
    const proposal: Proposal = { id: this.d.newId("prop"), agentId, intent, status: held ? "held" : "pending", risk, createdAt: now.toISOString(),
      ...(checks ? { autopilot: { checks, ...(held ? { holdUntil: new Date(now.getTime() + holdMs).toISOString() } : {}), ...(usedAsk ? { askId: usedAsk } : {}) } } : {}) };
    this.d.store.insertProposal(proposal);
    this.d.store.appendAudit({ at: proposal.createdAt, actor: { kind: "agent", id: agentId }, action: "proposal.created", proposalId: proposal.id, threadId: intent.threadId, summary: intent.type === "send" ? "Proposed an email to " + intent.to.map(t => t.email).join(", ") : intent.type === "rsvp" ? "Proposed an answer: " + describe(intent) : "Proposed an invite: " + intent.title });
    if (held) this.d.store.appendAudit({ at: proposal.createdAt, actor: AUTOPILOT, action: "proposal.held", proposalId: proposal.id, threadId: intent.threadId, summary: "Every Autopilot check passed. It sends on its own in " + holdMs / 1000 + " seconds unless you undo it" });
    return proposal;
  }

  /**
   * The owner's latest message to this agent from the email's Ask box. Only the owner API posts room messages with a
   * threadId, so an agent can't make one. An ask that a held or sent reply already used counts once.
   */
  private askFor(agentId: string, threadId: string) {
    const m = this.d.store.roomMessagesAbout(threadId).filter(m => m.author.kind === "human" && m.mentions?.includes(agentId)).at(-1);
    if (!m) return null;
    const used = this.d.store.listProposals({ agentId, threadId }).some(p => p.autopilot?.askId === m.id && (p.status === "held" || p.status === "executed" || p.status === "approved"));
    const name = this.d.agents().find(a => a.id === agentId)?.name ?? "";
    const text = m.text.toLowerCase().startsWith("@" + name.toLowerCase() + " ") ? m.text.slice(name.length + 2) : m.text;
    return { id: m.id, text, at: m.createdAt, used };
  }

  /**
   * The messages in a thread that Autopilot sent on its own, by any agent. A send still in flight has no recorded ID yet,
   * so while one is, anything that reached Sent since Autopilot decided it is taken to be that reply.
   */
  private sentByAutopilot(thread: Thread | null): string[] {
    if (!thread) return [];
    const own = this.d.store.listProposals({ threadId: thread.id }).filter(p => p.intent.type === "send" && p.decidedBy?.kind === "policy");
    const recorded = new Set(own.map(p => p.result?.emailId));
    const sendingSince = own.filter(p => this.sending.has(this.messageIdOf(p)) && p.decidedAt).map(p => p.decidedAt!).sort()[0];
    return thread.emails.filter(e => recorded.has(e.id) || (!!sendingSince && !!e.mailboxIds.sent && e.receivedAt >= sendingSince)).map(e => e.id);
  }

  /** The proposal ID becomes the Message-ID, so even a crash between sending and recording can never send it twice. */
  private messageIdOf(p: Proposal) { return "am-" + p.id + "@" + this.ownerDomain(); }

  /** Replies this agent sent, or is holding, on its own in the last 24 hours. A reply the owner undid doesn't count. */
  private sentOnOwn(agentId: string) {
    const since = new Date(this.d.now().getTime() - 86_400_000).toISOString();
    return this.d.store.listProposals({ agentId }).filter(p => p.createdAt >= since && (p.status === "held" || p.decidedBy?.kind === "policy")).length;
  }

  /**
   * Sends every held reply whose hold has ended. Only the server's own timer calls this, never an agent. The switch and the
   * pause are read again here, so turning Autopilot off or pausing between proposal and send keeps the reply for the owner.
   */
  async releaseDue(): Promise<Proposal[]> {
    const now = this.d.now();
    const sent: Proposal[] = [];
    for (const p of this.d.store.listProposals({ status: ["held"] })) {
      const until = Date.parse(p.autopilot?.holdUntil ?? "");
      if (!(until <= now.getTime())) continue;
      if (!this.d.autopilot?.on()) { this.holdBack(p, "Autopilot was off when the hold ended"); continue; }
      if (this.d.autopilot.paused(p.agentId)) { this.holdBack(p, "Agents were paused when the hold ended"); continue; }
      if (!this.d.agents().some(a => a.id === p.agentId)) { this.holdBack(p, "The agent's key was revoked or the agent was removed"); continue; }
      if (now.getTime() - until > AUTOPILOT_STALE_MS) { this.holdBack(p, "This Mac was asleep or the app was stopped when it was due"); continue; }
      if (!allPassed(p.autopilot?.checks)) { this.holdBack(p, "Not every check passed"); continue; }
      const at = now.toISOString();
      // Marked approved before the first await, so a second timer tick, an Undo or a Pause can't act on it too.
      this.d.store.updateProposal(p.id, { status: "approved", decidedAt: at, decidedBy: { kind: "policy", rule: "autopilot" } });
      this.d.store.appendAudit({ at, actor: AUTOPILOT, action: "proposal.approved", proposalId: p.id, threadId: p.intent.threadId, summary: "Sent on its own: every Autopilot check passed and nobody pressed Undo" });
      sent.push(await this.execute(p.id));
    }
    return sent;
  }

  /** Undo during the hold: the reply goes back to waiting for the owner, who can approve, edit or reject it as usual. */
  undo(proposalId: string, human: Actor): Proposal {
    if (human.kind !== "human" || human.id !== this.d.owner.id) throw new ApprovalRequiredError("Only the owner can undo.");
    const p = this.d.store.getProposal(proposalId);
    if (!p) throw new Error("No proposal " + proposalId);
    if (p.status !== "held") throw new Error(p.status === "executed" || p.status === "approved" ? "It already went out." : "Proposal is " + p.status);
    this.holdBack(p, "You pressed Undo", human);
    return this.d.store.getProposal(p.id)!;
  }

  /** Every held reply (or one agent's) goes back to waiting: Pause all agents, pausing one agent, or Autopilot off. */
  holdBackAll(reason: string, agentId?: string) {
    const held = this.d.store.listProposals({ status: ["held"], agentId });
    for (const p of held) this.holdBack(p, reason);
    return held.length;
  }

  private holdBack(p: Proposal, reason: string, actor: Actor = AUTOPILOT) {
    const { holdUntil: _, ...rest } = p.autopilot ?? { checks: [] };
    this.d.store.updateProposal(p.id, { status: "pending", autopilot: { ...rest, heldBack: reason } });
    this.d.store.appendAudit({ at: this.d.now().toISOString(), actor, action: "proposal.undone", proposalId: p.id, threadId: p.intent.threadId, summary: "Not sent on its own. " + reason + ", so it waits for you" });
  }

  async approve(proposalId: string, human: Actor): Promise<Proposal> {
    if (human.kind !== "human" || human.id !== this.d.owner.id) throw new ApprovalRequiredError("Only the owner can approve.");
    const p = this.d.store.getProposal(proposalId);
    if (!p) throw new Error("No proposal " + proposalId);
    if (p.status !== "pending") throw new Error("Proposal is " + p.status);
    const at = this.d.now().toISOString();
    this.d.store.updateProposal(p.id, { status: "approved", decidedAt: at, decidedBy: human });
    this.d.store.appendAudit({ at, actor: human, action: "proposal.approved", proposalId: p.id, threadId: p.intent.threadId, summary: "Approved: " + describe(p.intent) });
    return this.execute(p.id);
  }

  reject(proposalId: string, human: Actor, reason: string): Proposal {
    if (human.kind !== "human" || human.id !== this.d.owner.id) throw new ApprovalRequiredError("Only the owner can reject.");
    const p = this.d.store.getProposal(proposalId);
    if (!p) throw new Error("No proposal " + proposalId);
    if (p.status !== "pending") throw new Error("Proposal is " + p.status);
    const at = this.d.now().toISOString();
    this.d.store.updateProposal(p.id, { status: "rejected", decidedAt: at, decidedBy: human, reason });
    this.d.store.appendAudit({ at, actor: human, action: "proposal.rejected", proposalId: p.id, threadId: p.intent.threadId, summary: "Rejected: " + describe(p.intent) + (reason ? ". " + reason : "") });
    return this.d.store.getProposal(p.id)!;
  }

  /** Message-IDs being sent right now: a second request with the same key while the first is in flight is refused. */
  private sending = new Set<string>();
  private ownerDomain() { return this.d.owner.email.split("@")[1] ?? "localhost"; }
  /**
   * Sends a Message-ID at most once. The outbox row is written before the send and completed after it, so a retry
   * returns the recorded message. A row left incomplete (the process died mid-send) is settled by looking in Sent.
   * repeat: true when nothing was sent this time.
   */
  private async sendOnce(messageId: string, submit: () => Promise<Email>): Promise<{ email: Email; repeat: boolean }> {
    if (this.sending.has(messageId)) throw new SendInProgressError();
    this.sending.add(messageId);
    try {
      const entry = this.d.store.outboxEntry(messageId);
      if (entry?.email) return { email: entry.email, repeat: true };
      if (entry) {
        const found = await this.d.mail.findSubmitted(messageId, entry.startedAt);
        if (found) { this.d.store.outboxDone(messageId, found); return { email: found, repeat: true }; }
      } else this.d.store.outboxStart(messageId, this.d.now().toISOString());
      const email = await submit();
      this.d.store.outboxDone(messageId, email);
      return { email, repeat: false };
    } finally { this.sending.delete(messageId); }
  }

  private async execute(proposalId: string): Promise<Proposal> {
    const p = this.d.store.getProposal(proposalId)!;
    const byOwner = p.decidedBy?.kind === "human";
    const byAutopilot = p.decidedBy?.kind === "policy" && p.intent.type !== "event" && allPassed(p.autopilot?.checks);
    if (p.status !== "approved" || !(byOwner || byAutopilot)) throw new ApprovalRequiredError("Not approved by the owner or by Autopilot.");
    const at = () => this.d.now().toISOString();
    try {
      if (p.intent.type === "send") {
        const i: SendIntent = p.intent;
        const messageId = this.messageIdOf(p);
        const { email } = await this.sendOnce(messageId, () => this.d.mail.submit({ threadId: i.threadId, from: { name: this.d.owner.name, email: this.d.owner.email }, to: i.to, cc: i.cc, subject: i.subject, body: i.body, messageId }));
        this.d.store.updateProposal(p.id, { status: "executed", result: { emailId: email.id } });
        this.d.store.appendAudit({ at: at(), actor: { kind: "system", id: "executor" }, action: "proposal.executed", proposalId: p.id, threadId: email.threadId, summary: "Sent to " + i.to.map(t => t.email).join(", ") });
      } else if (p.intent.type === "rsvp") {
        const i = p.intent;
        if (!this.d.invitations) throw new Error("Answering invitations isn't available here.");
        const { eventId } = await this.d.invitations.answer(i.emailId, i.answer);
        this.d.store.updateProposal(p.id, { status: "executed", result: eventId ? { eventId } : {} });
        this.d.store.appendAudit({ at: at(), actor: { kind: "system", id: "executor" }, action: "proposal.executed", proposalId: p.id, threadId: i.threadId, summary: ANSWERED[i.answer] + " " + i.title + ", and told " + i.organizer.email });
      } else {
        const i: EventIntent = p.intent;
        const link = i.addVideoLink ? this.d.meetings.createLink(i.title) : undefined;
        const ev = await this.d.calendar.createEvent({
          title: i.title, description: i.description, start: i.start, timeZone: i.timeZone, duration: "PT" + i.durationMinutes + "M", status: "confirmed",
          participants: Object.fromEntries([[ "owner", { name: this.d.owner.name, email: this.d.owner.email, roles: { owner: true }, participationStatus: "accepted" } ], ...i.attendees.map((a, n) => ["p" + n, { name: a.name, email: a.email, roles: { attendee: true }, participationStatus: "needs-action" }])]),
          virtualLocations: link ? { video: link } : undefined,
        });
        this.d.store.updateProposal(p.id, { status: "executed", result: { eventId: ev.id } });
        this.d.store.appendAudit({ at: at(), actor: { kind: "system", id: "executor" }, action: "proposal.executed", proposalId: p.id, threadId: i.threadId, summary: "Created event " + i.title });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.d.store.updateProposal(p.id, { status: "failed", result: { error: message } });
      this.d.store.appendAudit({ at: at(), actor: { kind: "system", id: "executor" }, action: "proposal.failed", proposalId: p.id, threadId: p.intent.threadId, summary: message });
    }
    return this.d.store.getProposal(p.id)!;
  }

  /** Room posts are conversation, not outbound mail, so they land immediately and are audited. */
  postToRoom(roomId: string, author: Actor, text: string, proposalIds: string[] = [], replyTo?: string, threadId?: string): RoomMessage {
    const room = this.d.store.getRoom(roomId);
    // To an agent, a room it isn't in reads exactly like one that doesn't exist: no name, no "archived".
    if (author.kind === "agent" && !room?.memberIds.includes(author.id)) throw new Error("Not a member of " + roomId);
    if (!room) throw new Error("No room " + roomId);
    if (room.archivedAt) throw new Error(room.name + " is archived. Restore it to post.");
    if (!room.memberIds.includes(author.id)) throw new Error(author.id + " is not in " + room.name);
    const body = text.slice(0, 4000);
    const mentions = this.mentionsIn(room.memberIds, body, author);
    // A reply answers one message in this room. Replying to an agent counts as mentioning it, so it answers without an @.
    // A reply to a question asked beside an email is about that email too, so the answer shows beside it.
    let about = threadId;
    if (replyTo) {
      const original = this.d.store.getRoomMessage(replyTo);
      if (!original || original.roomId !== roomId || original.deletedAt) throw new RoomError(404, "No message " + replyTo + " in " + room.name);
      // An agent's answer stays beside the owner's question. The owner's reply to an agent doesn't: the agent chose what to
      // reply to, and an owner message about an email counts as an Autopilot ask. Asks come only from the Ask box (threadId).
      if (author.kind === "agent" || original.author.kind === "human") about ??= original.threadId;
      if (original.author.kind === "agent" && original.author.id !== author.id && room.memberIds.includes(original.author.id) && !mentions.includes(original.author.id)) mentions.push(original.author.id);
    }
    // An agent can point its message at proposals, but only its own: it can't make the room link to another agent's draft.
    const linked = [...new Set(proposalIds)].slice(0, 5);
    for (const id of linked) if (author.kind !== "agent" || this.d.store.getProposal(id)?.agentId !== author.id) throw new RoomError(403, "Only your own proposals can be linked: " + id);
    const m: RoomMessage = { id: this.d.newId("msg"), roomId, author, text: body, createdAt: this.d.now().toISOString(), ...(mentions.length ? { mentions } : {}), ...(linked.length ? { proposalIds: linked } : {}), ...(replyTo ? { replyTo } : {}), ...(about ? { threadId: about } : {}) };
    // A post ends the author's typing, in the same change, so the dots and the message swap in one step.
    this.typing.get(roomId)?.delete(author.id);
    this.d.store.insertRoomMessage(m);
    this.d.store.appendAudit({ at: m.createdAt, actor: author, action: "room.message", summary: "Posted in " + room.name });
    return m;
  }

  /**
   * Batavia itself says something in a room, such as new mail arriving. It never mentions anyone, even when the text
   * (an email's subject, written by a stranger) contains "@Claude", so outside mail can't make an agent act.
   */
  postNotice(roomId: string, text: string): RoomMessage | null {
    const room = this.d.store.getRoom(roomId);
    if (!room || room.archivedAt) return null;
    const m: RoomMessage = { id: this.d.newId("msg"), roomId, author: { kind: "system", id: "batavia" }, text: text.slice(0, 4000), createdAt: this.d.now().toISOString() };
    this.d.store.insertRoomMessage(m);
    return m;
  }

  /** An agent says it is writing a reply. It shows for TYPING_MS unless the agent says so again or posts. */
  setTyping(roomId: string, by: Actor) {
    const room = this.d.store.getRoom(roomId);
    if (!room || room.archivedAt || !room.memberIds.includes(by.id)) throw new RoomError(403, "Not a member of " + roomId);
    const until = this.d.now().getTime() + TYPING_MS;
    const inRoom = this.typing.get(roomId) ?? new Map<string, number>();
    const fresh = !inRoom.has(by.id);
    inRoom.set(by.id, until);
    this.typing.set(roomId, inRoom);
    // Only the start is news to the screen; a refresh while already typing just moves the end.
    if (fresh) this.d.store.touchRoom(roomId);
    return { roomId, until: new Date(until).toISOString() };
  }

  /** Who is typing now, with when it ends, so a screen can drop the dots on time without asking again. */
  typingIn(roomId: string) {
    const now = this.d.now().getTime();
    const inRoom = this.typing.get(roomId);
    if (!inRoom) return [];
    for (const [id, until] of inRoom) if (until <= now) inRoom.delete(id);
    return [...inRoom].map(([id, until]) => ({ id, until: new Date(until).toISOString() }));
  }

  /** Only the author edits a message, and only while the room is open. Agents read the new text and see editedAt. */
  editRoomMessage(roomId: string, messageId: string, by: Actor, text: string): RoomMessage {
    const { room, message } = this.roomMessage(roomId, messageId, by, "edit");
    const at = this.d.now().toISOString();
    const body = text.slice(0, 4000);
    const mentions = this.mentionsIn(room.memberIds, body, by);
    // An agent first mentioned by an edit was never asked: it already passed this message when it was posted.
    this.d.store.editRoomMessage(message.id, body, at, mentions, mentions.filter(id => !message.mentions?.includes(id)));
    this.d.store.appendAudit({ at, actor: by, action: "room.message.edited", summary: "Edited a message in " + room.name });
    return this.d.store.getRoomMessage(message.id)!;
  }

  /** Delete hides the message at once; restore within the undo window brings it back. The store purges it after that. */
  deleteRoomMessage(roomId: string, messageId: string, by: Actor, restore = false) {
    const { room, message } = this.roomMessage(roomId, messageId, by, restore ? "restore" : "delete", true);
    const at = this.d.now().toISOString();
    this.d.store.setRoomMessageDeleted(message.id, restore ? null : at);
    // The audit keeps that the message existed and who removed it, never its text: a delete must really remove what was said.
    const whose = message.author.kind === by.kind && message.author.id === by.id ? "a message" : "a message from " + (this.d.agents().find(a => a.id === message.author.id)?.name ?? message.author.id);
    this.d.store.appendAudit({ at, actor: by, action: restore ? "room.message.restored" : "room.message.deleted", summary: (restore ? "Restored " : "Deleted ") + whose + " in " + room.name });
    return { id: message.id, deleted: !restore };
  }

  /** Any member can react to any message in the room. Not audited: a reaction says nothing the room doesn't show. */
  reactToRoomMessage(roomId: string, messageId: string, by: Actor, emoji: string) {
    const { message } = this.roomMessage(roomId, messageId, by, "react to");
    return { id: message.id, emoji, on: this.d.store.toggleRoomReaction(message.id, emoji, by, this.d.now().toISOString()) };
  }

  /**
   * The room's agents a text @mentions by name ("@Grok Bot"), case-insensitive and whole names only, never the author.
   * Longer names win, so "@Claude Code" isn't also read as a shorter "@Claude".
   */
  private mentionsIn(memberIds: string[], text: string, author: Actor) {
    const agents = this.d.agents().filter(a => memberIds.includes(a.id) && a.id !== author.id).sort((a, b) => b.name.length - a.name.length);
    const found: string[] = [];
    let rest = text.toLowerCase();
    for (const a of agents) {
      const tag = "@" + a.name.toLowerCase();
      let at = rest.indexOf(tag);
      while (at >= 0) {
        const after = rest.charAt(at + tag.length);
        if (!/[\p{L}\p{N}_]/u.test(after)) { found.push(a.id); rest = rest.slice(0, at) + " ".repeat(tag.length) + rest.slice(at + tag.length); break; }
        at = rest.indexOf(tag, at + 1);
      }
    }
    return found;
  }

  private roomMessage(roomId: string, messageId: string, by: Actor, verb: string, includeDeleted = false) {
    const room = this.d.store.getRoom(roomId);
    if (by.kind === "agent" && !room?.memberIds.includes(by.id)) throw new RoomError(403, "Not a member of " + roomId);
    if (!room) throw new RoomError(404, "No room " + roomId);
    if (room.archivedAt) throw new RoomError(409, room.name + " is archived. Restore it first.");
    if (!room.memberIds.includes(by.id)) throw new RoomError(403, by.id + " is not in " + room.name);
    const message = this.d.store.getRoomMessage(messageId);
    if (!message || message.roomId !== roomId || (message.deletedAt && !includeDeleted)) throw new RoomError(404, "No message " + messageId + " in " + room.name);
    // Members react to anything. Only the author edits. Deleting (and its undo) is the author's, or the owner's for any
    // message in their workspace: an agent can repeat something that shouldn't stay in the room.
    const author = message.author.kind === by.kind && message.author.id === by.id;
    const ownerRemoves = by.kind === "human" && (verb === "delete" || verb === "restore");
    if (verb !== "react to" && !author && !ownerRemoves) throw new RoomError(403, "Only the author can " + verb + " this message.");
    return { room, message };
  }

  /** A send the owner types and sends from the app. The owner is the approver, so it goes straight out. */
  async ownerSend(message: { threadId?: string; to: SendIntent["to"]; cc?: SendIntent["cc"]; bcc?: SendIntent["cc"]; subject: string; body: string; html?: string; idempotencyKey?: string; attachments?: OutgoingFile[] }) {
    const { html: editorHtml, idempotencyKey, ...rest } = message;
    const messageId = idempotencyKey ? "am-" + idempotencyKey + "@" + this.ownerDomain() : undefined;
    // Formatting arrives as editor HTML and is rebuilt from an allowlist; the plain-text part is derived from the result.
    const html = editorHtml?.trim() ? sanitizeOutgoingHtml(editorHtml) : undefined;
    const body = html ? htmlToText(html) : rest.body;
    const submit = () => this.d.mail.submit({ ...rest, body, html, messageId, from: { name: this.d.owner.name, email: this.d.owner.email } });
    const { email, repeat } = messageId ? await this.sendOnce(messageId, submit) : { email: await submit(), repeat: false };
    if (repeat) return email;
    this.d.store.appendAudit({ at: this.d.now().toISOString(), actor: { kind: "human", id: this.d.owner.id }, action: "mail.sent", threadId: email.threadId, summary: "Sent to " + message.to.map(t => t.email).join(", ") });
    return email;
  }
}

const ANSWER_VERB: Record<RsvpAnswer, string> = { accepted: "Accept", tentative: "Say maybe to", declined: "Decline" };
const ANSWERED: Record<RsvpAnswer, string> = { accepted: "Accepted", tentative: "Said maybe to", declined: "Declined" };

export function describe(intent: Intent): string {
  if (intent.type === "rsvp") return ANSWER_VERB[intent.answer] + " \"" + intent.title + "\" from " + intent.organizer.email;
  return intent.type === "send"
    ? "Send \"" + intent.subject + "\" to " + intent.to.map(t => t.email).join(", ")
    : "Invite " + intent.attendees.map(t => t.email).join(", ") + " to \"" + intent.title + "\"";
}
