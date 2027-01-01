// Checks what the inbound endpoint does before it knows who is calling, and what the Worker does with mail refused for
// good. Uses its own SMTP sink and R2 stand-in, nothing real: pnpm --filter @batavia/mcp exec tsx scripts/ingest-limits-check.ts
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INBOUND_HEADERS, INBOUND_REFUSED_HEADER, signInbound, signInboundHead } from "@batavia/core";
import { SqliteStore } from "@batavia/store";
import worker, { deliver, heartbeat, REFUSED, type Env } from "../../inbound-worker/src/index";
import { startIngest } from "../src/ingest";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };
const listening = (s: { once(e: "listening", f: () => void): unknown }) => new Promise<void>(r => s.once("listening", r));

// An SMTP server that accepts everything and counts the messages.
let accepted = 0;
const smtp = createServer(sock => {
  let data = false;
  sock.write("220 sink\r\n");
  sock.on("data", chunk => {
    const text = chunk.toString("binary");
    if (data) { if (text.endsWith("\r\n.\r\n")) { data = false; accepted++; sock.write("250 ok\r\n"); } return; }
    if (/^DATA/i.test(text)) { data = true; sock.write("354 go\r\n"); }
    else if (/^QUIT/i.test(text)) sock.end("221 bye\r\n");
    else sock.write("250 ok\r\n");
  });
}).listen(0, "127.0.0.1");
await listening(smtp);

const SECRET = "check-secret";
const ingest = startIngest({ store: new SqliteStore(join(tmpdir(), "ingest-limits-" + Date.now() + ".db")), secret: SECRET, smtp: { host: "127.0.0.1", port: (smtp.address() as AddressInfo).port }, port: 0 });
await listening(ingest);
const PORT = (ingest.address() as AddressInfo).port;
const URL_ = "http://127.0.0.1:" + PORT + "/ingest";

const now = () => Math.floor(Date.now() / 1000);
const mail = (n = 1) => new TextEncoder().encode("From: a@example.org\r\nTo: me@example.net\r\nSubject: hi\r\n\r\n" + "x".repeat(n) + "\r\n");
let seq = 0;
const post = async (o: { to?: string; from?: string; timestamp?: number; signature?: string; body?: Uint8Array; head?: string; signedLength?: number } = {}) => {
  const env = { id: "check-" + Date.now().toString(36) + "-" + seq++, from: o.from ?? "a@example.org", to: o.to ?? "me@example.net", timestamp: o.timestamp ?? now() };
  const body = o.body ?? mail();
  const signature = o.signature ?? await signInbound(SECRET, env, body);
  const length = o.signedLength ?? body.byteLength;
  const head = o.head ?? await signInboundHead(SECRET, env, length);
  return fetch(URL_, { method: "POST", body, headers: { [INBOUND_HEADERS.id]: env.id, [INBOUND_HEADERS.from]: env.from, [INBOUND_HEADERS.to]: env.to, [INBOUND_HEADERS.timestamp]: String(env.timestamp), [INBOUND_HEADERS.signature]: signature,
    [INBOUND_HEADERS.length]: String(length), ...(head ? { [INBOUND_HEADERS.head]: head } : {}) } });
};
/** Sends only the request head (and maybe some body) on a raw socket and gives back whatever answer arrives. */
const head = async (o: { length: number; timestamp?: number; signature?: string; send?: string; signed?: boolean }) => {
  const env = { id: "raw-" + Date.now().toString(36) + "-" + seq++, from: "", to: "me@example.net", timestamp: o.timestamp ?? now() };
  const signedHead = o.signed ? INBOUND_HEADERS.head + ": " + await signInboundHead(SECRET, env, o.length) + "\r\n" : "";
  return new Promise<{ sock: Socket; answer: Promise<string> }>(ready => {
    const sock = connect(PORT, "127.0.0.1", () => {
      sock.write("POST /ingest HTTP/1.1\r\nhost: x\r\ncontent-length: " + o.length + "\r\n" + INBOUND_HEADERS.id + ": " + env.id + "\r\n" + INBOUND_HEADERS.to + ": " + env.to + "\r\n" + INBOUND_HEADERS.length + ": " + o.length + "\r\n" + signedHead +
        INBOUND_HEADERS.timestamp + ": " + env.timestamp + "\r\n" + INBOUND_HEADERS.signature + ": " + (o.signature ?? "0".repeat(64)) + "\r\n\r\n" + (o.send ?? ""));
      ready({ sock, answer: new Promise(done => { let got = ""; sock.on("data", d => { got += d; }); sock.on("close", () => done(got)); sock.on("error", () => done(got)); setTimeout(() => done(got), 1500); }) });
    });
  });
};
const status = (answer: string) => answer.split("\r\n")[0] ?? "(nothing)";

let r = await post();
check("a signed delivery is handed to the mail server", r.status === 200 && accepted === 1, r.status + ", " + accepted + " accepted");

