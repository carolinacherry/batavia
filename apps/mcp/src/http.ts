import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { describeCriteria, hasActions, hasCriteria, sieveScript, type MailFilter } from "@batavia/core";
import { htmlToText, parseSearch, withPartMatches, previewText, sanitizeOutgoingHtml } from "@batavia/core";
import { baseSubject, bounceNotice, buildInviteReply, PHISHING_REPORT_ADDRESS, phishingWarning, readInvitation, type Bounce, type Engagement, type Invitation, type ThreadSummary } from "@batavia/core";
import { CALLS_PER_MINUTE, DEFAULT_KEY_EXPIRY, isOwnerAddress, keyExpiresAt, RateLimitError, RollingLimit } from "@batavia/core";
import { customRules, describe, endBefore, excludeOne, OWNER_TIME_ZONE, overrideOne, overridesFrom, rulesFor, shiftSeries, type EventFields, RoomError, SendInProgressError, type CalendarEvent, type Proposal } from "@batavia/core";
import { readFileSync } from "node:fs";
import { Resolver, resolve4, resolveMx, resolveNs } from "node:dns/promises";
import { resolve } from "node:path";
import { config, DATA, ROOT } from "./env";
import { accessTokenChecker, readAccessConfig } from "@batavia/core/access-token";
import { createContext, hashKey, keyHint, newKey, OWNER_NAME_KEY } from "./context";
import { noteSetupFinished, setUsageChoice, startUsage, usageState } from "./usage";
import { issueChallenge, siteOf, verifyAssertion, verifyRegistration, type Passkey } from "./passkeys";
import { createMcpServer } from "./mcp";
import { INGEST_PORT, ingestSecret, resendWebhookSecret, startIngest, WORKER_SEEN_KEY } from "./ingest";
import { deliverLocal } from "./smtp";
import { startReminders } from "./reminders";
import { receiveSetUpAt, saveResendKey, setupState, startSetup, startSignIn } from "./setup";
import { z } from "zod";
import { agentKeyShape, agentShape, agentUpdateShape, labelRenameShape, labelShape, photoShape, threadLabelsShape, filterShape, invitationAnswerShape, draftShape, ownerPostShape, roomShape, roomUpdateShape, ownerEventShape, ownerSendShape, seriesScope, postToRoomShape, agentPostShape, reactionShape, proposeEventShape, proposeRsvpShape, proposeSendShape, meetingMinutes, proposalStatus, roomLimit, searchLimit, waitSeconds } from "./schemas";
import { AccessError, agentService } from "./service";
import { answerInvitation, applyCancellation, InvitationError, isCancelled, organizedBy, othersInvitation } from "./invitation-answers";

const ctx = createContext();
const HUMAN = { kind: "human" as const, id: ctx.owner.id };

const API_URL = "http://127.0.0.1:" + config.apiPort;
const MCP_URL = API_URL + "/mcp";

/** Ids the owner and the app itself use as message and audit authors; an agent named "Owner" must not become one. */
const RESERVED_IDS = new Set(["owner", "human", "system", "autopilot", "executor", "batavia"]);
function uniqueAgentId(name: string) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "agent";
  let id = base;
  for (let n = 2; ctx.store.getAgent(id) || RESERVED_IDS.has(id); n++) id = base + "-" + n;
  return id;
}

/**
 * A message Resend couldn't deliver: a notice goes into its conversation, as a mail server's bounce would, and an
 * agent's send that produced it is marked failed so nobody waits on a reply that can't come.
 */
async function onBounce(b: Bounce) {
  const subject = baseSubject(b.subject);
  const sent = await ctx.mail.findSentMessageId({ subject, to: b.to[0]! }).catch(() => null);
  const domain = ctx.owner.email.split("@")[1] ?? "localhost";
  // The bounce time stands in for the send time: the newest matching message sent before it is the one that bounced.
  await track({ subject: b.subject, to: b.to[0]!, sentAt: b.at }, t => { t.bounced ??= { at: b.at, reason: b.reason }; }).catch(() => {});
  const raw = bounceNotice(b, { owner: ctx.owner.email, hostname: "mail." + domain, messageId: randomUUID() + "@mail." + domain, inReplyTo: sent ? "<" + sent.replace(/^<|>$/g, "") + ">" : null });
  await deliverLocal({ host: "127.0.0.1", port: 2526, from: "", to: [ctx.owner.email], raw: new TextEncoder().encode(raw) });
  const week = Date.now() - 7 * 86_400_000;
  const p = ctx.store.listProposals({ status: ["executed"] }).find(p => p.intent.type === "send" && Date.parse(p.createdAt) > week
    && baseSubject(p.intent.subject) === subject && p.intent.to.some(t => b.to.some(x => x.toLowerCase() === t.email.toLowerCase())));
  if (p) {
    ctx.store.updateProposal(p.id, { status: "failed", result: { ...p.result, error: "Not delivered: " + b.reason } });
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: { kind: "system" as const, id: "resend" }, action: "proposal.failed", proposalId: p.id, threadId: p.intent.threadId, summary: "Not delivered to " + b.to.join(", ") });
  }
}

/** What Resend reported for one sent message: delivered or bounced, then opens and clicks. Counts and times only: not who, where or on what device. */
interface Tracking { deliveredAt?: string; bounced?: { at: string; reason: string }; opens: number; autoOpens?: number; firstOpenedAt?: string; lastOpenedAt?: string; clicks: number; lastClickedAt?: string; links: string[] }
const trackingKey = (emailId: string) => "tracking:" + emailId;
const readTracking = (emailId: string): Tracking | null => { try { const v = ctx.store.get(trackingKey(emailId)); return v ? settleOpens(JSON.parse(v) as Tracking) : null; } catch { return null; } };

/**
 * Gmail's image proxy and Apple Mail fetch the tracking image the moment a message arrives, before anyone has looked. An
 * open within this long of delivery is the mail app, so it is counted apart, not as an open. Runs on every read and write,
 * so it holds whichever event arrives first, and fixes records already stored.
 */
const AUTO_OPEN_MS = 5_000;
function settleOpens(t: Tracking): Tracking {
  while (t.deliveredAt && t.firstOpenedAt && t.opens > 0 && Date.parse(t.firstOpenedAt) - Date.parse(t.deliveredAt) < AUTO_OPEN_MS) {
    t.opens--;
    t.autoOpens = (t.autoOpens ?? 0) + 1;
    // Only the first and last open times are kept, so the next one counted starts from the last.
    if (t.opens === 0 || t.lastOpenedAt === t.firstOpenedAt) { delete t.firstOpenedAt; if (t.opens === 0) delete t.lastOpenedAt; }
    else t.firstOpenedAt = t.lastOpenedAt;
  }
  return t;
}

/** Changes the record of the sent message an event belongs to: same conversation, same recipient, sent by then. */
async function track(q: { subject: string; to: string; sentAt: string }, change: (t: Tracking) => void) {
  // Resend's send time and the mail store's can differ by a little; a minute either way still picks the right message.
  const before = new Date(Date.parse(q.sentAt) + 60_000).toISOString();
  const sent = await ctx.mail.findSentEmail({ subject: baseSubject(q.subject), to: q.to, before });
  if (!sent) return;
  const t = readTracking(sent.id) ?? { opens: 0, clicks: 0, links: [] };
  change(t);
  ctx.store.set(trackingKey(sent.id), JSON.stringify(settleOpens(t)));
}

/** Records a delivery, open or click on the sent message it belongs to. */
async function onEngagement(e: Engagement) {
  await track({ subject: e.subject, to: e.to[0]!, sentAt: e.sentAt }, t => {
    if (e.kind === "delivered") t.deliveredAt ??= e.at;
    else if (e.kind === "opened") { t.opens++; t.firstOpenedAt ??= e.at; t.lastOpenedAt = e.at; }
    // (settleOpens, after this, moves an open right after delivery to autoOpens.)
    else { t.clicks++; t.lastClickedAt = e.at; if (e.link && !t.links.includes(e.link)) t.links = [...t.links, e.link].slice(-10); }
  });
}

/**
 * Everyone the owner has mail with, for recipient suggestions: people they wrote to first (Gmail ranks them highest), then
 * people who wrote to them, newest first, then contacts. Built from thread summaries and kept for a minute, so typing doesn't
 * reread the mailbox on every key.
 */
let peopleCache: { at: number; list: Promise<{ name?: string; email: string }[]> } | null = null;
function people() {
  if (peopleCache && Date.now() - peopleCache.at < 60_000) return peopleCache.list;
  const list = (async () => {
    const seen = new Map<string, { name?: string; email: string; score: number }>();
    const add = (p: { name?: string | null; email: string }, score: number) => {
      const key = p.email.toLowerCase();
      if (!/^[^\s<>@]+@[^\s<>@]+$/.test(key) || isOwnerAddress(ctx.owner, key) || /^(no-?reply|mailer-daemon|postmaster)@/.test(key)) return;
      const had = seen.get(key);
      seen.set(key, { name: had?.name ?? (p.name || undefined), email: p.email, score: (had?.score ?? 0) + score });
    };
    const [sent, received, contacts] = await Promise.all([
      ctx.mail.searchThreads({ mailbox: "sent", limit: 300 }).catch(() => []),
      ctx.mail.searchThreads({ mailbox: "inbox", limit: 300 }).catch(() => []),
      ctx.contacts.search().catch(() => []),
    ]);
    // Newer threads count a little more, so someone from last week outranks someone from last year.
    const weigh = (list: ThreadSummary[], base: number) => list.forEach((t, i) => t.participants.forEach(p => add(p, base + 1 / (i + 1))));
    weigh(sent, 3);
    weigh(received, 1);
    for (const c of contacts) add(c, 0.5);
    return [...seen.values()].sort((a, b) => b.score - a.score).map(({ name, email }) => ({ ...(name ? { name } : {}), email }));
  })();
  peopleCache = { at: Date.now(), list };
  list.catch(() => { peopleCache = null; });
  return list;
}

/** Puts the agent in exactly these rooms. Unknown room ids are ignored. */
function setAgentRooms(agentId: string, roomIds: string[]) {
  for (const room of ctx.store.listRooms()) {
    const has = room.memberIds.includes(agentId), want = roomIds.includes(room.id);
    if (has !== want) ctx.store.setRoomMembers(room.id, want ? [...room.memberIds, agentId] : room.memberIds.filter(x => x !== agentId));
  }
}

class HttpError extends Error { constructor(readonly status: number, message: string) { super(message); } }
/** 428: this action needs Touch ID. The app asks the device to sign for `purpose` and sends the same request again. */
class PasskeyNeeded extends HttpError { constructor(readonly purpose: string) { super(428, "Confirm with Touch ID"); } }

/** Largest request body accepted from anyone: a resized photo is well under this, and nothing else comes close. */
const MAX_BODY = 1_000_000;
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, "Body too large");
    chunks.push(c as Buffer);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>; } catch { throw new HttpError(400, "Body must be JSON"); }
}
/** A raw request body up to `limit` bytes (file uploads). */
async function rawBody(req: IncomingMessage, limit: number): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new HttpError(413, "Files can be up to 25 MB per message.");
    chunks.push(c as Buffer);
  }
  return new Uint8Array(Buffer.concat(chunks));
}
const MAX_UPLOAD = 25 * 1024 * 1024;

