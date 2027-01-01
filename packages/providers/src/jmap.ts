import { emailInjectionMarkers, hasCriteria, htmlToText, matchesFilter, needsText, occurrencesIn, OWNER_TIME_ZONE, type FilterCriteria } from "@batavia/core";
import { authResults, baseSubject, dmarcVerdict, phishingWarning, type MailSearch } from "@batavia/core";
import type { CalendarEvent, CalendarProvider, EventFields, Contact, ContactsProvider, Email, EmailAddress, JSCalendarParticipant, RecurrenceRule, Keywords, Mailbox, MailboxRole, MailProvider, MessageAuth, Thread, ThreadSummary, OutgoingFile, DraftInput } from "@batavia/core";
import { JmapClient, type JmapCredentials } from "./jmap-client";

/**
 * Mail, calendar and contacts over JMAP (RFC 8620/8621, JMAP for Calendars and Contacts).
 * Works with any JMAP server; Stalwart is the default. The app refers to mailboxes by role
 * ("inbox", "archive", "sent"), so this adapter translates roles to and from server mailbox ids.
 */

interface JMailbox { id: string; name: string; role: string | null; parentId: string | null; totalThreads: number; unreadThreads: number }
/** Labels are server mailboxes without a role. The app names them "label-" + the server id. */
const LABEL = "label-";
interface JEmail {
  id: string; threadId: string; mailboxIds: Record<string, boolean>; keywords: Record<string, boolean>;
  from: EmailAddress[] | null; to: EmailAddress[] | null; cc: EmailAddress[] | null; bcc?: EmailAddress[] | null; replyTo?: EmailAddress[] | null; subject: string | null; receivedAt: string; preview: string;
  "header:Authentication-Results:asText:all"?: string[] | null;
  "header:Auto-Submitted:asText"?: string | null; "header:X-Autoreply:asText"?: string | null; "header:Precedence:asText"?: string | null;
  "header:List-Id:asText"?: string | null; "header:List-Unsubscribe:asRaw"?: string | null;
  textBody: { partId: string; type?: string }[]; htmlBody?: { partId: string; type?: string }[];
  attachments?: { blobId: string; name: string | null; type: string; size: number; disposition: string | null; cid: string | null }[]; bodyValues: Record<string, { value: string }>; messageId: string[] | null; references: string[] | null;
}
/**
 * Reads the receiving edge's verdict. Only the topmost Authentication-Results header counts, and only Cloudflare's:
 * a sender can put any header lower in the message, so trusting another would let them forge "signed by".
 */
export function authOf(values: string[] | null | undefined): MessageAuth | undefined {
  const results = authResults(values?.[0] ?? "");
  if (!results) return undefined;
  const of = (method: string) => results.filter(r => r.method === method);
  const domain = (v?: string) => /^[\w.-]+$/.exec(v?.slice(v.lastIndexOf("@") + 1) ?? "")?.[0].toLowerCase();
  const spf = of("spf").find(r => r.props["smtp.mailfrom"]) ?? of("spf")[0];
  // A message can carry several signatures; one that verifies is enough.
  const dkim = of("dkim").find(r => r.result === "pass") ?? of("dkim")[0];
  return {
    spf: spf?.result,
    dkim: dkim?.result,
    dmarc: dmarcVerdict(results),
    mailedBy: domain(results.find(r => r.props["smtp.mailfrom"])?.props["smtp.mailfrom"]),
    signedBy: dkim?.result === "pass" ? domain(dkim.props["header.d"]) : undefined,
  };
}

const AUTOMATED_HEADERS = ["header:Auto-Submitted:asText", "header:X-Autoreply:asText", "header:Precedence:asText", "header:List-Id:asText", "header:List-Unsubscribe:asRaw"] as const;
/**
 * Whether a machine sent this message (RFC 3834 Auto-Submitted, the older X-Autoreply and Precedence, RFC 2919 List-Id).
 * Autopilot never answers one, so two auto-responders can't reply to each other forever.
 */
export function automatedOf(e: Pick<JEmail, (typeof AUTOMATED_HEADERS)[number] | "subject">): "auto-reply" | "list" | undefined {
  if (e["header:List-Id:asText"]?.trim() || e["header:List-Unsubscribe:asRaw"]?.trim() || /^(list|bulk|junk)$/i.test(e["header:Precedence:asText"]?.trim() ?? "")) return "list";
  const submitted = e["header:Auto-Submitted:asText"]?.trim().toLowerCase();
  if ((submitted && submitted !== "no") || e["header:X-Autoreply:asText"]?.trim() || /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office)\b/i.test(e.subject?.trim() ?? "")) return "auto-reply";
  return undefined;
}

interface JCard { id: string; name?: { full?: string; components?: { kind: string; value: string }[] }; emails?: Record<string, { address: string }>; organizations?: Record<string, { name?: string }> }

/**
 * The most of each body that is read, in a list of threads and in a thread alike: the list's "suspicious" mark comes from
 * the same text the thread shows, so both stop at the same place. Without a limit a list load reads every body whole.
 */
const BODY_BYTES = 2_000_000;
const EMAIL_PROPS = ["id", "threadId", "mailboxIds", "keywords", "from", "to", "cc", "bcc", "replyTo", "header:Authentication-Results:asText:all", ...AUTOMATED_HEADERS, "subject", "receivedAt", "preview", "textBody", "bodyValues", "messageId", "references", "attachments"];
const ROLES: MailboxRole[] = ["inbox", "archive", "sent", "drafts", "junk", "trash"];
// Every property, not a list: Stalwart leaves recurrenceRules out when it is asked for by name (it returns it with the
// rest). toEvent keeps only what the app uses.
const EVENT_PROPS = null;
const DAY = 86_400_000;

