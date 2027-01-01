/**
 * Reply threading across a relay that rewrites Message-ID. Resend (through Amazon SES) replaces the Message-ID of
 * every message it sends, so a reply's In-Reply-To and References point at an ID our server never stored, and the
 * reply would open a new conversation. These helpers read just enough of a raw message to find the reply, and add
 * our own Message-ID to its References so the mail server threads it with the original.
 */

export interface ReplyHeaders { subject: string; from: string; inReplyTo: string | null; references: string[] }

const decoder = new TextDecoder("latin1");
const HEADER_END = /\r?\n\r?\n/;

/** The header block, unfolded (continuation lines joined), as name/value pairs in order. */
function headers(raw: Uint8Array): { text: string; end: number; fields: [string, string][] } {
  const text = decoder.decode(raw.subarray(0, Math.min(raw.length, 256 * 1024)));
  const match = HEADER_END.exec(text);
  const end = match ? match.index : text.length;
  const fields: [string, string][] = [];
  for (const line of text.slice(0, end).split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && fields.length) fields[fields.length - 1]![1] += " " + line.trim();
    else { const i = line.indexOf(":"); if (i > 0) fields.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]); }
  }
  return { text, end, fields };
}

const ids = (value: string) => [...value.matchAll(/<([^<>\s]+)>/g)].map(m => m[1]!);

export function readReplyHeaders(raw: Uint8Array): ReplyHeaders {
  const { fields } = headers(raw);
  const get = (name: string) => fields.find(([n]) => n === name)?.[1] ?? "";
  const from = /<([^<>\s]+@[^<>\s]+)>/.exec(get("from"))?.[1] ?? get("from").trim();
  return { subject: get("subject"), from: from.toLowerCase(), inReplyTo: ids(get("in-reply-to"))[0] ?? null, references: ids(get("references")) };
}

/** "Re: Fwd: RE: Hello" and "Hello" are the same conversation. */
// The optional [n] takes its own leading spaces, so the spaces before the colon can be matched one way only.
export const baseSubject = (subject: string) => subject.replace(/^\s*(?:(?:re|fwd?|aw|sv|wg)(?:\s*\[\d+\])?\s*:\s*)+/i, "").trim().toLowerCase();

const viaRelay = (id: string) => /@email\.amazonses\.com$/i.test(id);
/**
 * Only replies in a conversation that included mail sent through the rewriting relay need help. Look at References,
 * not just In-Reply-To: Gmail replies to the latest message, so further down a conversation In-Reply-To points at the
 * other side's own message and the relay ID only appears in References.
 */
export const needsThreadLink = (h: ReplyHeaders) => [h.inReplyTo ?? "", ...h.references].some(viaRelay) && !!baseSubject(h.subject);

/** Returns the message with `ourId` added to the front of References (replacing the header, or adding one). */
export function addReference(raw: Uint8Array, ourId: string): Uint8Array {
  const { text, end, fields } = headers(raw);
  const existing = ids(fields.find(([n]) => n === "references")?.[1] ?? "");
  if (existing.includes(ourId)) return raw;
  const value = "References: " + ["<" + ourId + ">", ...existing.map(i => "<" + i + ">")].join(" ");
  const head = text.slice(0, end);
  const eol = head.includes("\r\n") ? "\r\n" : "\n";
  // Drop the old References header and its folded continuation lines, then add the new one at the top.
  const kept = head.split(/\r?\n/).reduce<{ out: string[]; skipping: boolean }>((acc, line) => {
    if (/^references\s*:/i.test(line)) return { out: acc.out, skipping: true };
    if (acc.skipping && /^[ \t]/.test(line)) return acc;
    return { out: [...acc.out, line], skipping: false };
  }, { out: [], skipping: false }).out;
  const newHead = [value, ...kept].join(eol);
  const headBytes = new Uint8Array([...newHead].map(c => c.charCodeAt(0) & 0xff));
  const rest = raw.subarray(end);
  const out = new Uint8Array(headBytes.length + rest.length);
  out.set(headBytes, 0);
  out.set(rest, headBytes.length);
  return out;
}