/** Monday to Monday around today, as local date-times: what the calendar lists when a caller names no dates. */
function thisWeek() {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - (day.getDay() + 6) % 7);
  const stamp = (d: Date) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0") + "T00:00:00";
  const from = stamp(day);
  day.setDate(day.getDate() + 7);
  return { from, to: stamp(day) };
}
function send(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}
const bearer = (req: IncomingMessage) => /^Bearer (.+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? null;
function isHuman(req: IncomingMessage) {
  const given = Buffer.from(String(req.headers["x-human-token"] ?? ""));
  const want = Buffer.from(config.humanToken);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** For the approval screen: the agent's previous version on the same thread, so the UI can show a diff. */
function baselineFor(p: Proposal) {
  if (p.intent.type !== "send" || !p.intent.threadId) return null;
  // The agent's previous draft on this thread, whatever happened to it. Only if that one didn't go out is this a revision of it;
  // a draft sent in between makes this a new email, and comparing it with an older rejected one would mislead.
  const previous = ctx.store.listProposals({ agentId: p.agentId, threadId: p.intent.threadId })
    .filter(x => x.id !== p.id && x.intent.type === "send" && x.createdAt < p.createdAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return previous && (previous.status === "rejected" || previous.status === "failed")
    ? { proposalId: previous.id, status: previous.status, reason: previous.reason, intent: previous.intent } : null;
}

function parse<S extends z.ZodRawShape>(shape: S, value: unknown) {
  const r = z.object(shape).safeParse(value);
  if (!r.success) throw new HttpError(400, "Invalid input: " + r.error.issues.map(i => i.path.join(".") + " " + i.message).join("; "));
  return r.data;
}

/** The setup page's test message: where it went and, once it arrives, the reply. Stored, so the step stays ticked after a restart. */
type SetupTest = { to: string; threadId: string; sentAt: string; repliedAt?: string };
const SETUP_TEST_KEY = "setup:test";
let setupTest: SetupTest | null | undefined;
const saveSetupTest = (t: SetupTest) => { setupTest = t; ctx.store.set(SETUP_TEST_KEY, JSON.stringify(t)); };
async function setupTestState() {
  if (setupTest === undefined) { try { setupTest = JSON.parse(ctx.store.get(SETUP_TEST_KEY) || "null") as SetupTest | null; } catch { setupTest = null; } }
  if (!setupTest) return null;
  if (!setupTest.repliedAt) {
    const thread = await ctx.mail.getThread(setupTest.threadId).catch(() => null);
    const reply = thread?.emails.find(e => e.from.some(f => f.email.toLowerCase() === setupTest!.to) && e.receivedAt > setupTest!.sentAt);
    if (reply) setupTest.repliedAt = reply.receivedAt;
    // If the reply started its own conversation (some relays rewrite the ids threading relies on), its subject still says what it answers.
    if (!setupTest.repliedAt) {
      const found = (await ctx.mail.searchThreads({ text: setupTest.to, limit: 10 }).catch(() => []))
        .find(s => /test from your new address/i.test(s.subject) && s.lastFrom.email.toLowerCase() === setupTest!.to && s.lastAt > setupTest!.sentAt);
      if (found) setupTest.repliedAt = found.lastAt;
    }
    if (setupTest.repliedAt) saveSetupTest(setupTest);
  }
  // On every read, not only when the reply is first seen: the owner may choose Share after it (usage.ts sends it once).
  if (setupTest.repliedAt) void noteSetupFinished();
  return setupTest;
}

/**
 * The dev proxy attaches the owner token to every /api/ui request, so a page on another site must
 * never get one through. Browsers send Sec-Fetch-Site and Origin; scripts and the proxy itself
 * send neither, and still need the owner token.
 */
function crossSite(req: IncomingMessage) {
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try { return new URL(origin).host !== req.headers.host; } catch { return true; }
}

/*
 * Touch ID: what agents propose and anything that gives them more power needs the owner's fingerprint. Mail the
 * owner sends from the app doesn't. Passkeys' public keys live in the store. The first one turns Touch ID on; any later device waits until a
 * passkey already added approves it, so a program on this Mac can't add its own.
 */
const APP_HOST = readAccessConfig(DATA)?.hostname ?? null;
interface PendingPasskey extends Passkey { pendingId: string }
const readList = <T,>(key: string): T[] => { try { return JSON.parse(ctx.store.get(key) ?? "[]") as T[]; } catch { return []; } };
const passkeys = () => readList<Passkey>("passkeys");
const pendingPasskeys = () => readList<PendingPasskey>("passkeys.pending");
const savePasskeys = (list: Passkey[]) => ctx.store.set("passkeys", JSON.stringify(list));
const savePending = (list: PendingPasskey[]) => ctx.store.set("passkeys.pending", JSON.stringify(list));
const publicPasskey = <T extends Passkey>({ publicKey: _key, ...rest }: T) => rest;
const assertionShape = z.object({ id: z.string().max(1400), clientDataJSON: z.string().max(4000), authenticatorData: z.string().max(4000), signature: z.string().max(400) });
const registrationShape = z.object({ id: z.string().max(1400), publicKey: z.string().max(400), clientDataJSON: z.string().max(4000), authenticatorData: z.string().max(4000) });
function siteFor(req: IncomingMessage) {
  const site = siteOf(req.headers.origin, APP_HOST);
  if (!site) throw new HttpError(403, "Touch ID works in the app at localhost:5190" + (APP_HOST ? " or " + APP_HOST : "") + ".");
  return site;
}

/** The owner's switch: off keeps the devices and stops asking. */
const touchIdOn = () => passkeys().length > 0 && ctx.store.get("passkeys.off") !== "1";
/**
 * Throws unless the request carries Touch ID for exactly this action. Until the owner adds a passkey, or while the switch
 * is off, everything works as before. `always` is for the passkeys themselves and the switch: a program that could add a
 * device or flip the switch while it's off would hold a way in for when it's on again.
 */
function requirePasskey(req: IncomingMessage, purpose: string, always = false) {
  const keys = passkeys();
  if (!keys.length || (!always && !touchIdOn())) return;
  const raw = req.headers["x-passkey"];
  if (typeof raw !== "string") throw new PasskeyNeeded(purpose);
  const site = siteFor(req);
  let given: unknown;
  try { given = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")); } catch { throw new HttpError(400, "Unreadable Touch ID response."); }
  const a = assertionShape.safeParse(given);
  if (!a.success) throw new HttpError(400, "Unreadable Touch ID response.");
  const key = keys.find(k => k.id === a.data.id);
  if (!key) throw new HttpError(403, "That passkey isn't one of yours.");
  const count = verifyAssertion(a.data, key, purpose, site.rpId, site.origin);
  if (typeof count === "string") throw new HttpError(403, count);
  savePasskeys(keys.map(k => k.id === key.id ? { ...k, signCount: count, lastUsedAt: new Date().toISOString() } : k));
}

async function ui(req: IncomingMessage, res: ServerResponse, path: string, url: URL) {
  if (crossSite(req)) throw new HttpError(403, "Cross-site requests are not allowed");
  if (!isHuman(req)) throw new HttpError(401, "Owner session required");
  // A JSON content type forces a CORS preflight, so a cross-site form or no-cors fetch cannot write. A file upload is raw
  // bytes instead; its required custom header forces the same preflight, which the API never approves.
  const upload = req.method === "POST" && path === "/uploads" && typeof req.headers["x-file-name"] === "string";
  if (req.method !== "GET" && !upload && !/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "Content-Type must be application/json");
  const m = req.method ?? "GET";
  if (m === "GET" && path === "/status") {
    const store = await ctx.mail.listMailboxes().then(() => ({ ok: true }), (e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    let backup: unknown = null;
    try { backup = JSON.parse(readFileSync(resolve(DATA, "data", "backup-status.json"), "utf8")); } catch { /* never ran */ }
    // The tunnel that brings mail in: cloudflared answers /ready on the first free port from 20241 when it is connected.
    let tunnel: { ok: boolean; connections?: number; error?: string } = { ok: false, error: "cloudflared isn't answering on ports 20241 to 20245" };
    for (let port = 20241; port <= 20245 && !tunnel.ok; port++) {
      try {
        const r = await fetch("http://127.0.0.1:" + port + "/ready", { signal: AbortSignal.timeout(1500) });
        const j = await r.json() as { readyConnections?: number };
        tunnel = r.ok && (j.readyConnections ?? 0) > 0 ? { ok: true, connections: j.readyConnections } : { ok: false, connections: j.readyConnections ?? 0, error: "running, but not connected to Cloudflare" };
      } catch { /* not this port */ }
    }
    // Where the internet delivers mail for the domain: Cloudflare Email Routing's servers, or mail never reaches the tunnel.
    const domain = ctx.owner.email.split("@")[1] ?? "";
    const readMx = (lookup: Promise<{ exchange: string; priority: number }[]>) => lookup.then(list => {
      const hosts = list.sort((a, b) => a.priority - b.priority).map(m => m.exchange);
      return hosts.some(h => /\.mx\.cloudflare\.net\.?$/i.test(h)) ? { ok: true, domain, hosts } : { ok: false, domain, hosts, error: hosts.length ? "points to " + hosts[0] + ", not Cloudflare" : "no MX records" };
    }, (e: unknown) => ({ ok: false, domain, hosts: [] as string[], error: e instanceof Error ? e.message : String(e) }));
    let mx = await readMx(resolveMx(domain));
    // The network's resolver can keep answering "no records" for half an hour after Email Routing adds them, so a bad
    // answer is checked against the domain's own nameservers. If they can't be reached, the first answer stands.
    if (!mx.ok && inboundSecret) {
      const direct = await readMx((async () => {
        const servers = (await Promise.all((await resolveNs(domain)).slice(0, 2).map(ns => resolve4(ns)))).flat();
        const resolver = new Resolver({ timeout: 1500, tries: 1 });
        resolver.setServers(servers);
        return resolver.resolveMx(domain);
      })());
      if (direct.ok) mx = direct;
    }
    // The folders go into the fix prompt, so a coding agent knows where the project and the running copy are.
    return send(res, 200, { project: DATA, running: ROOT, mailStore: store, tunnel: inboundSecret ? tunnel : null, mx: inboundSecret ? mx : null, worker: inboundSecret ? { lastSeen: ctx.store.get(WORKER_SEEN_KEY), setUpAt: receiveSetUpAt() } : null, inbound: { ready: !!inboundSecret, lastAt: ctx.store.lastIngestedAt() }, outbound: { ready: config.outbound, lastAt: ctx.store.lastSentAt() }, backup });
  }
  if (m === "GET" && path === "/bootstrap") return send(res, 200, { owner: ctx.owner, ownerPhoto: ctx.store.getPhoto("owner")?.updatedAt ?? null, agents: ctx.store.listAgents(), mcpUrl: MCP_URL, apiUrl: API_URL, mailboxes: await ctx.mail.listMailboxes(), rooms: ctx.store.listRooms(), timeZone: OWNER_TIME_ZONE, pending: ctx.store.listProposals({ status: ["pending"] }).length, outbound: config.outbound, signature: ctx.store.get("signature") ?? "", touchId: touchIdOn(), usage: usageState(), tips: readTips(), introSeen: introSeen(), agentsPausedAt: ctx.pausedAt(),
    // The hosted agents' public address, once its Cloudflare Access application is set up (data/access-agents.json).
    agentsUrl: agentAccessConfig ? "https://" + agentAccessConfig.hostname : null, pausedAgents: ctx.pausedAgents(), autopilotSince: ctx.autopilotSince(), autopilotHold: ctx.autopilotHold(),
    // Totals for the sidebar: Snoozed and Starred count threads, not unread ones.
    snoozed: ctx.store.snoozes().size, starred: (await ctx.mail.searchThreads({ mailbox: "starred", limit: 500 })).length, drafts: (await ctx.mail.searchThreads({ mailbox: "drafts", limit: 500 })).length });
  if (m === "GET" && path === "/threads") {
    const mailbox = url.searchParams.get("mailbox") ?? undefined;
    const snoozed = ctx.store.snoozes();
    // Snoozed threads wait in Archive; they show in Snoozed, not in Archive, until they come back.
    const search = parseSearch(url.searchParams.get("q") ?? "");
    // in:anywhere leaves the open folder for every folder but Spam and Trash.
    const where = search.anywhere ? undefined : mailbox === "snoozed" ? "archive" : mailbox;
    const found = await ctx.mail.searchThreads({ ...search, mailbox: where, limit: 200 });
    // The mail server matches whole words. The newest conversations are also matched on part of a word, and added.
    const list = search.text ? withPartMatches(found, await ctx.mail.searchThreads({ ...search, text: undefined, mailbox: where, limit: 200 }), search.text) : found;
    const shown = search.anywhere ? list.filter(t => !t.mailboxIds.length || t.mailboxIds.some(id => id !== "junk" && id !== "trash"))
      : mailbox === "snoozed" ? list.filter(t => snoozed.has(t.id)) : mailbox === "archive" ? list.filter(t => !snoozed.has(t.id)) : list;
    return send(res, 200, shown.map(t => snoozed.has(t.id) ? { ...t, snoozedUntil: snoozed.get(t.id) } : t));
  }
  const sn = /^\/threads\/([\w-]+)\/(snooze|unsnooze)$/.exec(path);
  if (m === "POST" && sn) {
    const id = sn[1]!;
    if (sn[2] === "unsnooze") {
      ctx.store.unsnooze(id); await ctx.mail.move(id, "inbox");
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "mail.unsnoozed", threadId: id, summary: "Unsnoozed" });
      return send(res, 200, { ok: true });
    }
    const until = String((await body(req)).until ?? "");
    const at = Date.parse(until);
    if (!Number.isFinite(at) || at <= Date.now() || at > Date.now() + 366 * 86_400_000) throw new HttpError(400, "Pick a time in the next year");
    await ctx.mail.move(id, "archive");
    ctx.store.snooze(id, new Date(at).toISOString());
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "mail.snoozed", threadId: id, summary: "Snoozed until " + new Date(at).toISOString() });
    return send(res, 200, { ok: true, until: new Date(at).toISOString() });
  }
  let r = /^\/threads\/([\w-]+)$/.exec(path);
  if (m === "GET" && r) {
    const thread = await ctx.mail.getThread(r[1]!);
    if (!thread) throw new HttpError(404, "No thread");
    const invitations: Record<string, Invitation & { mine: string | null; inCalendar: boolean; cancelled: boolean }> = {};
    for (const e of thread.emails) {
      if (!(e.attachments ?? []).some(a => /calendar|ics/i.test(a.type) || /\.ics$/i.test(a.name ?? ""))) continue;
      const inv = await othersInvitation(ctx, e.id).catch(() => null);
      if (!inv) continue;
      // Only this organizer's event is this invitation's: another event that happens to share the ID says nothing about it.
      const found = await ctx.calendar.findEventByUid(inv.uid).catch(() => null);
      const ev = found && organizedBy(found, inv.organizer.email) ? found : null;
      // The owner's answer: from the calendar once answered, else what the invitation itself says.
      const mine = ev ? Object.values(ev.participants).find(p => isOwnerAddress(ctx.owner, p.email))?.participationStatus
        : inv.attendees.find(a => isOwnerAddress(ctx.owner, a.email))?.status;
      invitations[e.id] = { ...inv, mine: mine && mine !== "needs-action" ? mine : null, inCalendar: !!ev, cancelled: isCancelled(ctx, inv) };
    }
    // Received messages whose sender may be forged, with why.
    const phishing: Record<string, string> = {};
    for (const e of thread.emails) { const w = isOwnerAddress(ctx.owner, e.from[0]?.email ?? "") ? null : phishingWarning(e); if (w) phishing[e.id] = w; }
    const tracking: Record<string, Tracking> = {};
    for (const e of thread.emails) { const t = e.mailboxIds.sent ? readTracking(e.id) : null; if (t) tracking[e.id] = t; }
    return send(res, 200, { thread, invitations, tracking, phishing, proposals: ctx.store.listProposals({ threadId: thread.id }), audit: ctx.store.listAudit({ threadId: thread.id, limit: 50 }) });
  }
  // The owner answers someone else's invitation: the event goes into (or stays in) the calendar, and the organizer gets
  // the answer by email. No goes: the event leaves the calendar. A cancellation from the organizer is removed the same way.
  if (m === "POST" && path === "/invitations/respond") {
    const b = parse(invitationAnswerShape, await body(req));
    try { await answerInvitation(ctx, b.emailId, b.status, HUMAN); }
    catch (e) { if (e instanceof InvitationError) return send(res, e.status, { error: e.message }); throw e; }
    return send(res, 200, { ok: true });
  }
  r = /^\/threads\/([\w-]+)\/(seen|archive|flag|trash|spam|inbox)$/.exec(path);
  if (m === "POST" && r) {
    const b = await body(req);
    if (r[2] === "seen") await ctx.mail.setKeywords(r[1]!, { seen: b.seen !== false });
    if (r[2] === "flag") await ctx.mail.setKeywords(r[1]!, { flagged: b.flagged !== false });
    if (r[2] === "spam") { await ctx.mail.move(r[1]!, "junk"); ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "mail.spam", threadId: r[1]!, summary: "Reported as spam" }); }
    // Back to Inbox: Not spam, restore from Trash or Archive, and Undo.
    if (r[2] === "inbox") { await ctx.mail.move(r[1]!, "inbox"); ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "mail.restored", threadId: r[1]!, summary: "Moved to Inbox" }); }
    if (r[2] === "trash") { await ctx.mail.move(r[1]!, "trash"); ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "mail.trashed", threadId: r[1]!, summary: "Moved to Trash" }); }
    if (r[2] === "archive") { await ctx.mail.move(r[1]!, "archive"); ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "mail.archived", threadId: r[1]!, summary: "Archived" }); }
    return send(res, 200, { ok: true });
  }
  // People to suggest in To, Cc and Bcc: whoever matches the start of a name word or the address.
  if (m === "GET" && path === "/people") {
    const text = (url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 100);
    if (!text) return send(res, 200, []);
    const matches = (p: { name?: string; email: string }) => p.email.toLowerCase().startsWith(text) || (p.name ?? "").toLowerCase().split(/\s+/).some(w => w.startsWith(text));
    return send(res, 200, (await people()).filter(matches).slice(0, 6));
  }
  // First-run setup: each card runs its script and the page polls for the rows as they finish (./setup.ts).
  if (m === "GET" && path === "/setup") return send(res, 200, { ...setupState(), sending: config.outbound, test: await setupTestState(), demo: config.demoFixtures, steps: setupSteps() });
  // The last card: a real message to an address the owner already uses, then a wait for their reply to come back in.
  // The demo has no mailbox to set up, and the setup scripts act on real Cloudflare and Resend accounts.
  if (config.demoFixtures && m === "POST" && path.startsWith("/setup/")) throw new HttpError(409, "Setup is off in the demo.");
  if (m === "POST" && path === "/setup/test") {
    const b = parse({ to: z.string().email().max(254) }, await body(req));
    const to = b.to.toLowerCase();
    // A reply from inside the domain never leaves this Mac, so it would prove nothing about sending or receiving.
    if (to.split("@")[1] === ctx.owner.email.split("@")[1]?.toLowerCase()) throw new HttpError(400, "Use an address outside " + ctx.owner.email.split("@")[1] + ", one you already read somewhere else.");
    if (!config.outbound) throw new HttpError(409, "Sending isn't set up yet. Finish the Send step first.");
    const sent = await ctx.pipeline.ownerSend({ to: [{ email: to }], subject: "Test from your new address",
      body: "This came from " + ctx.owner.email + ". Reply to it, and your reply should show up on the setup page." });
    saveSetupTest({ to, threadId: sent.threadId, sentAt: new Date().toISOString() });
    return send(res, 200, { test: await setupTestState() });
  }
  if (m === "POST" && path === "/setup/run") {
    const b = parse({ card: z.enum(["address", "receive", "send"]), apply: z.boolean(), address: z.string().max(254).optional() }, await body(req));
    try { startSetup(b.card, b.apply, b.address); } catch (e) { throw new HttpError(409, (e as Error).message); }
    return send(res, 202, setupState());
  }
  if (m === "POST" && path === "/setup/signin") return send(res, 200, await startSignIn());
  if (m === "POST" && path === "/setup/resend-key") {
    const b = parse({ key: z.string().max(300) }, await body(req));
    try { await saveResendKey(b.key.trim()); } catch (e) { throw new HttpError(400, (e as Error).message); }
    return send(res, 200, { saved: true });
  }
  // Usage counts (opt-in, apps/mcp/src/usage.ts): the owner's choice, asked in setup and changed from the account menu.
  if (m === "GET" && path === "/usage") return send(res, 200, usageState());
  if (m === "POST" && path === "/usage") {
    const b = parse({ share: z.boolean() }, await body(req));
    await setUsageChoice(b.share ? "share" : "none");
    if (b.share) void setupTestState().catch(() => {});
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "usage.changed", summary: b.share ? "Chose to share anonymous analytics" : "Chose not to share analytics" });
    return send(res, 200, usageState());
  }
  if (m === "GET" && path === "/passkeys") return send(res, 200, { on: touchIdOn(), passkeys: passkeys().map(publicPasskey), pending: pendingPasskeys().map(publicPasskey) });
  if (m === "POST" && path === "/passkeys/switch") {
    const b = parse({ on: z.boolean() }, await body(req));
    if (!passkeys().length) throw new HttpError(409, "Add this device first.");
    // Turning it off takes power from the owner's fingerprint, so it needs one. Turning it on needs nothing.
    if (!b.on) requirePasskey(req, "touchid.off", true);
    if (b.on !== touchIdOn()) {
      ctx.store.set("passkeys.off", b.on ? "0" : "1");
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: b.on ? "touchid.on" : "touchid.off", summary: b.on ? "Turned on Touch ID" : "Turned off Touch ID" });
    }
    return send(res, 200, { on: b.on });
  }
  if (m === "POST" && path === "/passkeys/challenge") {
    const b = parse({ purpose: z.string().min(1).max(160) }, await body(req));
    // Off: nothing to sign, wherever the app is open.
    if (b.purpose !== "register" && !passkeys().length) return send(res, 200, { on: false, challenge: "", rpId: "", credentialIds: [] });
    const site = siteFor(req);
    // Adding: the device is told which passkeys it already holds, so it doesn't make a second. Signing: which ones count.
    const known = b.purpose === "register" ? [...passkeys(), ...pendingPasskeys()] : passkeys();
    return send(res, 200, { on: passkeys().length > 0, challenge: issueChallenge(b.purpose, site.rpId, site.origin), rpId: site.rpId, credentialIds: known.filter(k => k.rpId === site.rpId).map(k => k.id) });
  }
  if (m === "POST" && path === "/passkeys") {
    const b = parse({ name: z.string().trim().max(60), registration: registrationShape }, await body(req));
    const site = siteFor(req);
    const key = verifyRegistration(b.registration, site.rpId, site.origin, b.name);
    if (typeof key === "string") throw new HttpError(400, key);
    const keys = passkeys();
    if (keys.some(k => k.id === key.id)) throw new HttpError(409, "This passkey is already added.");
    if (!keys.length) {
      savePasskeys([key]);
      ctx.store.set("passkeys.off", "0");
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "passkey.added", summary: "Turned on Touch ID with " + key.name });
      return send(res, 200, { added: publicPasskey(key) });
    }
    const waiting = { ...key, pendingId: "pk-" + randomUUID().slice(0, 8) };
    savePending([...pendingPasskeys().filter(p => p.id !== key.id).slice(-4), waiting]);
    return send(res, 200, { pending: publicPasskey(waiting) });
  }
  r = /^\/passkeys\/pending\/(pk-[\w-]+)\/(approve|dismiss)$/.exec(path);
  if (m === "POST" && r) {
    const waiting = pendingPasskeys().find(p => p.pendingId === r![1]);
    if (!waiting) throw new HttpError(404, "No passkey is waiting with that id.");
    if (r[2] === "approve") {
      requirePasskey(req, "passkey.add:" + waiting.pendingId, true);
      const { pendingId: _id, ...key } = waiting;
      savePasskeys([...passkeys().filter(k => k.id !== key.id), key]);
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "passkey.added", summary: "Added the passkey " + key.name });
    }
    savePending(pendingPasskeys().filter(p => p.pendingId !== waiting.pendingId));
    return send(res, 200, { ok: true });
  }
  r = /^\/passkeys\/([\w-]+)\/remove$/.exec(path);
  if (m === "POST" && r) {
    const key = passkeys().find(k => k.id === r![1]);
    if (!key) throw new HttpError(404, "No passkey with that id.");
    requirePasskey(req, "passkey.remove:" + key.id, true);
    const left = passkeys().filter(k => k.id !== key.id);
    savePasskeys(left);
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "passkey.removed", summary: left.length ? "Removed the passkey " + key.name : "Turned off Touch ID (removed " + key.name + ")" });
    return send(res, 200, { ok: true });
  }
  // Pause all agents: every agent request is refused with 423 until the owner resumes. Owner only, like everything under /api/ui.
  // With agentId, just that agent; its key stays valid, unlike revoking it.
  if (m === "POST" && path === "/settings/pause") {
    const b = parse({ paused: z.boolean(), agentId: z.string().max(100).optional() }, await body(req));
    if (!b.paused) requirePasskey(req, "unpause");
    const agent = b.agentId ? ctx.store.getAgent(b.agentId) : null;
    if (b.agentId && !agent) return send(res, 404, { error: "No agent " + b.agentId });
    if (ctx.setPaused(b.paused, agent?.id)) {
      const who = agent ? agent.name : "all agents";
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: b.paused ? "agents.paused" : "agents.resumed", summary: (b.paused ? "Paused " : "Resumed ") + who });
      // Pause also stops what Autopilot is holding: those replies wait for the owner instead of leaving after Resume.
      if (b.paused) ctx.pipeline.holdBackAll(agent ? "You paused " + agent.name : "You paused all agents", agent?.id);
    }
    return send(res, 200, { agentsPausedAt: ctx.pausedAt(), pausedAgents: ctx.pausedAgents() });
  }
  // Autopilot: the owner's switch. Owner only, like everything under /api/ui; agents can't reach it.
  if (m === "POST" && path === "/settings/autopilot") {
    const b = parse({ on: z.boolean(), holdSeconds: z.union([z.literal(10), z.literal(60)]).optional() }, await body(req));
    // Turning it off only takes power away, so it needs no Touch ID.
    if (b.on) requirePasskey(req, "autopilot");
    const holdBefore = ctx.autopilotHold();
    if (ctx.setAutopilot(b.on, b.holdSeconds)) {
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: b.on ? "autopilot.on" : "autopilot.off", summary: b.on ? "Turned on Autopilot, with " + ctx.autopilotHold() + " seconds to undo" : "Turned off Autopilot" });
      if (!b.on) ctx.pipeline.holdBackAll("You turned off Autopilot");
    } else if (b.on && ctx.autopilotHold() !== holdBefore) {
      // Changed while on: new replies wait the new time; one already in its hold keeps the time it was given.
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "autopilot.hold", summary: "Changed Autopilot's time to undo to " + ctx.autopilotHold() + " seconds" });
    }
    return send(res, 200, { autopilotSince: ctx.autopilotSince(), autopilotHold: ctx.autopilotHold() });
  }
  // Tips: whether they show, which ones the owner has seen, and whether the first tour has started. Kept with the account.
  if (m === "POST" && path === "/settings/tips") {
    const b = parse({ off: z.boolean().optional(), seen: z.array(z.enum(TIP_IDS)).max(TIP_IDS.length).optional(), toured: z.boolean().optional() }, await body(req));
    const next = { ...readTips(), ...b, ...(b.seen ? { seen: [...new Set(b.seen)] } : {}) };
    ctx.store.set("tips", JSON.stringify(next));
    return send(res, 200, next);
  }
  // The first-run intro has been seen or skipped. Kept with the account, so another browser doesn't replay it.
  if (m === "POST" && path === "/settings/intro-seen") { ctx.store.set("intro.seen", "1"); return send(res, 200, { introSeen: true }); }
  if (m === "POST" && path === "/settings/name") {
    // The name on outgoing mail and invitations. It goes into a From header, so no line breaks, quotes or angle brackets.
    const b = parse({ name: z.string().trim().min(1).max(80).regex(/^[^\x00-\x1f\x7f<>"]+$/) }, await body(req));
    ctx.store.set(OWNER_NAME_KEY, b.name);
    ctx.owner.name = b.name;
    return send(res, 200, { ok: true });
  }
  if (m === "POST" && path === "/settings/signature") {
    // Editor HTML, shown in compose through the editor's own sanitizer and sent through the outgoing allowlist.
    const b = parse({ html: z.string().max(20_000) }, await body(req));
    ctx.store.set("signature", b.html);
    return send(res, 200, { ok: true });
  }
  // A file for a message about to be sent. The name travels URI-encoded in a header so the body stays the raw file.
  if (m === "POST" && path === "/uploads") {
    const name = decodeURIComponent(String(req.headers["x-file-name"] ?? "")).replace(/[\r\n"]/g, "").slice(0, 255) || "attachment";
    const type = /^[\w.+-]+\/[\w.+-]+$/.test(String(req.headers["content-type"] ?? "")) ? String(req.headers["content-type"]) : "application/octet-stream";
    const data = await rawBody(req, MAX_UPLOAD);
    if (!data.length) throw new HttpError(400, "Empty file");
    return send(res, 200, { blobId: await ctx.mail.uploadFile(data, type), name, type, size: data.length });
  }
  // An attachment, always as a download: an attached HTML or SVG file must never open inside the app.
  r = /^\/emails\/([\w-]+)\/attachments\/([\w-]+)$/.exec(path);
  if (m === "GET" && r) {
    const file = await ctx.mail.getAttachment(r[1]!, r[2]!);
    if (!file) throw new HttpError(404, "No attachment");
    const ascii = file.name.replace(/[^\x20-\x7e]+/g, "_").replace(/["\\]/g, "_");
    res.writeHead(200, { "content-type": "application/octet-stream", "x-content-type-options": "nosniff", "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": "attachment; filename=\"" + ascii + "\"; filename*=UTF-8''" + encodeURIComponent(file.name) });
    return void res.end(file.data);
  }
  // The message as received, for Show original (inline) and Download (as an .eml file).
  r = /^\/emails\/([\w-]+)\/raw$/.exec(path);
  if (m === "GET" && r) {
    const got = await ctx.mail.getRaw(r[1]!);
    if (!got) throw new HttpError(404, "No message");
    const name = (got.subject.replace(/[^\w .-]+/g, "").trim().slice(0, 60) || "message") + ".eml";
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store",
      ...(url.searchParams.has("download") ? { "content-disposition": "attachment; filename=\"" + name + "\"" } : {}) });
    return void res.end(got.raw);
  }
  // Filters and muted conversations run on the mail server as one Sieve script; it is rebuilt after any change to them
  // or to a label's name, since filters file mail into labels by path.
  const readFilters = (): MailFilter[] => { try { return JSON.parse(ctx.store.get("filters") ?? "[]") as MailFilter[]; } catch { return []; } };
  const rebuildFilters = async () => {
    const boxes = await ctx.mail.listMailboxes();
    const byId = new Map(boxes.map(b => [b.id, b]));
    const pathOf = (id: string): string | null => { const b = byId.get(id); if (!b) return null; const up = b.parentId ? pathOf(b.parentId) : ""; return up === null ? null : (up ? up + "/" : "") + b.name; };
    const named = (role: string, fallback: string) => boxes.find(b => b.role === role)?.name ?? fallback;
    await ctx.mail.setFilterScript(sieveScript({ filters: readFilters(), mutedMessageIds: await ctx.mail.mutedMessageIds(), mailboxPath: pathOf, archive: named("archive", "Archive"), trash: named("trash", "Trash") }));
  };
  if (m === "GET" && path === "/filters") return send(res, 200, { filters: readFilters() });
  // How many conversations a filter being written would catch, for "Also apply to N matching conversations".
  if (m === "GET" && path === "/filters/matches") {
    const q = (k: string) => url.searchParams.get(k)?.slice(0, 200) || undefined;
    const n = (k: string) => { const v = Number(url.searchParams.get(k)); return Number.isFinite(v) && v > 0 ? v : undefined; };
    const criteria = { from: q("from"), subject: q("subject"), to: q("to"), hasWords: q("hasWords"), doesntHave: q("doesntHave"), sizeOver: n("sizeOver"), sizeUnder: n("sizeUnder") };
    return send(res, 200, { threads: hasCriteria(criteria) ? (await ctx.mail.matchingThreads(criteria)).length : 0 });
  }
  if (m === "POST" && path === "/filters") {
    const { applyExisting, ...b } = parse(filterShape, await body(req));
    if (!hasCriteria(b)) return send(res, 400, { error: "Add at least one thing to match: a sender, a recipient, words or a size." });
    if (!hasActions(b)) return send(res, 400, { error: "Choose at least one thing to do." });
    const filter: MailFilter = { ...b, id: b.id ?? "f-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) };
    const list = readFilters();
    const at = list.findIndex(f => f.id === filter.id);
    if (at >= 0) list[at] = filter; else list.push(filter);
    ctx.store.set("filters", JSON.stringify(list));
    await rebuildFilters();
    // The same actions on what's already here, newest 500 conversations at most. Delete wins, as in the script.
    let applied = 0;
    if (applyExisting) {
      for (const id of (await ctx.mail.matchingThreads(filter)).slice(0, 500)) {
        if (filter.trash) await ctx.mail.move(id, "trash");
        else {
          if (filter.label) await ctx.mail.setLabels(id, { add: [filter.label] });
          if (filter.skipInbox) await ctx.mail.move(id, "archive");
        }
        if (filter.markRead || filter.star) await ctx.mail.setKeywords(id, { ...(filter.markRead ? { seen: true } : {}), ...(filter.star ? { flagged: true } : {}) });
        applied++;
      }
    }
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "filter.saved", summary: "Saved the filter " + describeCriteria(filter) + (applied ? " and applied it to " + applied + " conversation" + (applied === 1 ? "" : "s") : "") });
    return send(res, 200, { ...filter, applied });
  }
  r = /^\/filters\/(f-[\w-]+)\/delete$/.exec(path);
  if (m === "POST" && r) {
    const gone = readFilters().find(f => f.id === r![1]);
    ctx.store.set("filters", JSON.stringify(readFilters().filter(f => f.id !== r![1])));
    await rebuildFilters();
    if (gone) ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "filter.deleted", summary: "Deleted the filter " + describeCriteria(gone) });
    return send(res, 200, { ok: true });
  }
  // What was asked beside this email and the answers, wherever they were posted. Live with the room, not the mailbox.
  r = /^\/threads\/([\w-]+)\/asks$/.exec(path);
  if (m === "GET" && r) return send(res, 200, ctx.store.roomMessagesAbout(r[1]!));
  // Report phishing: the conversation goes to Spam; only when asked, the message is forwarded as an attachment to the
  // Anti-Phishing Working Group. Forwarding sends mail out of the mailbox, so it never happens by default.
  r = /^\/threads\/([\w-]+)\/report-phishing$/.exec(path);
  if (m === "POST" && r) {
    const b = parse({ emailId: z.string().max(100), forward: z.boolean().default(false) }, await body(req));
    const thread = await ctx.mail.getThread(r[1]!);
    const email = thread?.emails.find(e => e.id === b.emailId);
    if (!thread || !email) throw new HttpError(404, "No message " + b.emailId + " in this conversation");
    let forwarded = false;
    if (b.forward) {
      if (!config.outbound) throw new HttpError(409, "Sending outside your domain is not set up yet, so the report can't be forwarded.");
      const raw = await ctx.mail.getRaw(email.id);
      if (!raw) throw new HttpError(404, "The original message couldn't be read, so nothing was forwarded");
      const blobId = await ctx.mail.uploadFile(new TextEncoder().encode(raw.raw), "message/rfc822");
      await ctx.pipeline.ownerSend({ to: [{ email: PHISHING_REPORT_ADDRESS }], subject: "Phishing report: " + (email.subject || "(no subject)").replace(/[\r\n]+/g, " ").slice(0, 150),
        body: "Reported as phishing from Batavia. The original message, with its headers, is attached.", attachments: [{ blobId, name: "phishing.eml", type: "message/rfc822" }] });
      forwarded = true;
    }
    await ctx.mail.move(thread.id, "junk");
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "mail.phishing", threadId: thread.id, summary: "Reported as phishing" + (forwarded ? ", forwarded to " + PHISHING_REPORT_ADDRESS : "") });
    return send(res, 200, { ok: true, forwarded });
  }
  r = /^\/threads\/([\w-]+)\/mute$/.exec(path);
  if (m === "POST" && r) {
    const muted = (await body(req)).muted !== false;
    await ctx.mail.setKeywords(r[1]!, { muted });
    // Muting archives the conversation, as in Gmail; unmuting leaves it where it is.
    if (muted) await ctx.mail.move(r[1]!, "archive");
    await rebuildFilters();
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: muted ? "mail.muted" : "mail.unmuted", threadId: r[1]!, summary: muted ? "Muted" : "Unmuted" });
    return send(res, 200, { ok: true });
  }
  // Labels: created, renamed and deleted by the owner only. Deleting a label never deletes mail.
  if (m === "POST" && path === "/labels") {
    const b = parse(labelShape, await body(req));
    const label = await ctx.mail.createLabel(b.name);
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "label.created", summary: "Created the label " + b.name });
    return send(res, 200, label);
  }
  r = /^\/labels\/(label-[\w-]+)(\/delete)?$/.exec(path);
  if (r && (m === "PATCH" || m === "POST")) {
    const label = (await ctx.mail.listMailboxes()).find(x => x.id === r![1]);
    if (!label) return send(res, 404, { error: "No label " + r[1] });
    if (m === "PATCH" && !r[2]) {
      const b = parse(labelRenameShape, await body(req));
      await ctx.mail.renameLabel(label.id, b.name);
      await rebuildFilters();
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "label.renamed", summary: "Renamed the label " + label.name + " to " + b.name });
      return send(res, 200, { ok: true });
    }
    if (m === "POST" && r[2]) {
      try { await ctx.mail.deleteLabel(label.id); } catch (e) { return send(res, 409, { error: e instanceof Error ? e.message : String(e) }); }
      await rebuildFilters();
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "label.deleted", summary: "Deleted the label " + label.name });
      return send(res, 200, { ok: true });
    }
  }
  r = /^\/threads\/([\w-]+)\/labels$/.exec(path);
  if (m === "POST" && r) {
    const b = parse(threadLabelsShape, await body(req));
    await ctx.mail.setLabels(r[1]!, { add: b.add, remove: b.remove });
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "mail.labeled", threadId: r[1]!, summary: "Changed labels" });
    return send(res, 200, { ok: true });
  }
  // The owner's unsent message, saved to Drafts on the mail server as they write, so it survives a closed tab.
  if (m === "POST" && path === "/drafts") {
    const b = parse(draftShape, await body(req));
    const html = b.html.trim() ? sanitizeOutgoingHtml(b.html) : "";
    // Half-typed recipients stay in the window; only addresses go into the saved copy.
    const addrs = (list: string[]) => list.filter(a => /^[^\s@<>]+@[^\s@<>]+$/.test(a)).map(email => ({ email }));
    const saved = await ctx.mail.saveDraft({ replaceId: b.replaceId, threadId: b.threadId, from: { name: ctx.owner.name, email: ctx.owner.email },
      to: addrs(b.to), cc: addrs(b.cc), bcc: addrs(b.bcc), subject: b.subject, body: html ? htmlToText(html) : "", html: html || undefined, attachments: b.attachments });
    return send(res, 200, saved);
  }
  r = /^\/drafts\/([\w-]{1,100})\/delete$/.exec(path);
  if (m === "POST" && r) { await ctx.mail.deleteDraft(r[1]!); return send(res, 200, { ok: true }); }
  if (m === "POST" && path === "/send") {
    const { draftId, ...b } = parse(ownerSendShape, await body(req));
    const home = ctx.owner.email.split("@")[1]?.toLowerCase();
    const outside = [...b.to, ...(b.cc ?? []), ...(b.bcc ?? [])].filter(a => a.email.split("@")[1]?.toLowerCase() !== home).map(a => a.email);
    // Without a relay the message would sit on a closed port while the app said Sent.
    if (!config.outbound && outside.length) throw new HttpError(409, "Sending outside " + home + " is not set up yet, so " + outside.join(", ") + " would not receive it.");
    const sent = await ctx.pipeline.ownerSend(b);
    // Sent, so the draft it was written in goes; a failure here leaves a stale draft, never a lost message.
    if (draftId) await ctx.mail.deleteDraft(draftId).catch(() => {});
    return send(res, 200, sent);
  }
  // You plus the guests; a guest already on the event keeps their answer, a new one hasn't answered yet.
  const peopleFor = (guests: string[], was?: CalendarEvent): CalendarEvent["participants"] => {
    const kept = Object.entries(was?.participants ?? {});
    const ownerEntry = kept.find(([, p]) => p.roles.owner) ?? ["owner", { name: ctx.owner.name, email: ctx.owner.email, roles: { owner: true }, participationStatus: "accepted" as const }];
    const people: CalendarEvent["participants"] = { [ownerEntry[0]]: ownerEntry[1] };
    for (const email of [...new Set(guests)].filter(g => !isOwnerAddress(ctx.owner, g))) {
      const had = kept.find(([, p]) => !p.roles.owner && p.email.toLowerCase() === email);
      if (had) people[had[0]] = had[1];
      else people["g-" + email.replace(/[^a-z0-9]/g, "-").slice(0, 60)] = { email, roles: { attendee: true }, participationStatus: "needs-action" };
    }
    return people;
  };
  // What the owner's event form sets, as JSCalendar fields. All day starts at midnight and lasts one day.
  // `anchor` is the start the repeat rule is built from: the series' own start when a change to all events moves it.
  const eventFields = (b: ReturnType<typeof parse<typeof ownerEventShape>>, was?: CalendarEvent, anchor = b.start) => ({
    ...(b.guests ? { participants: peopleFor(b.guests, was) } : {}),
    virtualLocations: b.video ? was?.virtualLocations ?? { video: ctx.meetings.createLink(b.title) } : undefined,
    recurrenceRules: b.customRepeat ? customRules(b.customRepeat, anchor) : b.repeat ? rulesFor(b.repeat, anchor) : was?.recurrenceRules,
    alerts: b.notify ? (b.notify.length ? Object.fromEntries([...new Set(b.notify)].map((m, i) => ["a" + (i + 1), { "@type": "Alert" as const, trigger: { "@type": "OffsetTrigger" as const, offset: "-PT" + m + "M", relativeTo: "start" as const }, action: "display" as const }])) : undefined) : was?.alerts,
    title: b.title, description: b.description?.trim() || undefined, timeZone: b.timeZone,
    start: b.allDay ? b.start.slice(0, 10) + "T00:00:00" : b.start.length === 16 ? b.start + ":00" : b.start,
    duration: b.allDay ? "P1D" : "PT" + b.durationMinutes + "M", showWithoutTime: !!b.allDay,
    locations: b.location ? { main: { name: b.location } } : undefined,
  });
  if (m === "POST" && path === "/events") {
    const b = parse(ownerEventShape, await body(req));
    const ev = await ctx.calendar.createEvent({
      ...eventFields(b), status: "confirmed",
      participants: peopleFor(b.guests ?? []),
    });
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "event.created", summary: "Created event " + ev.title });
    return send(res, 200, ev);
  }
  // A stored event's own fields, for an update that changes only its rule or its overrides.
  const fieldsOf = (e: CalendarEvent): EventFields => ({ title: e.title, description: e.description, start: e.start, timeZone: e.timeZone, duration: e.duration, locations: e.locations, virtualLocations: e.virtualLocations, showWithoutTime: e.showWithoutTime, recurrenceRules: e.recurrenceRules, alerts: e.alerts, recurrenceOverrides: e.recurrenceOverrides });
  const sameRules = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  r = /^\/events\/([\w-]+)$/.exec(path);
  if (m === "POST" && r) {
    const b = parse(ownerEventShape, await body(req));
    const was = await ctx.calendar.getEvent(r[1]!);
    if (!was) return send(res, 404, { error: "No such event" });
    const id = was.recurrenceRules?.length ? b.occurrence : undefined;
    const next = eventFields(b, was);
    // The dialog always sends the repeat; it is unchanged when, built from the series' own start, it is the stored rule.
    const ruleKept = sameRules(eventFields(b, was, was.start).recurrenceRules, was.recurrenceRules);
    let ev: CalendarEvent;
    if (id && b.scope === "this") {
      // Only what differs from the series is stored for this occurrence; its repeat rule can't change on its own.
      const { recurrenceRules: _rules, ...one } = next;
      ev = await ctx.calendar.updateEvent(was.id, { ...fieldsOf(was), recurrenceOverrides: overrideOne(was, id, one) });
    } else if (id && b.scope === "following" && id > was.start) {
      // The series ends before this occurrence and a new one starts from it, with the count it had left.
      const head = endBefore(was, id);
      const rules = ruleKept ? was.recurrenceRules!.map(rule => { const { count: _c, ...rest } = rule; return head.remaining !== undefined && rule.count !== undefined ? { ...rest, count: head.remaining } : rest; }) : next.recurrenceRules;
      await ctx.calendar.updateEvent(was.id, { ...fieldsOf(was), recurrenceRules: head.rules, recurrenceOverrides: head.recurrenceOverrides });
      ev = head.remaining === 0 ? was : await ctx.calendar.createEvent({ ...next, recurrenceRules: rules, recurrenceOverrides: overridesFrom(was, id, next.start), status: was.status, participants: next.participants ?? was.participants });
    } else if (id) {
      // All events, from one occurrence: the series moves by as much as the occurrence did.
      const shifted = shiftSeries(was, id, next.start);
      const all = eventFields(b, was, shifted.start);
      ev = await ctx.calendar.updateEvent(was.id, { ...all, start: shifted.start, recurrenceRules: ruleKept ? was.recurrenceRules : all.recurrenceRules, recurrenceOverrides: shifted.recurrenceOverrides });
    } else ev = await ctx.calendar.updateEvent(was.id, { ...next, recurrenceOverrides: was.recurrenceOverrides });
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "event.updated", summary: "Changed event " + ev.title + (id && b.scope === "this" ? " (one occurrence)" : id && b.scope === "following" ? " (this and following)" : "") });
    return send(res, 200, ev);
  }
  r = /^\/events\/([\w-]+)\/delete$/.exec(path);
  if (m === "POST" && r) {
    const b = parse(seriesScope, await body(req));
    const ev = await ctx.calendar.getEvent(r[1]!);
    if (!ev) return send(res, 404, { error: "No such event" });
    const id = ev.recurrenceRules?.length ? b.occurrence : undefined;
    if (id && b.scope === "this") await ctx.calendar.updateEvent(ev.id, { ...fieldsOf(ev), recurrenceOverrides: excludeOne(ev, id) });
    else if (id && b.scope === "following" && id > ev.start) { const head = endBefore(ev, id); await ctx.calendar.updateEvent(ev.id, { ...fieldsOf(ev), recurrenceRules: head.rules, recurrenceOverrides: head.recurrenceOverrides }); }
    else await ctx.calendar.deleteEvent(ev.id);
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "event.deleted", summary: "Deleted event " + ev.title + (id && b.scope === "this" ? " (one occurrence)" : id && b.scope === "following" ? " (this and following)" : "") });
    return send(res, 200, { ok: true });
  }
  if (m === "GET" && path === "/events") return send(res, 200, await ctx.calendar.listEvents({ from: url.searchParams.get("from") ?? thisWeek().from, to: url.searchParams.get("to") ?? thisWeek().to }));
  if (m === "GET" && path === "/proposals") {
    const status = url.searchParams.get("status");
    return send(res, 200, ctx.store.listProposals({ status: status ? status.split(",") as Proposal["status"][] : undefined }).map(p => ({ ...p, summary: describe(p.intent) })));
  }
  r = /^\/proposals\/([\w-]+)$/.exec(path);
  if (m === "GET" && r) {
    const p = ctx.store.getProposal(r[1]!);
    if (!p) throw new HttpError(404, "No proposal");
    const thread = p.intent.threadId ? await ctx.mail.getThread(p.intent.threadId) : null;
    // Whether a sent email reached the recipient's server. Mail to the owner's own domain is delivered here, never through Resend.
    const domain = (ctx.owner.email.split("@")[1] ?? "").toLowerCase();
    const delivery = p.intent.type === "send" && p.result?.emailId
      ? { ...(readTracking(p.result.emailId) ?? {}), local: p.intent.to.every(t => t.email.toLowerCase().endsWith("@" + domain)) } : null;
    // The room message where the agent posted this draft, so Approvals can link back to the conversation that asked for it.
    const posted = ctx.store.roomMessageLinking(p.id);
    const room = posted ? ctx.store.getRoom(posted.roomId) : null;
    return send(res, 200, { proposal: { ...p, summary: describe(p.intent) }, baseline: baselineFor(p), thread, delivery, room: posted && room ? { id: room.id, name: room.name, messageId: posted.id } : null, audit: ctx.store.listAudit({ proposalId: p.id }) });
  }
  r = /^\/proposals\/([\w-]+)\/(approve|reject|undo)$/.exec(path);
  if (m === "POST" && r) {
    const b = await body(req);
    if (r[2] === "undo") {
      try { return send(res, 200, ctx.pipeline.undo(r[1]!, HUMAN)); } catch (e) { throw new HttpError(409, (e as Error).message); }
    }
    if (r[2] === "approve") requirePasskey(req, "approve:" + r[1]);
    const out = r[2] === "approve" ? await ctx.pipeline.approve(r[1]!, HUMAN) : ctx.pipeline.reject(r[1]!, HUMAN, String(b.reason ?? ""));
    return send(res, 200, out);
  }
  if (m === "GET" && path === "/rooms") return send(res, 200, ctx.store.listRooms());
  if (m === "POST" && path === "/rooms") {
    const b = parse(roomShape, await body(req));
    const base = b.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "room";
    let id = base;
    for (let n = 2; ctx.store.getRoom(id); n++) id = base + "-" + n;
    // Unknown or revoked agents are dropped rather than refused, so a stale list in the form cannot fail the create.
    const agents = new Set(ctx.store.listAgents().filter(a => !a.revokedAt).map(a => a.id));
    ctx.store.upsertRoom({ id, name: b.name, topic: b.topic ?? "", memberIds: ["owner", ...b.agentIds.filter(x => agents.has(x))] });
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "room.created", summary: "Created the room " + b.name });
    return send(res, 200, ctx.store.getRoom(id));
  }
  r = /^\/rooms\/([\w-]+)(?:\/(archive|restore|delete))?$/.exec(path);
  if (r && (m === "PATCH" || m === "POST")) {
    const room = ctx.store.getRoom(r[1]!);
    if (!room) return send(res, 404, { error: "No room " + r[1] });
    const at = new Date().toISOString();
    const audit = (action: "room.updated" | "room.archived" | "room.restored" | "room.deleted", summary: string) => ctx.store.appendAudit({ at, actor: HUMAN, action, summary });
    if (m === "PATCH" && !r[2]) {
      const b = parse(roomUpdateShape, await body(req));
      const agents = new Set(ctx.store.listAgents().filter(a => !a.revokedAt).map(a => a.id));
      ctx.store.upsertRoom({ ...room, name: b.name ?? room.name, topic: b.topic ?? room.topic, memberIds: b.agentIds ? ["owner", ...b.agentIds.filter(x => agents.has(x))] : room.memberIds });
      audit("room.updated", "Edited the room " + room.name);
      return send(res, 200, ctx.store.getRoom(room.id));
    }
    if (m === "POST" && r[2] === "archive") { ctx.store.setRoomArchived(room.id, at); audit("room.archived", "Archived the room " + room.name); return send(res, 200, ctx.store.getRoom(room.id)); }
    if (m === "POST" && r[2] === "restore") { ctx.store.setRoomArchived(room.id, null); audit("room.restored", "Restored the room " + room.name); return send(res, 200, ctx.store.getRoom(room.id)); }
    if (m === "POST" && r[2] === "delete") {
      // Two steps on purpose: only an archived room can be deleted, because its history goes with it.
      if (!room.archivedAt) return send(res, 409, { error: "Archive " + room.name + " before deleting it." });
      ctx.store.deleteRoom(room.id); audit("room.deleted", "Deleted the room " + room.name);
      return send(res, 200, { deleted: room.id });
    }
  }
  // Photos for the owner ("owner") and agents (by id). The URL carries a version, so the image can be cached for good.
  r = /^\/photos\/([\w-]+)(\/delete|\/copy)?$/.exec(path);
  if (r) {
    const key = r[1]!;
    const agentFor = key === "owner" ? null : ctx.store.getAgent(key);
    if (key !== "owner" && !agentFor) return send(res, 404, { error: "No agent " + key });
    if (m === "GET" && !r[2]) {
      const photo = ctx.store.getPhoto(key);
      if (!photo) return send(res, 404, { error: "No photo" });
      res.writeHead(200, { "content-type": photo.mime, "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" });
      return res.end(Buffer.from(photo.data));
    }
    if (m === "POST" && !r[2]) {
      const b = parse(photoShape, await body(req));
      const bytes = Buffer.from(b.data, "base64");
      // Trust the bytes, not the label: the file must really be the image type it claims.
      const isWebp = bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP";
      const isPng = bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
      const ok = { "image/webp": isWebp, "image/png": isPng, "image/jpeg": isJpeg }[b.type];
      if (!ok || bytes.length < 64 || bytes.length > 500_000) return send(res, 400, { error: "That file is not a usable image." });
      ctx.store.setPhoto(key, b.type, bytes);
      if (agentFor) ctx.store.updateAgent(agentFor.id, { avatar: { kind: "photo", v: Date.now() } });
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "agent.updated", summary: "Changed the photo of " + (agentFor ? agentFor.name : "the owner") });
      return send(res, 200, { ok: true });
    }
    if (m === "POST" && r[2] === "/copy") {
      // Reuse a logo already uploaded for another agent: the bytes are copied, so the two stay independent.
      const from = String((await body(req)).from ?? "");
      const source = /^[\w-]{1,80}$/.test(from) && from !== "owner" ? ctx.store.getPhoto(from) : null;
      if (!agentFor || !source) return send(res, 404, { error: "No uploaded logo to copy" });
      ctx.store.setPhoto(key, source.mime, source.data);
      ctx.store.updateAgent(agentFor.id, { avatar: { kind: "photo", v: Date.now() } });
      return send(res, 200, { ok: true });
    }
    if (m === "POST" && r[2] === "/delete") {
      ctx.store.deletePhoto(key);
      if (agentFor) ctx.store.updateAgent(agentFor.id, { avatar: { kind: "none" } });
      return send(res, 200, { ok: true });
    }
  }
  if (m === "GET" && path === "/agents") return send(res, 200, ctx.store.listAgents());
  if (m === "POST" && path === "/agents") {
    const b = parse(agentShape, await body(req));
    requirePasskey(req, "agent.create");
    const id = uniqueAgentId(b.name);
    const key = newKey();
    const now = new Date();
    const expires = keyExpiresAt(b.keyExpiry ?? DEFAULT_KEY_EXPIRY, now);
    ctx.store.insertAgent({ id, name: b.name, description: b.description ?? "", runtime: b.runtime, access: b.access, keyHint: keyHint(key), createdAt: now.toISOString(), ...(expires ? { keyExpiresAt: expires } : {}) }, hashKey(key));
    setAgentRooms(id, b.rooms);
    ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "agent.created", summary: "Connected a new agent: " + b.name });
    // The only time the key leaves the server. It is not stored, so it cannot be shown again.
    return send(res, 200, { agent: ctx.store.getAgent(id), key });
  }
  r = /^\/agents\/([\w-]+)(?:\/(key|revoke|delete))?$/.exec(path);
  if (r) {
    const agent = ctx.store.getAgent(r[1]!);
    if (!agent) throw new HttpError(404, "No agent " + r[1]);
    if (m === "GET" && !r[2]) return send(res, 200, { agent, rooms: ctx.store.listRooms().filter(x => x.memberIds.includes(agent.id)).map(x => x.id) });
    if (m === "PATCH" && !r[2]) {
      const b = parse(agentUpdateShape, await body(req));
      // Renaming needs nothing; more (or less) mail, calendar or contacts does.
      const sameAccess = (x: typeof agent.access, y: typeof agent.access) => JSON.stringify([...x.mailboxes].sort()) === JSON.stringify([...y.mailboxes].sort()) && x.calendar === y.calendar && x.contacts === y.contacts;
      if (b.access && !sameAccess(b.access, agent.access)) requirePasskey(req, "agent.access:" + agent.id);
      // Only what was sent: the store merges the patch, and an undefined field would wipe the saved value.
      const patch = Object.fromEntries(Object.entries({ name: b.name, description: b.description, runtime: b.runtime, access: b.access, avatar: b.avatar }).filter(([, v]) => v !== undefined));
      ctx.store.updateAgent(agent.id, patch);
      if (b.rooms) setAgentRooms(agent.id, b.rooms);
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "agent.updated", summary: "Changed " + agent.name });
      return send(res, 200, ctx.store.getAgent(agent.id));
    }
    if (m === "POST" && r[2] === "key") {
      const b = parse(agentKeyShape, await body(req));
      requirePasskey(req, "agent.key:" + agent.id);
      const key = newKey();
      ctx.pipeline.holdBackAll("You made a new key for " + agent.name, agent.id);
      ctx.store.updateAgent(agent.id, { keyHash: hashKey(key), keyHint: keyHint(key), revokedAt: undefined, keyExpiresAt: keyExpiresAt(b.keyExpiry ?? DEFAULT_KEY_EXPIRY, new Date()) });
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "agent.key", summary: "Made a new key for " + agent.name + ". The old key stopped working." });
      return send(res, 200, { agent: ctx.store.getAgent(agent.id), key });
    }
    if (m === "POST" && r[2] === "revoke") {
      ctx.pipeline.holdBackAll("You revoked " + agent.name + "'s key", agent.id);
      ctx.store.updateAgent(agent.id, { revokedAt: new Date().toISOString() });
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "agent.revoked", summary: "Revoked the key for " + agent.name });
      return send(res, 200, ctx.store.getAgent(agent.id));
    }
    // Only a revoked agent can go, so a working key never disappears by accident. Its rooms and photo go with it.
    if (m === "POST" && r[2] === "delete") {
      if (!agent.revokedAt) throw new HttpError(409, "Revoke " + agent.name + "'s key first.");
      ctx.pipeline.holdBackAll("You deleted " + agent.name, agent.id);
      setAgentRooms(agent.id, []);
      ctx.store.deletePhoto(agent.id);
      ctx.store.deleteAgent(agent.id);
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "agent.deleted", summary: "Deleted " + agent.name });
      return send(res, 200, { ok: true });
    }
  }
  r = /^\/rooms\/([\w-]+)\/messages$/.exec(path);
  if (r && m === "GET") return send(res, 200, ctx.store.listRoomMessages(r[1]!));
  if (r && m === "POST") { const b = parse(ownerPostShape, await body(req)); return send(res, 200, ctx.pipeline.postToRoom(r[1]!, HUMAN, b.text, [], b.replyTo, b.threadId)); }
  if (m === "GET" && (r = /^\/rooms\/([\w-]+)\/typing$/.exec(path))) return send(res, 200, ctx.pipeline.typingIn(r[1]!));
  // One message: PATCH edits the text; delete and restore are the undoable delete; reactions toggles one emoji for the owner.
  r = /^\/rooms\/([\w-]+)\/messages\/([\w-]+)(?:\/(delete|restore|reactions))?$/.exec(path);
  if (r && m === "PATCH" && !r[3]) { const b = parse(postToRoomShape, await body(req)); return send(res, 200, ctx.pipeline.editRoomMessage(r[1]!, r[2]!, HUMAN, b.text)); }
  if (r && m === "POST" && (r[3] === "delete" || r[3] === "restore")) return send(res, 200, ctx.pipeline.deleteRoomMessage(r[1]!, r[2]!, HUMAN, r[3] === "restore"));
  if (r && m === "POST" && r[3] === "reactions") { const b = parse(reactionShape, await body(req)); return send(res, 200, ctx.pipeline.reactToRoomMessage(r[1]!, r[2]!, HUMAN, b.emoji)); }
  if (m === "GET" && path === "/audit") return send(res, 200, ctx.store.listAudit({ limit: Number(url.searchParams.get("limit") ?? 100) }));
  if (m === "GET" && path === "/stream") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    // Where the reader left off: the browser's own reconnect sends Last-Event-ID, the app's reopen sends ?since.
    const from = Number(req.headers["last-event-id"] ?? url.searchParams.get("since") ?? NaN);
    let last = Number.isFinite(from) ? from : -1;
    const tick = () => {
      const v = ctx.store.version();
      if (v === last) return;
      // events null means "reload everything": a first connect, a reader from before a reset, or events already trimmed.
      let events: { kind: string; subject: string }[] | null = null;
      if (last >= 0 && last < v) { const since = ctx.store.eventsSince(last); if (!since.gap) events = since.events.map(e => ({ kind: e.kind, subject: e.subject })); }
      last = v;
      const pending = ctx.store.listProposals({ status: ["pending"] });
      res.write("id: " + v + "\nevent: change\ndata: " + JSON.stringify({ version: v, events, pending: pending.length, latest: pending[0] ? { id: pending[0].id, agentId: pending[0].agentId, summary: describe(pending[0].intent), createdAt: pending[0].createdAt } : null }) + "\n\n");
    };
    tick();
    // Other processes (the stdio MCP server) write to the same SQLite file, so poll the version counter.
    const timer = setInterval(tick, 500);
    // A named ping, not a comment: the page watches for it and reconnects when it stops (a proxy or the tunnel can hold a dead stream open).
    const ping = setInterval(() => res.write("event: ping\ndata: {}\n\n"), 15000);
    req.on("close", () => { clearInterval(timer); clearInterval(ping); });
    return;
  }
  throw new HttpError(404, "Not found");
}

