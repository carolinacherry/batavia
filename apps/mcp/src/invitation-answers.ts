import { randomUUID } from "node:crypto";
import { buildInviteReply, isOwnerAddress, OWNER_TIME_ZONE, readInvitation, type Actor, type AgentStore, type CalendarEvent, type CalendarProvider, type Human, type Invitation, type MailProvider, type RsvpAnswer, type Thread } from "@batavia/core";

/**
 * Answering someone else's invitation: the owner's Yes / Maybe / No in a thread, and an agent's RSVP once the owner (or
 * Autopilot) approves it. One function, so both put the event in the calendar and tell the organizer the same way.
 */
export interface AnswerDeps {
  mail: Pick<MailProvider, "getRaw" | "sendRaw">;
  calendar: CalendarProvider;
  store: { get(key: string): string | null; set(key: string, value: string): void; appendAudit: AgentStore["appendAudit"] };
  owner: Human;
}

/** Why an invitation can't be answered, with the HTTP status that says which. */
export class InvitationError extends Error { constructor(readonly status: 404 | 409, message: string) { super(message); } }

/**
 * Whether the event on the calendar is this organizer's. An event ID is no secret (every guest has it), so an invitation
 * or cancellation that names one proves nothing: it may only touch an event its own organizer put there.
 */
export const organizedBy = (ev: CalendarEvent, organizer: string) =>
  Object.values(ev.participants ?? {}).find(p => p.roles.owner)?.email.toLowerCase() === organizer.toLowerCase();

/** The marker is kept per organizer, so a stranger's cancellation can't make someone else's invitation unanswerable. */
const cancelledKey = (uid: string, organizer: string) => "cancelled:" + uid + ":" + organizer.toLowerCase();
/** The highest SEQUENCE an organizer cancelled an event at; their invitations up to it can no longer be answered. */
export function markCancelled(d: Pick<AnswerDeps, "store">, uid: string, sequence: number, organizer: string) {
  const key = cancelledKey(uid, organizer);
  if (sequence >= Number(d.store.get(key) ?? -1)) d.store.set(key, String(sequence));
}
export const isCancelled = (d: Pick<AnswerDeps, "store">, inv: Invitation) => inv.method === "CANCEL"
  || Number(d.store.get(cancelledKey(inv.uid, inv.organizer.email)) ?? -1) >= inv.sequence;

/**
 * A cancellation that arrived by mail and passed readCancellation (the edge vouches for the sender, who names
 * themselves organizer). It removes the event only when the calendar's copy is that same organizer's: anyone can send a
 * vouched cancellation for an ID they learned as a guest. Returns the removed event, or null when nothing was removed.
 */
export async function applyCancellation(d: Pick<AnswerDeps, "calendar" | "store">, c: { uid: string; sequence: number; organizer: string }): Promise<{ removed: CalendarEvent | null; refused: boolean }> {
  const ev = await d.calendar.findEventByUid(c.uid);
  if (ev && !organizedBy(ev, c.organizer)) return { removed: null, refused: true };
  markCancelled(d, c.uid, c.sequence, c.organizer);
  if (!ev) return { removed: null, refused: false };
  await d.calendar.deleteEvent(ev.id);
  return { removed: ev, refused: false };
}

/** Whether a message has a calendar attachment, so reading it for an invitation is worth a fetch. */
export const mayHoldInvite = (e: Thread["emails"][number]) => (e.attachments ?? []).some(a => /calendar|ics/i.test(a.type) || /\.ics$/i.test(a.name ?? ""));

/** An invitation someone else sent, read from the message itself. Null for no invitation, or one the owner organized. */
export async function othersInvitation(d: Pick<AnswerDeps, "mail" | "owner">, emailId: string): Promise<Invitation | null> {
  const raw = await d.mail.getRaw(emailId);
  const inv = raw ? readInvitation(raw.raw, OWNER_TIME_ZONE) : null;
  return inv && !isOwnerAddress(d.owner, inv.organizer.email) ? inv : null;
}

