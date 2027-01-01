import { useEffect, type ReactNode } from "react";
import { useMedia } from "../lib/route";
import styles from "./scene.module.css";

/**
 * The night scene behind the intro and Welcome. It wraps both, so moving between them keeps the same video playing
 * instead of starting it again. Absolute and first in the page: the Begin sweep's snapshot paints fixed layers over
 * everything, whatever their z-index.
 */
export function Scene({ children }: { children: ReactNode }) {
  const reduced = useMedia("(prefers-reduced-motion: reduce)");
  // The page color under the scene stays dark while it is open (index.html), or a reload flashes the theme's white.
  useEffect(() => {
    document.documentElement.setAttribute("data-welcome", "");
    return () => document.documentElement.removeAttribute("data-welcome");
  }, []);
  return (
    <div className={styles.scene}>
      <div className={styles.backdrop} aria-hidden="true">
        <img className={styles.media} src="/welcome/fog.jpg" alt="" />
        {!reduced && <video className={styles.media} src="/welcome/fog.mp4" poster="/welcome/fog.jpg" autoPlay muted loop playsInline />}
      </div>
      {children}
    </div>
  );
}