/** REST mirror of the MCP tools for agents that do not speak MCP. Same service, same rules. */
async function agentApi(req: IncomingMessage, res: ServerResponse, path: string, url: URL, agentId: string) {
  const svc = agentService(ctx, agentId);
  const m = req.method ?? "GET";
  const q = (k: string) => url.searchParams.get(k) ?? undefined;
  // A value from the query string, checked by the schema the MCP tool uses. Absent stays absent; anything else must pass.
  const checked = <T extends z.ZodTypeAny>(k: string, schema: T, asNumber = true): z.infer<T> => parse({ [k]: schema }, { [k]: q(k) ? (asNumber ? Number(q(k)) : q(k)) : undefined })[k] as z.infer<T>;
  if (m === "GET" && path === "/mailboxes") return send(res, 200, await svc.listMailboxes());
  if (m === "GET" && path === "/threads") return send(res, 200, await svc.searchThreads({ query: q("query"), mailbox: q("mailbox"), limit: checked("limit", searchLimit) }));
  let r = /^\/threads\/([\w-]+)$/.exec(path);
  if (m === "GET" && r) return send(res, 200, await svc.getThread(r[1]!));
  if (m === "GET" && path === "/events") return send(res, 200, await svc.listEvents({ from: q("from") ?? "", to: q("to") ?? "" }));
  r = /^\/events\/([\w-]+)$/.exec(path);
  if (m === "GET" && r) return send(res, 200, await svc.getEvent(r[1]!));
  if (m === "GET" && path === "/free-time") return send(res, 200, await svc.findFreeTime({ date: q("date") ?? "", durationMinutes: checked("durationMinutes", meetingMinutes.default(30)) }));
  if (m === "GET" && path === "/contacts") return send(res, 200, await svc.searchContacts(q("query")));
  if (m === "GET" && path === "/rooms") return send(res, 200, svc.listRooms());
  r = /^\/rooms\/([\w-]+)\/messages$/.exec(path);
  if (r && m === "GET") return send(res, 200, svc.readRoom(r[1]!, checked("limit", roomLimit)));
  if (r && m === "POST") { const b = parse(agentPostShape, await body(req)); return send(res, 200, svc.postToRoom(r[1]!, b.text, b.proposalIds, b.replyTo)); }
  r = /^\/rooms\/([\w-]+)\/messages\/([\w-]+)\/reactions$/.exec(path);
  if (r && m === "POST") { const b = parse(reactionShape, await body(req)); return send(res, 200, svc.reactInRoom(r[1]!, r[2]!, b.emoji)); }
  if (m === "POST" && (r = /^\/rooms\/([\w-]+)\/typing$/.exec(path))) return send(res, 200, svc.typingInRoom(r[1]!));
  if (m === "GET" && path === "/rooms/activity") return send(res, 200, await svc.waitForRoomActivity(q("cursor"), checked("timeoutSeconds", waitSeconds)));
  if (m === "GET" && path === "/proposals") return send(res, 200, svc.listMyProposals(checked("status", proposalStatus, false)));
  if (m === "POST" && path === "/proposals/send") return send(res, 200, await svc.proposeSend(parse(proposeSendShape, await body(req))));
  if (m === "POST" && path === "/proposals/event") return send(res, 200, await svc.proposeEvent(parse(proposeEventShape, await body(req))));
  if (m === "POST" && path === "/proposals/rsvp") return send(res, 200, await svc.proposeRsvp(parse(proposeRsvpShape, await body(req))));
  if (/\/(approve|reject)$/.test(path)) throw new HttpError(403, "Agents cannot approve or reject. The owner decides in the app.");
  throw new HttpError(404, "Not found");
}

