/** A minimal JMAP client (RFC 8620): one session, method calls with back-references, blob upload. */
export interface JmapCredentials { baseUrl: string; username: string; password: string }

export type MethodCall = [name: string, args: Record<string, unknown>, callId: string];
export type MethodResponse = [name: string, body: Record<string, unknown>, callId: string];

const USING = [
  "urn:ietf:params:jmap:core",
  "urn:ietf:params:jmap:mail",
  "urn:ietf:params:jmap:submission",
  "urn:ietf:params:jmap:calendars",
  "urn:ietf:params:jmap:contacts",
  "urn:ietf:params:jmap:sieve",
];

export class JmapError extends Error {}

interface Session { apiUrl: string; uploadUrl: string; downloadUrl: string; primaryAccounts: Record<string, string>; capabilities?: Record<string, { maxConcurrentRequests?: number }> }

/**
 * Requests in flight per account. Stalwart refuses a request past the session's maxConcurrentRequests (4) with HTTP 400,
 * and a page load sends more than that at once, so calls wait their turn. Shared by every client on the same account.
 */
const lanes = new Map<string, { active: number; waiting: (() => void)[] }>();
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export class JmapClient {
  private session: Promise<Session> | null = null;
  constructor(private readonly creds: JmapCredentials) {}

  private get auth() { return "Basic " + Buffer.from(this.creds.username + ":" + this.creds.password).toString("base64"); }
  private url(path: string) { return new URL(path, this.creds.baseUrl).toString(); }

  private loadSession(): Promise<Session> {
    this.session ??= (async () => {
      const res = await fetch(this.url("/jmap/session"), { headers: { authorization: this.auth } });
      if (!res.ok) throw new JmapError("JMAP session failed: HTTP " + res.status);
      return await res.json() as Session;
    })().catch(err => { this.session = null; throw err; });
    return this.session;
  }

  async accountId(capability = "urn:ietf:params:jmap:mail"): Promise<string> {
    const id = (await this.loadSession()).primaryAccounts[capability];
    if (!id) throw new JmapError("The server has no account for " + capability);
    return id;
  }

  /** Runs method calls in one request. Any method-level error or rejected create/update/destroy throws. */
  async call(calls: MethodCall[]): Promise<MethodResponse[]> {
    const s = await this.loadSession();
    const max = s.capabilities?.["urn:ietf:params:jmap:core"]?.maxConcurrentRequests ?? 4;
    const key = this.creds.baseUrl + " " + this.creds.username;
    const lane = lanes.get(key) ?? { active: 0, waiting: [] };
    lanes.set(key, lane);
    while (lane.active >= max) await new Promise<void>(r => lane.waiting.push(r));
    lane.active++;
    try { return await this.send(s, calls); }
    finally { lane.active--; lane.waiting.shift()?.(); }
  }

  private async send(s: Session, calls: MethodCall[], attempt = 0): Promise<MethodResponse[]> {
    const res = await fetch(this.url(s.apiUrl), {
      method: "POST",
      headers: { authorization: this.auth, "content-type": "application/json" },
      body: JSON.stringify({ using: USING, methodCalls: calls }),
    });
    // Another process on the same account (a backup) can still take the last slot: wait briefly and try again.
    if (res.status === 400 && attempt < 3) {
      const body = await res.clone().text().catch(() => "");
      if (body.includes("maxConcurrentRequests")) { await sleep(150 * (attempt + 1)); return this.send(s, calls, attempt + 1); }
    }
    // Keep the server's reason: a bare status code tells the log nothing about a rejected request.
    if (!res.ok) throw new JmapError("JMAP request failed: HTTP " + res.status + " " + (await res.text().catch(() => "")).slice(0, 300));
    const out = (await res.json() as { methodResponses: MethodResponse[] }).methodResponses;
    for (const [name, body] of out) {
      if (name === "error") throw new JmapError("JMAP " + String(body.type) + (body.description ? ": " + String(body.description) : ""));
      for (const key of ["notCreated", "notUpdated", "notDestroyed"]) {
        const failed = body[key] as Record<string, { type?: string; description?: string }> | null | undefined;
        if (failed && Object.keys(failed).length) throw new JmapError(name + " " + key + ": " + JSON.stringify(failed));
      }
    }
    return out;
  }

  /** The body of the response with this call id. */
  static pick<T = Record<string, unknown>>(responses: MethodResponse[], callId: string): T {
    const r = responses.find(x => x[2] === callId);
    if (!r) throw new JmapError("No response for " + callId);
    return r[1] as T;
  }

  async download(accountId: string, blobId: string, name: string): Promise<string> {
    const s = await this.loadSession();
    const path = s.downloadUrl.replace("{accountId}", encodeURIComponent(accountId)).replace("{blobId}", encodeURIComponent(blobId))
      .replace("{name}", encodeURIComponent(name)).replace("{type}", encodeURIComponent("message/rfc822"));
    const res = await fetch(this.url(path), { headers: { authorization: this.auth } });
    if (!res.ok) throw new JmapError("Download failed: HTTP " + res.status);
    return await res.text();
  }

  async downloadBytes(accountId: string, blobId: string, name: string, type: string): Promise<Uint8Array> {
    const s = await this.loadSession();
    const path = s.downloadUrl.replace("{accountId}", encodeURIComponent(accountId)).replace("{blobId}", encodeURIComponent(blobId))
      .replace("{name}", encodeURIComponent(name)).replace("{type}", encodeURIComponent(type));
    const res = await fetch(this.url(path), { headers: { authorization: this.auth } });
    if (!res.ok) throw new JmapError("Download failed: HTTP " + res.status);
    return new Uint8Array(await res.arrayBuffer());
  }

  async upload(accountId: string, body: string | Uint8Array, type: string): Promise<string> {
    const s = await this.loadSession();
    const res = await fetch(this.url(s.uploadUrl.replace("{accountId}", accountId)), { method: "POST", headers: { authorization: this.auth, "content-type": type }, body });
    if (!res.ok) throw new JmapError("Upload failed: HTTP " + res.status);
    return (await res.json() as { blobId: string }).blobId;
  }
}
