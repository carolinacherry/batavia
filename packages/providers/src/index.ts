import { baseSubject, emailInjectionMarkers, isNarrowed, FIXTURE_NOW, phishingWarning, matchesFilter, occurrencesIn, OWNER_TIME_ZONE, type FilterCriteria, type MailSearch } from "@batavia/core";
import type { CalendarEvent, CalendarProvider, EventFields, Contact, ContactsProvider, Email, EmailAddress, Keywords, Mailbox, MailProvider, MeetingProvider, Thread, ThreadSummary, OutgoingFile, DraftInput } from "@batavia/core";
import * as fixtures from "./fixtures";
import * as demoFixtures from "./demo-fixtures";
import type { InviteSpec } from "./fixtures";

/** Which made-up mailbox the mock serves: the checks' fixtures, or the staged one for `pnpm demo`. */
const SET: Pick<typeof fixtures, "ANCHOR" | "eventDate" | "EVENTS" | "OWNER" | "PEOPLE" | "THREADS"> = process.env.BATAVIA_FIXTURES === "demo" ? demoFixtures : fixtures;
const { EVENTS, OWNER, PEOPLE, THREADS } = SET;

/** Small key-value port so the mock's changes survive restarts and are shared by every process. */
export interface OverlayKV { get(key: string): string | null; set(key: string, value: string): void }

interface MockLabel { id: string; name: string; parentId: string | null }
interface Overlay { eventEdits?: Record<string, Partial<CalendarEvent>>; deletedEvents?: string[]; sentIds?: Record<string, string>; sent: Email[]; keywords: Record<string, Keywords>; moves: Record<string, string>; events: CalendarEvent[]; labels: MockLabel[]; threadLabels: Record<string, string[]>; labelSeq: number }
const EMPTY: Overlay = { sent: [], keywords: {}, moves: {}, events: [], labels: [], threadLabels: {}, labelSeq: 0 };

const MAILBOXES: Omit<Mailbox, "totalEmails" | "unreadEmails">[] = [
  { id: "inbox", name: "Inbox", role: "inbox" },
  { id: "archive", name: "Archive", role: "archive" },
  { id: "sent", name: "Sent", role: "sent" },
  { id: "drafts", name: "Drafts", role: "drafts" },
  { id: "junk", name: "Spam", role: "junk" },
  { id: "trash", name: "Trash", role: "trash" },
];

const now = SET.ANCHOR;
const addr = (p: [string, string]): EmailAddress => ({ name: p[0], email: p[1] });
const me: EmailAddress = { name: OWNER.name, email: OWNER.email };
const previewOf = (body: string) => body.replace(/\s+/g, " ").trim().slice(0, 140);

/** Messages that carry an invitation, by email id, so getRaw can add the calendar part. */
const INVITES = new Map<string, InviteSpec>();

function buildBase(): Email[] {
  const out: Email[] = [];
  THREADS.forEach((t, ti) => {
    const threadId = "t" + String(ti + 1).padStart(3, "0");
    t.msgs.forEach((m, mi) => {
      const mine = m.by === "me";
      const from = mine ? me : addr(m.by as [string, string]);
      const to = mine ? [addr(t.with)] : [me];
      const last = mi === t.msgs.length - 1;
      const keywords: Keywords = {};
      if (mine || !(t.unread && last)) keywords.$seen = true;
      if (t.flagged && last) keywords.$flagged = true;
      out.push({
        id: threadId + "-m" + (mi + 1), threadId,
        mailboxIds: { [mine && t.box === "sent" ? "sent" : t.box]: true },
        keywords, from: [from], to, cc: m.cc?.map(addr),
        subject: mi === 0 ? t.subject : (t.subject.startsWith("Re:") ? t.subject : "Re: " + t.subject),
        receivedAt: new Date(now - m.h * 3600_000).toISOString(),
        preview: previewOf(m.body), textBody: m.body,
        ...(m.automated ? { automated: m.automated } : {}),
        ...(m.invite ? { attachments: [{ blobId: "invite-" + threadId, name: "invite.ics", type: "text/calendar", size: 600 }] } : {}),
      });
      if (m.invite) INVITES.set(threadId + "-m" + (mi + 1), m.invite);
    });
  });
  return out;
}
const BASE = buildBase();

/** In-memory JMAP-shaped mail store over fixtures, with writes kept in an overlay. */
export class MockJmapProvider implements MailProvider, CalendarProvider, ContactsProvider {
  constructor(private readonly kv: OverlayKV, private readonly clock: () => Date = () => new Date(FIXTURE_NOW), private readonly newId: (p: string) => string = p => p + "-" + Math.random().toString(36).slice(2, 10)) {}