async function mcp(req: IncomingMessage, res: ServerResponse, agentId: string) {
  // Stateless Streamable HTTP: one server and transport per request.
  const agent = ctx.store.getAgent(agentId)!;
  const server = createMcpServer(agentService(ctx, agentId), agent.name);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  const parsed = req.method === "POST" ? await body(req) : undefined;
  await transport.handleRequest(req, res, parsed);
}

/** Per-agent call limit on /mcp and /api/agent (SECURITY.md G21). The proposal limit lives in the pipeline. */
const agentCalls = new RollingLimit(CALLS_PER_MINUTE, 60_000);
const limitNoted = new Map<string, number>();
/** One audit line per agent and limit per minute, so a looping agent shows up without filling the log. */
function noteLimited(name: string, agentId: string) {
  const now = Date.now();
  if (now - (limitNoted.get(agentId) ?? 0) < 60_000) return;
  limitNoted.set(agentId, now);
  ctx.store.appendAudit({ at: new Date(now).toISOString(), actor: { kind: "agent", id: agentId }, action: "agent.limited", summary: name + " hit the " + CALLS_PER_MINUTE + " calls a minute limit" });
}

/** An agent's request, on this Mac or through the hosted agents' door: its key, a pause, the rate limit, then MCP or REST. */
async function agentRequest(req: IncomingMessage, res: ServerResponse, url: URL) {
  const auth = ctx.authAgent(bearer(req));
  // 423 for a pause, so an agent can tell "wait" from "your key is wrong".
  if ("refused" in auth) throw new HttpError(auth.paused ? 423 : 401, auth.refused);
  const agentId = auth.agent.id;
  const wait = agentCalls.take(agentId);
  if (wait) {
    noteLimited(auth.agent.name, agentId);
    throw new RateLimitError("Too many calls: " + auth.agent.name + " made " + CALLS_PER_MINUTE + " in the last minute, the most allowed. Try again in " + wait + " seconds.", wait);
  }
  if (url.pathname === "/mcp") return await mcp(req, res, agentId);
  return await agentApi(req, res, url.pathname.slice(10), url, agentId);
}
const isAgentPath = (path: string) => path === "/mcp" || path.startsWith("/api/agent/");

