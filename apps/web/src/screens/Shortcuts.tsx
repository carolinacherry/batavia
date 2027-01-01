import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import styles from "./mail.module.css";

/** Every shortcut here exists in App.tsx, Mail.tsx or Compose.tsx; keep the two in step. */
const GROUPS: { title: string; keys: [string[], string][] }[] = [
  { title: "Anywhere", keys: [[["c"], "New email"], [["⌘", "K"], "Search and commands"], [["⌘", "."], "Switch between Mail and Workspace"], [["z"], "Undo"], [["?"], "These shortcuts"]] },
  { title: "Mail", keys: [[["j"], "Next conversation"], [["k"], "Previous conversation"], [["/"], "Search mail"], [["e"], "Archive"], [["l"], "Label"], [["x"], "Select"], [["Esc"], "Clear selection, or close the conversation"], [["a"], "Show or hide the Agents panel"]] },
  { title: "Approvals", keys: [[["Esc"], "Close the proposal"]] },
  { title: "Writing", keys: [[["⌘", "Enter"], "Send"], [["⌘", "B"], "Bold"], [["⌘", "I"], "Italic"], [["⌘", "U"], "Underline"]] },
];

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Keyboard shortcuts" className={styles.shortcutsDialog}>
        <div className={styles.shortcutGroups}>
          {GROUPS.map(g => (
            <section key={g.title}>
              <h3 className={styles.shortcutTitle}>{g.title}</h3>
              <dl className={styles.shortcutList}>
                {g.keys.map(([keys, what]) => (
                  <div key={what} className={styles.shortcutRow}>
                    <dt>{what}</dt>
                    <dd>{keys.map(k => <kbd key={k}>{k}</kbd>)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
