import { useState } from "react";
import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import mail from "./mail.module.css";
import styles from "./calendar.module.css";

export type SeriesScope = "this" | "following" | "all";
const OPTIONS: { scope: SeriesScope; label: string }[] = [
  { scope: "this", label: "This event" },
  { scope: "following", label: "This and following events" },
  { scope: "all", label: "All events" },
];

/**
 * Google Calendar's question when one occurrence of a repeating event is saved or deleted. "This event" is left out
 * when the repeat itself changed, since one occurrence can't repeat differently from its series.
 */
export function SeriesScopeDialog({ action, ruleChanged, onChoose, onCancel }: { action: "edit" | "delete"; ruleChanged?: boolean; onChoose: (scope: SeriesScope) => void; onCancel: () => void }) {
  const options = ruleChanged ? OPTIONS.filter(o => o.scope !== "this") : OPTIONS;
  const [scope, setScope] = useState<SeriesScope>(options[0]!.scope);
  return (
    <Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
      <DialogContent title={action === "edit" ? "Edit recurring event" : "Delete recurring event"} className={styles.scopeDialog}>
        <form onSubmit={e => { e.preventDefault(); onChoose(scope); }}>
          <div className={styles.scopeList} role="radiogroup" aria-label={action === "edit" ? "Change" : "Delete"}>
            {options.map(o => (
              <label key={o.scope} className={styles.endsOption}>
                <input type="radio" name="series-scope" checked={scope === o.scope} onChange={() => setScope(o.scope)} autoFocus={scope === o.scope} />{o.label}
              </label>
            ))}
          </div>
          <div className={mail.signatureActions}>
            <button type="button" className={mail.quietButton} onClick={onCancel}>Cancel</button>
            <button type="submit" className={mail.solidButton}>{action === "edit" ? "OK" : "Delete"}</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