/** Whoever holds the owner role organizes the event: the owner for their own events, someone else for an invitation they sent. */
function organizerOf(people: CalendarEvent["participants"], fallback: string) {
  return "mailto:" + (Object.values(people).find(p => p.roles.owner)?.email ?? fallback);
}

/**
 * People on an event in the form Stalwart schedules with: named by calendarAddress (the older email and sendTo are
 * stored but never trigger invitations), guests expected to reply.
 */
function toJmapParticipants(people: CalendarEvent["participants"]) {
  return Object.fromEntries(Object.entries(people).map(([k, p]) => [k, {
    "@type": "Participant", name: p.name, calendarAddress: "mailto:" + p.email, roles: p.roles, participationStatus: p.participationStatus,
    ...(p.roles.owner ? {} : { expectReply: true }),
  }]));
}

export class JmapProvider implements MailProvider, CalendarProvider, ContactsProvider {
  private readonly jmap: JmapClient;
  /** ownerEmail is the address mail goes out from; aliases are older addresses that still count as the owner's. */
  constructor(creds: JmapCredentials, private readonly ownerEmail: string, private readonly aliases: string[] = []) { this.jmap = new JmapClient(creds); }

  private acct() { return this.jmap.accountId(); }
  private creatingArchive: Promise<unknown> | null = null;

  /** Server mailboxes keyed by role. Creates an Archive mailbox the first time one is needed. */
  private async mailboxes(): Promise<JMailbox[]> {
    const accountId = await this.acct();
    const r = await this.jmap.call([["Mailbox/get", { accountId, properties: ["id", "name", "role", "parentId", "totalThreads", "unreadThreads"] }, "m"]]);
    const list = JmapClient.pick<{ list: JMailbox[] }>(r, "m").list;
    if (list.some(m => m.role === "archive")) return list;
    // Two first calls at once share the one create; a second create fails with "role 'archive' already exists".
    this.creatingArchive ??= this.jmap.call([["Mailbox/set", { accountId, create: { a: { name: "Archive", role: "archive" } } }, "c"]]).finally(() => { this.creatingArchive = null; });
    await this.creatingArchive;
    return this.mailboxes();
  }
  private roleOf(boxes: JMailbox[], id: string) { const b = boxes.find(x => x.id === id); return b?.role ?? LABEL + id; }
  private idOf(boxes: JMailbox[], role: string) {
    if (role.startsWith(LABEL)) {
      const label = boxes.find(x => !x.role && x.id === role.slice(LABEL.length));
      if (!label) throw new Error("No label " + role);
      return label.id;
    }
    const b = boxes.find(x => x.role === role);
    if (!b) throw new Error("No " + role + " mailbox on the server");
    return b.id;
  }

  private toEmail(e: JEmail, boxes: JMailbox[]): Email {
    // Inline images (with a Content-ID, shown by the HTML part) are not files the reader downloads.
    const files = (m: JEmail) => (m.attachments ?? []).filter(a => !(a.disposition === "inline" && a.cid))
      .map(a => ({ blobId: a.blobId, name: a.name || "attachment", type: a.type || "application/octet-stream", size: a.size }));
    const html = (m: JEmail) => m.htmlBody?.some(p => p.type === "text/html") ? m.htmlBody.filter(p => p.type === "text/html").map(p => m.bodyValues[p.partId]?.value ?? "").join("\n") : "";
    const auth = authOf(e["header:Authentication-Results:asText:all"]);
    const keywords: Keywords = {};
    for (const k of ["$seen", "$flagged", "$draft", "$answered", "$muted"] as const) if (e.keywords[k]) keywords[k] = true;
    return {
      id: e.id, threadId: e.threadId,
      mailboxIds: Object.fromEntries(Object.keys(e.mailboxIds).map(id => [this.roleOf(boxes, id), true as const])),
      keywords, from: e.from ?? [], to: e.to ?? [], cc: e.cc?.length ? e.cc : undefined, subject: e.subject ?? "",
      ...(keywords.$draft && e.bcc?.length ? { bcc: e.bcc } : {}),
      receivedAt: e.receivedAt, preview: e.preview,
      // HTML-only mail has no text part: JMAP lists the HTML part as the text body, so turn it into text.
      textBody: e.textBody.map(p => { const v = e.bodyValues[p.partId]?.value ?? ""; return p.type === "text/html" ? htmlToText(v) : v; }).join("\n"),
      ...(html(e) ? { htmlBody: html(e) } : {}),
      ...(files(e).length ? { attachments: files(e) } : {}),
      ...(e.replyTo?.length ? { replyTo: e.replyTo } : {}),
      ...(auth ? { auth } : {}),
      ...(automatedOf(e) ? { automated: automatedOf(e) } : {}),
    };
  }

  private summarize(id: string, all: Email[]): ThreadSummary {
    // A draft isn't a message yet: the row describes what was sent and received, unless the thread is only a draft.
    const sent = all.filter(e => !e.keywords.$draft);
    const list = (sent.length ? sent : all).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    const owner = new Set([this.ownerEmail, ...this.aliases].map(a => a.toLowerCase()));
    const mine = (a: EmailAddress) => owner.has(a.email.toLowerCase());
    const last = list[list.length - 1]!;
    const people = new Map<string, EmailAddress>();
    for (const e of list) for (const a of [...e.from, ...e.to, ...(e.cc ?? [])]) if (!mine(a)) people.set(a.email.toLowerCase(), a);
    const boxes = new Set<string>();
    for (const e of list) for (const b of Object.keys(e.mailboxIds)) boxes.add(b);
    const lastIncoming = [...list].reverse().find(e => e.from[0] && !mine(e.from[0])) ?? last;
    return {
      id, subject: list[0]!.subject, participants: [...people.values()], lastFrom: lastIncoming.from[0] ?? { email: "" }, lastAt: last.receivedAt,
      preview: last.preview, count: list.length, unread: list.some(e => !e.keywords.$seen), flagged: list.some(e => e.keywords.$flagged), ...(list.some(e => e.keywords.$muted) ? { muted: true } : {}),
      ...(all.some(e => e.keywords.$draft && Object.keys(e.mailboxIds).includes("drafts")) ? { hasDraft: true } : {}),
      mailboxIds: [...boxes], suspicious: list.some(e => emailInjectionMarkers(e).length > 0),
      ...(list.some(e => e.from[0] && !mine(e.from[0]) && phishingWarning(e)) ? { doubtfulSender: true } : {}),
    };
  }

