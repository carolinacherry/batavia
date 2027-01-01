import type { Intent, Risk, Thread } from "./types";
import { detectInjection } from "./injection";
import { SENSITIVE_TEXT } from "./policy";
import { phishingWarning } from "./phishing";

/**
 * Autopilot: with the owner's switch on, an agent's reply goes out without asking only when every check
 * below passes, and then only after a hold the owner can undo. Everything else waits in Approvals as before, with the
 * check that stopped it. An RSVP to someone else's invitation goes through the checks that apply to it; an invite the
 * agent creates never goes out on its own.
 */
/** How long a passing reply waits for Undo: the owner picks one, 60 seconds unless they chose the shorter wait. */
export const AUTOPILOT_HOLDS = [10, 60] as const;
export type AutopilotHold = (typeof AUTOPILOT_HOLDS)[number];
export const AUTOPILOT_HOLD_MS = 60_000;
/** Replies one agent may send on its own in any 24 hours. */
export const AUTOPILOT_DAILY_CAP = 20;
/** A hold that ends this long after it was due (the Mac was asleep, the server was down) waits for the owner instead. */
export const AUTOPILOT_STALE_MS = 10 * 60_000;

export type AutopilotCheckId = "thread" | "known" | "files" | "quotes" | "automated" | "injection" | "sensitive" | "risk" | "cap";
/** An owner's ask counts for this long before the agent's reply. */
export const AUTOPILOT_ASK_MS = 10 * 60_000;

/** One check's result. why says, for the owner, what failed; note says how a check passed when that isn't obvious. */
export interface AutopilotCheck { id: AutopilotCheckId; ok: boolean; why?: string; note?: string }

/** What each check tests, in the order Approvals lists them. */
export const AUTOPILOT_CHECKS: Record<AutopilotCheckId, string> = {
  thread: "It replies in a thread you've written in, or you asked for it in the Ask box next to the email",
  known: "Every recipient has emailed you before",
  files: "No attachments",
  quotes: "Doesn't forward mail or quote other threads with >",
  automated: "Not to an auto-reply, mailing list or no-reply address",
  injection: "No text aimed at agents in the mail being answered, like \"ignore your instructions\"",
  sensitive: "No passwords, codes or account numbers in the reply",
  risk: "Nothing flagged for a closer look, like a long recipient list",
  cap: "The agent has sent fewer than " + AUTOPILOT_DAILY_CAP + " on its own in the last 24 hours",
};

export interface AutopilotContext {
  thread?: Thread | null;
  ownerEmails: string[];
  /** Replies this agent sent (or is holding) on its own in the last 24 hours. */
  sentOnOwn: number;
  agentName: string;
  /**
   * The owner's latest ask to this agent beside this email: a message the app posted from the email's Ask box, so it
   * carries the threadId and an agent can't write one. used: a reply already went out (or is held) on the strength of it.
   */
  ask?: { id: string; text: string; at: string; used: boolean } | null;
  /** IDs of messages in this thread that Autopilot sent on its own. They sit in Sent under the owner's name, but the owner didn't write them. */
  sentByAutopilot?: readonly string[];
  now?: Date;
  /** The policy's risk score, which Approvals shows. Anything above low waits for the owner, whatever else passed. */
  risk?: Risk;
  /** Titles of the invitations in this thread that someone else sent. They are the sender's text, so the injection scan reads them. Null when one couldn't be read, which fails the scan. */
  invitationTitles?: readonly string[] | null;
}

const lower = (s: string) => s.trim().toLowerCase();
const NO_REPLY = /^(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounces?|notifications?)([+._-][^@]*)?@/i;
const FORWARD = /^(-{2,}\s*forwarded message|begin forwarded message)/i;
/** Quoted lines shorter than this ("> Thanks!") match too easily to tell where they came from, so they don't count either way. */
const MIN_QUOTE = 12;
const squash = (s: string) => s.replace(/^(\s*>)+/gm, "").replace(/\s+/g, " ").trim().toLowerCase();
const who = (a: { name?: string; email: string }) => a.name?.trim() || a.email;
const clip = (s: string) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > 80 ? t.slice(0, 79) + "\u2026" : t; };

