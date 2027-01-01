import { ArrowUp } from "lucide-react";
import type { ButtonHTMLAttributes } from "react";
import styles from "./send-button.module.css";

/** The one Send control, shared by compose and inline reply: a slim pill with a small arrow chip. */
export function SendButton({ busy, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { busy?: boolean }) {
  return (
    <button {...props} className={styles.send + (className ? " " + className : "")} disabled={busy || props.disabled} aria-busy={busy || undefined}>
      {busy ? "Sending" : "Send"}<span className={styles.icon} aria-hidden="true"><ArrowUp size={13} strokeWidth={2.25} /></span>
    </button>
  );
}
