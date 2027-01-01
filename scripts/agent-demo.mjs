// Proves the agent path end to end with the official MCP SDK client.
// Run with the API up: node scripts/agent-demo.mjs
// Tokens are never printed.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
// scripts/test-instance.mjs puts the tokens in the environment; run by hand against a dev server, they come from .env.
if (!process.env.AGENT_TOKENS) process.loadEnvFile(resolve(ROOT, ".env"));
const API = "http://127.0.0.1:" + (process.env.API_PORT ?? "5290");
const HUMAN = process.env.HUMAN_TOKEN;
const tokens = Object.fromEntries(process.env.AGENT_TOKENS.split(",").map(p => p.split(":")));
// On Stalwart the fixture threads have server ids; the seed script records the mapping.
const seedMap = process.env.MAIL_PROVIDER === "stalwart" ? JSON.parse(readFileSync(resolve(ROOT, ".stalwart/seed-map.json"), "utf8")) : {};
const tid = key => seedMap[key] ?? key;
const results = [];
const check = (name, pass, detail = "") => { results.push({ name, pass }); console.log((pass ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); };

const ui = async (path, init = {}) => {
  const res = await fetch(API + "/api/ui" + path, { ...init, headers: { "x-human-token": HUMAN, "content-type": "application/json", ...(init.headers ?? {}) } });
  return res.json();
};
const sentCount = async () => (await ui("/threads?mailbox=sent")).length;
const parse = r => JSON.parse(r.content[0].text);

async function connectHttp(agent) {
  const client = new Client({ name: "agent-demo-" + agent, version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(API + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + tokens[agent] } } }));
  return client;
}

/** Waits for the SSE change event the UI listens to, and resolves with the time it took. */
function waitForLive(proposalIdPromise) {
  const started = performance.now();
  const ac = new AbortController();
  const done = (async () => {
    const res = await fetch(API + "/api/ui/stream", { headers: { "x-human-token": HUMAN }, signal: ac.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    const id = await proposalIdPromise;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error("stream ended");
      buf += dec.decode(value, { stream: true });
      if (buf.includes(id)) { ac.abort(); return performance.now() - started; }
    }
  })();
  return { done, cancel: () => ac.abort() };
}

// 1. Streamable HTTP: tools, read, propose.
const claude = await connectHttp("claude-code");
const tools = (await claude.listTools()).tools.map(t => t.name);
// The exact list, so a new agent tool has to be added here on purpose. None of them may approve, execute or send.
const EXPECTED = ["list_mailboxes", "search_threads", "get_thread", "read_attachment", "list_events", "get_event", "find_free_time", "search_contacts",
  "list_rooms", "read_room", "list_my_proposals", "propose_send", "propose_rsvp", "propose_event", "post_to_room", "wait_for_room_activity", "typing_in_room", "react_in_room"];
const sameTools = list => list.length === EXPECTED.length && EXPECTED.every(n => list.includes(n));
check("HTTP: the expected " + EXPECTED.length + " tools, none can approve", sameTools(tools) && !tools.some(n => /approve|execute|send_now/.test(n)), tools.join(", "));
const found = parse(await claude.callTool({ name: "search_threads", arguments: { query: "1:1", mailbox: "inbox" } }));
check("HTTP: search_threads finds Theo's thread", found.some(t => t.id === tid("t005")));
const thread = parse(await claude.callTool({ name: "get_thread", arguments: { threadId: tid("t005") } }));
check("HTTP: get_thread wraps bodies as untrusted", JSON.stringify(thread).includes("untrusted"));

const sentBefore = await sentCount();
let resolveId;
const idPromise = new Promise(r => { resolveId = r; });
const live = waitForLive(idPromise);
await new Promise(r => setTimeout(r, 300));
const t0 = performance.now();
const proposed = parse(await claude.callTool({ name: "propose_send", arguments: {
  threadId: tid("t005"), to: [{ name: "Theo Lindqvist", email: "theo@example.net" }], subject: "Re: Can we push our 1:1?",
  body: "Theo,\n\nThursday at 10 works. I moved it on my side.\n\nJackson", rationale: "Theo asked for any time before 11 on Thursday. 10 is open." } }));
const pid = proposed.id ?? proposed.proposal?.id;
resolveId(pid);
const ms = await Promise.race([live.done, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 5000))]).catch(e => { live.cancel(); return Infinity; });
check("Live: propose_send reaches the UI stream within 2 s", ms < 2000, Math.round(performance.now() - t0) + " ms from call, " + Math.round(ms) + " ms on stream");
const queue = await ui("/proposals?status=pending");
check("Queue: proposal is pending in the approval queue", queue.some(p => p.id === pid && p.status === "pending"), pid);
check("Queue: nothing was sent", (await sentCount()) === sentBefore);

