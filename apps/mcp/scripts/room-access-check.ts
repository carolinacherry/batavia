// Checks what agents see of Inbox triage notices in their rooms: pnpm --filter @batavia/mcp exec tsx scripts/room-access-check.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ActionPipeline } from "@batavia/core";
import { JitsiLinkProvider, MockJmapProvider } from "@batavia/providers";
import { SqliteStore } from "@batavia/store";
import type { Ctx } from "../src/context";
import { agentService } from "../src/service";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };

const store = new SqliteStore(join(mkdtempSync(join(tmpdir(), "batavia-room-access-")), "mail.db"));
const mock = new MockJmapProvider(store);
const pipeline = new ActionPipeline({ mail: mock, calendar: mock, contacts: mock, meetings: new JitsiLinkProvider(() => "x"), store, owner: { id: "owner", name: "Owner", email: "owner@example.org" },
  agents: () => store.listAgents(), now: () => new Date(), newId: p => p + "_" + randomUUID().slice(0, 8) });
const now = new Date().toISOString();
const agent = (id: string, mailboxes: string[]) => store.insertAgent({ id, name: id, description: "", runtime: "mcp", access: { mailboxes, calendar: false, contacts: false } as never, keyHint: "x", createdAt: now }, "hash-" + id);
agent("reader", ["inbox"]);
agent("drafter", ["sent"]);
store.upsertRoom({ id: "triage", name: "Inbox triage", topic: "", memberIds: ["owner", "reader", "drafter"] });
const ctx = { store, mail: mock, calendar: mock, contacts: mock, pipeline, duringPause: () => false } as unknown as Ctx;

pipeline.postToRoom("triage", { kind: "human", id: "owner" }, "Morning, anything urgent?");
pipeline.postNotice("triage", "New mail from Priya Raman: Offer letter\nThe salary we discussed is attached.");
const texts = (id: string) => agentService(ctx, id).readRoom("triage").map(m => typeof m.text === "string" ? m.text : m.text.text);

check("an agent that may read the Inbox sees the triage notice", texts("reader").some(t => t.includes("Offer letter")));
check("an agent without the Inbox doesn't see who wrote, the subject or the opening lines", !texts("drafter").some(t => t.includes("Offer letter")), texts("drafter").join(" | "));
check("...but still sees the owner's messages in the room", texts("drafter").includes("Morning, anything urgent?"));
const woken = await agentService(ctx, "drafter").waitForRoomActivity(new Date(Date.now() - 60_000).toISOString(), 1);
check("a new notice doesn't wake an agent without the Inbox either", !woken.messages.some(m => m.author.kind === "system"), String(woken.messages.length));

// A room an agent isn't in must read exactly like one that doesn't exist: the error never gives its name.
store.upsertRoom({ id: "deal", name: "Project Falcon: buying Northline", topic: "", memberIds: ["owner"] });
store.upsertRoom({ id: "old", name: "Layoff planning Q1", topic: "", memberIds: ["owner"], archivedAt: now });
const said = (f: () => unknown) => { try { f(); return "ok"; } catch (e) { return (e as Error).message; } };
const outsider = agentService(ctx, "reader");
const answers = ["deal", "old", "nope"].flatMap(id => [said(() => outsider.readRoom(id)), said(() => outsider.postToRoom(id, "hi")), said(() => outsider.reactInRoom(id, "m1", "👍")), said(() => outsider.typingInRoom(id))].map(a => a.replace(id, "<id>")));
check("reading, posting, reacting and typing in a room it isn't in, an archived one and a missing one all answer the same", new Set(answers).size === 1 && answers[0] === "Not a member of <id>", [...new Set(answers)].join(" | "));
check("a member still posts", said(() => outsider.postToRoom("triage", "hello")) === "ok");

// A mention added by an edit must still wake the agent, though the agent already passed the message when it was
// posted.
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
const human = { kind: "human" as const, id: "owner" };
const asked = pipeline.postToRoom("triage", human, "reader, answer Priya");
const first = await agentService(ctx, "reader").waitForRoomActivity(new Date(Date.now() - 1000).toISOString(), 1);
check("a message that names no one is heard without a mention", first.messages.some(m => m.id === asked.id && !m.mentionsYou));
await pause(5);
pipeline.editRoomMessage("triage", asked.id, human, "@reader answer Priya");
const again = await agentService(ctx, "reader").waitForRoomActivity(first.cursor, 1);
check("an edit that adds the mention wakes that agent, with the new text", again.messages.length === 1 && again.messages[0]!.id === asked.id && again.messages[0]!.mentionsYou && again.messages[0]!.text === "@reader answer Priya", JSON.stringify(again.messages.map(m => m.id)));
check("...and nobody else", (await agentService(ctx, "drafter").waitForRoomActivity(first.cursor, 1)).messages.length === 0);
check("...and only once", (await agentService(ctx, "reader").waitForRoomActivity(again.cursor, 1)).messages.length === 0);
await pause(5);
pipeline.editRoomMessage("triage", asked.id, human, "@reader answer Priya today");
check("a later edit that mentions no one new doesn't ask again", (await agentService(ctx, "reader").waitForRoomActivity(again.cursor, 1)).messages.length === 0);
const both = pipeline.postToRoom("triage", human, "anyone?");
await pause(5);
pipeline.editRoomMessage("triage", both.id, human, "@reader anyone?");
const once = await agentService(ctx, "reader").waitForRoomActivity(again.cursor, 1);
check("posted and edited before the agent looked: heard once", once.messages.filter(m => m.id === both.id).length === 1 && (await agentService(ctx, "reader").waitForRoomActivity(once.cursor, 1)).messages.length === 0);

// Numbers that skip the schemas must not hang a call or return everything.
const timed = async (f: () => Promise<unknown>) => { const t = Date.now(); const out = await f().then(() => "ok", e => (e as Error).message); return { ms: Date.now() - t, out }; };
const nan = await timed(() => agentService(ctx, "reader").waitForRoomActivity(undefined, Number("abc")));
check("a wait with a timeout that isn't a number still ends", nan.ms < 30_000 && nan.out === "ok", nan.ms + "ms");
store.insertAgent({ id: "planner", name: "planner", description: "", runtime: "mcp", access: { mailboxes: [], calendar: true, contacts: false }, keyHint: "x", createdAt: now }, "hash-planner");
const slots = await timed(() => agentService(ctx, "planner").findFreeTime({ date: "2026-12-22", durationMinutes: -Infinity }));
check("a meeting length below one minute is refused at once", slots.ms < 200 && /durationMinutes/.test(slots.out), slots.ms + "ms " + slots.out);
check("a room read with a negative limit doesn't return everything", agentService(ctx, "reader").readRoom("triage", -1).length === 1);
const waiting = timed(() => agentService(ctx, "drafter").waitForRoomActivity(undefined, 50));
setTimeout(() => store.updateAgent("drafter", { revokedAt: new Date().toISOString() }), 300);
const ended = await waiting;
check("a wait in progress ends when the agent's key is revoked", ended.ms < 3000 && /revoked/.test(ended.out), ended.ms + "ms " + ended.out);

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
