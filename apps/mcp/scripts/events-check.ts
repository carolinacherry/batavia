// Checks the events table behind live updates: pnpm --filter @batavia/mcp exec tsx scripts/events-check.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteStore } from "@batavia/store";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const file = join(mkdtempSync(join(tmpdir(), "batavia-events-")), "mail.db");
const store = new SqliteStore(file);
const at = "2026-12-19T12:00:00.000Z";

check("a new store has no events yet", store.version() === 0 && store.eventsSince(0).events.length === 0);
store.upsertRoom({ id: "triage", name: "Triage", topic: "", memberIds: ["owner"] });
store.insertRoomMessage({ id: "m1", roomId: "triage", author: { kind: "human", id: "owner" }, text: "Hi", createdAt: at });
store.snooze("t42", at);
store.set("signature", "<p>D</p>");
store.appendAudit({ at, actor: { kind: "human", id: "owner" }, action: "mail.archived", threadId: "t42", summary: "Archived" });
const all = store.eventsSince(0).events;
check("each change writes one event, in order, numbered", all.map(e => e.seq).join() === "1,2,3,4,5" && store.version() === 5);
check("each says what changed and which one", all.map(e => e.kind + ":" + e.subject).join() === "room:triage,room:triage,mail:t42,setting:signature,audit:t42", all.map(e => e.kind + ":" + e.subject).join());
check("a reader picks up after the last event it saw", store.eventsSince(3).events.map(e => e.seq).join() === "4,5" && !store.eventsSince(3).gap);
check("a reader that is up to date gets nothing", store.eventsSince(5).events.length === 0 && !store.eventsSince(5).gap);
check("more than fits in one batch counts as a gap", store.eventsSince(0, 2).gap);

// Events older than a week are trimmed on start; a reader from before them must reload everything.
store.db.prepare("UPDATE events SET at = ? WHERE seq <= 3").run("2026-12-01T00:00:00.000Z");
store.db.close();
const later = new SqliteStore(file);
check("events older than a week are trimmed on start", later.eventsSince(0).events.map(e => e.seq).join() === "4,5");
check("numbers keep growing after a trim", (later.set("x", "1"), later.version() === 6));
check("a reader whose last event was trimmed is told to reload everything", later.eventsSince(1).gap);
check("a reader just past the trim isn't", !later.eventsSince(3).gap);

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
