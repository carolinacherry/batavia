import type { ReactNode } from "react";
import { Info } from "lucide-react";
import { HoverCard } from "@/components/arc/hover-card/hover-card";
import styles from "./info-hint.module.css";

/** An info icon beside a heading. Its text opens on hover, keyboard focus or a tap. */
export function InfoHint({ label, children, size = 16 }: { label: string; children: ReactNode; size?: number }) {
  return (
    <HoverCard content={<div className={styles.text}>{children}</div>} openDelay={150}>
      <button type="button" className={styles.trigger} aria-label={label}><Info size={size} strokeWidth={1.75} aria-hidden="true" /></button>
    </HoverCard>
  );
}
