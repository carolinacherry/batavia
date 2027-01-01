import { useState } from "react";
import { Button } from "@/components/arc/button/button";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Input } from "@/components/arc/input/input";
import { api } from "../lib/api";
import { changed } from "../lib/live";
import styles from "./agents.module.css";

/** The owner's name as recipients see it. A new install starts with the name on this Mac's account. */
export function OwnerNameDialog({ open, onOpenChange, current }: { open: boolean; onOpenChange: (open: boolean) => void; current: string }) {
  const [name, setName] = useState(current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!name.trim()) { setError("Type the name people should see."); return; }
    setBusy(true); setError(null);
    try { await api.post("/settings/name", { name: name.trim() }); changed(); onOpenChange(false); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Your name" className={styles.roomDialog}>
        <form className={styles.roomForm} onSubmit={e => { e.preventDefault(); void save(); }}>
          <Input label="Name" value={name} maxLength={80} autoComplete="name" onChange={e => setName(e.target.value)} autoFocus />
          {error && <p className={styles.error} role="alert">{error}</p>}
          <div className={styles.roomActions}>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={busy}>Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
