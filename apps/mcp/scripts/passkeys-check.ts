// Checks the passkey verifier against a simulated Touch ID: pnpm --filter @batavia/mcp exec tsx scripts/passkeys-check.ts
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { issueChallenge, siteOf, verifyAssertion, verifyRegistration, type Passkey } from "../src/passkeys";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };

const RP = "localhost", ORIGIN = "http://localhost:5190";
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest();

/** A device with one passkey: makes registrations and signatures the way a browser hands them over. */
function device(opts: { rpId?: string; uv?: boolean; counts?: boolean } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const id = randomBytes(16);
  let count = 0;
  const authData = (extra: Buffer, flags: number, rpId: string) => {
    const head = Buffer.alloc(37);
    sha256(rpId).copy(head, 0);
    head[32] = flags;
    head.writeUInt32BE(opts.counts ? ++count : 0, 33);
    return Buffer.concat([head, extra]);
  };
  const flags = (attested: boolean) => 0x01 | (opts.uv === false ? 0 : 0x04) | (attested ? 0x40 : 0);
  const client = (type: string, challenge: string, origin: string) => b64(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    register(challenge: string, origin = ORIGIN) {
      const len = Buffer.alloc(2); len.writeUInt16BE(id.length);
      const cred = Buffer.concat([Buffer.alloc(16), len, id, Buffer.from([0xa5])]);
      return { id: b64(id), publicKey: b64(publicKey.export({ type: "spki", format: "der" })), clientDataJSON: client("webauthn.create", challenge, origin), authenticatorData: b64(authData(cred, flags(true), opts.rpId ?? RP)) };
    },
    assert(challenge: string, origin = ORIGIN) {
      const clientDataJSON = client("webauthn.get", challenge, origin);
      const ad = authData(Buffer.alloc(0), flags(false), opts.rpId ?? RP);
      const signature = sign("sha256", Buffer.concat([ad, sha256(Buffer.from(clientDataJSON, "base64url"))]), privateKey);
      return { id: b64(id), clientDataJSON, authenticatorData: b64(ad), signature: b64(signature) };
    },
  };
}

// Adding a passkey.
const mac = device();
const key = verifyRegistration(mac.register(issueChallenge("register", RP, ORIGIN)), RP, ORIGIN, "MacBook");
check("a new Touch ID passkey is accepted", typeof key !== "string", typeof key === "string" ? key : "");
const k = key as Passkey;
check("a registration with a made-up challenge is refused", /expired or was already used/.test(String(verifyRegistration(mac.register("made-up"), RP, ORIGIN, "x"))));
const reg = issueChallenge("register", RP, ORIGIN);
const once = mac.register(reg);
verifyRegistration(once, RP, ORIGIN, "x");
check("the same registration can't be used twice", typeof verifyRegistration(once, RP, ORIGIN, "x") === "string");
check("a passkey made without Touch ID is refused", /wasn't confirmed/.test(String(verifyRegistration(device({ uv: false }).register(issueChallenge("register", RP, ORIGIN)), RP, ORIGIN, "x"))));
check("a passkey for another site is refused", /another site/.test(String(verifyRegistration(device({ rpId: "evil.example" }).register(issueChallenge("register", RP, ORIGIN)), RP, ORIGIN, "x"))));
const swapped = mac.register(issueChallenge("register", RP, ORIGIN));
check("a passkey id that differs from the one the device made is refused", typeof verifyRegistration({ ...swapped, id: b64(randomBytes(16)) }, RP, ORIGIN, "x") === "string");
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "der" });
check("only P-256 keys", /P-256/.test(String(verifyRegistration({ ...mac.register(issueChallenge("register", RP, ORIGIN)), publicKey: b64(rsa) }, RP, ORIGIN, "x"))));

// Using it for one action.
const ok = verifyAssertion(mac.assert(issueChallenge("approve:p1", RP, ORIGIN)), k, "approve:p1", RP, ORIGIN);
check("Touch ID for the action it was asked for passes", typeof ok === "number", String(ok));
const used = mac.assert(issueChallenge("approve:p1", RP, ORIGIN));
verifyAssertion(used, k, "approve:p1", RP, ORIGIN);
check("a replayed signature is refused", /already used/.test(String(verifyAssertion(used, k, "approve:p1", RP, ORIGIN))));
check("a signature given for another proposal is refused", /different action/.test(String(verifyAssertion(mac.assert(issueChallenge("approve:p1", RP, ORIGIN)), k, "approve:p2", RP, ORIGIN))));
check("a signature given to send can't turn on Autopilot", /different action/.test(String(verifyAssertion(mac.assert(issueChallenge("send", RP, ORIGIN)), k, "autopilot", RP, ORIGIN))));
check("an expired challenge is refused", /expired/.test(String(verifyAssertion(mac.assert(issueChallenge("send", RP, ORIGIN, Date.now() - 61_000)), k, "send", RP, ORIGIN))));
check("a signature from another page is refused", /another site/.test(String(verifyAssertion(mac.assert(issueChallenge("send", RP, ORIGIN), "http://localhost:6666"), k, "send", RP, ORIGIN))));
const other = device();
check("a signature from a different key is refused", /doesn't match/.test(String(verifyAssertion({ ...other.assert(issueChallenge("send", RP, ORIGIN)), id: k.id }, k, "send", RP, ORIGIN))));
const forged = mac.assert(issueChallenge("send", RP, ORIGIN));
const flipped = Buffer.from(forged.authenticatorData, "base64url"); flipped[32] = 0x01;
check("a touch without Touch ID (presence only) is refused", /wasn't confirmed/.test(String(verifyAssertion({ ...forged, authenticatorData: b64(flipped) }, k, "send", RP, ORIGIN))));

// A key that counts its uses must count up.
const counting = device({ counts: true });
const ck = verifyRegistration(counting.register(issueChallenge("register", RP, ORIGIN)), RP, ORIGIN, "key") as Passkey;
const n = verifyAssertion(counting.assert(issueChallenge("send", RP, ORIGIN)), ck, "send", RP, ORIGIN);
check("a counting key moves its count on", typeof n === "number" && n > ck.signCount, String(n));
check("a count that goes backwards is refused", /backwards/.test(String(verifyAssertion(counting.assert(issueChallenge("send", RP, ORIGIN)), { ...ck, signCount: 99 }, "send", RP, ORIGIN))));

// Which site a request is on.
check("the Mac at localhost, any port", siteOf("http://localhost:5190", null)?.rpId === "localhost" && siteOf("http://localhost:5490", null)?.rpId === "localhost");
check("an IP address can't hold a passkey", siteOf("http://127.0.0.1:5190", null) === null);
check("the app's own address through Access, https only", siteOf("https://app.example.com", "app.example.com")?.rpId === "app.example.com" && siteOf("http://app.example.com", "app.example.com") === null);
check("any other site is refused", siteOf("https://evil.example", "app.example.com") === null && siteOf(undefined, "app.example.com") === null);

console.log(failed ? failed + " failed" : "all passed");
process.exit(failed ? 1 : 0);
