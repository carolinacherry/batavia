import { useRef, useState } from "react";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { markdownToHtml, RichTextEditor, type RichTextEditorHandle } from "@/components/arc/rich-text-editor/rich-text-editor";
import { api } from "../lib/api";
import { changed } from "../lib/live";
import { FormatBar } from "./FormatBar";
import styles from "./mail.module.css";

/** Stored signatures are editor HTML; a stored signature that isn't HTML is Markdown. */
const asHtml = (stored: string) => stored.trim().startsWith("<") ? stored : markdownToHtml(stored);
/** The signature as editor HTML, below the "-- " line mail clients use, after an empty line to write on. */
export const signatureHtml = (stored: string | undefined) => stored?.trim() ? "<p><br></p><p>-- </p>" + asHtml(stored) : "";

/** One signature for the owner's address, added to new mail, replies and forwards. Formatting like compose. */
export function SignatureDialog({ open, onOpenChange, current }: { open: boolean; onOpenChange: (open: boolean) => void; current: string }) {
  const editor = useRef<RichTextEditorHandle>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true); setError(null);
    try { await api.post("/settings/signature", { html: editor.current?.getText().trim() ? editor.current.getHTML() : "" }); changed(); onOpenChange(false); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Signature" className={styles.signatureDialog}>
        <form className={styles.signatureForm} onSubmit={e => { e.preventDefault(); void save(); }}>
          <div className={styles.signatureBox}>
            <FormatBar editor={editor} />
            <RichTextEditor selectionToolbar={false} ref={editor} className={styles.signatureEditor} defaultValue={current.trim() ? asHtml(current) : undefined} placeholder="Name, role, a link" blockHint="" aria-label="Signature" autoFocus />
          </div>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.signatureActions}>
            <button type="button" className={styles.quietButton} onClick={() => onOpenChange(false)}>Cancel</button>
            <button type="submit" className={styles.solidButton} disabled={busy}>{busy ? "Saving" : "Save"}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
