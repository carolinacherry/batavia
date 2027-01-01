import { createPublicKey, verify, type JsonWebKey, type KeyObject } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Cloudflare Access's signed token, checked on this Mac. Server only (node:crypto), so it is a subpath export, never part
 * of the browser bundle. Used by the app's lock (apps/web/access-gate.ts) and the agent listener (apps/mcp).
 * Config (not secret) is a JSON file: { "teamDomain": "https://<team>.cloudflareaccess.com", "aud": "<tag>", "hostname": "<host>" },
 * plus "emails": [...] for the app: only a person's sign-in with one of those addresses gets in, never a service token, so
 * a loosened Access policy in the dashboard still can't open the owner's app to anyone else.
 */
export interface AccessConfig { teamDomain: string; aud: string; hostname: string; emails?: string[] }

export function readAccessConfig(dataDir: string, file = "access.json"): AccessConfig | null {
  const at = path.join(dataDir, "data", file);
  if (!existsSync(at)) return null;
  const c = JSON.parse(readFileSync(at, "utf8")) as Partial<AccessConfig>;
  if (!c.teamDomain?.startsWith("https://") || !c.aud || !c.hostname) throw new Error("data/" + file + " needs teamDomain (https://…), aud and hostname");
  if (c.emails !== undefined && (!Array.isArray(c.emails) || !c.emails.length || !c.emails.every(e => typeof e === "string" && e.includes("@")))) throw new Error("data/" + file + " emails must be a list of addresses");
  return { teamDomain: c.teamDomain.replace(/\/+$/, ""), aud: c.aud, hostname: c.hostname.toLowerCase(), ...(c.emails ? { emails: c.emails.map(e => e.trim().toLowerCase()) } : {}) };
}

type Certs = { keys: (JsonWebKey & { kid?: string })[] };
const b64 = (s: string) => Buffer.from(s, "base64url");

/**
 * Returns a check: null when the token is good for this application, or why not. Keys come from the team's published
 * certs and are fetched again after an hour or when a token names a key not seen yet (Cloudflare rotates them).
 */
export function accessTokenChecker(config: AccessConfig, fetchCerts: (url: string) => Promise<Certs> = url => fetch(url).then(r => r.json() as Promise<Certs>), now = () => Date.now()) {
  let keys = new Map<string, KeyObject>();
  let fetchedAt = 0;
  const keyFor = async (kid: string) => {
    // An unknown key fetches again at most once a minute, so made-up key ids can't make every request fetch.
    const age = now() - fetchedAt;
    if (age > 3600_000 || (!keys.has(kid) && age > 60_000)) {
      const certs = await fetchCerts(config.teamDomain + "/cdn-cgi/access/certs");
      keys = new Map(certs.keys.filter(k => k.kid).map(k => [k.kid!, createPublicKey({ key: k, format: "jwk" })]));
      fetchedAt = now();
    }
    return keys.get(kid) ?? null;
  };
  return async (token: unknown): Promise<string | null> => {
    if (typeof token !== "string") return "No Cloudflare Access sign-in.";
    const parts = token.split(".");
    if (parts.length !== 3) return "Malformed sign-in token.";
    const [h, p, s] = parts as [string, string, string];
    let header: { alg?: string; kid?: string }, claims: { iss?: string; aud?: string | string[]; exp?: number; nbf?: number; email?: string };
    try { header = JSON.parse(b64(h).toString("utf8")); claims = JSON.parse(b64(p).toString("utf8")); } catch { return "Malformed sign-in token."; }
    // Only RS256: a token can't choose a weaker algorithm (or "none").
    if (header.alg !== "RS256" || !header.kid) return "Unexpected token signature.";
    const key = await keyFor(header.kid).catch(() => null);
    if (!key) return "Unknown signing key.";
    if (!verify("RSA-SHA256", Buffer.from(h + "." + p), key, b64(s))) return "Bad token signature.";
    if (claims.iss !== config.teamDomain) return "Token from another team.";
    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!aud.includes(config.aud)) return "Token for another application.";
    const t = now() / 1000;
    if (typeof claims.exp !== "number" || claims.exp <= t) return "Sign-in expired.";
    if (typeof claims.nbf === "number" && claims.nbf > t + 60) return "Token not valid yet.";
    if (config.emails) {
      // A service token carries no email; only the owner's own sign-in opens the app.
      if (typeof claims.email !== "string" || !claims.email) return "Sign in with your email; service tokens can't open the app.";
      if (!config.emails.includes(claims.email.trim().toLowerCase())) return "This sign-in isn't the owner's.";
    }
    return null;
  };
}