function fail(req: IncomingMessage, res: ServerResponse, err: unknown) {
  if (res.headersSent) return;
  const status = err instanceof HttpError ? err.status : err instanceof AccessError ? 403 : err instanceof SendInProgressError ? 409 : err instanceof RoomError ? err.status : err instanceof RateLimitError ? 429 : 500;
  if (err instanceof RateLimitError) res.setHeader("retry-after", String(err.retryAfter));
  // Expected refusals (4xx) are the caller's business; anything else is a fault and goes to the log with its stack.
  if (status >= 500) console.error(new Date().toISOString() + " " + req.method + " " + (req.url ?? "").split("?")[0] + " failed:", err);
  send(res, status, { error: err instanceof Error ? err.message : String(err), ...(err instanceof PasskeyNeeded ? { passkey: err.purpose } : {}) });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (url.pathname === "/health") return send(res, 200, { ok: true });
    if (url.pathname.startsWith("/api/ui/")) return await ui(req, res, url.pathname.slice(7), url);
    if (isAgentPath(url.pathname)) return await agentRequest(req, res, url);
    throw new HttpError(404, "Not found");
  } catch (err) { fail(req, res, err); }
});
server.listen(config.apiPort, "127.0.0.1", () => console.log("Batavia API and MCP on http://127.0.0.1:" + config.apiPort + " (MCP at /mcp)"));
startUsage({ demo: config.demoFixtures });
void setupTestState().catch(() => {});

