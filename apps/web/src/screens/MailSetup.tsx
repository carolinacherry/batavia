import { useState } from "react";
import { Check, ChevronRight, Copy, RotateCw } from "lucide-react";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { confirmBackupKeySaved, useMailStatus } from "../lib/mail-status";
import { showToast } from "../lib/toast";
import styles from "./mail.module.css";

/**
 * Whether mail is stored, comes in, goes out and is backed up. It checks again every 10 seconds while open, so a fix
 * shows up here without reopening it, and hands a broken part to a coding agent as a prompt.
 */
export function MailSetupDialog({ open, onOpenChange, onOpenDocs, onOpenSetup }: { open: boolean; onOpenChange: (open: boolean) => void; onOpenDocs: (doc: string | null) => void; onOpenSetup: () => void }) {
  const s = useMailStatus(10_000);
  // Shown when the clipboard refuses, so the prompt can still be selected and copied by hand.
  const [showPrompt, setShowPrompt] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(s.prompt);
      showToast({ title: "Prompt copied", description: "Paste it into your coding agent on this Mac." });
    } catch { setShowPrompt(true); }
  };

  const copyCommand = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      showToast({ title: "Command copied", description: "Paste it into Terminal on this Mac." });
    } catch { showToast({ title: "Couldn't copy", description: "Select the command and press ⌘C." }); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Mail status" description={s.summary} className={styles.statusDialog}>
        <dl className={styles.setupList}>
          {s.rows.map(r => (
            <div key={r.name} className={styles.setupRow}>
              <dt><span className={styles.setupDot} data-state={r.state} aria-hidden="true" />{r.name}</dt>
              <dd className={styles.setupDetail}>{r.detail}</dd>
              {r.error && <dd className={styles.setupError}>{r.error}</dd>}
              {r.fix && <dd className={styles.setupFix}>{r.fix}</dd>}
              {r.command && <dd><code className={styles.setupCommand}>{r.command}</code></dd>}
              {r.command && (
                <dd className={styles.setupActions}>
                  <button type="button" className={styles.setupRecheck} onClick={() => void copyCommand(r.command!)}><Copy size={13} strokeWidth={1.75} aria-hidden="true" />Copy command</button>
                  {r.confirm && <button type="button" className={styles.setupRecheck} onClick={confirmBackupKeySaved}><Check size={13} strokeWidth={1.75} aria-hidden="true" />I've saved it</button>}
                </dd>
              )}
              {r.fix && r.doc && !r.command && <dd><button type="button" className={styles.setupDoc} onClick={() => onOpenDocs(r.doc!)}>Docs<ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" /></button></dd>}
            </div>
          ))}
        </dl>

        {s.problems.length > 0 && (
          <div className={styles.setupAsk}>
            <button type="button" className={styles.solidButton} onClick={() => void copy()}><Copy size={15} strokeWidth={1.75} aria-hidden="true" />Ask your agent to fix this</button>
            <p className={styles.setupFix}>Copies a prompt for your coding agent.</p>
            {showPrompt && <p className={styles.setupDetail}>The browser blocked copying. Press ⌘C to copy the selected prompt.</p>}
            {showPrompt && (
              <textarea className={styles.setupPrompt} readOnly value={s.prompt} rows={8} aria-label="Prompt for your agent"
                ref={el => { el?.focus(); el?.select(); }} />
            )}
          </div>
        )}

        <div className={styles.setupLinks}>
          <button type="button" className={styles.setupDoc} onClick={onOpenSetup}>Setup steps<ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" /></button>
          <button type="button" className={styles.setupDoc} onClick={() => onOpenDocs("docs/where-mail-goes.md")}>Privacy<ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" /></button>
          <button type="button" className={styles.setupDoc} onClick={() => onOpenDocs(null)}>Developer docs<ChevronRight size={13} strokeWidth={1.75} aria-hidden="true" /></button>
        </div>

        <div className={styles.setupFoot}>
          <span role="status">{s.checking ? "Checking…" : s.checkedAt ? "Checked " + s.checkedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }) : "Checking…"}</span>
          <button type="button" className={styles.setupRecheck} onClick={() => void s.check()} disabled={s.checking}>
            <RotateCw size={13} strokeWidth={1.75} aria-hidden="true" data-spin={s.checking || undefined} />{s.checking ? "Checking…" : "Check again"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** In the sidebar, only while something is wrong: the problem in a line that opens Mail status. Checks every minute. */
export function StatusNotice({ onOpen }: { onOpen: () => void }) {
  const s = useMailStatus(60_000);
  if (!s.problems.length) return null;
  const names = s.rows.filter(r => r.problem).map((r, i) => i ? r.name.toLowerCase() : r.name);
  const text = names.length === 1 ? s.problems[0] : names.slice(0, -1).join(", ") + " and " + names.at(-1) + " aren't working.";
  return (
    <button type="button" className={styles.statusNotice} data-state={s.worst} onClick={onOpen}>
      <span className={styles.setupDot} data-state={s.worst ?? undefined} aria-hidden="true" />
      <span>{text}</span>
      <ChevronRight size={15} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}
