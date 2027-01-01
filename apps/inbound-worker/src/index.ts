import { INBOUND_HEADERS, INBOUND_REFUSED_HEADER, signInbound, signInboundHead, type InboundEnvelope } from "@batavia/core";

/**
 * Cloudflare Email Worker for the inbound path. Every message is written to the private R2 spool first, so
 * mail that arrives while the home machine is asleep or offline waits there; then it is delivered, signed, through the
 * Cloudflare Tunnel: over the Worker's private route to it (the MAC binding) when it has one, else to the Tunnel's public
 * address. A scheduled run retries whatever is still in the spool. A message leaves the spool only once the
 * home machine has confirmed it (200). One the home machine refuses for good is kept under refused/ and not tried again.
 */

/** Where a message the home machine will never accept is kept, so it isn't lost and isn't retried every five minutes. */
export const REFUSED = "refused/";

// The few Cloudflare types used here, declared locally so the code type-checks without the Workers type package.
interface R2Object { key: string; customMetadata?: Record<string, string>; arrayBuffer(): Promise<ArrayBuffer> }
interface R2Bucket {
  put(key: string, value: ArrayBuffer, options?: { customMetadata?: Record<string, string> }): Promise<unknown>;
  get(key: string): Promise<R2Object | null>;
  delete(key: string): Promise<void>;
  list(options?: { limit?: number; cursor?: string; delimiter?: string }): Promise<{ objects: { key: string }[]; truncated: boolean; cursor?: string }>;
}
interface EmailMessage { from: string; to: string; raw: ReadableStream<Uint8Array>; setReject(reason: string): void }
interface Ctx { waitUntil(p: Promise<unknown>): void }

/** A Workers VPC service: requests made on it come out of the Tunnel on the home machine, at the one port the service names. */
interface PrivateRoute { fetch(url: string, init?: RequestInit): Promise<Response> }

export interface Env { SPOOL: R2Bucket; INGEST_URL: string; INGEST_SECRET: string; MAC?: PrivateRoute }

/** Ingest on the home machine, as the private route sees it. The route itself fixes the address and port. */
const LOCAL_INGEST = "http://127.0.0.1:5299";

/** One request to ingest. The private route has no public address at all, so it comes first. */
function toIngest(env: Env, path: "/ingest" | "/heartbeat", init: RequestInit, fetcher: typeof fetch): Promise<Response> {
  if (env.MAC) return env.MAC.fetch(LOCAL_INGEST + path, init);
  return fetcher(new URL(path, env.INGEST_URL).toString(), init);
}

/** The headers of one signed request: the envelope, the body's signature, and the head the receiver checks first. */
async function signedHeaders(secret: string, envelope: InboundEnvelope, raw: Uint8Array): Promise<Record<string, string>> {
  return {
    [INBOUND_HEADERS.id]: envelope.id, [INBOUND_HEADERS.from]: envelope.from, [INBOUND_HEADERS.to]: envelope.to,
    [INBOUND_HEADERS.timestamp]: String(envelope.timestamp), [INBOUND_HEADERS.signature]: await signInbound(secret, envelope, raw),
    [INBOUND_HEADERS.length]: String(raw.byteLength), [INBOUND_HEADERS.head]: await signInboundHead(secret, envelope, raw.byteLength),
  };
}

/** Delivers one spooled message; true when the home machine has it. */
export async function deliver(env: Env, key: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  // Deployed with no way to the home machine: the message stays in the spool until a deploy gives it one.
  if (!env.MAC && !env.INGEST_URL) return false;
  const obj = await env.SPOOL.get(key);
  if (!obj) return true;
  const raw = new Uint8Array(await obj.arrayBuffer());
  const envelope = { id: key, from: obj.customMetadata?.from ?? "", to: obj.customMetadata?.to ?? "", timestamp: Math.floor(Date.now() / 1000) };
  const headers = await signedHeaders(env.INGEST_SECRET, envelope, raw);
  let ok = false, refused = false;
  try {
    const res = await toIngest(env, "/ingest", { method: "POST", body: raw, headers: { "content-type": "message/rfc822", ...headers } }, fetcher);
    ok = res.status === 200;
    // Only the home machine's own refusal counts. A 400 from anything else on the way (a tunnel pointed at the wrong
    // place) may pass, so that message stays and is tried again.
    refused = (res.status === 400 || res.status === 413) && res.headers.get(INBOUND_REFUSED_HEADER) === "1";
  } catch { ok = false; }
  if (refused) await env.SPOOL.put(REFUSED + key, raw.buffer as ArrayBuffer, { customMetadata: { ...obj.customMetadata, refusedAt: new Date().toISOString() } });
  if (ok || refused) await env.SPOOL.delete(key);
  return ok;
}

/**
 * Tells the home machine the Worker is deployed and running, signed like a delivery (empty body, to "worker"). The
 * Mail status sheet shows when it last checked in; a failure here changes nothing else.
 */
export async function heartbeat(env: Env, fetcher: typeof fetch = fetch): Promise<boolean> {
  const envelope = { id: "heartbeat-" + Date.now().toString(36), from: "", to: "worker", timestamp: Math.floor(Date.now() / 1000) };
  const headers = await signedHeaders(env.INGEST_SECRET, envelope, new Uint8Array());
  try {
    const res = await toIngest(env, "/heartbeat", { method: "POST", headers }, fetcher);
    return res.status === 200;
  } catch { return false; }
}

export default {
  async email(message: EmailMessage, env: Env, ctx: Ctx) {
    const raw = await new Response(message.raw).arrayBuffer();
    if (raw.byteLength > 25 * 1024 * 1024) { message.setReject("Message too large"); return; }
    const key = Date.now().toString(36) + "-" + crypto.randomUUID();
    // Spool first: once this resolves, the message survives the home machine being off.
    await env.SPOOL.put(key, raw, { customMetadata: { from: message.from, to: message.to } });
    ctx.waitUntil(deliver(env, key));
  },
  async scheduled(_controller: unknown, env: Env, ctx: Ctx) {
    ctx.waitUntil((async () => {
      let cursor: string | undefined;
      do {
        // The delimiter leaves out everything under refused/.
        const page = await env.SPOOL.list({ limit: 100, cursor, delimiter: "/" });
        for (const o of page.objects) await deliver(env, o.key);
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      await heartbeat(env);
    })());
  },
};
