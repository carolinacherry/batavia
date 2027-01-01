/**
 * Limits on what one agent can do, so a looping or hijacked agent can't flood the server or the approval queue,
 * and an old key stops working on its own. The numbers are generous for a working agent; SECURITY.md G21 and G22.
 */

/** Calls to /mcp and /api/agent per agent, in any rolling minute. */
export const CALLS_PER_MINUTE = 120;
/** Proposals per agent, in any rolling hour. Counted from the database, so a restart doesn't reset it. */
export const PROPOSALS_PER_HOUR = 30;

export const KEY_EXPIRY = ["30d", "90d", "1y", "never"] as const;
export type KeyExpiry = (typeof KEY_EXPIRY)[number];
export const DEFAULT_KEY_EXPIRY: KeyExpiry = "90d";
export const KEY_EXPIRY_LABEL: Record<KeyExpiry, string> = { "30d": "30 days", "90d": "90 days", "1y": "1 year", never: "Never" };

/** When a key made now with this choice stops working; null for never. */
export function keyExpiresAt(choice: KeyExpiry, now: Date): string | null {
  if (choice === "never") return null;
  const d = new Date(now);
  if (choice === "1y") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCDate(d.getUTCDate() + (choice === "30d" ? 30 : 90));
  return d.toISOString();
}

export const keyExpired = (expiresAt: string | null | undefined, now: Date) => !!expiresAt && Date.parse(expiresAt) <= now.getTime();

/** A limit was reached. retryAfter is in whole seconds. */
export class RateLimitError extends Error {
  constructor(message: string, readonly retryAfter: number) { super(message); }
}

/**
 * Calls per key in a rolling window, kept in memory: a restart clears it, which only ever lets an agent through.
 * take() records a call and returns 0, or returns the seconds until one more call fits.
 */
export class RollingLimit {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly max: number, private readonly windowMs: number) {}
  take(key: string, now = Date.now()): number {
    const recent = (this.hits.get(key) ?? []).filter(t => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return Math.max(1, Math.ceil((recent[0]! + this.windowMs - now) / 1000));
    }
    recent.push(now);
    this.hits.set(key, recent);
    return 0;
  }
}
