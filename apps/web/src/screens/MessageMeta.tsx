import type { Email, EmailAddress } from "@batavia/core";
import { CalendarPlus, ListFilter, ChevronDown, Download, FileCode2, Forward, MailOpen, MoreHorizontal, Reply, ShieldAlert, ShieldCheck } from "lucide-react";
import { DropdownMenu } from "@/components/arc/dropdown-menu/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/arc/popover/popover";
import { openCompose } from "../lib/compose";
import { splitQuote } from "@batavia/core/quote";
import { fullTime } from "../lib/format";
import styles from "./message-meta.module.css";

const who = (a: EmailAddress) => a.name ? a.name + " <" + a.email + ">" : a.email;
const names = (list: EmailAddress[], owner: string) => list.map(a => a.email === owner ? "me" : a.name ?? a.email).join(", ");

/** Opens compose with the message quoted below a forwarded-message header, as mail clients do. */
const fwdSubject = (subject: string) => /^fwd?:/i.test(subject) ? subject : "Fwd: " + subject;
const header = (e: Email) => "---------- Forwarded message ----------\nFrom: " + e.from.map(who).join(", ") + "\nDate: " + fullTime(e.receivedAt)
  + "\nSubject: " + e.subject + "\nTo: " + e.to.map(who).join(", ") + "\n\n";
/** Each file once, even when several messages carry it. */
const filesOf = (emails: Email[]) => [...new Map(emails.flatMap(e => e.attachments ?? []).map(a => [a.blobId, a])).values()];

export function forwardEmail(e: Email) {
  // With its attachments, as Gmail forwards.
  openCompose({ subject: fwdSubject(e.subject), body: "\n\n" + header(e) + e.textBody, attachments: filesOf([e]) });
}

/**
 * Forward all, as Gmail's: every message of the conversation, oldest first, each under its own header, in one email. Each
 * message's quoted history is left out, since the messages it quotes are all there in full. Saved drafts are not part of it.
 */
export function forwardAll(emails: Email[]) {
  const sent = emails.filter(e => !e.keywords.$draft).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  if (!sent.length) return;
  const body = sent.map(e => header(e) + (splitQuote(e.textBody)[0].trim() || e.textBody.trim())).join("\n\n");
  openCompose({ subject: fwdSubject(sent[0]!.subject), body: "\n\n" + body, attachments: filesOf(sent) });
}

/** "to me ▾": the full addressing and what the receiving edge verified about the sender, as Gmail's Show details does. */
export function MessageDetails({ email: e, owner }: { email: Email; owner: string }) {
  const auth = e.auth;
  const passed = auth && [auth.spf, auth.dkim, auth.dmarc].every(v => v === "pass");
  const rows: [string, string][] = [
    ["from", e.from.map(who).join(", ")],
    ...(e.replyTo?.length ? [["reply-to", e.replyTo.map(who).join(", ")] as [string, string]] : []),
    ["to", e.to.map(who).join(", ")],
    ...(e.cc?.length ? [["cc", e.cc.map(who).join(", ")] as [string, string]] : []),
    ["date", fullTime(e.receivedAt)],
    ["subject", e.subject],
    ...(auth?.mailedBy ? [["mailed-by", auth.mailedBy] as [string, string]] : []),
    ...(auth?.signedBy ? [["signed-by", auth.signedBy] as [string, string]] : []),
  ];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={styles.toggle}>to {names(e.to, owner) || "undisclosed recipients"}<ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" /></button>
      </PopoverTrigger>
      <PopoverContent align="start" className={styles.details}>
        <dl className={styles.grid}>
          {rows.map(([k, v]) => <div key={k} className={styles.row}><dt>{k}</dt><dd>{v}</dd></div>)}
          {auth && (
            <div className={styles.row}>
              <dt>checks</dt>
              <dd className={passed ? styles.pass : undefined}>
                {passed && <ShieldCheck size={14} strokeWidth={1.75} aria-hidden="true" />}
                {passed ? "SPF, DKIM and DMARC passed" : "SPF " + (auth.spf ?? "none") + ", DKIM " + (auth.dkim ?? "none") + ", DMARC " + (auth.dmarc ?? "none")}
              </dd>
            </div>
          )}
        </dl>
      </PopoverContent>
    </Popover>
  );
}

/** Per-message actions, as in Gmail's message menu. Delete and Archive act on the whole thread, so they live in the thread toolbar. */
export function MessageMenu({ email: e, onReply, onUnread, onCreateEvent, onFilter, onReportPhishing }: { email: Email; onReply: () => void; onUnread: () => void; onCreateEvent: () => void; onFilter?: () => void; onReportPhishing?: () => void }) {
  const raw = "/api/ui/emails/" + encodeURIComponent(e.id) + "/raw";
  const download = () => { const a = document.createElement("a"); a.href = raw + "?download"; a.click(); };
  const icon = (I: typeof Reply) => <I size={16} strokeWidth={1.75} />;
  return (
    <DropdownMenu iconOnly label="More" icon={<MoreHorizontal size={16} strokeWidth={1.75} />} items={[
      { label: "Reply", icon: icon(Reply), onSelect: onReply },
      { label: "Forward", icon: icon(Forward), onSelect: () => forwardEmail(e) },
      { label: "Create event", icon: icon(CalendarPlus), onSelect: onCreateEvent, separatorBefore: true },
      { label: "Mark as unread", icon: icon(MailOpen), onSelect: onUnread },
      ...(onFilter ? [{ label: "Filter messages like this", icon: icon(ListFilter), onSelect: onFilter }] : []),
      ...(onReportPhishing ? [{ label: "Report phishing", icon: icon(ShieldAlert), onSelect: onReportPhishing }] : []),
      { label: "Show original", icon: icon(FileCode2), onSelect: () => window.open(raw, "_blank", "noopener"), separatorBefore: true },
      { label: "Download message", icon: icon(Download), onSelect: download },
    ]} />
  );
}
