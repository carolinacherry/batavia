import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { addReference, baseSubject, edgeVouches, INBOUND_HEADERS, INBOUND_REFUSED_HEADER, INBOUND_WINDOW_S, readBounce, readCalendarReply, readCancellation, readEngagement, verifyResendEvent, type Bounce, type Engagement, type CalendarReply, needsThreadLink, readReplyHeaders, verifyInbound, verifyInboundHead } from "@batavia/core";
import type { SqliteStore } from "@batavia/store";
import { deliverLocal } from "./smtp";

/** Biggest message accepted: generous for attachments, small enough that one request cannot exhaust memory. */
const MAX_MESSAGE = 25 * 1024 * 1024;
/**
 * How many message bodies are read at once. Only the Worker can start one, since the head signature is checked first;
 * this bounds what a burst of mail holds in memory (4 x 25 MB). The Worker retries a 503.
 */
const MAX_READING = 4;
/** Arriving mail comes in on its own loopback port, apart from the API. */
export const INGEST_PORT = Number(process.env.INGEST_PORT ?? 5299);
const KEYCHAIN_SERVICE = "batavia-ingest";
const RESEND_KEYCHAIN_SERVICE = "batavia-resend-webhook";
/** When the Cloudflare Worker last checked in (kv). */
export const WORKER_SEEN_KEY = "worker:lastSeen";
/** Delivery events are small JSON; anything bigger is not from Resend. */
const MAX_EVENT = 256 * 1024;

