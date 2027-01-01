/**
 * The receiving edge's Authentication-Results header (RFC 8601), read result by result. Parts of it repeat what the
 * sender wrote (the envelope address, a DKIM selector), so a search for "dmarc=pass" anywhere in the text can be made
 * to match by a sender whose address is dmarc=pass@their.domain. Only a result that stands at the start of its own
 * part counts.
 */

export const EDGE_AUTHSERV = "mx.cloudflare.net";

export interface AuthResult { method: string; result: string; props: Record<string, string> }

/** The results the named server recorded, or null when the header isn't that server's or can't be read safely. */
export function authResults(value: string, authserv = EDGE_AUTHSERV): AuthResult[] | null {
  // Comments become a space and quoted strings a placeholder, so neither can carry a ';' or a "method=result".
  let plain = "", depth = 0, quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (c === "\\" && (quoted || depth)) { i++; continue; }
    if (quoted) { if (c === "\"") { quoted = false; plain += "_"; } continue; }
    if (c === "(") { if (!depth++) plain += " "; continue; }
    if (depth) { if (c === ")") depth--; continue; }
    if (c === "\"") { quoted = true; continue; }
    plain += c;
  }
  if (quoted || depth) return null;
  const [id, ...parts] = plain.split(";");
  // The server's name, optionally followed by a version number.
  if (/^\s*(\S+)(?:\s+\d+)?\s*$/.exec(id!)?.[1]?.toLowerCase() !== authserv.toLowerCase()) return null;
  return parts.flatMap(part => {
    const m = /^\s*([a-z0-9-]+)(?:\s*\/\s*\d+)?\s*=\s*([a-z]+)(?=\s|$)/i.exec(part);
    if (!m) return [];
    const props: Record<string, string> = {};
    for (const token of part.slice(m[0].length).trim().split(/\s+/)) {
      const p = /^([a-z0-9-]+\.[a-z0-9-]+)=(.+)$/i.exec(token);
      if (p && !(p[1]!.toLowerCase() in props)) props[p[1]!.toLowerCase()] = p[2]!;
    }
    return [{ method: m[1]!.toLowerCase(), result: m[2]!.toLowerCase(), props }];
  });
}

/**
 * What the header says about DMARC. A message has one From domain, so one result; with several, any that isn't a pass
 * wins, and several passes are not taken as one.
 */
export function dmarcVerdict(results: AuthResult[]): string | undefined {
  const all = results.filter(r => r.method === "dmarc").map(r => r.result);
  return all.length <= 1 ? all[0] : all.find(r => r !== "pass") ?? "none";
}
