/**
 * A guest's answer to an invitation (iTIP REPLY, RFC 5546) as it arrives by email (iMIP, RFC 6047): which event, who,
 * and what they said. Stalwart doesn't apply replies relayed in from the Cloudflare edge (it sees them as coming from
 * localhost, unauthenticated), so the app reads them itself, and only when the edge vouches for the sender.
 */

import { authResults, dmarcVerdict, EDGE_AUTHSERV } from "./auth-results";

export type ReplyStatus = "accepted" | "declined" | "tentative" | "needs-action";
export interface CalendarReply { uid: string; attendee: string; status: ReplyStatus }

const STATUS: Record<string, ReplyStatus> = { ACCEPTED: "accepted", DECLINED: "declined", TENTATIVE: "tentative", "NEEDS-ACTION": "needs-action" };

/** The header block of a raw message, unfolded, as [name, value] in order from the top. */
export function headersOf(raw: string): [string, string][] {
  const head = raw.split(/\r?\n\r?\n/, 1)[0] ?? "";
  return head.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/).flatMap(line => { const i = line.indexOf(":"); return i > 0 ? [[line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()] as [string, string]] : []; });
}

/**
 * Who a raw message is from, lowercased: "Anna <anna@x.com>" or "anna@x.com". Empty unless there is exactly one From
 * header holding exactly one address once quoted names are set aside. DMARC vouches for one address; a header that can
 * be read two ways ("<boss@corp.example>" <someone@else.example>, two addresses, two From headers) names nobody.
 */
export function senderOf(raw: string): string {
  const froms = headersOf(raw).filter(([name]) => name === "from");
  if (froms.length !== 1) return "";
  const all = froms[0]![1].replace(/"(?:[^"\\]|\\.)*"/g, " ").match(/[^\s<>,;:"()]+@[^\s<>,;:"()]+/g) ?? [];
  return all.length === 1 ? all[0]!.toLowerCase() : "";
}

/**
 * Whether the edge that received the message vouches for its sender: the topmost Authentication-Results header (the
 * one the edge added; senders can plant others lower down) is from `authserv` and says dmarc=pass.
 */
export function edgeVouches(raw: string, authserv = EDGE_AUTHSERV): boolean {
  const top = headersOf(raw).find(([name]) => name === "authentication-results")?.[1] ?? "";
  const results = authResults(top, authserv);
  return !!results && dmarcVerdict(results) === "pass";
}

/** From the first BEGIN:VCALENDAR to the END:VCALENDAR after it. Two indexOf calls: a lazy regex retries from every BEGIN. */
const vcalendarIn = (s: string) => {
  const from = s.indexOf("BEGIN:VCALENDAR");
  const to = from < 0 ? -1 : s.indexOf("END:VCALENDAR", from);
  return to < 0 ? null : s.slice(from, to + "END:VCALENDAR".length);
};

/** The calendar in a raw message: written as-is, or in a base64 text/calendar part. Scans lines once, no backtracking. */
export function calendarPart(raw: string): string | null {
  const inline = vcalendarIn(raw);
  if (inline) return inline;
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!/^Content-Type:\s*text\/calendar/i.test(lines[i]!)) continue;
    // The part's own headers run to the first blank line; its body to the next line that isn't base64.
    let j = i + 1, base64 = false;
    for (; j < lines.length && lines[j] !== ""; j++) if (/^Content-Transfer-Encoding:\s*base64/i.test(lines[j]!)) base64 = true;
    // Carry on from where this part's scan stopped, so a message of nothing but part headers is still read once.
    if (!base64) { i = j; continue; }
    let body = "";
    for (j++; j < lines.length && /^[A-Za-z0-9+/=]+$/.test(lines[j]!); j++) body += lines[j];
    i = j - 1;
    try {
      const ics = vcalendarIn(new TextDecoder().decode(Uint8Array.from(atob(body), c => c.charCodeAt(0))));
      if (ics) return ics;
    } catch { /* not valid base64: keep looking */ }
  }
  return null;
}

/**
 * The reply in a raw message, if it is one: METHOD:REPLY with one attendee whose address is the message's sender
 * (a guest can only answer for themselves). Anything else is null.
 */
export function readCalendarReply(raw: string): CalendarReply | null {
  const ics = calendarPart(raw);
  if (!ics) return null;
  const lines = ics.replace(/\r?\n[ \t]/g, "").split(/\r?\n/);
  if (!lines.some(l => /^METHOD:REPLY\s*$/i.test(l))) return null;
  const uid = lines.find(l => /^UID[;:]/i.test(l))?.replace(/^UID[^:]*:/i, "").trim();
  const attendees = lines.filter(l => /^ATTENDEE[;:]/i.test(l));
  if (!uid || attendees.length !== 1) return null;
  const a = attendees[0]!;
  const attendee = /:mailto:([^\s;]+)\s*$/i.exec(a)?.[1]?.toLowerCase();
  const status = STATUS[/;PARTSTAT=([A-Z-]+)/i.exec(a)?.[1]?.toUpperCase() ?? ""];
  if (!attendee || !status || attendee !== senderOf(raw)) return null;
  return { uid, attendee, status };
}