/** The shared secret lives in the macOS Keychain, never in .env. Null when it has not been created. */
export function ingestSecret(service = KEYCHAIN_SERVICE): string | null {
  try { return execFileSync("security", ["find-generic-password", "-s", service, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null; }
  catch { return null; }
}

/** The signing secret of the Resend webhook, also in the Keychain; null until scripts/resend-webhook.mjs has run. */
export const resendWebhookSecret = () => ingestSecret(RESEND_KEYCHAIN_SERVICE);

/**
 * The only thing the Cloudflare Tunnel reaches. Accepts a delivery only when it is signed with the shared secret,
 * recent, and not seen before; a delivery seen before answers 200 so the Worker stops retrying, without delivering twice.
 */
export function startIngest(opts: { store: SqliteStore; secret: string; smtp: { host: string; port: number }; port?: number; log?: (line: string) => void;
  /** Finds our Message-ID for a reply to mail that went out through Resend, which rewrites Message-ID. */
  findSent?: (q: { subject: string; to: string }) => Promise<string | null>;
  /** A guest's answer to one of our invitations, read only from mail the edge vouches for (topmost Authentication-Results). */
  onCalendarReply?: (reply: CalendarReply) => Promise<void>;
  /** An organizer cancelled an event the owner was invited to, read only from mail the edge vouches for. */
  onCancellation?: (c: NonNullable<ReturnType<typeof readCancellation>>) => Promise<void>;
  /** A message was handed to the mail server, from this sender address. */
  onDelivered?: (from: string) => Promise<void>;
  /** Resend's signing secret and what to do when a message it sent bounces. Without both, /resend-events answers 404. */
  resend?: { secret: string; onBounce: (b: Bounce) => Promise<void>; onEngagement?: (e: Engagement) => Promise<void> } }) {
  const log = opts.log ?? (() => {});
  let reading = 0;
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    // Answers given before the body has been read close the connection, so the rest of an upload isn't read at all.
    const reply = (status: number, text: string) => { res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...(req.complete ? {} : { connection: "close" }) }); res.end(text); };
    /** The Worker stops retrying this message and sets it aside. */
    const refuse = (status: 400 | 413, text: string, id: string) => { log("ingest refused " + id + " for good: " + text); res.setHeader(INBOUND_REFUSED_HEADER, "1"); reply(status, text); };
    if (req.method === "POST" && req.url === "/resend-events" && opts.resend) return resendEvent(req, reply, opts.resend);
    if (req.method === "POST" && req.url === "/heartbeat") return heartbeat(req, reply);
    if (req.method !== "POST" || req.url !== "/ingest") return reply(404, "Not found");
    const h = (name: string) => { const v = req.headers[name]; return typeof v === "string" ? v : ""; };
    const env = { id: h(INBOUND_HEADERS.id), from: h(INBOUND_HEADERS.from), to: h(INBOUND_HEADERS.to), timestamp: Number(h(INBOUND_HEADERS.timestamp)) };
    const signature = h(INBOUND_HEADERS.signature);
    if (!/^[\w-]{8,80}$/.test(env.id) || !env.to || !signature) return reply(400, "Missing delivery headers");
    // Nothing of the body is read until the head signature shows the Worker sent this. The tunnel lets anyone open a
    // request here, and a body that is being read holds one of the few reading places.
    if (!Number.isFinite(env.timestamp) || Math.abs(Date.now() / 1000 - env.timestamp) > INBOUND_WINDOW_S) return reply(401, "Stale delivery");
    if (!/^[0-9a-f]{64}$/.test(signature)) return reply(401, "Bad signature");
    const length = /^\d{1,9}$/.test(h(INBOUND_HEADERS.length)) ? Number(h(INBOUND_HEADERS.length)) : NaN;
    if (await verifyInboundHead(opts.secret, env, length, h(INBOUND_HEADERS.head)) !== "ok") return reply(401, "Bad signature");
    if (length > MAX_MESSAGE) return refuse(413, "Message too large", env.id);
    if (reading >= MAX_READING) return reply(503, "Busy");
    const chunks: Buffer[] = [];
    let size = 0;
    reading++;
    try {
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > length) return reply(400, "Longer than signed");
        chunks.push(c as Buffer);
      }
    } finally { reading--; }
    if (size !== length) return reply(400, "Shorter than signed");
    const raw = new Uint8Array(Buffer.concat(chunks));
    const check = await verifyInbound(opts.secret, env, raw, signature);
    if (check !== "ok") { log("ingest refused " + env.id + ": " + check); return reply(401, check === "stale" ? "Stale delivery" : "Bad signature"); }
    if (opts.store.wasIngested(env.id)) return reply(200, "Already delivered");
    const to = env.to.split(",").map(s => s.trim()).filter(Boolean);
    // Signed by the Worker, so this is its own message and trying again would end the same way.
    if (to.some(t => !/^[^\s<>@]+@[^\s<>@]+$/.test(t)) || (env.from && !/^[^\s<>]*$/.test(env.from))) return refuse(400, "Bad envelope", env.id);
    let message: Uint8Array = raw;
    const headers = readReplyHeaders(raw);
    if (opts.findSent && needsThreadLink(headers)) {
      // Best effort: a failed lookup still delivers the mail, just as its own conversation.
      const ours = await opts.findSent({ subject: baseSubject(headers.subject), to: headers.from }).catch(() => null);
      if (ours) { message = addReference(raw, ours); log("ingest linked " + env.id + " to " + ours); }
    }
    try {
      await deliverLocal({ host: opts.smtp.host, port: opts.smtp.port, from: env.from, to, raw: message });
    } catch (e) {
      // 503 tells the Worker to keep the message in the spool and try again later.
      log("ingest delivery failed " + env.id + ": " + (e instanceof Error ? e.message : String(e)));
      return reply(503, "Mail server unavailable");
    }
    opts.store.markIngested(env.id);
    log("ingest delivered " + env.id + " to " + to.join(", "));
    // Applied after delivery, so the reply is in the mailbox whatever happens here.
    if (opts.onCalendarReply) {
      const text = new TextDecoder().decode(raw);
      const answer = edgeVouches(text) ? readCalendarReply(text) : null;
      if (answer) await opts.onCalendarReply(answer).catch(e => log("ingest reply not applied " + env.id + ": " + (e instanceof Error ? e.message : String(e))));
    }
    if (opts.onCancellation) {
      const cancelled = readCancellation(new TextDecoder().decode(raw));
      if (cancelled) await opts.onCancellation(cancelled).catch(e => log("ingest cancellation not applied " + env.id + ": " + (e instanceof Error ? e.message : String(e))));
    }
    // Not awaited: the mail server files the message a moment after accepting it, and the Worker needn't wait for that.
    if (opts.onDelivered) void opts.onDelivered(headers.from).catch(e => log("ingest notice not posted " + env.id + ": " + (e instanceof Error ? e.message : String(e))));
    return reply(200, "Delivered");
  };
  // A caller that hangs up mid-upload makes the read fail. Left uncaught, that one request would end the whole API
  // process, and anyone can send it: this is the port the tunnel reaches.
  const server = createServer((req, res) => {
    handle(req, res).catch(e => {
      log("ingest request failed: " + (e instanceof Error ? e.message : String(e)));
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      res.end();
    });
  });
  // The Worker checks in every five minutes, signed with the inbound secret. Proves it is deployed, has the right secret,
  // and can reach this machine through the tunnel.
  async function heartbeat(req: IncomingMessage, reply: (status: number, text: string) => void) {
    const h = (name: string) => { const v = req.headers[name]; return typeof v === "string" ? v : ""; };
    for await (const _ of req) return reply(400, "A heartbeat has no body");
    const env = { id: h(INBOUND_HEADERS.id), from: h(INBOUND_HEADERS.from), to: h(INBOUND_HEADERS.to), timestamp: Number(h(INBOUND_HEADERS.timestamp)) };
    if (!/^heartbeat-[\w]{1,20}$/.test(env.id) || env.to !== "worker") return reply(400, "Not a heartbeat");
    const check = await verifyInbound(opts.secret, env, new Uint8Array(), h(INBOUND_HEADERS.signature));
    if (check !== "ok") { log("heartbeat refused: " + check); return reply(401, "Bad signature"); }
    // A Worker whose code sends no head signature has the secret but can't deliver. Refusing
    // its check-in makes the status sheet show it, and the log says what to do.
    if (await verifyInboundHead(opts.secret, env, 0, h(INBOUND_HEADERS.head)) !== "ok") { log("heartbeat refused: the Worker is older than this app. Redeploy it (docs/cloudflare.md, The Worker)."); return reply(401, "Bad signature"); }
    opts.store.set(WORKER_SEEN_KEY, new Date().toISOString());
    return reply(200, "OK");
  }

  // Resend retries until it gets a 2xx, so a repeated event answers 200 without acting twice.
  async function resendEvent(req: IncomingMessage, reply: (status: number, text: string) => void, r: NonNullable<typeof opts.resend>) {
    const h = (name: string) => { const v = req.headers[name]; return typeof v === "string" ? v : ""; };
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > MAX_EVENT) return reply(413, "Event too large");
      chunks.push(c as Buffer);
    }
    const body = Buffer.concat(chunks).toString("utf8");
    const id = h("svix-id");
    const check = await verifyResendEvent(r.secret, { id, timestamp: h("svix-timestamp"), signature: h("svix-signature") }, body);
    if (check !== "ok") { log("resend event refused: " + check); return reply(401, check === "stale" ? "Stale event" : "Bad signature"); }
    if (!/^[\w-]{4,100}$/.test(id)) return reply(400, "Bad event id");
    if (opts.store.wasIngested("resend:" + id)) return reply(200, "Already handled");
    const engagement = readEngagement(body);
    if (engagement && r.onEngagement) {
      try { await r.onEngagement(engagement); }
      catch (e) { log("resend " + engagement.kind + " not recorded " + id + ": " + (e instanceof Error ? e.message : String(e))); return reply(503, "Try again"); }
    }
    const bounce = readBounce(body);
    if (bounce) {
      try { await r.onBounce(bounce); }
      catch (e) { log("resend bounce not applied " + id + ": " + (e instanceof Error ? e.message : String(e))); return reply(503, "Try again"); }
      log("resend bounce: " + bounce.to.join(", "));
    }
    opts.store.markIngested("resend:" + id);
    return reply(200, "OK");
  }

  server.listen(opts.port ?? INGEST_PORT, "127.0.0.1");
  return server;
}
