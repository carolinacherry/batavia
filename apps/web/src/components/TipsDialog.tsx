import { Dialog, DialogContent } from "@/components/arc/dialog/dialog";
import { Switch } from "@/components/arc/switch/switch";
import { TIPS, type TipsController } from "../lib/tips";
import styles from "./tips-dialog.module.css";

/** Every tip in one place: turn them off, show any one again on its own screen, or take the tour from the start. */
export function TipsDialog({ open, onOpenChange, tips }: { open: boolean; onOpenChange: (open: boolean) => void; tips: TipsController }) {
  const start = (index: number) => { onOpenChange(false); tips.startTour(index); };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Tips" className={styles.dialog}>
        <div className={styles.setting}>
          <p className={styles.name} id="tips-on">Show tips as I go</p>
          <Switch aria-labelledby="tips-on" checked={!tips.state.off} onCheckedChange={on => tips.setOff(!on)} />
        </div>
        <ul className={styles.list}>
          {TIPS.map((t, i) => {
            const Icon = t.icon;
            return (
              <li key={t.id} className={styles.row}>
                <Icon size={18} strokeWidth={1.75} className={styles.icon} aria-hidden="true" />
                <div className={styles.text}><p className={styles.name}>{t.title}</p><p className={styles.hint}>{t.summary}</p></div>
                <span className={styles.seen}>{tips.state.seen.includes(t.id) ? "Seen" : ""}</span>
                <button type="button" className={styles.show} onClick={() => start(i)} aria-label={"Show the tip " + t.title}>Show</button>
              </li>
            );
          })}
        </ul>
        <div className={styles.foot}>
          <span className={styles.hint}>Kept with your account, on every device.</span>
          <button type="button" className={styles.again} onClick={() => { onOpenChange(false); tips.restart(); }}>Take the tour again</button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
