import type { Contact, Intent, Risk, RiskFlag, Thread } from "./types";
import { detectInjection } from "./injection";

export interface PolicyContext { thread?: Thread; contacts: Contact[]; ownerEmails: string[] }
export type PolicyDecision = { decision: "needs_approval"; risk: Risk };

export const SENSITIVE_TEXT = /(password|passcode|2fa|one-time code|verification code|routing number|account number|ssn|social security|api key|secret key|seed phrase)/i;
const lower = (s: string) => s.trim().toLowerCase();

/**
 * Scores the risk of a proposal and never allows one by itself. The flags tell the approval queue why a
 * proposal deserves a closer look, and Autopilot leaves anything above low risk for the owner.
 */
export function evaluate(intent: Intent, ctx: PolicyContext): PolicyDecision {
  const flags: RiskFlag[] = [];
  const recipients = intent.type === "send" ? [...intent.to, ...(intent.cc ?? [])] : intent.type === "rsvp" ? [intent.organizer] : intent.attendees;
  const known = new Set(ctx.contacts.map(c => lower(c.email)));
  const inThread = new Set<string>();
  if (ctx.thread) for (const e of ctx.thread.emails) for (const a of [...e.from, ...e.to, ...(e.cc ?? [])]) inThread.add(lower(a.email));
  for (const own of ctx.ownerEmails) inThread.delete(lower(own));

  if (ctx.thread && ctx.thread.injectionMarkers.length) {
    flags.push({ code: "source_has_injection", message: "The source thread contains text aimed at agents: " + ctx.thread.injectionMarkers.join("; ") + "." });
  }
  const outside = ctx.thread ? recipients.filter(r => !inThread.has(lower(r.email))) : [];
  if (outside.length) flags.push({ code: "recipient_outside_thread", message: "Not on the original thread: " + outside.map(r => r.email).join(", ") + "." });
  const unknown = recipients.filter(r => !known.has(lower(r.email)) && !inThread.has(lower(r.email)));
  if (unknown.length) flags.push({ code: "recipient_unknown", message: "Not in your contacts: " + unknown.map(r => r.email).join(", ") + "." });
  if (recipients.length > 5) flags.push({ code: "bulk_recipients", message: recipients.length + " recipients." });
  if (intent.type === "send") {
    if (SENSITIVE_TEXT.test(intent.body) || SENSITIVE_TEXT.test(intent.subject)) flags.push({ code: "sensitive_content", message: "Mentions credentials or account numbers." });
    const quoted = intent.body.split("\n").filter(l => /^(>|-{3,} ?forwarded|from: )/i.test(l.trim())).length;
    if (quoted > 6 || /^fwd?:/i.test(intent.subject)) flags.push({ code: "forwards_history", message: "Forwards earlier mail." });
    if (detectInjection(intent.subject + "\n" + intent.body).length) flags.push({ code: "source_has_injection", message: "The draft itself repeats instructions aimed at agents." });
  }
  const codes = new Set(flags.map(f => f.code));
  const high = codes.has("source_has_injection") && (codes.has("recipient_outside_thread") || codes.has("recipient_unknown") || codes.has("forwards_history"))
    || codes.has("sensitive_content") && (codes.has("source_has_injection") || codes.has("recipient_unknown") || codes.has("recipient_outside_thread"));
  const level: Risk["level"] = high ? "high" : flags.length ? "medium" : "low";
  return { decision: "needs_approval", risk: { level, flags } };
}