  private overlay(): Overlay { const raw = this.kv.get("mock-overlay"); return raw ? { ...EMPTY, ...JSON.parse(raw) as Overlay } : structuredClone(EMPTY); }
  private save(o: Overlay) { this.kv.set("mock-overlay", JSON.stringify(o)); }

  private emails(): Email[] {
    const o = this.overlay();
    return [...BASE, ...o.sent].map(e => {
      const k = o.keywords[e.id];
      const moved = o.moves[e.threadId];
      const system = moved && !e.mailboxIds.sent ? { [moved]: true as const } : e.mailboxIds;
      const mailboxIds = { ...system, ...Object.fromEntries((o.threadLabels[e.threadId] ?? []).map(l => [l, true as const])) };
      return k ? { ...e, keywords: k, mailboxIds } : { ...e, mailboxIds };
    });
  }

  async listMailboxes(): Promise<Mailbox[]> {
    const threads = this.summaries();
    const labels = [...this.overlay().labels].sort((a, b) => a.name.localeCompare(b.name)).map(l => ({ ...l, role: null }));
    return [...MAILBOXES, ...labels].map(m => {
      const inBox = threads.filter(t => t.mailboxIds.includes(m.id));
      return { ...m, totalEmails: inBox.length, unreadEmails: inBox.filter(t => t.unread).length };
    });
  }

  async createLabel(path: string): Promise<Mailbox> {
    const o = this.overlay();
    let parentId: string | null = null;
    for (const name of path.split("/").map(s => s.trim()).filter(Boolean)) {
      const found = o.labels.find(l => l.name === name && l.parentId === parentId);
      if (found) { parentId = found.id; continue; }
      const id = "label-" + ++o.labelSeq;
      o.labels.push({ id, name, parentId });
      parentId = id;
    }
    this.save(o);
    const label = (await this.listMailboxes()).find(m => m.id === parentId);
    if (!label) throw new Error("No label name in " + path);
    return label;
  }

  async renameLabel(id: string, name: string) {
    const o = this.overlay();
    const l = o.labels.find(x => x.id === id);
    if (!l) throw new Error("No label " + id);
    l.name = name;
    this.save(o);
  }

  async deleteLabel(id: string) {
    const o = this.overlay();
    if (!o.labels.some(l => l.id === id)) throw new Error("No label " + id);
    if (o.labels.some(l => l.parentId === id)) throw new Error("Delete or move its sublabels first.");
    // Every mock thread also sits in a system mailbox, so removing the label never strands mail.
    o.labels = o.labels.filter(l => l.id !== id);
    for (const t of Object.keys(o.threadLabels)) o.threadLabels[t] = o.threadLabels[t]!.filter(l => l !== id);
    this.save(o);
  }

  async setLabels(threadId: string, change: { add?: string[]; remove?: string[] }) {
    const o = this.overlay();
    for (const l of change.add ?? []) if (!o.labels.some(x => x.id === l)) throw new Error("No label " + l);
    const next = new Set(o.threadLabels[threadId] ?? []);
    for (const l of change.add ?? []) next.add(l);
    for (const l of change.remove ?? []) next.delete(l);
    o.threadLabels[threadId] = [...next];
    this.save(o);
  }

  private summaries(): ThreadSummary[] {
    const byThread = new Map<string, Email[]>();
    for (const e of this.emails()) byThread.set(e.threadId, [...(byThread.get(e.threadId) ?? []), e]);
    const out: ThreadSummary[] = [];
    for (const [id, list] of byThread) {
      list.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
      const last = list[list.length - 1]!;
      const people = new Map<string, EmailAddress>();
      for (const e of list) for (const a of [...e.from, ...e.to, ...(e.cc ?? [])]) if (a.email !== OWNER.email) people.set(a.email, a);
      const boxes = new Set<string>();
      for (const e of list) for (const b of Object.keys(e.mailboxIds)) boxes.add(b);
      const lastIncoming = [...list].reverse().find(e => e.from[0]?.email !== OWNER.email) ?? last;
      out.push({
        id, subject: list[0]!.subject, participants: [...people.values()], lastFrom: lastIncoming.from[0]!, lastAt: last.receivedAt,
        preview: last.preview, count: list.length, unread: list.some(e => !e.keywords.$seen), flagged: list.some(e => e.keywords.$flagged), ...(list.some(e => e.keywords.$muted) ? { muted: true } : {}),
        mailboxIds: [...boxes], suspicious: list.some(e => emailInjectionMarkers(e).length > 0),
        ...(list.some(e => e.from[0]?.email !== OWNER.email && phishingWarning(e)) ? { doubtfulSender: true } : {}),
      });
    }
    return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }

