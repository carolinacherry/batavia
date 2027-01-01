import { Check, Minus } from "lucide-react";
import styles from "./selectBox.module.css";

/**
 * The checkbox for picking rows to act on together (Inbox, Approvals). In a row it shows on hover, or always once
 * something is picked: the row's list item carries data-selectable, and data-selecting while anything is picked.
 * inline: the select-all box in a header, always shown. onToggle gets whether Shift was held, for picking a range.
 */
export function SelectBox({ checked, mixed, label, onToggle, inline }: { checked: boolean; mixed?: boolean; label: string; onToggle: (range: boolean) => void; inline?: boolean }) {
  return (
    <button type="button" role="checkbox" aria-checked={mixed ? "mixed" : checked} aria-label={label} data-checked={checked || mixed || undefined}
      className={styles.check + (inline ? " " + styles.inline : "")} onClick={e => { e.preventDefault(); e.stopPropagation(); onToggle(e.shiftKey); }}>
      {mixed ? <Minus size={12} strokeWidth={3} aria-hidden="true" /> : checked ? <Check size={12} strokeWidth={3} aria-hidden="true" /> : null}
    </button>
  );
}