  async listMailboxes(): Promise<Mailbox[]> {
    const boxes = await this.mailboxes();
    const system = ROLES.flatMap(role => {
      const b = boxes.find(x => x.role === role);
      return b ? [{ id: role, name: b.name, role, totalEmails: b.totalThreads, unreadEmails: b.unreadThreads }] : [];
    });
    const labels = boxes.filter(b => !b.role).sort((a, b) => a.name.localeCompare(b.name))
      .map(b => ({ id: LABEL + b.id, name: b.name, role: null, parentId: b.parentId ? LABEL + b.parentId : null, totalEmails: b.totalThreads, unreadEmails: b.unreadThreads }));
    return [...system, ...labels];
  }

  async createLabel(path: string): Promise<Mailbox> {
    const accountId = await this.acct();
    let parentId: string | null = null;
    for (const name of path.split("/").map(s => s.trim()).filter(Boolean)) {
      const boxes = await this.mailboxes();
      const found = boxes.find(b => !b.role && b.name === name && (b.parentId ?? null) === parentId);
      if (found) { parentId = found.id; continue; }
      const r = await this.jmap.call([["Mailbox/set", { accountId, create: { n: { name, parentId } } }, "c"]]);
      const made = JmapClient.pick<{ created?: Record<string, { id: string }>; notCreated?: Record<string, { description?: string }> }>(r, "c");
      if (!made.created?.n) throw new Error(made.notCreated?.n?.description ?? "Could not create " + name);
      parentId = made.created.n.id;
    }
    const label = (await this.listMailboxes()).find(m => m.id === LABEL + parentId);
    if (!label) throw new Error("No label name in " + path);
    return label;
  }

  async renameLabel(id: string, name: string) {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    await this.jmap.call([["Mailbox/set", { accountId, update: { [this.idOf(boxes, id)]: { name } } }, "u"]]);
  }

  async deleteLabel(id: string) {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    const box = this.idOf(boxes, id), archive = this.idOf(boxes, "archive");
    if (boxes.some(b => b.parentId === box)) throw new Error("Delete or move its sublabels first.");
    const r = await this.jmap.call([
      ["Email/query", { accountId, filter: { inMailbox: box } }, "q"],
      ["Email/get", { accountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: ["id", "mailboxIds"] }, "e"],
    ]);
    const emails = JmapClient.pick<{ list: { id: string; mailboxIds: Record<string, boolean> }[] }>(r, "e").list;
    // Mail is never deleted with a label: a message that was only under it goes to Archive.
    const update = Object.fromEntries(emails.map(e => [e.id, Object.keys(e.mailboxIds).length > 1 ? { ["mailboxIds/" + box]: null } : { mailboxIds: { [archive]: true } }]));
    if (emails.length) await this.jmap.call([["Email/set", { accountId, update }, "u"]]);
    await this.jmap.call([["Mailbox/set", { accountId, destroy: [box] }, "d"]]);
  }

  async setLabels(threadId: string, change: { add?: string[]; remove?: string[] }) {
    const { accountId, boxes, raw } = await this.threadEmails(threadId);
    const sent = this.idOf(boxes, "sent");
    // Labels go on received messages, as archive does; a thread that is only sent mail gets them on its sent copies.
    const targets = raw.some(e => !e.mailboxIds[sent]) ? raw.filter(e => !e.mailboxIds[sent]) : raw;
    const patch: Record<string, true | null> = {};
    for (const l of change.add ?? []) patch["mailboxIds/" + this.idOf(boxes, l)] = true;
    for (const l of change.remove ?? []) patch["mailboxIds/" + this.idOf(boxes, l)] = null;
    if (!targets.length || !Object.keys(patch).length) return;
    await this.jmap.call([["Email/set", { accountId, update: Object.fromEntries(targets.map(e => [e.id, patch])) }, "u"]]);
  }

  async searchThreads(q: MailSearch & { mailbox?: string; limit?: number }): Promise<ThreadSummary[]> {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    const cond: Record<string, unknown> = {};
    if (q.mailbox === "starred") cond.hasKeyword = "$flagged";
    else if (q.mailbox) cond.inMailbox = this.idOf(boxes, q.mailbox);
    if (q.text?.trim()) cond.text = q.text.trim();
    for (const key of ["from", "to", "subject", "minSize", "maxSize", "after", "before"] as const) if (q[key] !== undefined && q[key] !== "") cond[key] = q[key];
    if (q.hasAttachment) cond.hasAttachment = true;
    // RFC 8621 FilterOperator: NOT matches when none of its conditions do.
    const filter = q.not?.length ? { operator: "AND", conditions: [cond, { operator: "NOT", conditions: q.not.map(text => ({ text })) }] } : cond;
    const r = await this.jmap.call([
      ["Email/query", { accountId, filter, sort: [{ property: "receivedAt", isAscending: false }], collapseThreads: true, limit: q.limit ?? 100 }, "q"],
      ["Email/get", { accountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: ["threadId"] }, "t0"],
      ["Thread/get", { accountId, "#ids": { resultOf: "t0", name: "Email/get", path: "/list/*/threadId" } }, "t"],
      ["Email/get", { accountId, "#ids": { resultOf: "t", name: "Thread/get", path: "/list/*/emailIds" }, properties: EMAIL_PROPS, fetchTextBodyValues: true, maxBodyValueBytes: BODY_BYTES }, "e"],
    ]);
    const order = JmapClient.pick<{ list: { threadId: string }[] }>(r, "t0").list.map(x => x.threadId);
    const byThread = new Map<string, Email[]>();
    for (const e of JmapClient.pick<{ list: JEmail[] }>(r, "e").list) {
      const email = this.toEmail(e, boxes);
      byThread.set(email.threadId, [...(byThread.get(email.threadId) ?? []), email]);
    }
    return order.flatMap(id => byThread.has(id) ? [this.summarize(id, byThread.get(id)!)] : []);
  }