/** The titles of every invitation in a thread that someone else sent. Throws when a message can't be read, so the caller never takes that for no invitation. */
export async function invitationTitles(d: Pick<AnswerDeps, "mail" | "owner">, thread: Thread): Promise<string[]> {
  const invites = await Promise.all(thread.emails.filter(mayHoldInvite).map(e => othersInvitation(d, e.id)));
  return invites.flatMap(inv => inv ? [inv.title] : []);
}

/**
 * The event goes into (or stays in) the calendar, and the organizer gets the answer as a calendar reply. No takes the
 * event off the calendar. A cancelled event can only be taken off, and the organizer is told nothing.
 */
export async function answerInvitation(d: AnswerDeps, emailId: string, answer: RsvpAnswer, actor: Actor): Promise<{ eventId?: string; title: string }> {
  const inv = await othersInvitation(d, emailId);
  if (!inv) throw new InvitationError(404, "That message has no invitation to answer.");
  const cancelled = isCancelled(d, inv);
  if (cancelled && answer !== "declined") throw new InvitationError(409, "The organizer cancelled this event.");
  const existing = await d.calendar.findEventByUid(inv.uid);
  // Before anything changes: an invitation that reuses the ID of another event (the owner's own, or someone else's)
  // must not delete or overwrite it.
  if (existing && !organizedBy(existing, inv.organizer.email)) throw new InvitationError(409, "Your calendar already has a different event with this invitation's ID, so this one can't be answered.");
  if (inv.method === "CANCEL") markCancelled(d, inv.uid, inv.sequence, inv.organizer.email);
  let eventId: string | undefined;
  if (cancelled || answer === "declined") {
    if (existing) await d.calendar.deleteEvent(existing.id);
  } else {
    const people: CalendarEvent["participants"] = { organizer: { name: inv.organizer.name, email: inv.organizer.email, roles: { owner: true }, participationStatus: "accepted" } };
    // Google lists the organizer among the attendees too; they are already in as the organizer.
    inv.attendees.filter(a => a.email !== inv.organizer.email).forEach((a, i) => { people["a" + i] = { name: a.name, email: a.email, roles: { attendee: true }, participationStatus: isOwnerAddress(d.owner, a.email) ? answer : a.status }; });
    if (!inv.attendees.some(a => isOwnerAddress(d.owner, a.email))) people.me = { name: d.owner.name, email: d.owner.email, roles: { attendee: true }, participationStatus: answer };
    const fields = { title: inv.title, description: inv.description, start: inv.start, timeZone: inv.timeZone, duration: inv.allDay ? "P" + Math.max(1, Math.round(inv.minutes / 1440)) + "D" : "PT" + inv.minutes + "M",
      showWithoutTime: inv.allDay, locations: inv.location ? { main: { name: inv.location } } : undefined, virtualLocations: undefined, recurrenceRules: inv.recurrenceRules, alerts: existing?.alerts, recurrenceOverrides: undefined };
    if (existing) { await d.calendar.updateEvent(existing.id, { ...fields, participants: people }); eventId = existing.id; }
    else eventId = (await d.calendar.createEvent({ ...fields, uid: inv.uid, status: "confirmed", participants: people })).id;
  }
  if (!cancelled) {
    const domain = d.owner.email.split("@")[1] ?? "localhost";
    // Organizers match the answer by attendee address, so an invitation sent to an older address is answered as that address.
    const invited = inv.attendees.find(x => isOwnerAddress(d.owner, x.email))?.email ?? d.owner.email;
    const reply = buildInviteReply({ invitation: inv, owner: { name: d.owner.name, email: invited }, status: answer, zone: OWNER_TIME_ZONE, messageId: randomUUID() + "@" + domain });
    await d.mail.sendRaw(reply.raw, [inv.organizer.email], invited);
  }
  d.store.appendAudit({ at: new Date().toISOString(), actor, action: "event.updated", summary: (cancelled ? "Removed the cancelled " : answer === "declined" ? "Declined " : answer === "tentative" ? "Said maybe to " : "Accepted ") + inv.title });
  return { eventId, title: inv.title };
}