// Before the body: none of these callers is the Worker, and none gets a byte of its upload kept.
const big = 30 * 1024 * 1024;
let h = await head({ length: big, signed: true });
check("a signed upload over 25 MB is refused for good from its head alone", status(await h.answer).includes("413") && (await h.answer).includes(INBOUND_REFUSED_HEADER + ": 1"), status(await h.answer));
h = await head({ length: 5_000_000 });
check("an upload with no head signature is refused before its body", status(await h.answer).includes("401"), status(await h.answer));
h = await head({ length: 5_000_000, timestamp: now() - 3600, signed: true });
check("a stale timestamp is refused from the head alone", status(await h.answer).includes("401"), status(await h.answer));
h = await head({ length: 5_000_000, signature: "not-a-signature", signed: true });
check("a signature that isn't 64 hex digits is refused from the head alone", status(await h.answer).includes("401"), status(await h.answer));
r = await post({ signature: "f".repeat(64), body: mail(2_000_000) });
check("a wrong signature is still refused once the body is in", r.status === 401 && accepted === 1, String(r.status));
r = await post({ head: "f".repeat(64) });
check("a wrong head signature is refused", r.status === 401 && accepted === 1, String(r.status));
r = await post({ head: await signInbound(SECRET, { id: "x".repeat(12), from: "a@example.org", to: "me@example.net", timestamp: now() }, mail()) });
check("a body signature is not accepted as a head", r.status === 401 && accepted === 1, String(r.status));
r = await post({ body: mail(500), signedLength: 10 });
check("a body longer than its signed length is cut off", r.status === 400 && r.headers.get(INBOUND_REFUSED_HEADER) === null && accepted === 1, String(r.status));
r = await post({ body: mail(1), signedLength: 5000 }).catch(() => new Response(null, { status: 599 }));
check("a body shorter than its signed length is not delivered", r.status !== 200 && accepted === 1, String(r.status));

// Without the secret nobody holds a reading place: four strangers stall, and mail still gets in.
const strangers = await Promise.all([1, 2, 3, 4].map(() => head({ length: 20_000_000, send: "x".repeat(1000) })));
await new Promise(done => setTimeout(done, 200));
r = await post();
check("four held-open uploads without the secret don't delay a delivery", r.status === 200 && accepted === 2, r.status + ", " + accepted + " accepted");
for (const one of strangers) one.sock.destroy();

// Four of the Worker's own uploads in progress: the fifth is told to come back, and memory stays bounded.
const held = await Promise.all([1, 2, 3, 4].map(() => head({ length: 20_000_000, send: "x".repeat(1000), signed: true })));
await new Promise(done => setTimeout(done, 200));
r = await post();
check("with four bodies being read, a fifth is answered 503", r.status === 503 && r.headers.get(INBOUND_REFUSED_HEADER) === null && accepted === 2, String(r.status));
for (const one of held) one.sock.destroy();
await new Promise(done => setTimeout(done, 200));
r = await post();
check("once they go away, deliveries are accepted again", r.status === 200 && accepted === 3, r.status + ", " + accepted + " accepted");

// Hanging up mid-upload: the read fails, and uncaught that ended the whole API process. No secret needed.
let unhandled = 0;
process.on("unhandledRejection", () => { unhandled++; });
for (const path of ["/ingest", "/resend-events", "/heartbeat"]) {
  await new Promise<void>(done => {
    const sock = connect(PORT, "127.0.0.1", () => {
      sock.write("POST " + path + " HTTP/1.1\r\nhost: x\r\ncontent-length: 5000\r\n" + INBOUND_HEADERS.id + ": abort-" + Date.now().toString(36) + "\r\n" + INBOUND_HEADERS.to + ": me@example.net\r\n" +
        INBOUND_HEADERS.timestamp + ": " + now() + "\r\n" + INBOUND_HEADERS.signature + ": " + "0".repeat(64) + "\r\n\r\nxxxx");
      setTimeout(() => { sock.destroy(); setTimeout(done, 200); }, 100);
    });
  });
}
r = await post();
check("a caller hanging up mid-upload fails only its own request, on all three paths", unhandled === 0 && r.status === 200 && accepted === 4, unhandled + " unhandled, then " + r.status);

// A refusal that will never change is marked, and only when the delivery was signed.
r = await post({ to: "not an address" });
check("a signed delivery with a bad envelope is marked as refused for good", r.status === 400 && r.headers.get(INBOUND_REFUSED_HEADER) === "1");
r = await fetch(URL_, { method: "POST", body: "x" });
check("an unsigned 400 carries no such mark", r.status === 400 && r.headers.get(INBOUND_REFUSED_HEADER) === null);

// The Worker, with an R2 stand-in.
const objects = new Map<string, { data: ArrayBuffer; meta: Record<string, string> }>();
const SPOOL: Env["SPOOL"] = {
  put: async (key, value, options) => { objects.set(key, { data: value, meta: options?.customMetadata ?? {} }); },
  get: async key => { const o = objects.get(key); return o ? { key, customMetadata: o.meta, arrayBuffer: async () => o.data } : null; },
  delete: async key => { objects.delete(key); },
  list: async options => ({ objects: [...objects.keys()].filter(k => !options?.delimiter || !k.includes(options.delimiter)).sort().map(key => ({ key })), truncated: false }),
};
const env: Env = { SPOOL, INGEST_URL: URL_, INGEST_SECRET: SECRET };
const spool = (key: string, to: string) => objects.set(key, { data: mail().buffer as ArrayBuffer, meta: { from: "a@example.org", to } });

