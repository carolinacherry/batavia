// Checks the Cloudflare Access lock in front of the app: pnpm --filter @batavia/web exec tsx access-gate.check.ts
// Signs test tokens with a throwaway key standing in for the team's published certs.
import { createSign, generateKeyPairSync } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { accessChecker } from "./access-gate";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  (" + detail + ")" : "")); if (!ok) failed++; };

const team = "https://example-team.cloudflareaccess.com", aud = "aud-for-batavia", hostname = "app.example.org";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" };
let fetches = 0;
const NOW = 1_800_000_000_000;
const gate = accessChecker({ teamDomain: team, aud, hostname }, async url => { fetches++; if (url !== team + "/cdn-cgi/access/certs") throw new Error(url); return { keys: [jwk] }; }, () => NOW);

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const sign = (claims: object, header: object = { alg: "RS256", kid: "k1" }, key = privateKey) => {
  const body = b64(header) + "." + b64(claims);
  return body + "." + createSign("RSA-SHA256").update(body).sign(key).toString("base64url");
};
const good = { iss: team, aud: [aud], email: "owner@example.org", exp: NOW / 1000 + 600, nbf: NOW / 1000 - 5 };
const req = (headers: Record<string, string>, url = "/", method = "GET") => ({ headers, url, method }) as unknown as IncomingMessage;
const remote = (token?: string) => req({ host: hostname, "cf-ray": "abc", ...(token ? { "cf-access-jwt-assertion": token } : {}) });

check("a request on this Mac needs no sign-in", await gate(req({ host: "127.0.0.1:5190" })) === null);
check("...nor one to localhost", await gate(req({ host: "localhost:5190" })) === null);
check("from outside with no token: refused", (await gate(remote())) !== null);
check("a valid token from the team for this app: allowed", (await gate(remote(sign(good)))) === null);
check("signed by another key: refused", /signature/i.test((await gate(remote(sign(good, undefined, other.privateKey)))) ?? ""));
check("for another application: refused", /another application/.test((await gate(remote(sign({ ...good, aud: ["someone-else"] })))) ?? ""));
check("from another team: refused", /another team/.test((await gate(remote(sign({ ...good, iss: "https://evil.cloudflareaccess.com" })))) ?? ""));
check("expired: refused", /expired/.test((await gate(remote(sign({ ...good, exp: NOW / 1000 - 1 })))) ?? ""));
check("alg none: refused", (await gate(remote(b64({ alg: "none", kid: "k1" }) + "." + b64(good) + ".")))?.length! > 0);
check("HS256 (a token choosing its own algorithm): refused", /signature/i.test((await gate(remote(sign(good, { alg: "HS256", kid: "k1" })))) ?? ""));
check("a token naming an unknown key: refused", /Unknown signing key/.test((await gate(remote(sign(good, { alg: "RS256", kid: "nope" })))) ?? ""));
check("garbage: refused", (await gate(remote("not.a.jwt"))) !== null && (await gate(remote("x"))) !== null);
check("Cloudflare headers count as outside even with a local Host", (await gate(req({ host: "localhost", "cf-connecting-ip": "203.0.113.9" }))) !== null);
check("any other Host counts as outside", (await gate(req({ host: "evil.example" }))) !== null);

// Icons and the manifest load without a sign-in, so a phone can show the home-screen icon. Nothing else does.
const out = { host: hostname, "cf-ray": "abc" };
check("the home-screen icon loads from outside without a token", (await gate(req(out, "/apple-touch-icon.png"))) === null);
check("...and the manifest, with a cache-busting query", (await gate(req(out, "/manifest.webmanifest?v=2"))) === null);
check("but not with POST", (await gate(req(out, "/apple-touch-icon.png", "POST"))) !== null);
check("nor a path that only looks like one", (await gate(req(out, "/apple-touch-icon.png/../api/ui/bootstrap"))) !== null && (await gate(req(out, "/api/ui/apple-touch-icon.png"))) !== null);
check("nor the app itself", (await gate(req(out, "/"))) !== null && (await gate(req(out, "/api/ui/bootstrap"))) !== null);

// With the owner's sign-in email set, a wider Access policy still can't open the app.
const ownerGate = accessChecker({ teamDomain: team, aud, hostname, emails: ["owner@example.org"] }, async () => ({ keys: [jwk] }), () => NOW);
check("owner's email listed: their sign-in gets in", (await ownerGate(remote(sign(good)))) === null);
check("...in any letter case", (await ownerGate(remote(sign({ ...good, email: "Owner@Example.org" })))) === null);
check("someone else Access let in: refused", /isn't the owner's/.test((await ownerGate(remote(sign({ ...good, email: "stranger@gmail.com" })))) ?? ""));
const { email: _drop, ...serviceClaims } = good;
check("a service token (no email): refused", /service tokens/.test((await ownerGate(remote(sign({ ...serviceClaims, common_name: "abc.access" })))) ?? ""));
check("still nothing needed on this Mac", (await ownerGate(req({ host: "127.0.0.1:5190" }))) === null);
check("keys are fetched once, and made-up key ids don't fetch again", fetches === 1, fetches + " fetches");

const unset = accessChecker(null);
check("without config, outside requests are refused", (await unset(remote(sign(good)))) !== null && (await unset(req({ host: "127.0.0.1" }))) === null);

if (failed) throw new Error(failed + " failed");
console.log("all passed");
