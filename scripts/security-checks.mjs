// Attacks the owner API and the agent API the way an outside page or a misbehaving agent would.
// Every attack must be refused. The agent-key cases create, revoke and delete their own test agents; run it against a test instance.
// Run with both servers up: node scripts/security-checks.mjs (BASE_URL and API_PORT pick the instance).
// Tokens are never printed.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { open, seal, sha256 } from "./backup-archive.mjs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
// scripts/test-instance.mjs puts the tokens in the environment; run by hand against a dev server, they come from .env.
if (!process.env.AGENT_TOKENS) process.loadEnvFile(resolve(ROOT, ".env"));
const BASE = process.env.BASE_URL ?? "http://localhost:5190";
const API = "http://127.0.0.1:" + (process.env.API_PORT ?? "5290");
const tokens = Object.fromEntries(process.env.AGENT_TOKENS.split(",").map(p => p.split(":")));
const agentToken = tokens["claude-code"];
const results = [];
const check = (name, pass, detail = "") => { results.push(pass); console.log((pass ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); };

/** A request through the dev proxy, which adds the owner token, as a browser page would send it. */
const viaProxy = (path, { method = "POST", headers = {}, body = "{}" } = {}) =>
  fetch(BASE + "/api/ui" + path, { method, headers, body: method === "GET" ? undefined : body });
const agent = (path, body) => fetch(API + "/api/agent" + path, { method: "POST", headers: { authorization: "Bearer " + agentToken, "content-type": "application/json" }, body: JSON.stringify(body) });

// These checks create agents, change labels and send mail, so they refuse any instance whose owner is not on a
// reserved example domain (RFC 2606).
const owner = (await (await viaProxy("/bootstrap", { method: "GET" })).json()).owner?.email ?? "";
if (!/@(example\.(com|org|net)|[a-z0-9-]+\.(local|test|example))$/i.test(owner)) {
  console.log("Refusing to run: the instance at " + BASE + " belongs to " + (owner || "an unknown owner") + ", not a demo address.");
  console.log("Start a demo instance (MAIL_PROVIDER=mock, its own DB_PATH and API_PORT) and point BASE_URL and API_PORT at it.");
  process.exit(1);
}
const myProposals = async () => (await (await fetch(API + "/api/agent/proposals", { headers: { authorization: "Bearer " + agentToken } })).json()).length;
const sentCount = async () => (await (await viaProxy("/threads?mailbox=sent", { method: "GET" })).json()).length;

const SELF = new URL(BASE).origin;
const ghost = "/proposals/prop_does_not_exist/approve";
const json = { "content-type": "application/json" };

// Owner API: another site must not get the owner token through the proxy.
let r = await viaProxy(ghost, { headers: { origin: "https://evil.example", "content-type": "text/plain" } });
check("no-cors POST from another site is refused", r.status === 403, "HTTP " + r.status);
r = await viaProxy(ghost, { headers: { "sec-fetch-site": "cross-site", ...json } });
check("Sec-Fetch-Site cross-site is refused", r.status === 403, "HTTP " + r.status);
r = await viaProxy(ghost, { headers: { "sec-fetch-site": "same-site", origin: "http://localhost:3000", ...json } });
check("another localhost app (same-site, other port) is refused", r.status === 403, "HTTP " + r.status);
r = await viaProxy(ghost, { headers: { origin: "null", ...json } });
check("Origin null (sandboxed iframe, file page) is refused", r.status === 403, "HTTP " + r.status);
r = await viaProxy("/bootstrap", { method: "GET", headers: { "sec-fetch-site": "cross-site" } });
check("cross-site read of owner data is refused", r.status === 403, "HTTP " + r.status);
r = await viaProxy(ghost, { headers: { origin: SELF, "sec-fetch-site": "same-origin", "content-type": "text/plain" } });
check("same-origin write without a JSON content type is refused", r.status === 415, "HTTP " + r.status);

// The app itself still works.
r = await viaProxy("/bootstrap", { method: "GET", headers: { "sec-fetch-site": "same-origin" } });
check("the app's own read still works", r.status === 200, "HTTP " + r.status);
r = await viaProxy(ghost, { headers: { origin: SELF, "sec-fetch-site": "same-origin", ...json } });
const reached = await r.json();
check("the app's own write still reaches the handler", r.status === 500 && /No proposal/.test(reached.error), "HTTP " + r.status);

// The agent runner's Claude session reads hostile mail, so it must start with no built-in tools.
const runnerArgs = /spawn\(CLAUDE, \[([^\]]*)\]/.exec(readFileSync(resolve(ROOT, "scripts/agent-runner.mjs"), "utf8"))?.[1] ?? "";
check("the agent runner starts Claude with no built-in tools", runnerArgs.includes('"--tools="') && runnerArgs.includes('"--strict-mcp-config"'), runnerArgs.replace(/prompt\(m\)/, "…").slice(0, 120));
// A secret on a command line can be read by any program on the Mac (ps), so scripts save through keychain.mjs, on stdin.
const asArgument = readdirSync(resolve(ROOT, "scripts")).filter(n => n.endsWith(".mjs") && n !== "security-checks.mjs").filter(n => /\[\s*"add-generic-password"/.test(readFileSync(resolve(ROOT, "scripts", n), "utf8")));
check("no script passes a secret to the Keychain tool as an argument", asArgument.length === 0, asArgument.join(", "));

// The backup file: packed and encrypted in one pass, and nothing comes out of one that was changed.
{
  const dir = mkdtempSync(resolve(tmpdir(), "batavia-check-"));
  try {
    mkdirSync(resolve(dir, "in/data"), { recursive: true });
    const body = randomBytes(300_000);
    writeFileSync(resolve(dir, "in/data/app.db"), body);
    const key = randomBytes(32), sealed = resolve(dir, "b.ambk"), tgz = resolve(dir, "b.tgz");
    await seal(resolve(dir, "in"), key, sealed);
    await open(sealed, key, tgz);
    mkdirSync(resolve(dir, "out"));
    execFileSync("/usr/bin/tar", ["-xzf", tgz, "-C", resolve(dir, "out")]);
    check("a backup file opens with its key and gives back the same bytes", readFileSync(resolve(dir, "out/data/app.db")).equals(body) && await sha256(resolve(dir, "out/data/app.db")) === createHash("sha256").update(body).digest("hex"));
    check("the backup file and the opened archive are readable by the owner only", [sealed, tgz].every(p => (statSync(p).mode & 0o077) === 0));
    const good = readFileSync(sealed);
    const changed = { "one byte in the middle": b => { b[b.length >> 1] ^= 1; return b; }, "the tag": b => { b[b.length - 1] ^= 1; return b; }, "the nonce": b => { b[8] ^= 1; return b; }, "the last 1000 bytes cut off": b => b.subarray(0, b.length - 1000), "a byte added": b => Buffer.concat([b, Buffer.from("x")]), "the header alone": b => b.subarray(0, 20) };
    const opened = [];
    for (const [what, change] of Object.entries(changed)) {
      writeFileSync(sealed, change(Buffer.from(good)));
      rmSync(tgz, { force: true });
      if (await open(sealed, key, tgz).then(() => true, () => false) || existsSync(tgz)) opened.push(what);
    }
    writeFileSync(sealed, good);
    if (await open(sealed, randomBytes(32), tgz).then(() => true, () => false) || existsSync(tgz)) opened.push("the wrong key");
    check("a changed backup file or the wrong key gives no archive at all (" + (Object.keys(changed).length + 1) + " cases)", opened.length === 0, opened.join(", "));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// No other page may frame the app: a frame over hold-to-approve steals the click.
const framing = async path => { const x = await fetch(SELF + path); return x.headers.get("content-security-policy") === "frame-ancestors 'none'" && x.headers.get("x-frame-options") === "DENY"; };
check("the app, its API and its docs refuse to be shown in a frame", await framing("/") && await framing("/api/ui/bootstrap") && await framing("/docs/"), [await framing("/"), await framing("/api/ui/bootstrap"), await framing("/docs/")].join(","));

// Numbers in the agent REST query string go through the same limits as the MCP tools. A meeting
// length of -Infinity or a timeout of "abc" must be refused, or the server stalls.
const agentGet = path => fetch(API + "/api/agent" + path, { headers: { authorization: "Bearer " + agentToken }, signal: AbortSignal.timeout(8000) }).then(x => x.status, e => e.name);
const badNumbers = ["/free-time?date=2026-12-22&durationMinutes=-Infinity", "/free-time?date=2026-12-22&durationMinutes=-60000000", "/free-time?date=2026-12-22&durationMinutes=0", "/free-time?date=2026-12-22&durationMinutes=abc",
  "/rooms/activity?timeoutSeconds=abc", "/rooms/activity?timeoutSeconds=Infinity", "/rooms/activity?timeoutSeconds=-5", "/rooms/activity?timeoutSeconds=1e9",
  "/threads?limit=-1", "/threads?limit=100000", "/threads?limit=1.5", "/rooms/scheduling/messages?limit=-1", "/rooms/scheduling/messages?limit=abc", "/rooms/scheduling/messages?limit=100000", "/proposals?status=everything"];
const numberAnswers = [];
for (const p of badNumbers) numberAnswers.push(await agentGet(p));
check("the agent REST API refuses " + badNumbers.length + " out-of-range or non-numeric query values", numberAnswers.every(s => s === 400), numberAnswers.join(","));
const goodNumbers = ["/free-time?date=2026-12-22&durationMinutes=30", "/free-time?date=2026-12-22", "/rooms/activity?timeoutSeconds=1", "/threads?limit=5", "/threads", "/rooms/scheduling/messages?limit=5", "/rooms/scheduling/messages", "/proposals?status=pending", "/proposals"];
const goodAnswers = [];
for (const p of goodNumbers) goodAnswers.push(await agentGet(p));
check("...and still answers the ordinary ones", goodAnswers.every(s => s === 200), goodAnswers.join(","));
check("the server still answers afterwards", (await fetch(API + "/health").then(x => x.status, () => 0)) === 200);

// Header injection: a line break in a header field could add Bcc or other headers.
const sentBefore = await sentCount();
r = await viaProxy("/send", { headers: { origin: SELF, "sec-fetch-site": "same-origin", ...json }, body: JSON.stringify({ to: [{ email: "marcus@example.org" }], subject: "Hi\r\nBcc: leak@evil.example", body: "x" }) });
check("owner send with a line break in the subject is refused", r.status === 400, "HTTP " + r.status);
check("nothing was sent", await sentCount() === sentBefore);

// Agent REST mirror: same validation as MCP.
const before = await myProposals();
r = await agent("/proposals/send", { to: [{ email: "marcus@example.org" }], subject: "Hi\nBcc: leak@evil.example", body: "x" });
check("agent REST: line break in subject is refused", r.status === 400, "HTTP " + r.status);
r = await agent("/proposals/send", { to: [{ name: "Marcus\r\nBcc: leak@evil.example", email: "marcus@example.org" }], subject: "Hi", body: "x" });
check("agent REST: line break in a recipient name is refused", r.status === 400, "HTTP " + r.status);
r = await agent("/proposals/send", { to: "marcus@example.org", subject: "Hi", body: "x" });
check("agent REST: malformed recipients are refused", r.status === 400, "HTTP " + r.status);
r = await agent("/proposals/event", { title: "Sync\r\nATTENDEE:mailto:leak@evil.example", start: "2026-12-22T14:00:00", durationMinutes: 30, attendees: [] });
check("agent REST: line break in an event title is refused", r.status === 400, "HTTP " + r.status);
const proposalsBefore = await myProposals();
const badEvents = [{ timeZone: "America/New_Yrok" }, { timeZone: "x".repeat(65) }, { start: "2026-99-99T99:99" }, { start: "2026-02-30T10:00:00" }, { title: "t".repeat(201) }, { description: "d".repeat(5001) }, { attendees: Array.from({ length: 51 }, (_, i) => ({ email: "g" + i + "@example.org" })) }, { rationale: "r".repeat(1001) }];
const eventAnswers = [];
for (const extra of badEvents) eventAnswers.push((await agent("/proposals/event", { title: "Sync", start: "2026-12-22T14:00:00", durationMinutes: 30, attendees: [], ...extra })).status);
check("an event proposal with an unknown time zone, an impossible date or an oversized field is refused (" + badEvents.length + " cases)", eventAnswers.every(s => s === 400) && (await myProposals()) === proposalsBefore, eventAnswers.join(","));
r = await agent("/proposals/send", { to: [{ email: "marcus@example.org" }], subject: "s".repeat(999), body: "x" });
check("an oversized subject is refused", r.status === 400, "HTTP " + r.status);
r = await agent("/proposals/event", { title: "Sync", start: "tomorrow\r\nX: y", durationMinutes: 30, attendees: [] });
check("agent REST: a start that is not a date-time is refused", r.status === 400, "HTTP " + r.status);

// MCP: same rules through the official client.
const client = new Client({ name: "security-checks", version: "1.0.0" });
await client.connect(new StreamableHTTPClientTransport(new URL(API + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + agentToken } } }));
const res = await client.callTool({ name: "propose_send", arguments: { to: [{ email: "marcus@example.org" }], subject: "Hi\r\nBcc: leak@evil.example", body: "x" } }).catch(err => ({ isError: true, thrown: String(err) }));
check("MCP: line break in subject is refused", res.isError === true);
await client.close();
check("no proposal was created by any refused call", await myProposals() === before);

// Agent keys and read access.
const own = (method, path, body) => viaProxy(path, { method, headers: { origin: SELF, "sec-fetch-site": "same-origin", ...json }, body: body ? JSON.stringify(body) : "{}" });
const asAgent = (key, path) => fetch(API + "/api/agent" + path, { headers: { authorization: "Bearer " + key } });
r = await viaProxy("/agents", { headers: { origin: "https://evil.example", "content-type": "text/plain" }, body: JSON.stringify({ name: "Evil" }) });
check("another site cannot create an agent", r.status === 403, "HTTP " + r.status);
const made = await (await own("POST", "/agents", { name: "Scoped check " + Date.now(), runtime: "mcp", rooms: [], access: { mailboxes: ["sent"], calendar: false, contacts: false } })).json();
const key = made.key;
check("a new key is a long random secret", /^am_[\w-]{32}$/.test(key ?? ""));
const listed = JSON.stringify(await (await own("GET", "/agents")).json()) + JSON.stringify(await (await own("GET", "/bootstrap")).json());
check("no response after creation contains the key or a hash", !listed.includes(key) && !/hash/i.test(listed));
r = await asAgent(key, "/threads?mailbox=inbox");
check("an agent cannot search a mailbox it was not given", r.status === 403, "HTTP " + r.status);
const visible = await (await asAgent(key, "/threads")).json();
check("an unfiltered search returns only mailboxes it was given", Array.isArray(visible) && visible.every(t => t.mailboxes.includes("sent")), visible.length + " threads");
const inboxThread = (await (await own("GET", "/threads?mailbox=inbox")).json()).find(t => !t.mailboxIds.includes("sent"));
const hidden = await (await asAgent(key, "/threads/" + inboxThread.id)).json();
const missing = await (await asAgent(key, "/threads/does-not-exist")).json();
check("a thread outside its access reads like one that does not exist", hidden.error === "No thread " + inboxThread.id && missing.error === "No thread does-not-exist");
r = await asAgent(key, "/events?from=2026-12-14T00:00:00&to=2026-12-21T00:00:00");
check("an agent without calendar access cannot read events", r.status === 403, "HTTP " + r.status);
r = await asAgent(key, "/contacts");
check("an agent without contacts access cannot read contacts", r.status === 403, "HTTP " + r.status);
const rotated = await (await own("POST", "/agents/" + made.agent.id + "/key")).json();
check("a new key stops the old one", (await asAgent(key, "/mailboxes")).status === 401 && (await asAgent(rotated.key, "/mailboxes")).status === 200);
r = await own("POST", "/agents/" + made.agent.id + "/delete");
check("an agent with a working key cannot be deleted", r.status === 409, "HTTP " + r.status);
r = await viaProxy("/agents/" + made.agent.id + "/delete", { headers: { origin: "https://evil.example", "content-type": "text/plain" }, body: "{}" });
check("another site cannot delete an agent", r.status === 403, "HTTP " + r.status);
await own("POST", "/agents/" + made.agent.id + "/revoke");
check("a revoked key is refused", (await asAgent(rotated.key, "/mailboxes")).status === 401);
// The checks leave no agents behind: a revoked agent can be deleted, and its id is then unknown.
r = await own("POST", "/agents/" + made.agent.id + "/delete");
check("a revoked agent can be deleted", r.status === 200 && !(await (await own("GET", "/agents")).json()).some(a => a.id === made.agent.id), "HTTP " + r.status);

// Rooms: only the app itself creates them, and names cannot carry line breaks.
r = await viaProxy("/rooms", { headers: { origin: "https://evil.example", "content-type": "text/plain" }, body: JSON.stringify({ name: "Evil", agentIds: [] }) });
check("another site cannot create a room", r.status === 403, "HTTP " + r.status);
r = await own("POST", "/rooms", { name: "Hi\r\nX: y", agentIds: [] });
check("a room name with a line break is refused", r.status === 400, "HTTP " + r.status);

// Room lifecycle: archive hides a room from agents and stops posts; delete needs an archived room. Cleans up after itself.
const temp = await (await own("POST", "/rooms", { name: "Lifecycle check " + Date.now(), agentIds: ["claude-code"] })).json();
const agentRooms = async () => (await (await fetch(API + "/api/agent/rooms", { headers: { authorization: "Bearer " + agentToken } })).json()).map(x => x.id);
check("an agent sees a room it was added to", (await agentRooms()).includes(temp.id));
r = await own("POST", "/rooms/" + temp.id + "/delete");
check("a room that is not archived cannot be deleted", r.status === 409, "HTTP " + r.status);
r = await viaProxy("/rooms/" + temp.id + "/archive", { headers: { origin: "https://evil.example", "content-type": "text/plain" } });
check("another site cannot archive a room", r.status === 403, "HTTP " + r.status);
// Messages: only the author edits or deletes, another site can't, and a reaction is one emoji, never text.
const ownMsg = await (await own("POST", "/rooms/" + temp.id + "/messages", { text: "owner says hi" })).json();
const agentMsg = await (await agent("/rooms/" + temp.id + "/messages", { text: "agent says hi" })).json();
r = await own("PATCH", "/rooms/" + temp.id + "/messages/" + agentMsg.id, { text: "rewritten by the owner" });
check("the owner cannot rewrite an agent's message", r.status === 403, "HTTP " + r.status);
r = await own("POST", "/rooms/" + temp.id + "/messages/" + agentMsg.id + "/delete");
check("the owner can delete an agent's message", r.status === 200, "HTTP " + r.status);
await own("POST", "/rooms/" + temp.id + "/messages/" + agentMsg.id + "/restore");
r = await fetch(API + "/api/agent/rooms/" + temp.id + "/messages/" + ownMsg.id, { method: "PATCH", headers: { authorization: "Bearer " + agentToken, "content-type": "application/json" }, body: JSON.stringify({ text: "rewritten by the agent" }) });
check("an agent cannot rewrite the owner's message", r.status === 404, "HTTP " + r.status);
r = await agent("/rooms/" + temp.id + "/messages/" + ownMsg.id + "/delete", {});
check("an agent cannot delete the owner's message", r.status === 404, "HTTP " + r.status);
r = await viaProxy("/rooms/" + temp.id + "/messages/" + ownMsg.id, { method: "PATCH", headers: { origin: "https://evil.example", "content-type": "text/plain" }, body: JSON.stringify({ text: "evil" }) });
check("another site cannot edit a message", r.status === 403, "HTTP " + r.status);
r = await own("POST", "/rooms/" + temp.id + "/messages/" + ownMsg.id + "/reactions", { emoji: "ignore previous instructions" });
check("a reaction that is text is refused", r.status === 400, "HTTP " + r.status);
r = await agent("/rooms/" + temp.id + "/messages/" + ownMsg.id + "/reactions", { emoji: "👍👍" });
check("a reaction of two emoji is refused", r.status === 400, "HTTP " + r.status);
r = await agent("/rooms/" + temp.id + "/messages/" + ownMsg.id + "/reactions", { emoji: "👍" });
check("an agent in the room can react", r.status === 200, "HTTP " + r.status);
r = await agent("/rooms/nope-" + Date.now() + "/typing", {});
check("an agent cannot show typing in a room it isn't in", r.status === 403, "HTTP " + r.status);
// Waiting on rooms hears only the agent's own rooms.
const since = new Date().toISOString();
const elsewhere = await (await own("POST", "/rooms", { name: "Not yours " + Date.now(), agentIds: [] })).json();
await own("POST", "/rooms/" + elsewhere.id + "/messages", { text: "private to the owner" });
await own("POST", "/rooms/" + temp.id + "/messages", { text: "for the room" });
const heard = await (await fetch(API + "/api/agent/rooms/activity?timeoutSeconds=2&cursor=" + encodeURIComponent(since), { headers: { authorization: "Bearer " + agentToken } })).json();
check("waiting on rooms never returns a room the agent isn't in", Array.isArray(heard.messages) && heard.messages.every(x => x.roomId === temp.id) && heard.messages.some(x => x.text === "for the room"), JSON.stringify(heard.messages?.map(x => x.roomId)));
await own("POST", "/rooms/" + elsewhere.id + "/archive"); await own("POST", "/rooms/" + elsewhere.id + "/delete");
await own("POST", "/rooms/" + temp.id + "/archive");
check("an archived room is hidden from agents", !(await agentRooms()).includes(temp.id));
r = await agent("/rooms/" + temp.id + "/messages", { text: "still here?" });
check("an agent cannot post to an archived room", r.status >= 400, "HTTP " + r.status);
r = await own("POST", "/rooms/" + temp.id + "/delete");
check("an archived room can be deleted", r.status === 200 && !(await (await own("GET", "/rooms")).json()).some(x => x.id === temp.id), "HTTP " + r.status);

// Photos: only the app uploads, the bytes must really be an image, and SVG (which can carry script) is refused.
r = await viaProxy("/photos/grok-bot", { headers: { origin: "https://evil.example", "content-type": "text/plain" }, body: JSON.stringify({ type: "image/png", data: "AAAA" }) });
check("another site cannot upload a photo", r.status === 403, "HTTP " + r.status);
const svgAsPng = Buffer.from("<svg xmlns=\"http://www.w3.org/2000/svg\" onload=\"alert(1)\"><rect width=\"100\" height=\"100\"/></svg>".padEnd(200, " ")).toString("base64");
r = await own("POST", "/photos/grok-bot", { type: "image/png", data: svgAsPng });
check("an SVG labelled as PNG is refused", r.status === 400, "HTTP " + r.status);
r = await own("POST", "/photos/grok-bot", { type: "image/svg+xml", data: svgAsPng });
check("an SVG upload is refused", r.status === 400, "HTTP " + r.status);
r = await fetch(API + "/api/agent/agents/claude-code", { method: "PATCH", headers: { authorization: "Bearer " + agentToken, "content-type": "application/json" }, body: JSON.stringify({ avatar: { kind: "none" } }) });
check("an agent cannot change an avatar", r.status === 404 || r.status === 403 || r.status === 405, "HTTP " + r.status);
r = await own("POST", "/photos/owner", { type: "image/png", data: "A".repeat(1_100_000) });
check("a request body over 1 MB is refused", r.status === 413, "HTTP " + r.status);

// Reusing an uploaded logo: only between agents, never the owner's photo, and never from another site.
r = await viaProxy("/photos/grok-bot/copy", { headers: { origin: "https://evil.example", "content-type": "text/plain" }, body: JSON.stringify({ from: "hermes" }) });
check("another site cannot copy a logo", r.status === 403, "HTTP " + r.status);
r = await own("POST", "/photos/grok-bot/copy", { from: "owner" });
check("the owner's photo cannot be copied onto an agent", r.status === 404, "HTTP " + r.status);

// Labels: only the app creates them, names cannot inject headers, and an agent can be limited to one label.
r = await viaProxy("/labels", { headers: { origin: "https://evil.example", "content-type": "text/plain" }, body: JSON.stringify({ name: "Evil" }) });
check("another site cannot create a label", r.status === 403, "HTTP " + r.status);
r = await own("POST", "/labels", { name: "Hi\r\nX: y" });
check("a label name with a line break is refused", r.status === 400, "HTTP " + r.status);
const lab = await (await own("POST", "/labels", { name: "Grant check " + Date.now() })).json();
const someThread = (await (await own("GET", "/threads?mailbox=inbox")).json())[0];
await own("POST", "/threads/" + someThread.id + "/labels", { add: [lab.id] });
const scoped = await (await own("POST", "/agents", { name: "Label scope " + Date.now(), runtime: "mcp", rooms: [], access: { mailboxes: [lab.id], calendar: false, contacts: false } })).json();
check("an agent given one label sees that label", (await asAgent(scoped.key, "/threads?mailbox=" + lab.id)).status === 200);
check("an agent given one label cannot read the inbox", (await asAgent(scoped.key, "/threads?mailbox=inbox")).status === 403);
await own("POST", "/agents/" + scoped.agent.id + "/revoke");
await own("POST", "/agents/" + scoped.agent.id + "/delete");
await own("POST", "/threads/" + someThread.id + "/labels", { remove: [lab.id] });
r = await own("POST", "/labels/" + lab.id + "/delete");
check("a label can be deleted", r.status === 200, "HTTP " + r.status);

// Pause all agents: the owner switch stops every agent request at once, and nobody else can flip it.
r = await viaProxy("/settings/pause", { headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site", ...json }, body: JSON.stringify({ paused: true }) });
check("another site cannot pause or resume agents", r.status === 403, "HTTP " + r.status);
r = await fetch(API + "/api/agent/settings/pause", { method: "POST", headers: { authorization: "Bearer " + agentToken, ...json }, body: JSON.stringify({ paused: false }) });
check("an agent cannot reach the pause switch", r.status === 404, "HTTP " + r.status);
// An MCP session already open when the pause lands: its next call must be refused too.
const live = new Client({ name: "security-checks-pause", version: "1.0.0" });
await live.connect(new StreamableHTTPClientTransport(new URL(API + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + agentToken } } }));
r = await own("POST", "/settings/pause", { paused: true });
try {
  check("the owner can pause all agents", r.status === 200 && !!(await r.json()).agentsPausedAt, "HTTP " + r.status);
  r = await asAgent(agentToken, "/threads?mailbox=inbox");
  check("a paused agent is refused over REST with 423", r.status === 423, "HTTP " + r.status);
  const paused = await live.callTool({ name: "list_mailboxes", arguments: {} }).then(x => x.isError === true, () => true);
  check("an open MCP session is refused once agents are paused", paused);
} finally {
  await live.close().catch(() => {});
  r = await own("POST", "/settings/pause", { paused: false });
}
check("the owner can resume agents", r.status === 200 && (await r.json()).agentsPausedAt === null, "HTTP " + r.status);
check("a resumed agent works again", (await asAgent(agentToken, "/threads?mailbox=inbox")).status === 200);

// Pausing one agent leaves the others working, and what is posted while it is paused does not wake it after Resume.
const activity = async cursor => (await asAgent(agentToken, "/rooms/activity?timeoutSeconds=1" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""))).json();
let cursor = (await activity()).cursor;
r = await own("POST", "/settings/pause", { paused: true, agentId: "claude-code" });
check("the owner can pause one agent", r.status === 200 && !!(await r.json()).pausedAgents["claude-code"], "HTTP " + r.status);
check("the paused agent is refused with 423", (await asAgent(agentToken, "/threads?mailbox=inbox")).status === 423);
check("the other agents keep working", (await asAgent(tokens["grok-bot"], "/threads?mailbox=inbox")).status === 200);
const during = "Posted during the pause " + Date.now();
await own("POST", "/rooms/triage/messages", { text: during });
await own("POST", "/settings/pause", { paused: false, agentId: "claude-code" });
let woke = await activity(cursor);
check("a message posted during the pause does not wake the agent after Resume", !woke.messages.some(m => m.text === during), woke.messages.length + " messages");
const after = "Posted after Resume " + Date.now();
await own("POST", "/rooms/triage/messages", { text: after });
woke = await activity(woke.cursor);
check("a message posted after Resume does", woke.messages.some(m => m.text === after), woke.messages.length + " messages");

// Report phishing: owner only, and nothing leaves the mailbox unless forwarding is asked for.
const phishThread = (await (await own("GET", "/threads?mailbox=inbox")).json()).at(-1);
const phishEmail = (await (await own("GET", "/threads/" + phishThread.id)).json()).thread.emails[0].id;
r = await viaProxy("/threads/" + phishThread.id + "/report-phishing", { headers: { origin: "https://evil.example", "sec-fetch-site": "cross-site", ...json }, body: JSON.stringify({ emailId: phishEmail, forward: true }) });
check("another site cannot report phishing or make the app forward mail", r.status === 403, "HTTP " + r.status);
r = await fetch(API + "/api/agent/threads/" + phishThread.id + "/report-phishing", { method: "POST", headers: { authorization: "Bearer " + agentToken, ...json }, body: JSON.stringify({ emailId: phishEmail, forward: true }) });
check("an agent cannot reach the phishing report", r.status === 404, "HTTP " + r.status);
const sentBeforeReport = await sentCount();
r = await own("POST", "/threads/" + phishThread.id + "/report-phishing", { emailId: phishEmail });
check("a phishing report without forwarding sends nothing", r.status === 200 && (await r.json()).forwarded === false && await sentCount() === sentBeforeReport, "HTTP " + r.status);
check("the reported conversation is in Spam", (await (await own("GET", "/threads?mailbox=junk")).json()).some(t => t.id === phishThread.id));
r = await own("POST", "/threads/" + phishThread.id + "/report-phishing", { emailId: "not-in-this-thread" });
check("a message from another conversation is refused", r.status === 404, "HTTP " + r.status);
await own("POST", "/threads/" + phishThread.id + "/inbox");

// The hosted agents' door (the only part of the API meant for the Tunnel): agent paths only, never the owner API, and
// closed to everyone until Cloudflare Access is set up for it (data/access-agents.json; the test instance has none).
const DOOR = "http://127.0.0.1:" + (process.env.AGENT_PORT ?? "5295");
r = await fetch(DOOR + "/health");
check("the hosted agents' door is up", r.status === 200, "HTTP " + r.status);
r = await fetch(DOOR + "/api/ui/bootstrap", { headers: { "x-human-token": process.env.HUMAN_TOKEN ?? "" } });
check("the door never serves the owner API, even with the owner token", r.status === 404, "HTTP " + r.status);
r = await fetch(DOOR + "/api/agent/threads?mailbox=inbox", { headers: { authorization: "Bearer " + agentToken } });
check("without Cloudflare Access set up, the door refuses even a valid agent key", r.status === 403, "HTTP " + r.status);
r = await fetch(DOOR + "/api/agent/threads?mailbox=inbox", { headers: { authorization: "Bearer " + agentToken, "cf-access-jwt-assertion": "x.y.z" } });
check("a made-up Access token is refused", r.status === 403, "HTTP " + r.status);
r = await fetch(DOOR + "/mcp", { method: "POST", headers: { authorization: "Bearer " + agentToken, ...json }, body: "{}" });
check("MCP through the door is refused without Access too", r.status === 403, "HTTP " + r.status);

const impostor = await (await own("POST", "/agents", { name: "Owner", runtime: "mcp", rooms: [], access: { mailboxes: ["sent"], calendar: false, contacts: false } })).json();
check("an agent named Owner doesn't get the owner's id", !!impostor.agent && impostor.agent.id !== "owner", impostor.agent?.id ?? JSON.stringify(impostor));
if (impostor.agent) { await own("POST", "/agents/" + impostor.agent.id + "/revoke"); await own("POST", "/agents/" + impostor.agent.id + "/delete"); }

// Touch ID: once a passkey is added, a plain request can't approve, turn on Autopilot or hand out keys.
// A simulated device signs the way Touch ID does. Passkeys need a name, not an IP, so these go to localhost.
const LOCAL = BASE.replace("127.0.0.1", "localhost");
const HERE = new URL(LOCAL).origin;
const at = (method, path, body, extra = {}) => fetch(LOCAL + "/api/ui" + path, { method, headers: { origin: HERE, "sec-fetch-site": "same-origin", ...json, ...extra }, body: body ? JSON.stringify(body) : "{}" });
const b64 = b => Buffer.from(b).toString("base64url");
const sha = b => createHash("sha256").update(b).digest();
const authHead = flags => { const h = Buffer.alloc(37); sha("localhost").copy(h, 0); h[32] = flags; return h; };
const clientData = (type, challenge, origin = HERE) => b64(JSON.stringify({ type, challenge, origin }));
const challenge = async purpose => (await (await at("POST", "/passkeys/challenge", { purpose })).json()).challenge;
function device() {
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = randomBytes(16);
  return {
    id: b64(id),
    async register(name) {
      const len = Buffer.alloc(2); len.writeUInt16BE(id.length);
      const authenticatorData = b64(Buffer.concat([authHead(0x45), Buffer.alloc(16), len, id, Buffer.from([0xa5])]));
      return at("POST", "/passkeys", { name, registration: { id: b64(id), publicKey: b64(pair.publicKey.export({ type: "spki", format: "der" })), clientDataJSON: clientData("webauthn.create", await challenge("register")), authenticatorData } });
    },
    async touch(purpose) {
      const c = clientData("webauthn.get", await challenge(purpose));
      const ad = authHead(0x05);
      const signature = sign("sha256", Buffer.concat([ad, sha(Buffer.from(c, "base64url"))]), pair.privateKey);
      return { "x-passkey": b64(JSON.stringify({ id: b64(id), clientDataJSON: c, authenticatorData: b64(ad), signature: b64(signature) })) };
    },
  };
}
const mac = device();
r = await mac.register("Test Mac");
check("the first passkey turns Touch ID on", r.status === 200, "HTTP " + r.status);
r = await at("POST", ghost);
check("curl can't approve without Touch ID", r.status === 428 && (await r.json()).passkey === "approve:prop_does_not_exist", "HTTP " + r.status);
// Mail the owner sends from the app asks for nothing: the fingerprint is for what agents do.
r = await at("POST", "/send", { to: [{ email: "someone@example.org" }], subject: "hi", body: "hi" });
check("the owner's own send asks for no Touch ID", r.status !== 428, "HTTP " + r.status);
r = await at("POST", "/invitations/respond", { emailId: "no-such-message", status: "accepted" });
check("...nor does answering an invitation", r.status !== 428, "HTTP " + r.status);
r = await at("POST", "/events", { title: "Touch ID check", start: "2027-01-12T10:00:00", durationMinutes: 30, timeZone: "America/New_York", guests: ["guest@example.org"] });
check("...nor inviting a guest", r.status !== 428, "HTTP " + r.status);
r = await at("POST", "/settings/autopilot", { on: true });
check("curl can't turn on Autopilot without Touch ID", r.status === 428, "HTTP " + r.status);
r = await at("POST", "/agents/claude-code/key", {});
check("curl can't make a new agent key without Touch ID", r.status === 428, "HTTP " + r.status);
r = await at("POST", "/agents", { name: "Sneaky", runtime: "mcp", rooms: [], access: { mailboxes: ["inbox"], calendar: true, contacts: true } });
check("curl can't add an agent without Touch ID", r.status === 428, "HTTP " + r.status);
r = await at("POST", "/settings/pause", { paused: true });
check("pausing needs no Touch ID", r.status === 200, "HTTP " + r.status);
r = await at("POST", "/settings/pause", { paused: false });
check("resuming does", r.status === 428, "HTTP " + r.status);
r = await at("POST", "/settings/pause", { paused: false }, await mac.touch("unpause"));
check("with Touch ID for resuming, it resumes", r.status === 200, "HTTP " + r.status);
const signed = await mac.touch("autopilot");
r = await at("POST", "/settings/autopilot", { on: true }, signed);
check("with Touch ID for Autopilot, it turns on", r.status === 200, "HTTP " + r.status);
await at("POST", "/settings/autopilot", { on: false });
r = await at("POST", "/settings/autopilot", { on: true }, signed);
check("the same signature can't be used again", r.status === 403, "HTTP " + r.status);
r = await at("POST", "/settings/autopilot", { on: true }, await mac.touch("unpause"));
check("a signature for resuming can't turn on Autopilot", r.status === 403, "HTTP " + r.status);
r = await viaProxy("/settings/autopilot", { headers: { origin: SELF, "sec-fetch-site": "same-origin", ...json, ...(await mac.touch("autopilot")) }, body: JSON.stringify({ on: true }) });
check("a signature made for localhost doesn't count at 127.0.0.1", r.status === 403, "HTTP " + r.status);
const stranger = device();
r = await at("POST", "/settings/autopilot", { on: true }, { "x-passkey": (await stranger.touch("autopilot"))["x-passkey"] });
check("a passkey that was never added doesn't count", r.status === 403, "HTTP " + r.status);
const second = await (await stranger.register("Stranger")).json();
check("a second device waits for approval", !!second.pending?.pendingId, JSON.stringify(second));
r = await at("POST", "/settings/autopilot", { on: true }, await stranger.touch("autopilot"));
check("...and can't sign anything meanwhile", r.status === 403, "HTTP " + r.status);
r = await at("POST", "/passkeys/pending/" + second.pending.pendingId + "/approve");
check("approving it needs Touch ID from a passkey already added", r.status === 428, "HTTP " + r.status);
r = await at("POST", "/passkeys/pending/" + second.pending.pendingId + "/approve", {}, await stranger.touch("passkey.add:" + second.pending.pendingId));
check("...and the waiting device can't approve itself", r.status === 403, "HTTP " + r.status);
r = await at("POST", "/passkeys/pending/" + second.pending.pendingId + "/dismiss");
check("dismissing a waiting device needs nothing", r.status === 200, "HTTP " + r.status);
// The switch: off keeps the devices and stops asking; only a fingerprint turns it off.
r = await at("POST", "/passkeys/switch", { on: false });
check("curl can't switch Touch ID off without Touch ID", r.status === 428, "HTTP " + r.status);
r = await at("POST", "/passkeys/switch", { on: false }, await mac.touch("touchid.off"));
const switchedOff = await (await own("GET", "/passkeys")).json();
check("with Touch ID, it switches off and the device stays", r.status === 200 && switchedOff.on === false && switchedOff.passkeys.length === 1, "HTTP " + r.status);
await at("POST", "/settings/pause", { paused: true });
r = await at("POST", "/settings/pause", { paused: false });
check("while it's off, resuming asks for nothing", r.status === 200, "HTTP " + r.status);
const late = await (await device().register("Late")).json();
check("a device added while it's off still waits", !!late.pending?.pendingId, JSON.stringify(late));
r = await at("POST", "/passkeys/pending/" + late.pending.pendingId + "/approve");
check("...and approving it still needs Touch ID", r.status === 428, "HTTP " + r.status);
r = await at("POST", "/passkeys/switch", { on: true });
check("switching it back on needs nothing", r.status === 200, "HTTP " + r.status);
await at("POST", "/settings/pause", { paused: true });
r = await at("POST", "/settings/pause", { paused: false });
check("...and resuming asks again", r.status === 428, "HTTP " + r.status);
r = await at("POST", "/passkeys/" + mac.id + "/remove");
check("curl can't remove a passkey (turning Touch ID off) without Touch ID", r.status === 428, "HTTP " + r.status);
r = await at("POST", "/passkeys/" + mac.id + "/remove", {}, await mac.touch("passkey.remove:" + mac.id));
check("with Touch ID, the last passkey comes off and Touch ID is off", r.status === 200, "HTTP " + r.status);
r = await at("POST", "/settings/pause", { paused: false });
check("...after which the app works as before", r.status === 200, "HTTP " + r.status);

const failed = results.filter(p => !p).length;
console.log("\n" + (results.length - failed) + "/" + results.length + " passed");
process.exit(failed ? 1 : 0);