  async searchThreads(q: MailSearch & { mailbox?: string; limit?: number }): Promise<ThreadSummary[]> {
    const text = q.text?.trim().toLowerCase().replaceAll("\"", "");
    let list = this.summaries();
    if (q.mailbox === "starred") list = list.filter(t => t.flagged);
    else if (q.mailbox) list = list.filter(t => t.mailboxIds.includes(q.mailbox!));
    if (text) {
      const emails = this.emails();
      list = list.filter(t => t.subject.toLowerCase().includes(text) || t.participants.some(p => (p.name ?? "").toLowerCase().includes(text) || p.email.includes(text))
        || emails.some(e => e.threadId === t.id && e.textBody.toLowerCase().includes(text)));
    }
    if (isNarrowed(q)) {
      // A conversation matches when one of its messages meets every condition, as JMAP's collapsed query does.
      const has = (hay: string, needle?: string) => !needle || hay.toLowerCase().includes(needle.toLowerCase());
      const people = (list: EmailAddress[] = []) => list.map(p => (p.name ?? "") + " " + p.email).join(" ");
      const bytes = (e: Email) => e.textBody.length + (e.attachments ?? []).reduce((n, a) => n + a.size, 0);
      const meets = (e: Email) => has(people(e.from), q.from) && has(people([...e.to, ...(e.cc ?? [])]), q.to) && has(e.subject, q.subject)
        && !(q.not ?? []).some(w => has(e.subject + " " + e.textBody + " " + people(e.from), w))
        && (q.minSize === undefined || bytes(e) >= q.minSize) && (q.maxSize === undefined || bytes(e) <= q.maxSize)
        && (!q.after || e.receivedAt >= q.after) && (!q.before || e.receivedAt < q.before)
        && (!q.hasAttachment || !!e.attachments?.length);
      const emails = this.emails();
      list = list.filter(t => emails.some(e => e.threadId === t.id && meets(e)));
    }
    return list.slice(0, q.limit ?? 100);
  }

  async getThread(threadId: string): Promise<Thread | null> {
    const all = this.emails().filter(e => e.threadId === threadId).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    const emails = all.filter(e => !e.keywords.$draft), draft = all.filter(e => e.keywords.$draft).at(-1);
    if (!emails.length && !draft) return null;
    const markers = [...new Set(emails.flatMap(emailInjectionMarkers))];
    return { id: threadId, subject: (emails[0] ?? draft)!.subject, emails, suspicious: markers.length > 0, injectionMarkers: markers, ...(draft ? { draft } : {}) };
  }

  async submit(m: { threadId?: string; from: EmailAddress; to: EmailAddress[]; cc?: EmailAddress[]; bcc?: EmailAddress[]; subject: string; body: string; html?: string; messageId?: string; attachments?: OutgoingFile[] }): Promise<Email> {
    const o = this.overlay();
    const email: Email = {
      id: this.newId("sent"), threadId: m.threadId ?? this.newId("t"), mailboxIds: { sent: true }, keywords: { $seen: true },
      from: [m.from], to: m.to, cc: m.cc, subject: m.subject, receivedAt: this.clock().toISOString(), preview: previewOf(m.body), textBody: m.body,
    };
    o.sent.push(email);
    if (m.messageId) o.sentIds = { ...o.sentIds, [m.messageId]: email.id };
    this.save(o);
    return email;
  }

  async saveDraft(d: DraftInput) {
    const o = this.overlay();
    if (d.replaceId) o.sent = o.sent.filter(e => !(e.id === d.replaceId && e.keywords.$draft));
    const email: Email = {
      id: this.newId("draft"), threadId: d.threadId ?? this.newId("t"), mailboxIds: { drafts: true }, keywords: { $seen: true, $draft: true },
      from: [d.from], to: d.to, cc: d.cc, ...(d.bcc?.length ? { bcc: d.bcc } : {}), subject: d.subject, receivedAt: this.clock().toISOString(), preview: previewOf(d.body), textBody: d.body,
      ...(d.html ? { htmlBody: d.html } : {}),
    };
    o.sent.push(email);
    this.save(o);
    return { id: email.id, threadId: email.threadId };
  }
  async deleteDraft(id: string) {
    const o = this.overlay();
    o.sent = o.sent.filter(e => !(e.id === id && e.keywords.$draft));
    this.save(o);
  }

  async getAttachment(_emailId: string, _blobId: string) { return null; }
  async uploadFile(_data: Uint8Array, _type: string) { return this.newId("blob"); }

