/**
 * Touch ID. Before an action that sends mail or gives agents more power, the server asks for a passkey signature
 * (HTTP 428). This device signs a one-time challenge for exactly that action; a script on the same Mac can't.
 */
const toB64 = (data: ArrayBuffer | Uint8Array) => {
  let s = "";
  for (const byte of data instanceof Uint8Array ? data : new Uint8Array(data)) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));

interface Challenge { on: boolean; challenge: string; rpId: string; credentialIds: string[] }
/** Straight to the server, not through api.post: its retry on 428 calls back in here. */
async function call<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch("/api/ui" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({ error: res.statusText })) as T & { error?: string };
  if (!res.ok) throw new Error(out.error ?? res.statusText);
  return out;
}
const refused = (e: unknown) => new Error(e instanceof DOMException && e.name === "NotAllowedError" ? "Touch ID was cancelled, so nothing happened." : e instanceof Error ? e.message : String(e));

/** Headers proving Touch ID for this action, or none while Touch ID is off. */
export async function touchIdFor(purpose: string): Promise<Record<string, string>> {
  const c = await call<Challenge>("/passkeys/challenge", { purpose });
  if (!c.on) return {};
  if (!c.credentialIds.length) throw new Error("Touch ID is on, but not on this device yet. Add it from the account menu, Touch ID.");
  let cred: Credential | null;
  try {
    cred = await navigator.credentials.get({ publicKey: { challenge: fromB64(c.challenge), rpId: c.rpId, allowCredentials: c.credentialIds.map(id => ({ type: "public-key", id: fromB64(id) })), userVerification: "required", timeout: 60_000 } });
  } catch (e) { throw refused(e); }
  if (!(cred instanceof PublicKeyCredential)) throw new Error("Touch ID didn't answer.");
  const r = cred.response as AuthenticatorAssertionResponse;
  const proof = { id: cred.id, clientDataJSON: toB64(r.clientDataJSON), authenticatorData: toB64(r.authenticatorData), signature: toB64(r.signature) };
  return { "x-passkey": toB64(new TextEncoder().encode(JSON.stringify(proof))) };
}

export interface PasskeyView { id: string; rpId: string; name: string; createdAt: string; lastUsedAt?: string; pendingId?: string }

/** Adds this device's passkey. The first turns Touch ID on; a later one waits until a device already added approves it. */
export async function addThisDevice(name: string, owner: { name: string; email: string }) {
  const c = await call<Challenge>("/passkeys/challenge", { purpose: "register" });
  let cred: Credential | null;
  try {
    cred = await navigator.credentials.create({ publicKey: {
      challenge: fromB64(c.challenge),
      rp: { id: c.rpId, name: "Batavia" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: owner.email, displayName: owner.name || owner.email },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
      authenticatorSelection: { userVerification: "required", residentKey: "preferred" },
      excludeCredentials: c.credentialIds.map(id => ({ type: "public-key", id: fromB64(id) })),
      attestation: "none",
      timeout: 60_000,
    } });
  } catch (e) {
    if (e instanceof DOMException && e.name === "InvalidStateError") throw new Error("This device already has a passkey for Batavia.");
    throw refused(e);
  }
  if (!(cred instanceof PublicKeyCredential)) throw new Error("The device didn't make a passkey.");
  const r = cred.response as AuthenticatorAttestationResponse;
  const publicKey = r.getPublicKey();
  if (!publicKey) throw new Error("This device made a kind of passkey Batavia can't use.");
  return call<{ added?: PasskeyView; pending?: PasskeyView }>("/passkeys", { name, registration: { id: cred.id, publicKey: toB64(publicKey), clientDataJSON: toB64(r.clientDataJSON), authenticatorData: toB64(r.getAuthenticatorData()) } });
}

/** Passkeys can't live on an IP address, only on a name: the Mac's copy of the app needs localhost. */
export const touchIdHere = () => location.hostname !== "127.0.0.1" && location.hostname !== "[::1]";
