import { useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Switch } from "@/components/arc/switch/switch";
import { api } from "../lib/api";
import { changed } from "../lib/live";
import { showToast } from "../lib/toast";
import styles from "./mail.module.css";

/**
 * Report phishing: the conversation goes to Spam. Forwarding to the Anti-Phishing Working Group sends the message out of
 * the mailbox, so it is off until the owner turns it on, every time.
 */
export function ReportPhishingDialog({ threadId, emailId, open, onOpenChange, onDone }: { threadId: string; emailId: string; open: boolean; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const [forward, setForward] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = (o: boolean) => { if (!o) { setForward(false); setError(null); } onOpenChange(o); };
  const report = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api.post<{ forwarded: boolean }>("/threads/" + threadId + "/report-phishing", { emailId, forward });
      changed();
      showToast({ title: "Reported as phishing", description: r.forwarded ? "Moved to Spam and sent to the Anti-Phishing Working Group." : "Moved to Spam." });
      close(false);
      onDone();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent title="Report phishing" description="This conversation moves to Spam." className={styles.phishDialog}>
        <div className={styles.phishForward}>
          <Switch checked={forward} onCheckedChange={setForward} label="Also send it to the Anti-Phishing Working Group" />
          <p className={styles.phishHint}>Forwards this message and its headers to reportphishing@apwg.org.</p>
        </div>
        {error && <p className={styles.phishError} role="alert">{error}</p>}
        <div className={styles.phishActions}>
          <Button type="button" variant="secondary" onClick={() => close(false)}>Cancel</Button>
          <Button type="button" loading={busy} onClick={() => void report()}>{forward ? "Report and send" : "Report"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