/**
 * The hosted agents' door, the only part of the API on the Tunnel (agents.<domain>). It serves nothing but the agent
 * paths: never the owner API. Every request needs a token Cloudflare Access signed for this application (a service token
 * per agent, data/access-agents.json) and then the agent's own key, so a leaked service token alone gets nothing, and
 * revoking or pausing the key in the app stops the agent here too. Without the config it refuses everything.
 */
const agentAccessConfig = readAccessConfig(DATA, "access-agents.json");
const agentAccess = agentAccessConfig ? accessTokenChecker(agentAccessConfig) : null;
const agentDoor = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  try {
    if (url.pathname === "/health") return send(res, 200, { ok: true });
    if (!isAgentPath(url.pathname)) throw new HttpError(404, "Not found");
    if (!agentAccess) throw new HttpError(403, "Hosted agents aren't set up on this Mac (data/access-agents.json).");
    const reason = await agentAccess(req.headers["cf-access-jwt-assertion"]);
    if (reason) throw new HttpError(403, "Forbidden. " + reason);
    return await agentRequest(req, res, url);
  } catch (err) { fail(req, res, err); }
});
agentDoor.listen(config.agentPort, "127.0.0.1", () => console.log("hosted agents' door on http://127.0.0.1:" + config.agentPort + (agentAccess ? " (behind Cloudflare Access)" : " (closed: no data/access-agents.json)")));

