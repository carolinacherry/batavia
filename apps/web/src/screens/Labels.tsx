import { useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { api, type Mailbox } from "../lib/api";
import { changed } from "../lib/live";
import { go } from "../lib/route";
import styles from "./agents.module.css";

/**
 * Creates a label (a slash nests it: Clients/Acme), or renames one. From the sidebar a new label opens its view;
 * from a message, onCreated applies it there instead (as Gmail does).
 */
export function LabelDialog({ open, onOpenChange, label, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; label?: Mailbox; onCreated?: (made: Mailbox) => void }) {
  const [name, setName] = useState(label?.name ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = (next: boolean) => { onOpenChange(next); if (!next) { setName(label?.name ?? ""); setError(null); } };
  const save = async () => {
    if (!name.trim()) { setError("Give the label a name."); return; }
    setBusy(true); setError(null);
    try {
      if (label) await api.patch("/labels/" + label.id, { name: name.trim() });
      else {
        const made = await api.post<Mailbox>("/labels", { name: name.trim() });
        if (onCreated) onCreated(made);
        else go({ screen: "mail", mailbox: made.id as `label-${string}` });
      }
      changed(); close(false);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent title={label ? "Rename label" : "New label"} className={styles.roomDialog}>
        <form className={styles.roomForm} onSubmit={e => { e.preventDefault(); void save(); }}>
          <Input label="Name" value={name} placeholder={label ? undefined : "Use a slash to nest: Clients/Acme"} maxLength={60} onChange={e => setName(e.target.value)} autoFocus />
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.roomActions}>
            <Button type="button" variant="secondary" onClick={() => close(false)}>Cancel</Button>
            <Button type="submit" loading={busy}>{label ? "Save" : "Create label"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Deleting a label keeps every message: anything that was only under it moves to Archive. */
export function DeleteLabelDialog({ open, onOpenChange, label }: { open: boolean; onOpenChange: (open: boolean) => void; label: Mailbox }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    setBusy(true); setError(null);
    try { await api.post("/labels/" + label.id + "/delete", {}); changed(); onOpenChange(false); go({ screen: "mail", mailbox: "inbox" }); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={"Delete " + label.name + "?"} description="No mail is deleted. Messages that were only under this label move to Archive." className={styles.roomDialog}>
        <div className={styles.roomForm}>
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.roomActions}>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="button" variant="danger" loading={busy} onClick={() => void remove()}>Delete label</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
