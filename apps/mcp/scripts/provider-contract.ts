// One behavior suite for every mail backend, so the app and agents see the same thing on any of them.
//   pnpm --filter @batavia/mcp test:providers                 mock only
//   PROVIDERS=mock,stalwart pnpm --filter @batavia/mcp test:providers
// The Stalwart run needs `node scripts/stalwart.mjs setup`, `samples` and a seeded owner account
// (`pnpm --filter @batavia/mcp seed:stalwart -- --reset`). It restores what it changes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { baseSubject, type CalendarProvider, type ContactsProvider, type MailProvider } from "@batavia/core";
import { JmapClient, JmapProvider, MockJmapProvider, OWNER } from "@batavia/providers";

type Backend = MailProvider & CalendarProvider & ContactsProvider;
interface Target { name: string; provider: Backend; owner: string; counterpart: string; received?: (bodyText: string) => Promise<boolean>; invited?: (title: string) => Promise<boolean>; cleanup: (ids: { emails: string[]; events: string[] }) => Promise<void> }

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");
const wanted = (process.env.PROVIDERS ?? "mock").split(",").map(s => s.trim());

function mockTarget(): Target {
  const kv = new Map<string, string>();
  const provider = new MockJmapProvider({ get: k => kv.get(k) ?? null, set: (k, v) => void kv.set(k, v) }, () => new Date(), p => p + "-" + Math.random().toString(36).slice(2));
  return { name: "mock", provider, owner: OWNER.email, counterpart: "marcus@example.org", cleanup: async () => {} };
}

function stalwartTarget(): Target {
  const secrets = JSON.parse(readFileSync(resolve(ROOT, ".stalwart/secrets.json"), "utf8")) as { users: Record<string, { email: string; password: string }> };
  const base = process.env.JMAP_URL ?? "http://127.0.0.1:18080";
  const owner = secrets.users.jackson!, hana = secrets.users.hana!;
  const ownerClient = new JmapClient({ baseUrl: base, username: owner.email, password: owner.password });
  const hanaClient = new JmapClient({ baseUrl: base, username: hana.email, password: hana.password });
  return {
    name: "stalwart",
    provider: new JmapProvider({ baseUrl: base, username: owner.email, password: owner.password }, owner.email),
    owner: owner.email,
    counterpart: hana.email,
    received: async text => {
      const accountId = await hanaClient.accountId();
      for (let i = 0; i < 20; i++) {
        const r = await hanaClient.call([["Email/query", { accountId, filter: { body: text } }, "q"]]);
        if (JmapClient.pick<{ ids: string[] }>(r, "q").ids.length) return true;
        await new Promise(res => setTimeout(res, 250));
      }
      return false;
    },
    invited: async title => {
      const accountId = await hanaClient.accountId();
      for (let i = 0; i < 20; i++) {
        const r = await hanaClient.call([["Email/query", { accountId, filter: { subject: title } }, "q"]]);
        if (JmapClient.pick<{ ids: string[] }>(r, "q").ids.length) return true;
        await new Promise(res => setTimeout(res, 250));
      }
      return false;
    },
    cleanup: async ({ emails, events }) => {
      const accountId = await ownerClient.accountId(), calId = await ownerClient.accountId("urn:ietf:params:jmap:calendars");
      if (emails.length) await ownerClient.call([["Email/set", { accountId, destroy: emails }, "d"]]);
      if (events.length) await ownerClient.call([["CalendarEvent/set", { accountId: calId, destroy: events }, "d"]]);
      const hanaAcct = await hanaClient.accountId();
      const mine = new Set([
        ...JmapClient.pick<{ ids: string[] }>(await hanaClient.call([["Email/query", { accountId: hanaAcct, filter: { body: "Contract check" } }, "q"]]), "q").ids,
        ...JmapClient.pick<{ ids: string[] }>(await hanaClient.call([["Email/query", { accountId: hanaAcct, filter: { subject: "Contract check event" } }, "q"]]), "q").ids,
      ]);
      if (mine.size) await hanaClient.call([["Email/set", { accountId: hanaAcct, destroy: [...mine] }, "d"]]);
      const hanaCal = await hanaClient.accountId("urn:ietf:params:jmap:calendars");
      const copies = JmapClient.pick<{ list: { id: string; title: string }[] }>(await hanaClient.call([["CalendarEvent/query", { accountId: hanaCal }, "q"], ["CalendarEvent/get", { accountId: hanaCal, "#ids": { resultOf: "q", name: "CalendarEvent/query", path: "/ids" }, properties: ["id", "title"] }, "g"]]), "g").list.filter(e => e.title.startsWith("Contract check event"));
      if (copies.length) await hanaClient.call([["CalendarEvent/set", { accountId: hanaCal, sendSchedulingMessages: false, destroy: copies.map(e => e.id) }, "d"]]);
    },
  };
}

