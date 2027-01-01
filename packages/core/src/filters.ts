/**
 * Gmail-style filters and muted conversations, compiled into one Sieve script that the mail server runs as each message
 * arrives, so they work whether or not Batavia is open.
 */

/** Matches when every criterion it has matches; acts with every action it has. */
export interface MailFilter {
  id: string;
  /** Text in the From header: an address, a domain or a name. */
  from?: string;
  /** Text in the subject. */
  subject?: string;
  /** Text in the To or Cc header, as Gmail's To matches both: an address, a domain, a list. */
  to?: string;
  /** A phrase in the subject or the body text. */
  hasWords?: string;
  /** A phrase in neither the subject nor the body text. */
  doesntHave?: string;
  /** Bigger than this many bytes. */
  sizeOver?: number;
  /** Smaller than this many bytes. */
  sizeUnder?: number;
  /** Skip the Inbox (archive it). */
  skipInbox?: boolean;
  markRead?: boolean;
  star?: boolean;
  /** A label's mailbox id ("label-…"). */
  label?: string;
  /** Delete it (to Trash). */
  trash?: boolean;
}

export type FilterCriteria = Pick<MailFilter, "from" | "subject" | "to" | "hasWords" | "doesntHave" | "sizeOver" | "sizeUnder">;
const sizeOk = (n?: number) => typeof n === "number" && Number.isFinite(n) && n > 0;
export const hasCriteria = (f: FilterCriteria) => !!(f.from?.trim() || f.subject?.trim() || f.to?.trim() || f.hasWords?.trim() || f.doesntHave?.trim() || sizeOk(f.sizeOver) || sizeOk(f.sizeUnder));
/** Whether matching needs the message's text, which is slower to fetch for mail already in the mailbox. */
export const needsText = (f: FilterCriteria) => !!(f.hasWords?.trim() || f.doesntHave?.trim());

/** "5 MB", "300 KB", for lists. */
export function formatBytes(n: number): string {
  return n >= 1_000_000 ? +(n / 1_000_000).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1000)) + " KB";
}
export const hasActions = (f: Omit<MailFilter, "id">) => !!(f.skipInbox || f.markRead || f.star || f.label || f.trash);

/** "From: anna@acme.com · Subject: invoice", for lists. */
export function describeCriteria(f: FilterCriteria): string {
  return [f.from?.trim() && "From: " + f.from.trim(), f.to?.trim() && "To: " + f.to.trim(), f.subject?.trim() && "Subject: " + f.subject.trim(),
    f.hasWords?.trim() && "Has: \u201c" + f.hasWords.trim() + "\u201d", f.doesntHave?.trim() && "Doesn\u2019t have: \u201c" + f.doesntHave.trim() + "\u201d",
    sizeOk(f.sizeOver) && "Larger than " + formatBytes(f.sizeOver!), sizeOk(f.sizeUnder) && "Smaller than " + formatBytes(f.sizeUnder!)].filter(Boolean).join(" · ");
}
/** "Skip the Inbox, Apply label Receipts", for lists; `labelName` turns a label id into its name. */
export function describeActions(f: Omit<MailFilter, "id">, labelName: (id: string) => string): string {
  return [f.trash && "Delete it", f.skipInbox && !f.trash && "Skip the Inbox", f.markRead && "Mark as read", f.star && "Star it", f.label && !f.trash && "Apply label " + labelName(f.label)].filter(Boolean).join(", ");
}

/**
 * Whether a message matches a filter's criteria, by the same rule the Sieve script uses (header :contains, any case):
 * `from` is the From header as written, "Anna Lee <anna@acme.com>", so a name, an address or a domain all match.
 */
type Addr = { name?: string | null; email: string };
const written = (list: Addr[]) => list.map(a => (a.name ? a.name + " " : "") + "<" + a.email + ">").join(", ").toLowerCase();
export function matchesFilter(f: FilterCriteria, m: { from: Addr[]; to?: Addr[]; subject: string; size?: number; text?: string }): boolean {
  if (!hasCriteria(f)) return false;
  const has = (hay: string, needle?: string) => hay.toLowerCase().includes(needle!.trim().toLowerCase());
  if (f.from?.trim() && !has(written(m.from), f.from)) return false;
  if (f.to?.trim() && !has(written(m.to ?? []), f.to)) return false;
  if (f.subject?.trim() && !has(m.subject, f.subject)) return false;
  if (sizeOk(f.sizeOver) && !((m.size ?? 0) > f.sizeOver!)) return false;
  if (sizeOk(f.sizeUnder) && !((m.size ?? Infinity) < f.sizeUnder!)) return false;
  // Words are looked for in the subject and the body text, as the server's script does.
  const words = m.subject + "\n" + (m.text ?? "");
  if (f.hasWords?.trim() && !has(words, f.hasWords)) return false;
  if (f.doesntHave?.trim() && has(words, f.doesntHave)) return false;
  return true;
}