spool("good-key-0001", "me@example.net");
check("the Worker delivers a good message and clears it", await deliver(env, "good-key-0001") === true && objects.size === 0 && accepted === 5);
spool("poison-key-0001", "not an address");
check("a message refused for good moves under refused/, whole", await deliver(env, "poison-key-0001") === false && [...objects.keys()].join() === REFUSED + "poison-key-0001"
  && objects.get(REFUSED + "poison-key-0001")!.data.byteLength === mail().byteLength && objects.get(REFUSED + "poison-key-0001")!.meta.to === "not an address" && !!objects.get(REFUSED + "poison-key-0001")!.meta.refusedAt, [...objects.keys()].join());

let calls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => { calls++; return realFetch(input, init); };
const waits: Promise<unknown>[] = [];
await worker.scheduled(null, env, { waitUntil: p => { waits.push(p); } });
await Promise.all(waits);
globalThis.fetch = realFetch;
check("the five-minute run doesn't try it again (one call, the check-in)", calls === 1 && objects.size === 1, calls + " calls");

const answering = (code: number, marked: boolean): typeof fetch => async () => new Response("x", { status: code, headers: marked ? { [INBOUND_REFUSED_HEADER]: "1" } : {} });
const stays: string[] = [];
for (const [code, marked] of [[400, false], [413, false], [401, true], [503, true], [502, false], [404, true]] as const) {
  spool("retry-key-0001", "me@example.net");
  await deliver(env, "retry-key-0001", answering(code, marked));
  if (!objects.has("retry-key-0001") || objects.has(REFUSED + "retry-key-0001")) stays.push(code + (marked ? " marked" : ""));
  objects.delete("retry-key-0001"); objects.delete(REFUSED + "retry-key-0001");
}
check("a 400 or 413 without the home machine's mark, and any other failure, stays in the spool to be retried (6 cases)", stays.length === 0, stays.join(", "));
spool("retry-key-0002", "me@example.net");
await deliver(env, "retry-key-0002", async () => { throw new Error("offline"); });
check("so does a message when the home machine can't be reached", objects.has("retry-key-0002"));

// A Worker that sends no head signature has the secret but can't deliver, so its check-in is refused too and the
// status sheet shows it.
check("the Worker's check-in is accepted", await heartbeat(env) === true);
const old = { id: "heartbeat-" + Date.now().toString(36), from: "", to: "worker", timestamp: now() };
r = await fetch(new URL("/heartbeat", URL_), { method: "POST", headers: { [INBOUND_HEADERS.id]: old.id, [INBOUND_HEADERS.from]: old.from, [INBOUND_HEADERS.to]: old.to, [INBOUND_HEADERS.timestamp]: String(old.timestamp), [INBOUND_HEADERS.signature]: await signInbound(SECRET, old, new Uint8Array()) } });
check("a check-in from a Worker without the head signature is refused", r.status === 401, String(r.status));

// The private route: the Worker asks for ingest at its fixed local address and the route carries the request to this
// machine. Here the route is a stand-in that passes each request on to the ingest under test.
const asked: string[] = [];
let outside = 0;
const elsewhere: typeof fetch = async () => { outside++; return new Response("", { status: 200 }); };
const routed: Env = { SPOOL, INGEST_URL: "https://ingest.example.net/ingest", INGEST_SECRET: SECRET,
  MAC: { fetch: (url, init) => { asked.push(url); return fetch("http://127.0.0.1:" + PORT + new URL(url).pathname, init); } } };
objects.clear();
spool("route-key-0001", "me@example.net");
const before = accepted;
check("with a private route, mail is delivered through it and cleared", await deliver(routed, "route-key-0001", elsewhere) === true && accepted === before + 1 && objects.size === 0, accepted - before + " accepted");
check("the check-in goes the same way", await heartbeat(routed, elsewhere) === true);
check("both ask for ingest's own port, and nothing goes to the public address", asked.join() === "http://127.0.0.1:5299/ingest,http://127.0.0.1:5299/heartbeat" && outside === 0, asked.join() + ", " + outside + " outside");
spool("route-key-0002", "me@example.net");
check("the route alone is enough: no public address is needed", await deliver({ ...routed, INGEST_URL: "" }, "route-key-0002", elsewhere) === true && outside === 0);
spool("route-key-0003", "me@example.net");
check("when the route fails, the message stays in the spool", await deliver({ ...routed, MAC: { fetch: async () => { throw new Error("tunnel down"); } } }, "route-key-0003", elsewhere) === false && objects.has("route-key-0003") && outside === 0);

ingest.close(); ingest.closeAllConnections(); smtp.close();
console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
