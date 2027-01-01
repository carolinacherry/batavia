/**
 * What the mail search box means. Plain words search everything; operators narrow it:
 * from:  to:  subject:  -word  has:attachment  larger:5M  smaller:200K  after:2026-12-01  before:2026-12-31  in:anywhere
 * A value with spaces goes in quotes: from:"Dana Whitfield". The search options panel writes the same text.
 */
export interface MailSearch {
  /** Words that must appear somewhere in a message. */
  text?: string;
  from?: string;
  to?: string;
  subject?: string;
  /** Words that must not appear. */
  not?: string[];
  /** Bytes. */
  minSize?: number;
  maxSize?: number;
  /** ISO times: received at or after, and before. */
  after?: string;
  before?: string;
  hasAttachment?: boolean;
  /** Every folder but Spam and Trash, not only the open one. */
  anywhere?: boolean;
}

const MAX_QUERY = 500;
const UNITS: Record<string, number> = { "": 1, b: 1, k: 1024, kb: 1024, m: 1024 ** 2, mb: 1024 ** 2, g: 1024 ** 3, gb: 1024 ** 3 };

function bytes(value: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)([a-z]{0,2})$/i.exec(value);
  const unit = m && UNITS[m[2]!.toLowerCase()];
  return m && unit ? Math.round(Number(m[1]) * unit) : undefined;
}

/** The start of a local day, from 2026-12-25 or 2026/12/25. */
function day(value: string): Date | undefined {
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value);
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? d : undefined;
}

export function parseSearch(query: string): MailSearch {
  const out: MailSearch = {};
  const words: string[] = [], not: string[] = [];
  for (const m of query.slice(0, MAX_QUERY).matchAll(/(-?)(?:([a-z_]+):)?(?:"([^"]*)"|(\S+))/gi)) {
    const [whole, minus, op, quoted, bare] = m;
    const value = (quoted ?? bare ?? "").trim();
    if (!value) continue;
    const key = op?.toLowerCase();
    if (minus && !key) { not.push(value); continue; }
    const size = key === "larger" || key === "smaller" ? bytes(value) : undefined;
    const date = key === "after" || key === "before" ? day(value) : undefined;
    if (!key) words.push(quoted !== undefined ? "\"" + value + "\"" : value);
    else if (minus) words.push(whole);
    else if (key === "from" || key === "to" || key === "subject") out[key] = value;
    else if (key === "has" && value.toLowerCase() === "attachment") out.hasAttachment = true;
    else if (key === "in" && value.toLowerCase() === "anywhere") out.anywhere = true;
    else if (key === "larger" && size !== undefined) out.minSize = size;
    else if (key === "smaller" && size !== undefined) out.maxSize = size;
    else if (key === "after" && date) out.after = date.toISOString();
    else if (key === "before" && date) out.before = date.toISOString();
    else words.push(whole);
  }
  if (words.length) out.text = words.join(" ");
  if (not.length) out.not = not;
  return out;
}

/**
 * Whether every searched word appears somewhere in a conversation's subject, people or preview, as part of a word or all
 * of it. The mail server's own text search matches whole words only ("yoyo" misses "yoyoyo"), so the list adds these.
 */
export function matchesPartly(thread: { subject: string; preview: string; participants: { name?: string; email: string }[] }, text: string): boolean {
  const words = text.toLowerCase().replaceAll("\"", " ").split(/\s+/).filter(Boolean);
  const hay = [thread.subject, thread.preview, ...thread.participants.flatMap(p => [p.name ?? "", p.email])].join("\n").toLowerCase();
  return words.length > 0 && words.every(w => hay.includes(w));
}

/** What the mail server found, plus the recent conversations that match on part of a word, newest first. */
export function withPartMatches<T extends { id: string; lastAt: string; subject: string; preview: string; participants: { name?: string; email: string }[] }>(found: T[], recent: T[], text: string): T[] {
  const seen = new Set(found.map(t => t.id));
  const extra = recent.filter(t => !seen.has(t.id) && matchesPartly(t, text));
  return extra.length ? [...found, ...extra].sort((a, b) => b.lastAt.localeCompare(a.lastAt)) : found;
}

/** True when a search asks for more than plain words. */
export const isNarrowed = (s: MailSearch) => Object.keys(s).some(k => k !== "text");

const quote = (value: string) => /\s/.test(value) ? "\"" + value.replaceAll("\"", "") + "\"" : value.replaceAll("\"", "");
const ymd = (iso: string) => { const d = new Date(iso); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
/** Whole megabytes or kilobytes when the number allows, so the text reads the way someone would type it. */
const size = (n: number) => n % UNITS.m! === 0 ? n / UNITS.m! + "M" : n % UNITS.k! === 0 ? n / UNITS.k! + "K" : String(n);

/** The search text for a set of choices: what parseSearch reads back as the same search. */
export function formatSearch(s: MailSearch): string {
  return [
    s.from && "from:" + quote(s.from),
    s.to && "to:" + quote(s.to),
    s.subject && "subject:" + quote(s.subject),
    s.text?.trim(),
    ...(s.not ?? []).map(w => "-" + quote(w)),
    s.hasAttachment && "has:attachment",
    s.minSize !== undefined && "larger:" + size(s.minSize),
    s.maxSize !== undefined && "smaller:" + size(s.maxSize),
    s.after && "after:" + ymd(s.after),
    s.before && "before:" + ymd(s.before),
    s.anywhere && "in:anywhere",
  ].filter(Boolean).join(" ");
}