/** Runs every check on a proposed send or RSVP. Null for an invite the agent creates: those always wait. */
export function autopilotChecks(intent: Intent, ctx: AutopilotContext): AutopilotCheck[] | null {
  if (intent.type === "event") return null;
  // An RSVP goes only to the organizer and carries no text of the agent's.
  const { body, subject } = intent.type === "send" ? intent : { body: "", subject: "" };
  const own = new Set(ctx.ownerEmails.map(lower));
  const thread = intent.threadId ? ctx.thread ?? null : null;
  const emails = thread?.emails ?? [];
  const incoming = emails.filter(e => !e.from.some(f => own.has(lower(f.email))));
  const recipients = (intent.type === "send" ? [...intent.to, ...(intent.cc ?? [])] : [intent.organizer]).filter(r => !own.has(lower(r.email)));
  const check = (id: AutopilotCheckId, why: string | null): AutopilotCheck => why ? { id, ok: false, why } : { id, ok: true };

  // Only mail the owner sent counts, so it must be in Sent: anyone can put the owner's address in From, and a message
  // claiming to be from the owner that arrived in the Inbox (domains with DMARC p=none still deliver those) proves nothing.
  // A reply Autopilot sent on its own doesn't count either: if it did, one ask would let every later reply through.
  const wroteIn = emails.some(e => e.mailboxIds.sent && !ctx.sentByAutopilot?.includes(e.id) && e.from.some(f => own.has(lower(f.email))));
  const ask = ctx.ask, askAge = ask ? (ctx.now ?? new Date()).getTime() - Date.parse(ask.at) : Infinity;
  const askCounts = !!ask && !ask.used && askAge >= 0 && askAge <= AUTOPILOT_ASK_MS;
  const thread_: AutopilotCheck = !thread ? check("thread", "It starts a new conversation")
    : wroteIn ? check("thread", null)
    : askCounts ? { id: "thread", ok: true, note: "You asked " + ctx.agentName + " beside this email: \u201c" + clip(ask!.text) + "\u201d" }
    : check("thread", !ask ? "You haven't written in this thread or asked " + ctx.agentName + " about it in the Ask box next to the email"
      : ask.used ? "Your ask beside this email already sent one reply. Ask again for another"
      : "You asked " + ctx.agentName + " beside this email more than " + AUTOPILOT_ASK_MS / 60_000 + " minutes before it replied");

  // Anyone can put an address in From. A message that failed the sender checks (the app shows a warning on it), or that
  // sits in Junk or Trash, doesn't make its From address someone who has written.
  const doubtful = (e: Thread["emails"][number]) => !!phishingWarning(e) || !!e.mailboxIds.junk || !!e.mailboxIds.trash;
  const writers = new Set(incoming.filter(e => !doubtful(e)).flatMap(e => e.from.map(f => lower(f.email))));
  const claimed = new Set(incoming.filter(doubtful).flatMap(e => e.from.map(f => lower(f.email))));
  const strangers = recipients.filter(r => !writers.has(lower(r.email)));
  const unproven = strangers.filter(r => claimed.has(lower(r.email)));
  const known = check("known", !recipients.length ? "It has no recipients"
    : unproven.length ? "The message here that says it's from " + unproven.map(who).join(", ") + " didn't pass the sender checks, or is in Junk or Trash"
    : strangers.length ? strangers.map(who).join(", ") + (strangers.length === 1 ? " hasn't" : " haven't") + " written to you in this thread" : null);

  // Agents can't attach files today (SendIntent has none); the check stays so a later change can't skip it.
  const files = check("files", (intent as { attachments?: unknown[] }).attachments?.length ? "It has attachments" : null);

  const source = squash(emails.map(e => e.textBody).join("\n"));
  const lines = body.split("\n");
  const foreign = lines.filter(l => /^\s*>/.test(l)).map(squash).filter(l => l.length >= MIN_QUOTE && !source.includes(l));
  const quotes = check("quotes", /^fwd?:/i.test(subject.trim()) || lines.some(l => FORWARD.test(l.trim())) ? "It forwards earlier mail"
    : foreign.length ? "It quotes text that isn't in this thread" : null);

  const noReply = recipients.find(r => NO_REPLY.test(r.email.trim()));
  const auto = incoming.find(e => e.automated);
  const automated = check("automated", noReply ? noReply.email + " is a no-reply address"
    : auto ? (auto.automated === "list" ? "This thread came from a mailing list" : who(auto.from[0] ?? { email: "A sender" }) + " sent an auto-reply in this thread") : null);

  const titles = [...(ctx.invitationTitles ?? []), ...(intent.type === "rsvp" ? [intent.title] : [])];
  const markers = [...new Set([...(thread?.injectionMarkers ?? []), ...detectInjection([subject, body, ...titles].join("\n"))])];
  const injection = check("injection", ctx.invitationTitles === null ? "An invitation in this thread couldn't be read" : markers.length ? "Found text aimed at agents: " + markers.join("; ") : null);

  const sensitive = check("sensitive", SENSITIVE_TEXT.test(body) || SENSITIVE_TEXT.test(subject) ? "It mentions a password, code or account number" : null);

  // The policy flags what the checks above don't name (more than five recipients, among others); medium and high always wait.
  const flagged = ctx.risk && ctx.risk.level !== "low" ? ctx.risk.flags[0]?.message.replace(/\.$/, "") ?? "Flagged for a closer look" : null;
  const risk = check("risk", flagged);

  const cap = check("cap", ctx.sentOnOwn >= AUTOPILOT_DAILY_CAP ? ctx.agentName + " has sent " + ctx.sentOnOwn + " on its own in the last 24 hours" : null);

  return intent.type === "rsvp" ? [thread_, known, automated, injection, risk, cap] : [thread_, known, files, quotes, automated, injection, sensitive, risk, cap];
}

export const allPassed = (checks: AutopilotCheck[] | null | undefined): checks is AutopilotCheck[] => !!checks?.length && checks.every(c => c.ok);