  private async threadEmails(threadId: string): Promise<{ accountId: string; boxes: JMailbox[]; raw: JEmail[] }> {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    const r = await this.jmap.call([
      ["Thread/get", { accountId, ids: [threadId] }, "t"],
      // The detail view also gets the HTML part (capped), for the sandboxed reader.
      ["Email/get", { accountId, "#ids": { resultOf: "t", name: "Thread/get", path: "/list/*/emailIds" }, properties: [...EMAIL_PROPS, "htmlBody"],
        fetchTextBodyValues: true, fetchHTMLBodyValues: true, maxBodyValueBytes: BODY_BYTES }, "e"],
    ]);
    return { accountId, boxes, raw: JmapClient.pick<{ list: JEmail[] }>(r, "e").list };
  }

  async getThread(threadId: string): Promise<Thread | null> {
    const { boxes, raw } = await this.threadEmails(threadId);
    if (!raw.length) return null;
    const all = raw.map(e => this.toEmail(e, boxes)).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
    const emails = all.filter(e => !e.keywords.$draft);
    const draft = all.filter(e => e.keywords.$draft && Object.keys(e.mailboxIds).includes("drafts")).at(-1);
    if (!emails.length && !draft) return null;
    // Scan both parts: a sender can make the HTML the owner sees differ from the text an agent reads.
    const markers = [...new Set(emails.flatMap(emailInjectionMarkers))];
    return { id: threadId, subject: (emails[0] ?? draft)!.subject, emails, suspicious: markers.length > 0, injectionMarkers: markers, ...(draft ? { draft } : {}) };
  }