/** A Sieve string: quotes and backslashes escaped, line breaks flattened, so no text can close the string. */
const str = (s: string) => '"' + s.replace(/[\r\n]+/g, " ").replace(/[\\"]/g, c => "\\" + c) + '"';
const list = (items: string[]) => "[" + items.map(str).join(", ") + "]";

/**
 * The Sieve script for these filters and muted conversations. Every matching filter applies, as in Gmail; the message
 * then goes to Trash, Archive or the Inbox once, so it is never in both the Inbox and Archive. `mailboxPath` turns a
 * label id into its full path ("Clients/Acme"); `archive` and `trash` are those mailboxes' names on the server.
 */
export function sieveScript(opts: { filters: MailFilter[]; mutedMessageIds: string[]; mailboxPath: (labelId: string) => string | null; archive: string; trash: string }): string {
  const lines = [
    "# Written by Batavia from your filters and muted conversations. Edits here are replaced.",
    'require ["fileinto", "imap4flags", "variables", "body"];',
    'set "dest" "inbox";',
  ];
  // A Message-ID is the sender's text and the test is "contains", so each is matched whole, inside its angle brackets.
  // Written bare, a muted message with the ID "@" would archive every reply the owner ever gets. One that isn't
  // left@right, or holds "${" (which this script would read as a variable), is left out.
  const ids = [...new Set(opts.mutedMessageIds.map(id => id.trim().replace(/^<|>$/g, "")).filter(id => /^[^\s<>"\\]+@[^\s<>"\\]+$/.test(id) && !id.includes("${")).map(id => "<" + id + ">"))].slice(-500);
  if (ids.length) {
    lines.push("", "# Muted conversations: replies are archived as read and stay muted.",
      'if header :contains ["In-Reply-To", "References"] ' + list(ids) + " {", '  addflag "\\\\Seen";', '  addflag "$muted";', '  set "dest" "archive";', "}");
  }
  for (const f of opts.filters) {
    const words = (w: string) => "anyof (header :contains \"Subject\" " + str(w) + ", body :text :contains " + str(w) + ")";
    const tests = [
      f.from?.trim() && "header :contains \"From\" " + str(f.from.trim()),
      f.to?.trim() && "header :contains [\"To\", \"Cc\"] " + str(f.to.trim()),
      f.subject?.trim() && "header :contains \"Subject\" " + str(f.subject.trim()),
      f.hasWords?.trim() && words(f.hasWords.trim()),
      f.doesntHave?.trim() && "not " + words(f.doesntHave.trim()),
      sizeOk(f.sizeOver) && "size :over " + Math.floor(f.sizeOver!),
      sizeOk(f.sizeUnder) && "size :under " + Math.ceil(f.sizeUnder!),
    ].filter(Boolean) as string[];
    if (!tests.length || !hasActions(f)) continue;
    const body: string[] = [];
    if (f.markRead) body.push('  addflag "\\\\Seen";');
    if (f.star) body.push('  addflag "\\\\Flagged";');
    const path = f.label ? opts.mailboxPath(f.label) : null;
    if (path && !f.trash) body.push("  fileinto " + str(path) + ";");
    if (f.trash) body.push('  set "trash" "1";');
    else if (f.skipInbox) body.push('  set "dest" "archive";');
    lines.push("", "# " + describeCriteria(f).replace(/[\r\n]+/g, " "), "if " + (tests.length > 1 ? "allof (" + tests.join(", ") + ")" : tests[0]) + " {", ...body, "}");
  }
  lines.push("",
    'if string :is "${trash}" "1" { fileinto ' + str(opts.trash) + "; }",
    'elsif string :is "${dest}" "archive" { fileinto ' + str(opts.archive) + "; }",
    "else { keep; }", "");
  return lines.join("\n");
}
