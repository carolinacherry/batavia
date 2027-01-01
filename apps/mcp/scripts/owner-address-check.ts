// Checks a change of the owner's main address: pnpm --filter @batavia/mcp exec tsx scripts/owner-address-check.ts
// Mail goes out from the new address; the old one still counts as the owner, and events made under it keep it.
import { evaluate, isOwnerAddress, ownerAddresses, type CalendarEvent, type Thread } from "@batavia/core";
import { MockJmapProvider } from "@batavia/providers";
import { InvitingCalendar } from "../src/invitations";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const owner = { id: "owner", name: "Sam Rivera", email: "sam@ours.test", aliases: ["owner@ours.test"] };

check("the main address comes first, lowercased", JSON.stringify(ownerAddresses({ email: "Sam@Ours.test", aliases: ["owner@ours.test"] })) === JSON.stringify(["sam@ours.test", "owner@ours.test"]));
check("the old address is still the owner's", isOwnerAddress(owner, "OWNER@ours.test") && isOwnerAddress(owner, "sam@ours.test") && !isOwnerAddress(owner, "guest@gmail.test"));

// A thread started from the old address: the policy treats both of the owner's addresses alike.
const thread = { id: "t1", subject: "Lunch", injectionMarkers: [], emails: [{ id: "e1", from: [{ email: "owner@ours.test" }], to: [{ email: "guest@gmail.test" }], subject: "Lunch", receivedAt: "", preview: "", body: "", keywords: {}, mailboxIds: {} }] } as unknown as Thread;
const flags = (to: string) => evaluate({ type: "send", threadId: "t1", to: [{ email: to }], subject: "Re: Lunch", body: "Yes" }, { thread, contacts: [], ownerEmails: ownerAddresses(owner) }).risk.flags.map(f => f.code).join(",");
check("the old address isn't treated as a guest on the thread", flags("owner@ours.test") === flags("sam@ours.test"), flags("owner@ours.test") + " vs " + flags("sam@ours.test"));
check("the guest still is", !flags("guest@gmail.test").includes("outside_thread"));

// Invitations: new events from the new address, events made under the old one keep it.
const kv = new Map<string, string>(), store = { get: (k: string) => kv.get(k) ?? null, set: (k: string, v: string) => void kv.set(k, v) };
const mock = new MockJmapProvider(store);
const cal = new InvitingCalendar(mock, { mail: mock, store, owner, log: () => {} });
const event = (organizer: string): Omit<CalendarEvent, "id" | "uid" | "@type"> => ({ title: "Design review", start: "2026-12-21T15:00:00", timeZone: "America/New_York", duration: "PT45M", status: "confirmed",
  participants: { owner: { name: "Sam Rivera", email: organizer, roles: { owner: true }, participationStatus: "accepted" }, g1: { email: "guest@gmail.test", roles: { attendee: true }, participationStatus: "needs-action" } } });
const organizerLine = (raw: string) => /ORGANIZER[^:]*:mailto:([^\r\n]+)/.exec(atob((/method=\w+\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/.exec(raw)?.[1] ?? "").replace(/\s/g, "")))?.[1];

await cal.createEvent(event("sam@ours.test"));
{ const [m] = mock.rawSent.splice(0); check("a new event is sent from the new address", m?.from === "sam@ours.test" && organizerLine(m.raw) === "sam@ours.test", m?.from + " / " + (m && organizerLine(m.raw))); }
const old = await cal.createEvent(event("owner@ours.test"));
{ const [m] = mock.rawSent.splice(0); check("an event organized from the old address is still the owner's, so guests are invited", !!m); check("...from the old address, so guests' calendars match it", m?.from === "owner@ours.test" && organizerLine(m.raw) === "owner@ours.test", m?.from); }
await cal.updateEvent(old.id, { title: "Design review (moved)", start: old.start, timeZone: old.timeZone, duration: old.duration, participants: old.participants });
{ const [m] = mock.rawSent.splice(0); check("updating it later keeps the old address", m?.from === "owner@ours.test", m?.from); }
const theirs = await cal.createEvent(event("someone@gmail.test"));
check("someone else's event sends nothing", mock.rawSent.length === 0 && !!theirs);

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
