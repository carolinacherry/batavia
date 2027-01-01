import { useEffect, useState } from "react";

/**
 * View state that survives a reload. Two kinds:
 * - "local": a preference (theme, filters, panels). Kept in this browser for every tab, and a change
 *   in one tab reaches the others.
 * - "session": where you are (the week you are looking at, a search, an unsent reply). Kept for this
 *   tab, so a reload returns to it and a new tab starts fresh.
 * Storage can be blocked (private windows, cleared site data); every read falls back to the default.
 */
export type Persistence = "local" | "session";
const PREFIX = "batavia:";

function store(kind: Persistence): Storage | null {
  try { return kind === "local" ? window.localStorage : window.sessionStorage; } catch { return null; }
}

export function readStored<T>(kind: Persistence, key: string, fallback: T, valid?: (v: unknown) => boolean): T {
  try {
    const raw = store(kind)?.getItem(PREFIX + key);
    if (raw == null) return fallback;
    const value = JSON.parse(raw) as unknown;
    return !valid || valid(value) ? value as T : fallback;
  } catch { return fallback; }
}

export function writeStored(kind: Persistence, key: string, value: unknown) {
  try {
    if (value === undefined || value === null || value === "") store(kind)?.removeItem(PREFIX + key);
    else store(kind)?.setItem(PREFIX + key, JSON.stringify(value));
  } catch { /* storage unavailable: the value just lasts for this page */ }
}

export const oneOf = (...allowed: string[]) => (v: unknown) => typeof v === "string" && allowed.includes(v);

/** useState that is saved as it changes and read back on the next load. */
export function usePersistentState<T>(kind: Persistence, key: string, initial: T | (() => T), valid?: (v: unknown) => boolean) {
  const [value, setValue] = useState<T>(() => readStored(kind, key, typeof initial === "function" ? (initial as () => T)() : initial, valid));
  useEffect(() => { writeStored(kind, key, value); }, [kind, key, value]);
  useEffect(() => {
    if (kind !== "local") return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== PREFIX + key || e.newValue == null) return;
      try { const next = JSON.parse(e.newValue) as unknown; if (!valid || valid(next)) setValue(next as T); } catch { /* ignore a malformed value */ }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [kind, key, valid]);
  return [value, setValue] as const;
}