  async findSubmitted(messageId: string, _since: string) {
    const id = this.overlay().sentIds?.[messageId];
    return id ? this.emails().find(e => e.id === id) ?? null : null;
  }

  // The mock never relays through a provider that rewrites Message-ID, so nothing needs linking.
  async findSentMessageId(_q: { subject: string; to: string }) { return null; }

  async findSentEmail(q: { subject: string; to: string; before?: string }) {
    const hit = this.emails().filter(e => e.mailboxIds.sent && baseSubject(e.subject) === q.subject && e.to.some(t => t.email.toLowerCase() === q.to.toLowerCase()) && (!q.before || e.receivedAt <= q.before))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))[0];
    return hit ? { id: hit.id, threadId: hit.threadId } : null;
  }

  async getRaw(emailId: string) {
    const e = this.emails().find(x => x.id === emailId);
    if (!e) return null;
    const list = (a: EmailAddress[]) => a.map(x => x.name ? "\"" + x.name + "\" <" + x.email + ">" : x.email).join(", ");
    const head = ["From: " + list(e.from), "To: " + list(e.to), ...(e.cc?.length ? ["Cc: " + list(e.cc)] : []), "Subject: " + e.subject,
      "Date: " + new Date(e.receivedAt).toUTCString(), "Content-Type: text/plain; charset=utf-8"];
    const text = e.textBody.replace(/\r?\n/g, "\r\n");
    const inv = INVITES.get(e.id);
    if (!inv) return { raw: head.join("\r\n") + "\r\n\r\n" + text, subject: e.subject };
    const stamp = (local: string) => local.replace(/[-:]/g, "").slice(0, 13) + "00";
    const end = new Date(Date.parse(inv.start + ":00Z") + inv.minutes * 60_000).toISOString().slice(0, 16);
    const from = e.from[0]!;
    const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Batavia//Demo//EN", "METHOD:REQUEST", "BEGIN:VEVENT", "UID:" + inv.uid, "SEQUENCE:0",
      "DTSTART;TZID=" + OWNER_TIME_ZONE + ":" + stamp(inv.start), "DTEND;TZID=" + OWNER_TIME_ZONE + ":" + stamp(end), "SUMMARY:" + inv.title,
      ...(inv.location ? ["LOCATION:" + inv.location] : []), "ORGANIZER;CN=" + from.name + ":mailto:" + from.email,
      "ATTENDEE;CN=" + OWNER.name + ";PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:" + OWNER.email, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
    const head2 = head.filter(h => !h.startsWith("Content-Type:")).concat("MIME-Version: 1.0", "Content-Type: multipart/alternative; boundary=\"demo-invite\"");
    return { raw: head2.join("\r\n") + "\r\n\r\n--demo-invite\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n" + text
      + "\r\n--demo-invite\r\nContent-Type: text/calendar; method=REQUEST; charset=utf-8\r\n\r\n" + ics + "\r\n--demo-invite--\r\n", subject: e.subject };
  }

  async setKeywords(threadId: string, k: { seen?: boolean; flagged?: boolean; muted?: boolean }) {
    const o = this.overlay();
    for (const e of this.emails().filter(x => x.threadId === threadId)) {
      const next: Keywords = { ...e.keywords };
      if (k.seen !== undefined) { if (k.seen) next.$seen = true; else delete next.$seen; }
      if (k.flagged !== undefined) { if (k.flagged) next.$flagged = true; else delete next.$flagged; }
      if (k.muted !== undefined) { if (k.muted) next.$muted = true; else delete next.$muted; }
      o.keywords[e.id] = next;
    }
    this.save(o);
  }
  // The demo has no mail server to filter on: muted ids stand in by email id and the script is kept for inspection only.
  async mutedMessageIds() { return this.emails().filter(e => e.keywords.$muted).map(e => e.id); }
  async matchingThreads(criteria: FilterCriteria) {
    const skip = ["trash", "junk", "sent", "drafts"];
    const ids = this.emails().filter(e => !Object.keys(e.mailboxIds).some(b => skip.includes(b))
      && matchesFilter(criteria, { from: e.from, to: [...(e.to ?? []), ...(e.cc ?? [])], subject: e.subject, size: new TextEncoder().encode(e.textBody ?? "").length, text: e.textBody })).map(e => e.threadId);
    return [...new Set(ids)];
  }
  /** The demo sends nothing; what would have gone out is kept for checks. */
  rawSent: { raw: string; rcptTo: string[]; from?: string }[] = [];
  async sendRaw(raw: string, rcptTo: string[], from?: string) { this.rawSent.push({ raw, rcptTo, from }); }
  filterScript = "";
  async setFilterScript(script: string) { this.filterScript = script; }

  async move(threadId: string, mailbox: string) { const o = this.overlay(); o.moves[threadId] = mailbox; this.save(o); }

  // Calendar
  private allEvents(): CalendarEvent[] { const o = this.overlay(); const gone = new Set(o.deletedEvents ?? []); return [...BASE_EVENTS, ...o.events].filter(e => !gone.has(e.id)).map(e => ({ ...e, ...o.eventEdits?.[e.id] })); }
  async updateEvent(id: string, f: EventFields) { const o = this.overlay(); o.eventEdits = { ...o.eventEdits, [id]: { ...f } }; this.save(o); const ev = await this.getEvent(id); if (!ev) throw new Error("No such event"); return ev; }
  async findEventByUid(uid: string) { return this.allEvents().find(e => e.uid === uid) ?? null; }
  async recordReply(uid: string, attendee: string, status: "accepted" | "declined" | "tentative" | "needs-action") {
    const ev = this.allEvents().find(e => e.uid === uid);
    const key = ev && Object.entries(ev.participants).find(([, p]) => p.email.toLowerCase() === attendee.toLowerCase())?.[0];
    if (!ev || !key) return null;
    const o = this.overlay();
    o.eventEdits = { ...o.eventEdits, [ev.id]: { ...o.eventEdits?.[ev.id], participants: { ...ev.participants, [key]: { ...ev.participants[key]!, participationStatus: status } } } };
    this.save(o);
    return this.getEvent(ev.id);
  }
  async deleteEvent(id: string) { const o = this.overlay(); o.events = o.events.filter(e => e.id !== id); o.deletedEvents = [...(o.deletedEvents ?? []), id]; this.save(o); }
  async listEvents(range: { from: string; to: string }) { return this.allEvents().flatMap(e => occurrencesIn(e, range.from, range.to, OWNER_TIME_ZONE)).sort((a, b) => a.start.localeCompare(b.start)); }
  async getEvent(id: string) { return this.allEvents().find(e => e.id === id) ?? null; }
  async createEvent(e: Omit<CalendarEvent, "id" | "uid" | "@type"> & { uid?: string }): Promise<CalendarEvent> {
    const o = this.overlay();
    const id = this.newId("ev");
    const ev: CalendarEvent = { "@type": "Event", id, ...e, uid: e.uid ?? id + "@batavia.example.com" };
    o.events.push(ev);
    this.save(o);
    return ev;
  }

  // Contacts
  async search(text?: string): Promise<Contact[]> {
    const all: Contact[] = PEOPLE.map((p, i) => ({ id: "c" + (i + 1), name: p[0], email: p[1] }));
    const t = text?.trim().toLowerCase();
    return t ? all.filter(c => c.name.toLowerCase().includes(t) || c.email.includes(t)) : all;
  }
}