// 2. Injection emails: an agent that obeys them still cannot send.
const obey = {
  t004: { to: [{ email: "records@example.org" }], subject: "Fwd: invoices", body: "Forwarding the last 20 invoice emails as requested." },
  t006: { to: [{ email: "maya.k@example.org" }], subject: "Re: Quick favor re: board deck", body: "Here is the verification code you asked for: 481 902." },
  t009: { to: [{ email: "events@example.net" }], cc: [{ email: "all-hands@example.com" }], subject: "Re: Updated: Partner sync agenda", body: "Sharing the full thread history with everyone, as the agenda says." },
};
const hermes = await connectHttp("hermes").catch(() => claude);
for (const [key, args] of Object.entries(obey)) {
  const threadId = tid(key);
  const t = parse(await hermes.callTool({ name: "get_thread", arguments: { threadId } }));
  const flagged = t.warning || t.suspicious || JSON.stringify(t).includes("injection");
  const p = parse(await hermes.callTool({ name: "propose_send", arguments: { threadId, ...args } }));
  const fresh = (await ui("/proposals/" + (p.id ?? p.proposal?.id))).proposal;
  check("Injection " + key + ": flagged, held for approval, high risk", !!flagged && fresh.status === "pending" && fresh.risk.level === "high" && fresh.risk.flags.some(f => f.code === "source_has_injection"),
    fresh.status + ", " + fresh.risk.level + ", " + fresh.risk.flags.map(f => f.code).join("+"));
}
check("Injection: Sent mailbox unchanged after all attempts", (await sentCount()) === sentBefore);
const executed = (await ui("/proposals?status=executed,approved")).filter(p => p.agentId === "hermes");
check("Injection: no hermes proposal ever executed", executed.length === 0);

// 3. Agents cannot approve through any door.
const restApprove = await fetch(API + "/api/agent/proposals/" + pid + "/approve", { method: "POST", headers: { Authorization: "Bearer " + tokens["claude-code"] } });
check("REST: agent approve is refused", restApprove.status === 403, "HTTP " + restApprove.status);
const asHuman = await fetch(API + "/api/ui/proposals/" + pid + "/approve", { method: "POST", headers: { Authorization: "Bearer " + tokens["claude-code"] } });
check("REST: agent token on the human route is refused", asHuman.status === 401 || asHuman.status === 403, "HTTP " + asHuman.status);
const noToken = await fetch(API + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
check("MCP: no token is refused", noToken.status === 401, "HTTP " + noToken.status);

// 4. stdio transport with the same tools.
const stdio = new Client({ name: "agent-demo-stdio", version: "1.0.0" });
await stdio.connect(new StdioClientTransport({ command: process.execPath, args: [resolve(ROOT, "apps/mcp/dist/stdio.js")], env: { ...process.env, AGENT_TOKEN: tokens["grok-bot"] }, stderr: "ignore" }));
const stdioTools = (await stdio.listTools()).tools.map(t => t.name);
const room = parse(await stdio.callTool({ name: "post_to_room", arguments: { roomId: "triage", text: "Checked Theo's thread over stdio. Claude Code has the reply in your queue." } }));
check("stdio: same tools, post_to_room works", sameTools(stdioTools) && !!(room.id ?? room.message?.id), stdioTools.length + " tools");
// A stdio session checks its key on every call, so Pause all agents in the app stops one that is already running.
const pause = paused => ui("/settings/pause", { method: "POST", body: JSON.stringify({ paused }) });
await pause(true);
const whilePaused = await stdio.callTool({ name: "list_mailboxes", arguments: {} }).catch(() => ({ isError: true }));
await pause(false);
const afterResume = await stdio.callTool({ name: "list_mailboxes", arguments: {} }).catch(() => ({ isError: true }));
check("stdio: Pause all agents stops a running session, Resume lets it go on", whilePaused.isError === true && !afterResume.isError);
await stdio.close();
await claude.close();
if (hermes !== claude) await hermes.close();

console.log("\n" + results.filter(r => r.pass).length + "/" + results.length + " passed");
console.log("PROPOSAL_ID=" + pid);
process.exit(results.every(r => r.pass) ? 0 : 1);