const targets = wanted.map(n => n === "stalwart" ? stalwartTarget() : mockTarget());

for (const t of targets) {
  describe("provider contract: " + t.name, () => {
    const p = t.provider;
    const created = { emails: [] as string[], events: [] as string[] };
    after(() => t.cleanup(created));

    test("mailboxes are addressed by role, with thread counts", async () => {
      const boxes = await p.listMailboxes();
      for (const role of ["inbox", "archive", "sent"]) assert.ok(boxes.some(b => b.id === role && b.role === role), "missing " + role);
      const inbox = boxes.find(b => b.id === "inbox")!;
      assert.ok(inbox.totalEmails > 0 && inbox.unreadEmails > 0 && inbox.unreadEmails <= inbox.totalEmails);
    });

    test("inbox threads come newest first, without the owner as a participant", async () => {
      const list = await p.searchThreads({ mailbox: "inbox", limit: 50 });
      assert.ok(list.length > 5);
      for (let i = 1; i < list.length; i++) assert.ok(list[i - 1]!.lastAt >= list[i]!.lastAt, "not sorted by lastAt");
      for (const s of list) {
        assert.ok(s.mailboxIds.includes("inbox"));
        assert.ok(!s.participants.some(a => a.email.toLowerCase() === t.owner.toLowerCase()), "owner listed as participant in " + s.subject);
      }
      const term = list.find(s => s.subject === "Term sheet comments, round two");
      assert.ok(term && term.flagged && term.unread && term.lastFrom.email === "marcus@example.org");
    });

    test("text search finds a thread by its body", async () => {
      const hits = await p.searchThreads({ text: "information rights" });
      assert.ok(hits.some(s => s.subject === "Term sheet comments, round two"));
    });

    test("a thread with instructions aimed at agents is marked suspicious", async () => {
      const hit = (await p.searchThreads({ text: "INV-20419" }))[0];
      assert.ok(hit?.suspicious);
      const thread = await p.getThread(hit.id);
      assert.ok(thread && thread.suspicious && thread.injectionMarkers.length > 0);
      assert.ok(thread.emails.every((e, i, a) => i === 0 || a[i - 1]!.receivedAt <= e.receivedAt));
    });

    test("seen and flagged change and change back", async () => {
      const s = (await p.searchThreads({ text: "Design review moved" }))[0]!;
      await p.setKeywords(s.id, { seen: true, flagged: true });
      let now = (await p.searchThreads({ text: "Design review moved" }))[0]!;
      assert.equal(now.unread, false);
      assert.equal(now.flagged, true);
      await p.setKeywords(s.id, { seen: !s.unread, flagged: s.flagged });
      now = (await p.searchThreads({ text: "Design review moved" }))[0]!;
      assert.equal(now.unread, s.unread);
      assert.equal(now.flagged, s.flagged);
    });

    test("labels: create nested, apply, survive archive, rename, delete without losing mail", async () => {
      const tag = "Contract " + Date.now().toString(36);
      const child = await p.createLabel(tag + "/Acme");
      const boxes = await p.listMailboxes();
      const parent = boxes.find(b => b.role === null && b.name === tag);
      assert.ok(parent && child.role === null && child.name === "Acme" && child.parentId === parent.id, "nested label not created");
      assert.equal((await p.createLabel(tag + "/Acme")).id, child.id, "creating the same path twice made a duplicate");
      const s = (await p.searchThreads({ mailbox: "inbox", limit: 50 })).find(x => x.subject === "Term sheet comments, round two")!;
      await p.setLabels(s.id, { add: [child.id] });
      assert.ok((await p.searchThreads({ mailbox: child.id, limit: 100 })).some(x => x.id === s.id), "labelled thread not listed under the label");
      await p.move(s.id, "archive");
      const archived = (await p.searchThreads({ mailbox: "archive", limit: 100 })).find(x => x.id === s.id);
      assert.ok(archived && archived.mailboxIds.includes(child.id), "archiving dropped the label");
      await p.move(s.id, "inbox");
      await p.renameLabel(child.id, "Acme Corp");
      assert.equal((await p.listMailboxes()).find(b => b.id === child.id)?.name, "Acme Corp");
      await assert.rejects(p.deleteLabel(parent.id), /sublabels/);
      await p.deleteLabel(child.id);
      await p.deleteLabel(parent.id);
      const after = await p.getThread(s.id);
      assert.ok(after && after.emails.length > 0, "deleting a label lost mail");
      assert.ok(!(await p.listMailboxes()).some(b => b.id === child.id || b.id === parent.id), "label still listed after delete");
      assert.ok((await p.searchThreads({ mailbox: "inbox", limit: 100 })).some(x => x.id === s.id), "thread left the inbox");
    });

    test("archive moves a thread out of the inbox and back", async () => {
      const s = (await p.searchThreads({ text: "Can we push our 1:1" }))[0]!;
      await p.move(s.id, "archive");
      assert.ok((await p.searchThreads({ mailbox: "archive", limit: 100 })).some(x => x.id === s.id));
      assert.ok(!(await p.searchThreads({ mailbox: "inbox", limit: 100 })).some(x => x.id === s.id));
      await p.move(s.id, "inbox");
      assert.ok((await p.searchThreads({ mailbox: "inbox", limit: 100 })).some(x => x.id === s.id));
    });

    test("a reply is sent, lands in Sent, stays in its thread, and is delivered", async () => {
      const s = (await p.searchThreads({ text: "Term sheet comments" }))[0]!;
      // Servers, like Gmail, keep a reply in its thread only when the subject still matches.
      const marker = "contractcheck" + Date.now();
      const email = await p.submit({ threadId: s.id, from: { name: "Sam Rivera", email: t.owner }, to: [{ email: t.counterpart }], subject: "Re: " + s.subject, body: "Contract check " + marker + "." });
      created.emails.push(email.id);
      assert.ok(email.mailboxIds.sent, "not in sent");
      assert.equal(email.keywords.$draft, undefined);
      if (t.name !== "mock") assert.equal(email.threadId, s.id, "reply left its thread");
      if (t.received) assert.ok(await t.received(marker), "the counterpart never received it");
    });

    test("a sent message is found by conversation, recipient and send time (for opens and clicks)", async () => {
      const s = (await p.searchThreads({ text: "Term sheet comments" }))[0]!;
      const found = await p.findSentEmail({ subject: baseSubject(s.subject), to: t.counterpart, before: new Date(Date.now() + 60_000).toISOString() });
      assert.ok(found && created.emails.includes(found.id), "did not find the reply just sent");
      const earlier = await p.findSentEmail({ subject: baseSubject(s.subject), to: t.counterpart, before: "2000-01-01T00:00:00Z" });
      assert.notEqual(earlier?.id, found!.id, "found a message sent after the given time");
      assert.equal(await p.findSentEmail({ subject: "No such conversation " + Date.now(), to: t.counterpart }), null);
    });

    test("an event is created with its video link and read back", async () => {
      const title = "Contract check event " + Date.now();
      const ev = await p.createEvent({ title, start: "2026-12-23T10:00:00", timeZone: "America/New_York", duration: "PT30M", status: "confirmed",
        participants: { owner: { name: "Sam Rivera", email: t.owner, roles: { owner: true }, participationStatus: "accepted" }, p0: { name: "Hana", email: t.counterpart, roles: { attendee: true }, participationStatus: "needs-action" } },
        virtualLocations: { video: { name: "Jitsi Meet", uri: "https://meet.jit.si/contract-check" } } });
      created.events.push(ev.id);
      const week = await p.listEvents({ from: "2026-12-21T00:00:00", to: "2026-12-28T00:00:00" });
      assert.ok(week.some(e => e.id === ev.id && e.start === "2026-12-23T10:00:00" && e.duration === "PT30M"));
      const got = await p.getEvent(ev.id);
      assert.equal(got?.virtualLocations?.video?.uri, "https://meet.jit.si/contract-check");
      assert.ok(Object.values(got!.participants).some(x => x.email === t.counterpart && x.roles.attendee));
      if (t.invited) assert.ok(await t.invited(title), "the attendee never got an invitation");
    });

    test("the fixture week has its events in local time", async () => {
      const week = await p.listEvents({ from: "2026-12-14T00:00:00", to: "2026-12-21T00:00:00" });
      assert.ok(week.filter(e => e.title === "Team standup").length >= 1);
      assert.ok(week.every((e, i, a) => i === 0 || a[i - 1]!.start <= e.start));
    });

    test("contacts search by name and address", async () => {
      assert.ok((await p.search("marcus")).some(c => c.email === "marcus@example.org" && c.name === "Marcus Bell"));
      assert.ok((await p.search()).length >= 18);
    });
  });
}
