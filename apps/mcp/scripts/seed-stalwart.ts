// Loads the fixture threads, events and contacts into the owner's account on the local
// Stalwart, as real RFC 5322 messages with threading headers, so the app shows the same content on
// a real server. Writes .stalwart/seed-map.json (fixture thread key to server thread id) for the
// agent store's seeded proposals.
//
//   pnpm --filter @batavia/mcp seed:stalwart             refuses if the account already has mail
//   pnpm --filter @batavia/mcp seed:stalwart -- --reset  deletes the owner's mail, events and contacts first
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FIXTURE_NOW, OWNER_TIME_ZONE } from "@batavia/core";
import { EVENTS, JmapClient, JmapProvider, OWNER, PEOPLE, THREADS } from "@batavia/providers";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");
const secrets = JSON.parse(readFileSync(resolve(ROOT, ".stalwart/secrets.json"), "utf8")) as { users: Record<string, { email: string; password: string }> };
const owner = secrets.users.jackson!;
const creds = { baseUrl: process.env.JMAP_URL ?? "http://127.0.0.1:18080", username: owner.email, password: owner.password };
const jmap = new JmapClient(creds);
const provider = new JmapProvider(creds, owner.email);
const reset = process.argv.includes("--reset");

type P = [string, string];
const ownerP: P = [OWNER.name!, owner.email];
const swap = (p: P): P => p[1] === OWNER.email ? ownerP : p;
const addr = (p: P) => '"' + p[0].replace(/["\\]/g, "") + '" <' + p[1] + ">";
const now = Date.parse(FIXTURE_NOW);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);

const accountId = await jmap.accountId();
const calId = await jmap.accountId("urn:ietf:params:jmap:calendars");
const cardId = await jmap.accountId("urn:ietf:params:jmap:contacts");
const ids = async (method: string, acct: string) => (JmapClient.pick<{ ids: string[] }>(await jmap.call([[method, { accountId: acct }, "q"]]), "q")).ids;

const existing = await ids("Email/query", accountId);
if (existing.length && !reset) { console.log("The owner's account already has " + existing.length + " messages. Run with --reset to replace them."); process.exit(1); }
if (reset) {
  const events = await ids("CalendarEvent/query", calId), cards = await ids("ContactCard/query", cardId);
  if (existing.length) await jmap.call([["Email/set", { accountId, destroy: existing }, "d"]]);
  if (events.length) await jmap.call([["CalendarEvent/set", { accountId: calId, destroy: events }, "d"]]);
  if (cards.length) await jmap.call([["ContactCard/set", { accountId: cardId, destroy: cards }, "d"]]);
  console.log("Removed " + existing.length + " messages, " + events.length + " events, " + cards.length + " contacts");
}

// Mailboxes by role (listMailboxes also creates Archive when missing).
await provider.listMailboxes();
const boxes = JmapClient.pick<{ list: { id: string; role: string | null }[] }>(await jmap.call([["Mailbox/get", { accountId, properties: ["id", "role"] }, "m"]]), "m").list;
const box = (role: string) => boxes.find(b => b.role === role)!.id;

const map: Record<string, string> = {};
let imported = 0;
for (const [ti, t] of THREADS.entries()) {
  const key = "t" + String(ti + 1).padStart(3, "0");
  const msgIds: string[] = [];
  for (const [mi, m] of t.msgs.entries()) {
    const mine = m.by === "me";
    const from = mine ? ownerP : swap(m.by as P);
    const to = mine ? [swap(t.with)] : [ownerP];
    const last = mi === t.msgs.length - 1;
    const subject = mi === 0 ? t.subject : (t.subject.startsWith("Re:") ? t.subject : "Re: " + t.subject);
    const date = new Date(now - m.h * 3600_000);
    const messageId = "<" + key + "-m" + (mi + 1) + "@fixtures.batavia.local>";
    const headers = [
      "From: " + addr(from), "To: " + to.map(addr).join(", "), ...(m.cc?.length ? ["Cc: " + m.cc.map(c => addr(swap(c))).join(", ")] : []),
      "Subject: " + subject, "Date: " + date.toUTCString().replace("GMT", "+0000"), "Message-ID: " + messageId,
      ...(msgIds.length ? ["In-Reply-To: " + msgIds.at(-1), "References: " + msgIds.join(" ")] : []),
      "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: 8bit",
    ];
    const raw = headers.join("\r\n") + "\r\n\r\n" + m.body.replace(/\r?\n/g, "\r\n") + "\r\n";
    msgIds.push(messageId);
    const blobId = await jmap.upload(accountId, raw, "message/rfc822");
    const keywords: Record<string, true> = {};
    if (mine || !(t.unread && last)) keywords.$seen = true;
    if (t.flagged && last) keywords.$flagged = true;
    const mailbox = mine && t.box === "sent" ? "sent" : t.box;
    const r = await jmap.call([["Email/import", { accountId, emails: { i: { blobId, mailboxIds: { [box(mailbox)]: true }, keywords, receivedAt: date.toISOString() } } }, "i"]]);
    const created = JmapClient.pick<{ created: Record<string, { threadId: string }> }>(r, "i").created.i!;
    map[key] = created.threadId;
    imported++;
  }
}

const cal = JmapClient.pick<{ list: { id: string; isDefault?: boolean }[] }>(await jmap.call([["Calendar/get", { accountId: calId, properties: ["id", "isDefault"] }, "c"]]), "c").list;
const calendarId = (cal.find(c => c.isDefault) ?? cal[0])!.id;
const evCreate = Object.fromEntries(EVENTS.map((e, i) => {
  const id = "ev" + String(i + 1).padStart(3, "0");
  const participants = Object.fromEntries([["owner", { "@type": "Participant", name: ownerP[0], calendarAddress: "mailto:" + ownerP[1], roles: { owner: true }, participationStatus: "accepted" }],
    ...e.with.map((p, n) => ["p" + n, { "@type": "Participant", name: p[0], calendarAddress: "mailto:" + p[1], roles: { attendee: true }, participationStatus: "accepted" }])]);
  return [id, {
    "@type": "Event", calendarIds: { [calendarId]: true }, organizerCalendarAddress: "mailto:" + ownerP[1], title: e.title, description: e.description, start: "2026-12-" + String(e.day).padStart(2, "0") + "T" + e.start + ":00",
    timeZone: OWNER_TIME_ZONE, duration: "PT" + e.minutes + "M", status: e.status ?? "confirmed", participants,
    locations: e.where ? { l1: { name: e.where } } : undefined,
    virtualLocations: e.video ? { video: { name: "Jitsi Meet", uri: "https://meet.jit.si/" + slug(e.title) + "-" + id } } : undefined,
  }];
}));
// Seeded history: no invitations go out for these.
await jmap.call([["CalendarEvent/set", { accountId: calId, sendSchedulingMessages: false, create: evCreate }, "e"]]);

const books = JmapClient.pick<{ list: { id: string; isDefault?: boolean }[] }>(await jmap.call([["AddressBook/get", { accountId: cardId, properties: ["id", "isDefault"] }, "b"]]), "b").list;
const addressBookId = (books.find(b => b.isDefault) ?? books[0])!.id;
await jmap.call([["ContactCard/set", { accountId: cardId, create: Object.fromEntries(PEOPLE.map((p, i) => ["c" + i, { "@type": "Card", version: "1.0", addressBookIds: { [addressBookId]: true }, name: { full: p[0] }, emails: { e: { address: p[1] } } }])) }, "c"]]);

writeFileSync(resolve(ROOT, ".stalwart/seed-map.json"), JSON.stringify(map, null, 2) + "\n");
console.log("Seeded " + imported + " messages in " + THREADS.length + " threads, " + EVENTS.length + " events, " + PEOPLE.length + " contacts for " + owner.email);
