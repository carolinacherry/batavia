// Checks per-agent limits and key expiry: pnpm --filter @batavia/mcp exec tsx scripts/agent-limits-check.ts
// The real pipeline and store against the mock mail provider, with a clock the check controls.
import { randomUUID } from "node:crypto";
import { ActionPipeline, CALLS_PER_MINUTE, keyExpired, keyExpiresAt, PROPOSALS_PER_HOUR, RateLimitError, RollingLimit, type AgentRecord } from "@batavia/core";
import { JitsiLinkProvider, MockJmapProvider } from "@batavia/providers";
import { SqliteStore } from "@batavia/store";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };

// Calls: a rolling minute per agent.
const calls = new RollingLimit(CALLS_PER_MINUTE, 60_000);
const t0 = 1_800_000_000_000;
let allowed = 0;
for (let i = 0; i < CALLS_PER_MINUTE; i++) if (calls.take("a", t0 + i) === 0) allowed++;
check("an agent gets " + CALLS_PER_MINUTE + " calls a minute", allowed === CALLS_PER_MINUTE);
const wait = calls.take("a", t0 + 500);
check("the next call is refused with a wait under a minute", wait > 0 && wait <= 60, wait + "s");
check("another agent is unaffected", calls.take("b", t0 + 500) === 0);
check("calls are allowed again once the window rolls on", calls.take("a", t0 + 60_001) === 0);

// Key expiry.
const now = new Date("2026-12-18T12:00:00Z");
check("90 days", keyExpiresAt("90d", now) === "2027-03-18T12:00:00.000Z", String(keyExpiresAt("90d", now)));
check("30 days", keyExpiresAt("30d", now) === "2027-01-17T12:00:00.000Z");
check("1 year", keyExpiresAt("1y", now) === "2027-12-18T12:00:00.000Z");
check("never", keyExpiresAt("never", now) === null && !keyExpired(null, now) && !keyExpired(undefined, now));
check("a key stops at its expiry, not a moment later", keyExpired("2026-12-18T12:00:00.000Z", now) && !keyExpired("2026-12-18T12:00:01.000Z", now));

// The store keeps the expiry, and a new key replaces it.
const store = new SqliteStore(":memory:");
const agent: AgentRecord = { id: "looper", name: "Looper", description: "", runtime: "mcp", access: { mailboxes: ["inbox"], calendar: true, contacts: true }, keyHint: "am_…", createdAt: now.toISOString(), keyExpiresAt: "2027-03-18T12:00:00.000Z" };
store.insertAgent(agent, "hash1");
check("the store keeps a key's expiry", store.getAgent("looper")?.keyExpiresAt === agent.keyExpiresAt);
store.updateAgent("looper", { keyHash: "hash2", keyHint: "am_…", keyExpiresAt: null });
check("a new key brings its own expiry (never)", store.getAgent("looper")?.keyExpiresAt === undefined);
store.updateAgent("looper", { name: "Looper 2" });
check("renaming leaves the expiry alone", store.getAgent("looper")?.keyExpiresAt === undefined && store.getAgent("looper")?.name === "Looper 2");

// Proposals: a rolling hour per agent, counted in the database.
const mock = new MockJmapProvider(store);
let clock = now.getTime();
const pipeline = new ActionPipeline({ mail: mock, calendar: mock, contacts: mock, meetings: new JitsiLinkProvider(() => "x"), store, owner: { id: "owner", name: "Owner", email: "owner@example.org" },
  agents: () => [store.getAgent("looper")!], now: () => new Date(clock), newId: p => p + "_" + randomUUID().slice(0, 8) });
const propose = () => pipeline.propose("looper", { type: "send", to: [{ email: "someone@example.net" }], subject: "Hi", body: "Hello" });
for (let i = 0; i < PROPOSALS_PER_HOUR; i++) { await propose(); clock += 1000; }
check(PROPOSALS_PER_HOUR + " proposals in an hour are accepted", store.countProposalsSince("looper", new Date(now.getTime() - 1).toISOString()) === PROPOSALS_PER_HOUR);
let refused: unknown = null;
try { await propose(); } catch (e) { refused = e; }
check("one more is refused as a rate limit", refused instanceof RateLimitError && refused.retryAfter > 0 && refused.retryAfter <= 3600, refused instanceof RateLimitError ? refused.retryAfter + "s" : String(refused));
check("the refused proposal isn't stored", store.listProposals({ agentId: "looper" }).length === PROPOSALS_PER_HOUR);
try { await propose(); } catch { /* refused again */ }
check("hitting the limit is audited once, not on every try", store.listAudit({ limit: 500 }).filter(a => a.action === "agent.limited").length === 1);
clock = now.getTime() + 3_600_000 + 1000;
let later: unknown = null;
try { await propose(); } catch (e) { later = e; }
check("an hour after the first, proposals are accepted again", later === null, String(later));
// Calls made at the same moment: each is counted before any has stored its proposal, and they must not all get through.
clock += 2 * 3_600_000;
const burst = await Promise.allSettled(Array.from({ length: 120 }, () => propose()));
const accepted = burst.filter(b => b.status === "fulfilled").length;
check("120 proposals at the same moment: " + PROPOSALS_PER_HOUR + " are accepted, the rest refused", accepted === PROPOSALS_PER_HOUR && burst.every(b => b.status === "fulfilled" || b.reason instanceof RateLimitError), accepted + " accepted");

// An agent's own reads must not push a proposal's trail out of what the owner is shown.
clock += 2 * 3_600_000;
const tracked = await pipeline.propose("looper", { type: "send", threadId: "t-trail", to: [{ email: "someone@example.net" }], subject: "Hi", body: "Hello" });
for (let i = 0; i < 300; i++) store.appendAudit({ at: new Date(clock + i).toISOString(), actor: { kind: "agent", id: "looper" }, action: "tool.called", threadId: "t-trail", summary: "Read thread Hi" });
store.appendAudit({ at: new Date(clock + 400).toISOString(), actor: { kind: "agent", id: "other" }, action: "tool.called", threadId: "t-trail", summary: "Read thread Hi" });
const trail = store.listAudit({ proposalId: tracked.id });
check("a proposal's trail is found by its ID after 300 later reads", trail.length === 1 && trail[0]!.action === "proposal.created", trail.map(a => a.action).join(","));
const history = store.listAudit({ threadId: "t-trail", limit: 50 });
check("a thread's history keeps the proposal and one latest read per agent", history.map(a => a.action + ":" + a.actor.id).join(",") === "tool.called:other,tool.called:looper,proposal.created:looper", history.map(a => a.action + ":" + a.actor.id).join(","));
check("the full log still has every read", store.listAudit({ limit: 1000 }).filter(a => a.threadId === "t-trail" && a.action === "tool.called").length === 301);
check("a limit that isn't a number falls back, and a huge one is capped", store.listAudit({ limit: Number("abc") }).length <= 200 && store.listAudit({ limit: 1e9 }).length <= 1000);

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