// Snoozed threads whose time has come go back to the top of the Inbox, unread. Checked every 30 seconds.
let waking = false;
setInterval(() => {
  if (waking) return;
  waking = true;
  void (async () => {
    for (const id of ctx.store.dueSnoozes(new Date().toISOString())) {
      try {
        await ctx.mail.move(id, "inbox");
        await ctx.mail.setKeywords(id, { seen: false });
        ctx.store.unsnooze(id);
        ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "mail.unsnoozed", threadId: id, summary: "Back from snooze" });
      } catch (e) { console.log("snooze wake failed for " + id + ": " + (e instanceof Error ? e.message : String(e))); }
    }
  })().finally(() => { waking = false; });
}, 30_000);

// Autopilot: replies whose hold has ended go out. Only this process sends them; the stdio server never does.
let releasing = false;
setInterval(() => {
  if (releasing) return;
  releasing = true;
  void ctx.pipeline.releaseDue().catch(e => console.log("autopilot release failed: " + (e instanceof Error ? e.message : String(e)))).finally(() => { releasing = false; });
}, 1000);

// Calendar reminders as notifications on this Mac, with or without a browser open. The demo's fixture events stay quiet.
if (config.mailProvider === "stalwart") startReminders({ calendar: ctx.calendar, store: ctx.store, log: line => console.log(line) });