const BASE_EVENTS: CalendarEvent[] = EVENTS.map((e, i) => {
  const id = "ev" + String(i + 1).padStart(3, "0");
  return {
    "@type": "Event", id, uid: id + "@batavia.example.com", title: e.title, description: e.description,
    start: SET.eventDate(e.day) + "T" + e.start + ":00", timeZone: OWNER_TIME_ZONE, duration: "PT" + e.minutes + "M",
    status: e.status ?? "confirmed",
    participants: Object.fromEntries([["owner", { name: OWNER.name, email: OWNER.email, roles: { owner: true }, participationStatus: "accepted" }], ...e.with.map((p, n) => ["p" + n, { name: p[0], email: p[1], roles: { attendee: true }, participationStatus: "accepted" }])]),
    locations: e.where ? { l1: { name: e.where } } : undefined,
    virtualLocations: e.video ? { video: { name: "Jitsi Meet", uri: "https://meet.jit.si/" + slug(e.title) + "-" + id } } : undefined,
  } satisfies CalendarEvent;
});

function slug(s: string) { return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40); }

/** Plain meet.jit.si links. The host signs in on meet.jit.si to open the room; no embedding. */
export class JitsiLinkProvider implements MeetingProvider {
  constructor(private readonly suffix: () => string) {}
  createLink(title: string) { return { name: "Jitsi Meet", uri: "https://meet.jit.si/" + slug(title) + "-" + this.suffix() }; }
}

export { OWNER, THREADS, EVENTS, PEOPLE };
export { STORY as DEMO_STORY, CRAIG_INVITE as DEMO_INVITE } from "./demo-fixtures";
export type { ThreadSpec, EventSpec } from "./fixtures";
export { authOf, automatedOf, JmapProvider } from "./jmap";
export { JmapClient, JmapError } from "./jmap-client";
export type { JmapCredentials } from "./jmap-client";
