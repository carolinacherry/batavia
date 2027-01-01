/**
 * Resend's delivery events (webhooks). Resend signs them the Svix way: HMAC-SHA256 over "id.timestamp.body" with the
 * endpoint's secret ("whsec_" + base64), sent as "v1,<base64>" (several, space-separated, while a secret rotates).
 */
const TOLERANCE_SECONDS = 5 * 60;

const b64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const fromB64 = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

/** Compares in constant time for equal lengths, so a near-miss signature takes as long as a wild one. */
function same(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function verifyResendEvent(secret: string, h: { id: string; timestamp: string; signature: string }, body: string, nowMs = Date.now()): Promise<"ok" | "stale" | "bad"> {
  if (!h.id || !/^\d+$/.test(h.timestamp) || !h.signature) return "bad";
  if (Math.abs(nowMs / 1000 - Number(h.timestamp)) > TOLERANCE_SECONDS) return "stale";
  let key: Awaited<ReturnType<typeof crypto.subtle.importKey>>;
  try { key = await crypto.subtle.importKey("raw", fromB64(secret.replace(/^whsec_/, "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); }
  catch { return "bad"; }
  const expected = b64(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(h.id + "." + h.timestamp + "." + body)));
  return h.signature.split(" ").some(s => s.startsWith("v1,") && same(s.slice(3), expected)) ? "ok" : "bad";
}

export interface Bounce { to: string[]; subject: string; reason: string; at: string }

/** A bounce event ("email.bounced"), or null for every other event and anything malformed. */
export function readBounce(body: string): Bounce | null {
  let e: { type?: unknown; created_at?: unknown; data?: { to?: unknown; subject?: unknown; bounce?: { message?: unknown } } };
  try { e = JSON.parse(body); } catch { return null; }
  if (e?.type !== "email.bounced" || !e.data) return null;
  const to = (Array.isArray(e.data.to) ? e.data.to : [e.data.to]).filter((x): x is string => typeof x === "string" && /^[^\s<>@]+@[^\s<>@]+$/.test(x));
  if (!to.length) return null;
  const message = typeof e.data.bounce?.message === "string" ? e.data.bounce.message.slice(0, 500) : "";
  return { to, subject: typeof e.data.subject === "string" ? e.data.subject.slice(0, 300) : "", reason: message || "The receiving server refused it.", at: typeof e.created_at === "string" ? e.created_at : new Date().toISOString() };
}

/** The notice that goes into the conversation of the message that bounced, as a mail server's bounce would. */
export function bounceNotice(b: Bounce, o: { owner: string; hostname: string; messageId: string; inReplyTo?: string | null; now?: number }) {
  // The mail server joins a conversation only when the subject matches too, so a notice that found the message it is
  // about keeps that subject; the From and the first line say what happened.
  const subject = o.inReplyTo && b.subject ? b.subject : "Not delivered: " + (b.subject || "(no subject)");
  const body = ["Your message to " + b.to.join(", ") + " couldn't be delivered.", "", b.reason, "", "Check the address and send it again."].join("\r\n");
  const enc = (s: string) => /^[\x20-\x7e]*$/.test(s) ? s : "=?UTF-8?B?" + btoa(String.fromCharCode(...new TextEncoder().encode(s))) + "?=";
  return [
    "From: Mail delivery <mailer-daemon@" + o.hostname + ">",
    "To: " + o.owner,
    "Subject: " + enc(subject),
    "Date: " + new Date(o.now ?? Date.now()).toUTCString(),
    "Message-ID: <" + o.messageId + ">",
    ...(o.inReplyTo ? ["In-Reply-To: " + o.inReplyTo, "References: " + o.inReplyTo] : []),
    "Auto-Submitted: auto-replied",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    btoa(String.fromCharCode(...new TextEncoder().encode(body))).replace(/.{76}/g, "$&\r\n"),
  ].join("\r\n");
}

/** A delivery, open or click on a message Resend sent. sentAt is when the message was sent, so the right one is found. */
export interface Engagement { kind: "delivered" | "opened" | "clicked"; to: string[]; subject: string; sentAt: string; at: string; link?: string }

/** "email.delivered", "email.opened" or "email.clicked", or null for every other event and anything malformed. Who opened it (IP, browser) is not kept. */
export function readEngagement(body: string): Engagement | null {
  let e: { type?: unknown; created_at?: unknown; data?: { to?: unknown; subject?: unknown; created_at?: unknown; click?: { link?: unknown } } };
  try { e = JSON.parse(body); } catch { return null; }
  const kind = e?.type === "email.delivered" ? "delivered" : e?.type === "email.opened" ? "opened" : e?.type === "email.clicked" ? "clicked" : null;
  if (!kind || !e.data) return null;
  const to = (Array.isArray(e.data.to) ? e.data.to : [e.data.to]).filter((x): x is string => typeof x === "string" && /^[^\s<>@]+@[^\s<>@]+$/.test(x));
  const sentAt = typeof e.data.created_at === "string" && !Number.isNaN(Date.parse(e.data.created_at)) ? e.data.created_at : null;
  if (!to.length || !sentAt) return null;
  const raw = typeof e.data.click?.link === "string" ? e.data.click.link : "";
  // Only web links are kept, so a stored link can never be a javascript: or data: URL when the app shows it.
  const link = kind === "clicked" && /^https?:\/\//i.test(raw) ? raw.slice(0, 500) : undefined;
  return { kind, to, subject: typeof e.data.subject === "string" ? e.data.subject.slice(0, 300) : "", sentAt, at: typeof e.created_at === "string" && !Number.isNaN(Date.parse(e.created_at)) ? e.created_at : new Date().toISOString(), ...(link ? { link } : {}) };
}
