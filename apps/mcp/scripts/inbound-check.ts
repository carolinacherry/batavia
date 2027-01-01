// End-to-end check of the inbound path on this machine: the real Worker delivery code, the real ingest server and
// the real local Stalwart, with a throwaway secret and database. Needs `node scripts/stalwart.mjs inbound <your domain>`.
//   pnpm --filter @batavia/mcp exec tsx scripts/inbound-check.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { INBOUND_HEADERS, signInbound, signInboundHead } from "@batavia/core";
import { JmapClient } from "@batavia/providers";
import { SqliteStore } from "@batavia/store";
import { deliver, heartbeat, type Env } from "../../inbound-worker/src/index";
import { startIngest, WORKER_SEEN_KEY } from "../src/ingest";
import { deliverLocal } from "../src/smtp";

const ROOT = resolve(fileURLToPath(import.meta.url), "../../../..");
const secrets = JSON.parse(readFileSync(resolve(ROOT, ".stalwart/secrets.json"), "utf8")) as { inbound?: { email: string; password: string } };
if (!secrets.inbound) throw new Error("Run node scripts/stalwart.mjs inbound <your domain> first");
const to = secrets.inbound.email;
const jmap = new JmapClient({ baseUrl: "http://127.0.0.1:18080", username: to, password: secrets.inbound.password });
const results: boolean[] = [];
const check = (name: string, pass: boolean, detail = "") => { results.push(pass); console.log((pass ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); };

const SECRET = "test-" + Math.random().toString(36).slice(2);
const PORT = 5391;
const store = new SqliteStore(join(tmpdir(), "batavia-inbound-" + Date.now() + ".db"));
const server = startIngest({ store, secret: SECRET, smtp: { host: "127.0.0.1", port: 2526 }, port: PORT });
await new Promise(r => setTimeout(r, 200));
const url = "http://127.0.0.1:" + PORT + "/ingest";

/** A fake R2 bucket in memory, enough for the Worker's deliver(). */
const spool = new Map<string, { raw: Uint8Array; meta: Record<string, string> }>();
const env: Env = {
  INGEST_URL: url, INGEST_SECRET: SECRET,
  SPOOL: {
    put: async (k, v, o) => { spool.set(k, { raw: new Uint8Array(v), meta: o?.customMetadata ?? {} }); },
    get: async k => { const o = spool.get(k); return o ? { key: k, customMetadata: o.meta, arrayBuffer: async () => o.raw.slice().buffer } : null; },
    delete: async k => { spool.delete(k); },
    list: async () => ({ objects: [...spool.keys()].map(key => ({ key })), truncated: false }),
  },
};
const marker = "inbound-" + Date.now().toString(36);
const message = (subject: string) => new TextEncoder().encode([
  "From: Outside Sender <someone@example.org>", "To: " + to, "Subject: " + subject, "Message-ID: <" + subject + "@example.org>",
  "Date: " + new Date().toUTCString(), "Content-Type: text/plain; charset=utf-8", "", "Hello from outside. " + subject, ".leading dot line", "",
].join("\r\n"));
const count = async (text: string) => {
  const accountId = await jmap.accountId();
  for (let i = 0; i < 20; i++) {
    const r = await jmap.call([["Email/query", { accountId, filter: { text } }, "q"]]);
    const n = JmapClient.pick<{ ids: string[] }>(r, "q").ids.length;
    if (n > 0) return n;
    await new Promise(res => setTimeout(res, 250));
  }
  return 0;
};

// 1. A signed delivery lands in the inbox and leaves the spool.
const key = "k-" + marker;
await env.SPOOL.put(key, message(marker).slice().buffer, { customMetadata: { from: "someone@example.org", to } });
check("a signed delivery is accepted", await deliver(env, key));
check("the spool is emptied once delivered", !spool.has(key));
check("the message lands in " + to, (await count(marker)) === 1);

// 2. The same delivery again (a Worker retry) is not delivered twice.
await env.SPOOL.put(key, message(marker).slice().buffer, { customMetadata: { from: "someone@example.org", to } });
check("a repeated delivery is acknowledged", await deliver(env, key));
await new Promise(r => setTimeout(r, 1500));
check("and not delivered twice", (await count(marker)) === 1);

// 3. Forged, tampered and stale deliveries are refused.
const raw = message(marker + "-forged");
const envelope = { id: "forged-" + marker, from: "someone@example.org", to, timestamp: Math.floor(Date.now() / 1000) };
const post = (headers: Record<string, string>, body: Uint8Array) => fetch(url, { method: "POST", body, headers });
const headers = async (e: typeof envelope, secret: string, body: Uint8Array) => ({
  [INBOUND_HEADERS.id]: e.id, [INBOUND_HEADERS.from]: e.from, [INBOUND_HEADERS.to]: e.to, [INBOUND_HEADERS.timestamp]: String(e.timestamp),
  [INBOUND_HEADERS.signature]: await signInbound(secret, e, body),
  [INBOUND_HEADERS.length]: String(body.byteLength), [INBOUND_HEADERS.head]: await signInboundHead(secret, e, body.byteLength),
});
check("a delivery signed with the wrong secret is refused", (await post(await headers(envelope, "wrong", raw), raw)).status === 401);
check("a tampered message is refused", (await post(await headers(envelope, SECRET, raw), raw.map((b, i) => i === raw.length - 3 ? b ^ 1 : b))).status === 401);
check("a changed recipient is refused", (await post({ ...(await headers(envelope, SECRET, raw)), [INBOUND_HEADERS.to]: "someone-else@" + to.split("@")[1] }, raw)).status === 401);
const old = { ...envelope, timestamp: envelope.timestamp - 3600 };
check("a delivery older than five minutes is refused", (await post(await headers(old, SECRET, raw), raw)).status === 401);
check("an unsigned delivery is refused", (await post({ [INBOUND_HEADERS.id]: envelope.id, [INBOUND_HEADERS.to]: to }, raw)).status === 400);

// The no-login inbound port must not relay: mail for an outside address is refused.
const relay = await deliverLocal({ host: "127.0.0.1", port: 2526, from: "x@example.org", to: ["someone@example.com"], raw: message("relay") }).then(() => "accepted", e => String(e));
check("the inbound port refuses to relay outside this server", /550/.test(relay), relay.slice(0, 60));

// 4. With the mail server down, the message stays in the spool for the retry.
// The Worker's check-in: signed like a delivery, recorded, never delivered as mail.
check("the Worker's heartbeat is accepted", await heartbeat(env) && !!store.get(WORKER_SEEN_KEY));
check("a heartbeat signed with another secret is refused", !(await heartbeat({ ...env, INGEST_SECRET: "wrong-secret" })));

server.close();
const downStore = new SqliteStore(join(tmpdir(), "batavia-inbound-down-" + Date.now() + ".db"));
const down = startIngest({ store: downStore, secret: SECRET, smtp: { host: "127.0.0.1", port: 9 }, port: PORT });
await new Promise(r => setTimeout(r, 200));
const key2 = "k2-" + marker;
await env.SPOOL.put(key2, message(marker + "-later").slice().buffer, { customMetadata: { from: "someone@example.org", to } });
check("with the mail server down, delivery reports failure", !(await deliver(env, key2)));
check("and the message stays in the spool", spool.has(key2));
// A Worker deployed without its address (wrangler.toml leaves it empty) sends mail nowhere, not to a built-in host.
let asked = 0;
const nowhere = await deliver({ ...env, INGEST_URL: "" }, key2, (async () => { asked++; return new Response("", { status: 200 }); }) as typeof fetch);
check("with no address set, nothing is sent and the message stays in the spool", !nowhere && asked === 0 && spool.has(key2));
down.close();

// The check delivers into the real inbound mailbox, so it removes everything it created.
{
  const accountId = await jmap.accountId();
  const r = await jmap.call([["Email/query", { accountId, filter: { text: marker } }, "q"]]);
  const ids = JmapClient.pick<{ ids: string[] }>(r, "q").ids;
  if (ids.length) await jmap.call([["Email/set", { accountId, destroy: ids }, "d"]]);
  console.log("cleaned up " + ids.length + " test message(s)");
}

const failed = results.filter(p => !p).length;
console.log("\n" + (results.length - failed) + "/" + results.length + " passed");
process.exit(failed ? 1 : 0);