  async submit(m: { threadId?: string; from: EmailAddress; to: EmailAddress[]; cc?: EmailAddress[]; bcc?: EmailAddress[]; subject: string; body: string; html?: string; messageId?: string; attachments?: OutgoingFile[] }): Promise<Email> {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    const drafts = this.idOf(boxes, "drafts"), sent = this.idOf(boxes, "sent");
    // Reply headers keep the message in the recipient's thread, not only in ours.
    let threading: { inReplyTo?: string[]; references?: string[] } = {};
    if (m.threadId) {
      const last = (await this.threadEmails(m.threadId)).raw.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)).at(-1);
      if (last?.messageId?.length) threading = { inReplyTo: last.messageId, references: [...(last.references ?? []), ...last.messageId] };
    }
    const ids = await this.jmap.call([["Identity/get", { accountId }, "i"]]);
    const identity = JmapClient.pick<{ list: { id: string; email: string }[] }>(ids, "i").list.find(i => i.email.toLowerCase() === m.from.email.toLowerCase());
    if (!identity) throw new Error("No sending identity for " + m.from.email);
    const r = await this.jmap.call([
      ["Email/set", { accountId, create: { e: {
        mailboxIds: { [drafts]: true }, keywords: { $draft: true, $seen: true }, from: [m.from], to: m.to, cc: m.cc, bcc: m.bcc, subject: m.subject, ...threading,
        ...(m.messageId ? { messageId: [m.messageId] } : {}),
        bodyValues: { b: { value: m.body }, ...(m.html ? { h: { value: m.html } } : {}) }, textBody: [{ partId: "b", type: "text/plain" }],
        ...(m.html ? { htmlBody: [{ partId: "h", type: "text/html" }] } : {}),
        ...(m.attachments?.length ? { attachments: m.attachments.map(a => ({ blobId: a.blobId, type: a.type, name: a.name, disposition: "attachment" })) } : {}),
      } } }, "c"],
      ["EmailSubmission/set", { accountId, create: { s: { emailId: "#e", identityId: identity.id } },
        onSuccessUpdateEmail: { "#s": { ["mailboxIds/" + drafts]: null, ["mailboxIds/" + sent]: true, "keywords/$draft": null } } }, "s"],
      ["Email/get", { accountId, ids: ["#e"], properties: EMAIL_PROPS, fetchTextBodyValues: true }, "g"],
    ]);
    const created = JmapClient.pick<{ list: JEmail[] }>(r, "g").list[0];
    if (!created) throw new Error("The server did not return the sent message");
    return this.toEmail(created, boxes);
  }

  async saveDraft(d: DraftInput): Promise<{ id: string; threadId: string }> {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    const drafts = this.idOf(boxes, "drafts");
    // A reply draft carries the reply headers, so the server files it in the conversation it answers.
    let threading: { inReplyTo?: string[]; references?: string[] } = {};
    if (d.threadId) {
      const last = (await this.threadEmails(d.threadId)).raw.filter(e => !e.keywords.$draft).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)).at(-1);
      if (last?.messageId?.length) threading = { inReplyTo: last.messageId, references: [...(last.references ?? []), ...last.messageId] };
    }
    const old = d.replaceId ? await this.ownDraft(accountId, d.replaceId) : null;
    const r = await this.jmap.call([
      ["Email/set", { accountId, create: { d: {
        mailboxIds: { [drafts]: true }, keywords: { $draft: true, $seen: true }, from: [d.from], to: d.to, cc: d.cc, bcc: d.bcc, subject: d.subject, ...threading,
        bodyValues: { b: { value: d.body }, ...(d.html ? { h: { value: d.html } } : {}) }, textBody: [{ partId: "b", type: "text/plain" }],
        ...(d.html ? { htmlBody: [{ partId: "h", type: "text/html" }] } : {}),
        ...(d.attachments?.length ? { attachments: d.attachments.map(a => ({ blobId: a.blobId, type: a.type, name: a.name, disposition: "attachment" })) } : {}),
      } }, ...(old ? { destroy: [old] } : {}) }, "c"],
    ]);
    const made = JmapClient.pick<{ created?: Record<string, { id: string; threadId: string }>; notCreated?: Record<string, { description?: string }> }>(r, "c");
    const created = made.created?.d;
    if (!created) throw new Error("The draft wasn't saved: " + (made.notCreated?.d?.description ?? "the server refused it"));
    return { id: created.id, threadId: created.threadId };
  }

  async deleteDraft(id: string): Promise<void> {
    const accountId = await this.acct();
    const own = await this.ownDraft(accountId, id);
    if (own) await this.jmap.call([["Email/set", { accountId, destroy: [own] }, "d"]]);
  }

  /** The id back only when it names one of the owner's drafts, so a draft call can never delete received mail. */
  private async ownDraft(accountId: string, id: string): Promise<string | null> {
    const got = JmapClient.pick<{ list: { id: string; keywords: Record<string, boolean> }[] }>(
      await this.jmap.call([["Email/get", { accountId, ids: [id], properties: ["keywords"] }, "g"]]), "g").list[0];
    return got?.keywords.$draft ? got.id : null;
  }

  async findSubmitted(messageId: string, since: string): Promise<Email | null> {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    // Stalwart does not index Message-ID for header filters, so list what reached Sent or Drafts since the send began
    // (mailbox membership is immediate, unlike the search index) and match the ID here.
    const after = new Date(Date.parse(since) - 60_000).toISOString().replace(/\.\d+Z$/, "Z");
    const r = await this.jmap.call([
      ["Email/query", { accountId, filter: { operator: "AND", conditions: [{ after }, { operator: "OR", conditions: [{ inMailbox: this.idOf(boxes, "sent") }, { inMailbox: this.idOf(boxes, "drafts") }] }] }, limit: 200 }, "q"],
      ["Email/get", { accountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: EMAIL_PROPS, fetchTextBodyValues: true }, "g"],
    ]);
    const found = JmapClient.pick<{ list: JEmail[] }>(r, "g").list.filter(e => e.messageId?.includes(messageId));
    const sent = found.find(e => !e.keywords.$draft);
    if (sent) return this.toEmail(sent, boxes);
    // A draft with this ID means a send was interrupted before submission: remove it so the retry starts clean.
    const drafts = found.map(e => e.id);
    if (drafts.length) await this.jmap.call([["Email/set", { accountId, destroy: drafts }, "d"]]);
    return null;
  }

  async findSentEmail(q: { subject: string; to: string; before?: string }) {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    const r = await this.jmap.call([
      ["Email/query", { accountId, filter: { operator: "AND", conditions: [{ inMailbox: this.idOf(boxes, "sent") }, { to: q.to }, { subject: q.subject }, ...(q.before ? [{ before: q.before }] : [])] },
        sort: [{ property: "receivedAt", isAscending: false }], limit: 10 }, "q"],
      ["Email/get", { accountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: ["subject", "threadId"] }, "g"],
    ]);
    const hit = JmapClient.pick<{ list: { id: string; threadId: string; subject: string | null }[] }>(r, "g").list.find(e => baseSubject(e.subject ?? "") === q.subject);
    return hit ? { id: hit.id, threadId: hit.threadId } : null;
  }

  async findSentMessageId(q: { subject: string; to: string }) {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    const r = await this.jmap.call([
      ["Email/query", { accountId, filter: { operator: "AND", conditions: [{ inMailbox: this.idOf(boxes, "sent") }, { to: q.to }, { subject: q.subject }] },
        sort: [{ property: "receivedAt", isAscending: false }], limit: 10 }, "q"],
      ["Email/get", { accountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: ["subject", "messageId"] }, "g"],
    ]);
    // The server's subject filter is a word match, so confirm the whole subject is the same conversation.
    const hit = JmapClient.pick<{ list: { subject: string | null; messageId: string[] | null }[] }>(r, "g").list
      .find(e => baseSubject(e.subject ?? "") === q.subject && e.messageId?.[0]);
    return hit?.messageId?.[0] ?? null;
  }

  async getRaw(emailId: string) {
    const accountId = await this.acct();
    const got = JmapClient.pick<{ list: { blobId: string; subject: string | null }[] }>(
      await this.jmap.call([["Email/get", { accountId, ids: [emailId], properties: ["blobId", "subject"] }, "g"]]), "g").list[0];
    if (!got) return null;
    return { raw: await this.jmap.download(accountId, got.blobId, "message.eml"), subject: got.subject ?? "" };
  }

  async uploadFile(data: Uint8Array, type: string) { return this.jmap.upload(await this.acct(), data, type); }

  async getAttachment(emailId: string, blobId: string) {
    const accountId = await this.acct();
    const got = JmapClient.pick<{ list: { attachments?: { blobId: string; name: string | null; type: string }[] }[] }>(
      await this.jmap.call([["Email/get", { accountId, ids: [emailId], properties: ["attachments"] }, "g"]]), "g").list[0];
    const file = got?.attachments?.find(a => a.blobId === blobId);
    if (!file) return null;
    const name = file.name || "attachment";
    const type = file.type || "application/octet-stream";
    return { data: await this.jmap.downloadBytes(accountId, blobId, name, type), name, type };
  }

  async setKeywords(threadId: string, k: { seen?: boolean; flagged?: boolean; muted?: boolean }) {
    const { accountId, raw } = await this.threadEmails(threadId);
    const patch: Record<string, true | null> = {};
    if (k.seen !== undefined) patch["keywords/$seen"] = k.seen || null;
    if (k.flagged !== undefined) patch["keywords/$flagged"] = k.flagged || null;
    if (k.muted !== undefined) patch["keywords/$muted"] = k.muted || null;
    if (!raw.length || !Object.keys(patch).length) return;
    await this.jmap.call([["Email/set", { accountId, update: Object.fromEntries(raw.map(e => [e.id, patch])) }, "u"]]);
  }

  /**
   * Sends a message the app built whole (an invitation), from the owner's identity, to the envelope recipients. It is
   * imported as a draft, submitted, and removed once sent, so it doesn't sit in Sent, as with Google's invitations.
   */
  async sendRaw(raw: string, rcptTo: string[], from = this.ownerEmail): Promise<void> {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    const drafts = this.idOf(boxes, "drafts");
    const ids = await this.jmap.call([["Identity/get", { accountId }, "i"]]);
    const identity = JmapClient.pick<{ list: { id: string; email: string }[] }>(ids, "i").list.find(i => i.email.toLowerCase() === from.toLowerCase());
    if (!identity) throw new Error("No sending identity for " + from);
    const blobId = await this.jmap.upload(accountId, new TextEncoder().encode(raw), "message/rfc822");
    await this.jmap.call([
      ["Email/import", { accountId, emails: { m: { blobId, mailboxIds: { [drafts]: true }, keywords: { $draft: true, $seen: true } } } }, "imp"],
      ["EmailSubmission/set", { accountId, create: { s: { emailId: "#m", identityId: identity.id,
        envelope: { mailFrom: { email: from }, rcptTo: rcptTo.map(email => ({ email })) } } }, onSuccessDestroyEmail: ["#s"] }, "s"],
    ]);
  }

  async mutedMessageIds(): Promise<string[]> {
    const accountId = await this.acct();
    const r = await this.jmap.call([
      ["Email/query", { accountId, filter: { hasKeyword: "$muted" }, sort: [{ property: "receivedAt", isAscending: false }], limit: 500 }, "q"],
      ["Email/get", { accountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: ["messageId"] }, "g"],
    ]);
    return JmapClient.pick<{ list: { messageId: string[] | null }[] }>(r, "g").list.flatMap(e => e.messageId ?? []);
  }

  async matchingThreads(criteria: FilterCriteria, scan = 2000): Promise<string[]> {
    const [accountId, boxes] = await Promise.all([this.acct(), this.mailboxes()]);
    const skip = new Set(boxes.filter(b => b.role && ["trash", "junk", "sent", "drafts"].includes(b.role)).map(b => b.id));
    const r = await this.jmap.call([
      ["Email/query", { accountId, sort: [{ property: "receivedAt", isAscending: false }], limit: scan }, "q"],
      ["Email/get", { accountId, "#ids": { resultOf: "q", name: "Email/query", path: "/ids" }, properties: ["threadId", "mailboxIds", "from", "to", "cc", "subject", "size"] }, "g"],
    ]);
    type Head = { id: string; threadId: string; mailboxIds: Record<string, boolean>; from: EmailAddress[] | null; to: EmailAddress[] | null; cc: EmailAddress[] | null; subject: string | null; size: number };
    const msg = (e: Head, text?: string) => ({ from: e.from ?? [], to: [...(e.to ?? []), ...(e.cc ?? [])], subject: e.subject ?? "", size: e.size, text });
    // Cheap checks first; words need the text, which is only fetched for messages that pass everything else.
    const { hasWords, doesntHave, ...rest } = criteria;
    const restOnly = hasCriteria(rest);
    const heads = JmapClient.pick<{ list: Head[] }>(r, "g").list.filter(e => !Object.keys(e.mailboxIds).some(id => skip.has(id)) && (!restOnly || matchesFilter(rest, msg(e))));
    if (!needsText(criteria)) return [...new Set(heads.map(e => e.threadId))];
    const out = new Set<string>();
    for (let i = 0; i < heads.length; i += 50) {
      const batch = heads.slice(i, i + 50);
      const got = JmapClient.pick<{ list: { id: string; textBody: { partId: string }[]; bodyValues: Record<string, { value: string }> }[] }>(await this.jmap.call([
        ["Email/get", { accountId, ids: batch.map(e => e.id), properties: ["textBody", "bodyValues"], fetchTextBodyValues: true, maxBodyValueBytes: 200_000 }, "t"],
      ]), "t").list;
      const textOf = new Map(got.map(e => [e.id, e.textBody.map(p => e.bodyValues[p.partId]?.value ?? "").join("\n")]));
      for (const e of batch) if (matchesFilter(criteria, msg(e, textOf.get(e.id) ?? ""))) out.add(e.threadId);
    }
    return [...out];
  }

  /** Uploads the script and makes it the active one; the app keeps a single script named "batavia". */
  async setFilterScript(script: string): Promise<void> {
    const accountId = await this.jmap.accountId("urn:ietf:params:jmap:sieve");
    const blobId = await this.jmap.upload(accountId, new TextEncoder().encode(script), "application/sieve");
    const found = JmapClient.pick<{ list: { id: string; name: string }[] }>(await this.jmap.call([["SieveScript/get", { accountId, properties: ["id", "name"] }, "g"]]), "g").list.find(s => s.name === "batavia");
    const set = found
      ? { update: { [found.id]: { blobId } }, onSuccessActivateScript: found.id }
      : { create: { s: { name: "batavia", blobId } }, onSuccessActivateScript: "#s" };
    await this.jmap.call([["SieveScript/set", { accountId, ...set }, "s"]]);
  }

  /** Moves the thread's received messages. Copies in Sent stay in Sent, as in any mail client. */
  async move(threadId: string, mailbox: string) {
    const { accountId, boxes, raw } = await this.threadEmails(threadId);
    const target = this.idOf(boxes, mailbox), sent = this.idOf(boxes, "sent");
    const moving = raw.filter(e => !e.mailboxIds[sent]);
    // Swap the system mailbox and keep the labels, as archiving in Gmail keeps them.
    const isLabel = (id: string) => !boxes.find(b => b.id === id)?.role;
    const next = (e: JEmail) => ({ [target]: true, ...Object.fromEntries(Object.keys(e.mailboxIds).filter(isLabel).map(id => [id, true])) });
    if (moving.length) await this.jmap.call([["Email/set", { accountId, update: Object.fromEntries(moving.map(e => [e.id, { mailboxIds: next(e) }])) }, "u"]]);
  }

  // Calendar (JMAP for Calendars). Event times are local date-times in the event's time zone.
  private calAcct() { return this.jmap.accountId("urn:ietf:params:jmap:calendars"); }

  private toEvent(e: Record<string, unknown>): CalendarEvent {
    // Newer JSCalendar names people by calendarAddress ("mailto:..."); older data may carry email.
    const participants = Object.fromEntries(Object.entries((e.participants ?? {}) as Record<string, JSCalendarParticipant & { calendarAddress?: string }>)
      .map(([k, p]) => [k, { name: p.name, email: p.email ?? (p.calendarAddress ?? "").replace(/^mailto:/i, ""), roles: p.roles, participationStatus: p.participationStatus }]));
    const strip = <T extends object>(o: unknown) => o ? Object.fromEntries(Object.entries(o as Record<string, Record<string, unknown>>).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).filter(([f]) => f !== "@type"))])) as T : undefined;
    return {
      "@type": "Event", id: String(e.id), uid: String(e.uid), title: String(e.title ?? ""), description: e.description ? String(e.description) : undefined,
      start: String(e.start), timeZone: String(e.timeZone ?? "UTC"), duration: String(e.duration ?? "PT0S"), status: (e.status as CalendarEvent["status"]) ?? "confirmed",
      participants, locations: strip(e.locations), virtualLocations: strip(e.virtualLocations), ...(e.showWithoutTime ? { showWithoutTime: true } : {}),
      ...(Array.isArray(e.recurrenceRules) && e.recurrenceRules.length ? { recurrenceRules: e.recurrenceRules as RecurrenceRule[] } : {}),
      ...(e.alerts && typeof e.alerts === "object" && Object.keys(e.alerts).length ? { alerts: e.alerts as CalendarEvent["alerts"] } : {}),
      ...(e.recurrenceOverrides && typeof e.recurrenceOverrides === "object" && Object.keys(e.recurrenceOverrides).length ? { recurrenceOverrides: e.recurrenceOverrides as CalendarEvent["recurrenceOverrides"] } : {}),
    };
  }

  async listEvents(range: { from: string; to: string }): Promise<CalendarEvent[]> {
    const accountId = await this.calAcct();
    // The query takes UTC; pad a day, then filter on local start like the rest of the app. Stalwart does not expand
    // repeats, and an "after" filter drops a series that began before the range, so ask for everything that starts
    // before the range ends and expand each series here (expand also filters one-off events to the range).
    const pad = (local: string, days: number) => new Date(Date.parse(local + "Z") + days * DAY).toISOString().slice(0, 19);
    const r = await this.jmap.call([
      ["CalendarEvent/query", { accountId, filter: { before: pad(range.to, 1) } }, "q"],
      ["CalendarEvent/get", { accountId, "#ids": { resultOf: "q", name: "CalendarEvent/query", path: "/ids" }, properties: EVENT_PROPS }, "g"],
    ]);
    return JmapClient.pick<{ list: Record<string, unknown>[] }>(r, "g").list.map(e => this.toEvent(e))
      .flatMap(e => occurrencesIn(e, range.from, range.to, OWNER_TIME_ZONE)).sort((a, b) => a.start.localeCompare(b.start));
  }

  async getEvent(id: string): Promise<CalendarEvent | null> {
    const accountId = await this.calAcct();
    const r = await this.jmap.call([["CalendarEvent/get", { accountId, ids: [id], properties: EVENT_PROPS }, "g"]]);
    const e = JmapClient.pick<{ list: Record<string, unknown>[] }>(r, "g").list[0];
    return e ? this.toEvent(e) : null;
  }

  /**
   * Creates the event. Guests are named with organizerCalendarAddress and calendarAddress, as scheduling expects, but
   * the server sends no invitations (sendSchedulingMessages: false): the app sends its own, in its own layout
   * (apps/mcp/src/invitations.ts), since Stalwart's carry its branding.
   */
  async createEvent(e: Omit<CalendarEvent, "id" | "uid" | "@type"> & { uid?: string }): Promise<CalendarEvent> {
    const accountId = await this.calAcct();
    const cals = await this.jmap.call([["Calendar/get", { accountId, properties: ["id", "isDefault"] }, "c"]]);
    const list = JmapClient.pick<{ list: { id: string; isDefault?: boolean }[] }>(cals, "c").list;
    const calendarId = (list.find(c => c.isDefault) ?? list[0])?.id;
    if (!calendarId) throw new Error("No calendar on the server");
    const participants = toJmapParticipants(e.participants);
    const r = await this.jmap.call([
      ["CalendarEvent/set", { accountId, sendSchedulingMessages: false, create: { e: {
        "@type": "Event", calendarIds: { [calendarId]: true }, ...(e.uid ? { uid: e.uid } : {}), title: e.title, description: e.description, start: e.start, timeZone: e.timeZone,
        duration: e.duration, status: e.status, participants, organizerCalendarAddress: organizerOf(e.participants, this.ownerEmail), locations: e.locations, virtualLocations: e.virtualLocations, showWithoutTime: !!e.showWithoutTime, recurrenceRules: e.recurrenceRules, alerts: e.alerts, recurrenceOverrides: e.recurrenceOverrides,
      } } }, "s"],
      ["CalendarEvent/get", { accountId, ids: ["#e"], properties: EVENT_PROPS }, "g"],
    ]);
    const created = JmapClient.pick<{ list: Record<string, unknown>[] }>(r, "g").list[0];
    if (!created) throw new Error("The server did not return the new event");
    return this.toEvent(created);
  }

  async updateEvent(id: string, f: EventFields): Promise<CalendarEvent> {
    const accountId = await this.calAcct();
    const patch = { title: f.title, description: f.description ?? null, start: f.start, timeZone: f.timeZone, duration: f.duration, locations: f.locations ?? null, virtualLocations: f.virtualLocations ?? null, showWithoutTime: !!f.showWithoutTime, recurrenceRules: f.recurrenceRules ?? null, alerts: f.alerts ?? null,
      // The whole map, never a path into it: Stalwart refuses a path patch into a map the event doesn't have yet.
      recurrenceOverrides: f.recurrenceOverrides ?? null,
      // Guests, when the edit sets them. Stalwart sends them nothing (sendSchedulingMessages is off): the app mails the invitations itself.
      ...(f.participants ? { participants: toJmapParticipants(f.participants), organizerCalendarAddress: organizerOf(f.participants, this.ownerEmail) } : {}) };
    const r = await this.jmap.call([
      ["CalendarEvent/set", { accountId, sendSchedulingMessages: false, update: { [id]: patch } }, "s"],
      ["CalendarEvent/get", { accountId, ids: [id], properties: EVENT_PROPS }, "g"],
    ]);
    const failed = JmapClient.pick<{ notUpdated?: Record<string, { description?: string; type: string }> }>(r, "s").notUpdated?.[id];
    if (failed) throw new Error("Could not change the event: " + (failed.description ?? failed.type));
    const ev = JmapClient.pick<{ list: Record<string, unknown>[] }>(r, "g").list[0];
    if (!ev) throw new Error("The server did not return the event");
    return this.toEvent(ev);
  }

  async findEventByUid(uid: string): Promise<CalendarEvent | null> {
    const accountId = await this.calAcct();
    const r = await this.jmap.call([
      ["CalendarEvent/query", { accountId, filter: { uid } }, "q"],
      ["CalendarEvent/get", { accountId, "#ids": { resultOf: "q", name: "CalendarEvent/query", path: "/ids" }, properties: EVENT_PROPS }, "g"],
    ]);
    const e = JmapClient.pick<{ list: Record<string, unknown>[] }>(r, "g").list.find(x => x.uid === uid);
    return e ? this.toEvent(e) : null;
  }

  async recordReply(uid: string, attendee: string, status: "accepted" | "declined" | "tentative" | "needs-action"): Promise<CalendarEvent | null> {
    const accountId = await this.calAcct();
    const r = await this.jmap.call([
      ["CalendarEvent/query", { accountId, filter: { uid } }, "q"],
      ["CalendarEvent/get", { accountId, "#ids": { resultOf: "q", name: "CalendarEvent/query", path: "/ids" }, properties: ["id", "uid", "participants"] }, "g"],
    ]);
    const ev = JmapClient.pick<{ list: { id: string; uid: string; participants?: Record<string, { calendarAddress?: string; email?: string }> }[] }>(r, "g").list.find(e => e.uid === uid);
    const key = ev && Object.entries(ev.participants ?? {}).find(([, p]) => (p.calendarAddress ?? "mailto:" + (p.email ?? "")).replace(/^mailto:/i, "").toLowerCase() === attendee.toLowerCase())?.[0];
    if (!ev || !key) return null;
    await this.jmap.call([["CalendarEvent/set", { accountId, sendSchedulingMessages: false, update: { [ev.id]: { ["participants/" + key + "/participationStatus"]: status } } }, "u"]]);
    return this.getEvent(ev.id);
  }

  async deleteEvent(id: string): Promise<void> {
    const accountId = await this.calAcct();
    const r = await this.jmap.call([["CalendarEvent/set", { accountId, sendSchedulingMessages: false, destroy: [id] }, "d"]]);
    const failed = JmapClient.pick<{ notDestroyed?: Record<string, { description?: string; type: string }> }>(r, "d").notDestroyed?.[id];
    if (failed) throw new Error("Could not delete the event: " + (failed.description ?? failed.type));
  }

  // Contacts (JMAP for Contacts, JSContact cards)
  async search(text?: string): Promise<Contact[]> {
    const accountId = await this.jmap.accountId("urn:ietf:params:jmap:contacts");
    const r = await this.jmap.call([
      ["ContactCard/query", { accountId }, "q"],
      ["ContactCard/get", { accountId, "#ids": { resultOf: "q", name: "ContactCard/query", path: "/ids" }, properties: ["id", "name", "emails", "organizations"] }, "g"],
    ]);
    const all = JmapClient.pick<{ list: JCard[] }>(r, "g").list.flatMap(c => {
      const email = Object.values(c.emails ?? {})[0]?.address;
      if (!email) return [];
      const name = c.name?.full ?? c.name?.components?.map(x => x.value).join(" ") ?? email;
      const org = Object.values(c.organizations ?? {})[0]?.name;
      return [{ id: c.id, name, email, ...(org ? { org } : {}) }];
    });
    const t = text?.trim().toLowerCase();
    return t ? all.filter(c => c.name.toLowerCase().includes(t) || c.email.toLowerCase().includes(t)) : all;
  }
}