/** An account that has been through the tour was in the app before this was recorded, so its first run is over too. */
const introSeen = () => ctx.store.get("intro.seen") === "1" || readTips().toured;
/** The in-app tips, by id. The web app holds their text; the server only keeps who has seen what. */
const TIP_IDS = ["mode", "panel", "hold", "connect", "rooms", "room", "find", "docs"] as const;
function readTips(): { off: boolean; seen: string[]; toured: boolean } {
  try {
    const v = JSON.parse(ctx.store.get("tips") ?? "{}") as { off?: unknown; seen?: unknown; toured?: unknown };
    return { off: v.off === true, seen: Array.isArray(v.seen) ? v.seen.filter((x): x is string => typeof x === "string") : [], toured: v.toured === true };
  } catch { return { off: false, seen: [], toured: false }; }
}
// The demo reads nothing from the Keychain: no inbound mail, no Resend events, and Mail status has no live services to check.
const inboundSecret = config.demoFixtures ? null : ingestSecret();
/**
 * Whether each setup step looks done, answered without calling Cloudflare or Resend: an address exists, the key the
 * Receive step makes is on this machine (or its last check came back clean), and the app can send.
 */
function setupSteps() {
  const receive = setupState().runs.receive;
  const checked = receive && !receive.running && receive.rows.length > 0;
  return { address: !!setupState().address, receive: checked ? receive.rows.every(r => r.state === "ok") : !!inboundSecret, send: config.outbound };
}
/** How recent an Inbox conversation's last message must be to count as the mail just delivered. */
const NEW_MAIL_WINDOW_MS = 5 * 60_000;
const resendSecret = config.demoFixtures ? null : resendWebhookSecret();
// Inbound mail from the Cloudflare Tunnel. Off until the shared secret exists in the Keychain (node scripts/ingest-secret.mjs).
if (inboundSecret) {
  startIngest({ store: ctx.store,
    resend: resendSecret ? { secret: resendSecret, onBounce, onEngagement } : undefined, secret: inboundSecret, smtp: { host: "127.0.0.1", port: 2526 }, log: line => console.log(line), findSent: q => ctx.mail.findSentMessageId(q),
    onCalendarReply: async r => {
      const ev = await ctx.calendar.recordReply(r.uid, r.attendee, r.status);
      if (!ev) return;
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "event.updated", summary: r.attendee + " " + (r.status === "needs-action" ? "hasn't answered" : r.status) + " " + ev.title });
      console.log("calendar reply: " + r.attendee + " " + r.status + " " + ev.id);
    },
    // New mail that reached the Inbox gets a line in Inbox triage. Spam, filtered and muted mail never reach the Inbox, so
    // they stay quiet. The subject and preview come from the mail server, already decoded.
    // Stalwart accepts a message before it is in a mailbox, so the lookup tries for about eight seconds.
    onDelivered: async from => {
      const since = Date.now() - NEW_MAIL_WINDOW_MS;
      let t: Awaited<ReturnType<typeof ctx.mail.searchThreads>>[number] | undefined;
      for (const wait of [500, 1000, 2000, 4500]) {
        await new Promise(r => setTimeout(r, wait));
        t = (await ctx.mail.searchThreads({ mailbox: "inbox", limit: 10 })).find(x => x.lastFrom.email.toLowerCase() === from && Date.parse(x.lastAt) >= since);
        if (t) break;
      }
      if (!t) return;
      const who = t.lastFrom.name || t.lastFrom.email;
      // What they wrote in the newest message, without the history a reply quotes. The server preview flattens line breaks,
      // so the quote can only be found in the message text.
      const newest = (await ctx.mail.getThread(t.id))?.emails.filter(e => e.from[0]?.email.toLowerCase() === from).at(-1);
      const preview = previewText(newest?.textBody ?? t.preview);
      ctx.pipeline.postNotice("triage", "New mail from " + who + ": " + (t.subject || "(no subject)") + (preview ? "\n" + preview : ""));
    },
    // Like Gmail: the organizer's cancellation takes the event off the calendar as it arrives.
    onCancellation: async c => {
      const { removed, refused } = await applyCancellation(ctx, c);
      if (refused) console.log("calendar cancellation ignored: " + c.organizer + " is not the organizer of the event on the calendar");
      if (!removed) return;
      ctx.store.appendAudit({ at: new Date().toISOString(), actor: HUMAN, action: "event.deleted", summary: c.organizer + " cancelled " + c.title });
      console.log("calendar cancellation: " + c.uid + " removed " + removed.id);
    } });
  console.log("inbound ingest on http://127.0.0.1:" + INGEST_PORT + "/ingest");
}
