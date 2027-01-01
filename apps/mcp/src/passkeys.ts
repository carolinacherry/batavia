import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, type KeyObject } from "node:crypto";

/**
 * Touch ID for the owner's riskiest actions: a passkey (WebAuthn, user verification required) signs a one-time
 * challenge bound to the action. Verified here with node:crypto only, for the passkeys Apple and Chrome make: ES256 keys,
 * no attestation. A program on this Mac can call the API, but it can't make Touch ID sign.
 */

export interface Passkey { id: string; publicKey: string; rpId: string; name: string; createdAt: string; signCount: number; lastUsedAt?: string }
/** What the browser sends back from navigator.credentials, every binary field base64url. */
export interface Registration { id: string; publicKey: string; clientDataJSON: string; authenticatorData: string }
export interface Assertion { id: string; clientDataJSON: string; authenticatorData: string; signature: string }

const b64 = (s: string) => Buffer.from(s, "base64url");
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();
const FLAG_UP = 0x01, FLAG_UV = 0x04, FLAG_AT = 0x40;
const CHALLENGE_MS = 60_000;

interface Challenge { purpose: string; rpId: string; origin: string; expires: number }
const challenges = new Map<string, Challenge>();

/** A fresh single-use challenge for one action on one site. */
export function issueChallenge(purpose: string, rpId: string, origin: string, now = Date.now()): string {
  for (const [k, c] of challenges) if (c.expires < now) challenges.delete(k);
  if (challenges.size > 200) challenges.delete(challenges.keys().next().value!);
  const challenge = randomBytes(32).toString("base64url");
  challenges.set(challenge, { purpose, rpId, origin, expires: now + CHALLENGE_MS });
  return challenge;
}

function takeChallenge(challenge: string, purpose: string, rpId: string, origin: string, now: number): string | null {
  const c = challenges.get(challenge);
  if (!c) return "That Touch ID request expired or was already used. Try again.";
  challenges.delete(challenge);
  if (c.expires < now) return "That Touch ID request expired. Try again.";
  if (c.purpose !== purpose) return "That Touch ID was given for a different action.";
  if (c.rpId !== rpId || c.origin !== origin) return "That Touch ID was given on a different site.";
  return null;
}

function readClientData(raw: string, type: string, origin: string): { challenge: string } | string {
  let c: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try { c = JSON.parse(b64(raw).toString("utf8")); } catch { return "Unreadable Touch ID response."; }
  if (c.type !== type) return "Unexpected Touch ID response type.";
  if (c.origin !== origin || c.crossOrigin === true) return "Touch ID response from another site.";
  if (typeof c.challenge !== "string") return "Touch ID response without a challenge.";
  return { challenge: c.challenge };
}

function readAuthData(raw: string, rpId: string): { flags: number; signCount: number; bytes: Buffer } | string {
  const bytes = b64(raw);
  if (bytes.length < 37) return "Touch ID response too short.";
  const want = sha256(rpId);
  if (!timingSafeEqual(bytes.subarray(0, 32), want)) return "Touch ID response for another site.";
  const flags = bytes[32]!;
  if (!(flags & FLAG_UP) || !(flags & FLAG_UV)) return "Touch ID wasn't confirmed on the device.";
  return { flags, signCount: bytes.readUInt32BE(33), bytes };
}

function es256Key(spki: string): KeyObject | string {
  try {
    const key = createPublicKey({ key: b64(spki), format: "der", type: "spki" });
    const d = key.asymmetricKeyDetails;
    if (key.asymmetricKeyType !== "ec" || d?.namedCurve !== "prime256v1") return "Only P-256 passkeys are supported.";
    return key;
  } catch { return "Unreadable passkey public key."; }
}

/** Checks a new passkey against the challenge this site issued for adding one. Returns the passkey to store, or why not. */
export function verifyRegistration(r: Registration, rpId: string, origin: string, name: string, now = Date.now()): Passkey | string {
  const client = readClientData(r.clientDataJSON, "webauthn.create", origin);
  if (typeof client === "string") return client;
  const taken = takeChallenge(client.challenge, "register", rpId, origin, now);
  if (taken) return taken;
  const auth = readAuthData(r.authenticatorData, rpId);
  if (typeof auth === "string") return auth;
  if (!(auth.flags & FLAG_AT)) return "The new passkey carries no credential.";
  // rpIdHash 32, flags 1, signCount 4, AAGUID 16, then the credential id's length and the id itself.
  const idLen = auth.bytes.length >= 55 ? auth.bytes.readUInt16BE(53) : -1;
  const credentialId = idLen > 0 ? auth.bytes.subarray(55, 55 + idLen) : Buffer.alloc(0);
  if (!credentialId.length || !credentialId.equals(b64(r.id))) return "The passkey id doesn't match what the device signed.";
  const key = es256Key(r.publicKey);
  if (typeof key === "string") return key;
  return { id: r.id, publicKey: r.publicKey, rpId, name: name.slice(0, 60) || "Passkey", createdAt: new Date(now).toISOString(), signCount: auth.signCount };
}

/** Checks a signature for one action. Returns the passkey's new sign count, or why it was refused. */
export function verifyAssertion(a: Assertion, key: Passkey, purpose: string, rpId: string, origin: string, now = Date.now()): number | string {
  if (a.id !== key.id || key.rpId !== rpId) return "Unknown passkey for this site.";
  const client = readClientData(a.clientDataJSON, "webauthn.get", origin);
  if (typeof client === "string") return client;
  const taken = takeChallenge(client.challenge, purpose, rpId, origin, now);
  if (taken) return taken;
  const auth = readAuthData(a.authenticatorData, rpId);
  if (typeof auth === "string") return auth;
  const pub = es256Key(key.publicKey);
  if (typeof pub === "string") return pub;
  const signed = Buffer.concat([auth.bytes, sha256(b64(a.clientDataJSON))]);
  let ok = false;
  try { ok = verify("sha256", signed, pub, b64(a.signature)); } catch { ok = false; }
  if (!ok) return "The Touch ID signature doesn't match the passkey.";
  // Synced passkeys (iCloud Keychain) always report 0; a key that counts must only go up, or it was copied.
  if ((auth.signCount > 0 || key.signCount > 0) && auth.signCount <= key.signCount) return "This passkey's counter went backwards.";
  return auth.signCount;
}

/** Which site a request's passkey belongs to: the Mac (localhost, any port) or the app's own address through Access. */
export function siteOf(origin: string | undefined, accessHost: string | null): { rpId: string; origin: string; outside: boolean } | null {
  if (!origin) return null;
  let u: URL;
  try { u = new URL(origin); } catch { return null; }
  if (u.hostname === "localhost" && u.protocol === "http:") return { rpId: "localhost", origin: u.origin, outside: false };
  if (accessHost && u.hostname === accessHost && u.protocol === "https:" && !u.port) return { rpId: accessHost, origin: u.origin, outside: true };
  return null;
}
