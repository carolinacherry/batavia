import { useState } from "react";
import { Tooltip } from "@/components/arc/tooltip/tooltip";
import styles from "./copy-address.module.css";

/** An email address that copies itself on click; hovering says so. */
export function CopyAddress({ email, className }: { email: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(email);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <Tooltip content={copied ? "Copied" : "Copy address"}>
      <button type="button" className={styles.copy + (className ? " " + className : "")} onClick={() => void copy()}>{email}</button>
    </Tooltip>
  );
}
