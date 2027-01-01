import { randomUUID } from "node:crypto";
import { buildInviteEmail, isOwnerAddress, OWNER_TIME_ZONE, type CalendarEvent, type CalendarProvider, type EventFields, type MailProvider } from "@batavia/core";

interface KV { get(key: string): string | null; set(key: string, value: string): void }
/** What was last sent for an event: its SEQUENCE, and who had the invitation. */
interface Sent { sequence: number; guests: string[] }

const guestsOf = (ev: CalendarEvent) => Object.values(ev.participants ?? {}).filter(p => !p.roles.owner);
/** The parts of an event a guest sees; reminders and other personal settings stay out, so changing them sends nothing. */
const shared = (ev: CalendarEvent) => JSON.stringify([ev.title, ev.description ?? "", ev.start, ev.timeZone, ev.duration, !!ev.showWithoutTime, ev.locations ?? null,
  ev.virtualLocations ?? null, ev.recurrenceRules ?? null, ev.recurrenceOverrides ?? null, guestsOf(ev).map(g => g.email.toLowerCase()).sort()]);

/**
 * The calendar, sending the product's own invitation emails as events with guests are created, changed and deleted:
 * new guests get an invitation, guests already invited an update, removed guests a cancellation. Everything else is
 * the calendar underneath. The mail server's own invitations are off (sendSchedulingMessages: false in the provider).
 * Wraps every caller, so events an agent creates invite their guests the same way.
 */
export class InvitingCalendar implements CalendarProvider {
  constructor(private readonly inner: CalendarProvider, private readonly deps: { mail: Pick<MailProvider, "sendRaw">; store: KV; owner: { name?: string; email: string }; log: (line: string) => void }) {}

  listEvents(range: { from: string; to: string }) { return this.inner.listEvents(range); }
  getEvent(id: string) { return this.inner.getEvent(id); }
  findEventByUid(uid: string) { return this.inner.findEventByUid(uid); }
  recordReply(uid: string, attendee: string, status: "accepted" | "declined" | "tentative" | "needs-action") { return this.inner.recordReply(uid, attendee, status); }

  async createEvent(event: Omit<CalendarEvent, "id" | "uid" | "@type"> & { uid?: string }) {
    const ev = await this.inner.createEvent(event);
    await this.announce(null, ev);
    return ev;
  }

  async updateEvent(id: string, fields: EventFields) {
    const before = await this.inner.getEvent(id);
    const ev = await this.inner.updateEvent(id, fields);
    if (!before || shared(before) !== shared(ev)) await this.announce(before, ev);
    return ev;
  }

  async deleteEvent(id: string) {
    const before = await this.inner.getEvent(id);
    await this.inner.deleteEvent(id);
    if (before) await this.announce(before, null);
  }

  /** Sends what the change means for each guest. A failure is logged, never thrown: the event itself is saved. */
  private async announce(before: CalendarEvent | null, after: CalendarEvent | null) {
    const ev = after ?? before!;
    // Someone else's event (an invitation the owner accepted): its organizer sends the invitations, never us.
    const organizer = Object.values(ev.participants ?? {}).find(p => p.roles.owner);
    if (organizer && !isOwnerAddress(this.deps.owner, organizer.email)) return;
    // Events made before the main address changed keep their organizer address, so guests' calendars still match them.
    const from = organizer?.email ?? this.deps.owner.email;
    const key = "invite:" + ev.uid;
    let sent: Sent = { sequence: -1, guests: [] };
    try { sent = { ...sent, ...JSON.parse(this.deps.store.get(key) ?? "{}") as Partial<Sent> }; } catch { /* nothing sent yet */ }
    const now = after ? guestsOf(after) : [];
    const had = new Set(sent.guests);
    const removed = (before ? guestsOf(before) : []).filter(g => !now.some(n => n.email.toLowerCase() === g.email.toLowerCase()));
    if (!now.length && !removed.length) return;
    const sequence = sent.sequence + 1;
    const send = async (method: "REQUEST" | "CANCEL", update: boolean, event: CalendarEvent, to: CalendarEvent["participants"][string][]) => {
      if (!to.length) return;
      const domain = this.deps.owner.email.split("@")[1] ?? "localhost";
      const mail = buildInviteEmail({ method, update, event, organizer: { name: this.deps.owner.name, email: from }, to: to.map(g => ({ name: g.name, email: g.email })), sequence, zone: OWNER_TIME_ZONE, messageId: randomUUID() + "@" + domain });
      try { await this.deps.mail.sendRaw(mail.raw, to.map(g => g.email), from); this.deps.log("invitations: " + mail.subject.split(":")[0] + " to " + to.length + " for " + event.uid); }
      catch (e) { this.deps.log("invitations: sending failed for " + event.uid + ": " + (e instanceof Error ? e.message : String(e))); }
    };
    if (after) {
      await send("REQUEST", false, after, now.filter(g => !had.has(g.email.toLowerCase())));
      await send("REQUEST", true, after, now.filter(g => had.has(g.email.toLowerCase())));
    }
    // Removed guests (or everyone, when the event is deleted) get a cancellation that names only them.
    const cancelTo = after ? removed : guestsOf(before!);
    if (cancelTo.length) {
      const owner = Object.entries(ev.participants).filter(([, p]) => p.roles.owner);
      const people = Object.fromEntries([...owner, ...cancelTo.map((g, i) => ["c" + i, g] as const)]);
      await send("CANCEL", false, { ...ev, participants: people }, cancelTo);
    }
    this.deps.store.set(key, JSON.stringify({ sequence, guests: now.map(g => g.email.toLowerCase()) }));
  }
}
