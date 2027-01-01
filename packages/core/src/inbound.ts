/**
 * Signing for the inbound path: the Cloudflare Email Worker signs each delivery, the ingest endpoint on the home
 * machine verifies it. Web Crypto only, so the same code runs in Workers and in Node.
 *
 * The signature is HMAC-SHA256 over the timestamp, the delivery id, the envelope sender and recipient, and a hash of
 * the raw message, so none of them can be swapped or replayed outside the time window.
 *
 * A second signature, the head, covers the same fields and the body's length but not the body. The receiver checks it
 * before it reads anything, so a caller without the secret cannot make it read or hold an upload.
 */
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");

export interface InboundEnvelope { id: string; from: string; to: string; timestamp: number }

/** Header names carried with each delivery. */
export const INBOUND_HEADERS = { id: "x-am-id", from: "x-am-from", to: "x-am-to", timestamp: "x-am-timestamp", signature: "x-am-signature", length: "x-am-length", head: "x-am-head" } as const;
/**
 * Set on an answer that will never change for this message (a malformed envelope, or too large). Only the home machine
 * sends it, so a 400 from anything else on the way is still retried.
 */
export const INBOUND_REFUSED_HEADER = "x-am-refused";
/** How far a delivery's timestamp may be from the receiver's clock, in seconds. */
export const INBOUND_WINDOW_S = 300;

async function key(secret: string) {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export async function signInbound(secret: string, env: InboundEnvelope, raw: Uint8Array): Promise<string> {
  // A fresh copy: Web Crypto wants an ArrayBuffer-backed view, and callers pass Node Buffers too.
  const bodyHash = hex(await crypto.subtle.digest("SHA-256", new Uint8Array(raw)));
  const text = [env.timestamp, env.id, env.from, env.to, bodyHash].join("\n");
  return hex(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(text)));
}

/** Signs what is known before the body is sent. The leading word keeps it from ever matching a body signature. */
export async function signInboundHead(secret: string, env: InboundEnvelope, length: number): Promise<string> {
  const text = ["head", env.timestamp, env.id, env.from, env.to, length].join("\n");
  return hex(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(text)));
}

/** Constant-time comparison of the expected and received signatures. */
function same(expected: string, signature: string): boolean {
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

const fresh = (env: InboundEnvelope, now: number) => Number.isFinite(env.timestamp) && Math.abs(now / 1000 - env.timestamp) <= INBOUND_WINDOW_S;

export async function verifyInbound(secret: string, env: InboundEnvelope, raw: Uint8Array, signature: string, now = Date.now()): Promise<"ok" | "stale" | "bad"> {
  if (!fresh(env, now)) return "stale";
  return same(await signInbound(secret, env, raw), signature) ? "ok" : "bad";
}

export async function verifyInboundHead(secret: string, env: InboundEnvelope, length: number, signature: string, now = Date.now()): Promise<"ok" | "stale" | "bad"> {
  if (!fresh(env, now)) return "stale";
  if (!Number.isSafeInteger(length) || length < 0) return "bad";
  return same(await signInboundHead(secret, env, length), signature) ? "ok" : "bad";
}
