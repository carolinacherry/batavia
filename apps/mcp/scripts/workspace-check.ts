// Checks that agents and photos belong to the workspace, not the mailbox: pnpm --filter @batavia/mcp exec tsx scripts/workspace-check.ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentRecord } from "@batavia/core";
import { SqliteStore } from "@batavia/store";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const dir = mkdtempSync(join(tmpdir(), "batavia-workspace-"));
const ws = join(dir, "workspace.db"), mailA = join(dir, "a.db"), mailB = join(dir, "b.db");
const agent = (id: string): AgentRecord => ({ id, name: id, description: "", runtime: "mcp", access: { mailboxes: ["inbox"], calendar: true, contacts: true }, keyHint: "am_…", createdAt: "2026-12-19T12:00:00.000Z" });
const photo = new Uint8Array([1, 2, 3]);

// A mailbox from before workspaces: agents and photos in its own file.
{ const old = new SqliteStore(mailA); old.insertAgent(agent("claude"), "hash-claude"); old.setPhoto("owner", "image/webp", photo); old.updateAgent("claude", { avatar: { kind: "logo", id: "claude" } }); old.db.close(); }

const a = new SqliteStore(mailA, ws);
check("the first mailbox brings its agents to the new workspace", a.listAgents().map(x => x.id).join() === "claude");
check("...with their avatars and keys", !!a.getAgent("claude")?.avatar && a.agentForKeyHash("hash-claude")?.id === "claude");
check("...and the photos", a.getPhoto("owner")?.data.length === 3);

const b = new SqliteStore(mailB, ws);
check("another mailbox sees the same agents", b.listAgents().map(x => x.id).join() === "claude");
check("...and their keys still work", b.agentForKeyHash("hash-claude")?.id === "claude");
check("...and the photos", b.getPhoto("owner")?.mime === "image/webp");
b.insertAgent(agent("hermes"), "hash-hermes");
b.updateAgent("claude", { name: "Claude Code" });
check("an agent added from one mailbox shows in the other", a.listAgents().map(x => x.id).join() === "claude,hermes");
check("a rename too", a.getAgent("claude")?.name === "Claude Code");
b.deletePhoto("owner");
check("a removed photo is gone for both", a.getPhoto("owner") === null);

// Mailbox records stay per mailbox.
a.set("signature", "from a");
check("mailbox settings stay with their mailbox", b.get("signature") === null && a.get("signature") === "from a");

// The copy happens once: a later stray row in a mailbox file is not pulled in again.
a.db.prepare("INSERT INTO main.agents (id, name, description, runtime, access, key_hash, key_hint, created_at) VALUES ('stale', 'Stale', '', 'mcp', '{}', 'hash-stale', 'x', '2026-12-19')").run();
const again = new SqliteStore(mailA, ws);
check("reopening doesn't copy again", !again.getAgent("stale") && again.listAgents().length === 2);

// Without a workspace (demo, checks) nothing changes.
const solo = new SqliteStore(join(dir, "solo.db"));
solo.insertAgent(agent("demo"), "hash-demo");
check("without a workspace, agents stay in the mailbox file", solo.listAgents().map(x => x.id).join() === "demo" && !a.getAgent("demo"));

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
