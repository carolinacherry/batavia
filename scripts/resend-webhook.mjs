// Points Resend's delivery events (bounces, opens, clicks) at this machine and keeps the signing secret in the macOS Keychain, never in a file.
//   node scripts/resend-webhook.mjs              create the webhook with the Resend key in the Keychain
//   node scripts/resend-webhook.mjs --update     add any missing events to the existing webhook (its secret stays the same)
//   pbpaste | node scripts/resend-webhook.mjs --stdin
//                                                store a signing secret copied from Resend's dashboard instead
//                                                (a sending-only key can't create webhooks)
// Secrets are never printed. Restart the API afterwards so ingest picks the secret up.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { saveSecret } from "./keychain.mjs";

const KEY_SERVICE = "batavia-resend";
const SECRET_SERVICE = "batavia-resend-webhook";
// Where Resend posts events: RESEND_WEBHOOK_URL, or ingest.<domain> of the address this mailbox receives at (the same
// lookup scripts/install.mjs does). There is no built-in address: a wrong one would send your delivery events to someone else.
const DATA = process.env.BATAVIA_DATA ? resolve(process.env.BATAVIA_DATA) : resolve(fileURLToPath(import.meta.url), "../..");
const ownDomain = () => { try { const i = JSON.parse(readFileSync(resolve(DATA, ".stalwart/secrets.json"), "utf8")).inbound; return (i?.address ?? i?.email ?? "").split("@")[1] || null; } catch { return null; } };
const endpoint = () => {
  const url = process.env.RESEND_WEBHOOK_URL ?? (ownDomain() ? "https://ingest." + ownDomain() + "/resend-events" : null);
  if (!url) { console.log("No address set up for this mailbox yet. Finish setup first, or name the endpoint: RESEND_WEBHOOK_URL=https://ingest.<your domain>/resend-events"); process.exit(1); }
  return url;
};
const EVENTS = ["email.bounced", "email.delivered", "email.opened", "email.clicked"];

const keychain = service => { try { return execFileSync("security", ["find-generic-password", "-s", service, "-w"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return null; } };
const store = secret => {
  if (!/^whsec_[A-Za-z0-9+/=]{20,}$/.test(secret)) { console.log("That doesn't look like a Resend signing secret (it starts with whsec_)."); process.exit(1); }
  saveSecret({ service: SECRET_SERVICE, account: "batavia", secret, update: true });
  console.log("Stored the signing secret in the Keychain (service " + SECRET_SERVICE + "). Restart the API to use it.");
};

if (process.argv.includes("--update")) {
  const ENDPOINT = endpoint();
  const key = keychain(KEY_SERVICE);
  if (!key) { console.log("No Resend key in the Keychain (service " + KEY_SERVICE + ")."); process.exit(1); }
  const auth = { authorization: "Bearer " + key, "content-type": "application/json" };
  const list = await fetch("https://api.resend.com/webhooks", { headers: auth });
  const hooks = list.ok ? ((await list.json()).data ?? []) : null;
  const hook = hooks?.find(h => h.endpoint === ENDPOINT);
  if (!hook) {
    console.log(hooks ? "No webhook for " + ENDPOINT + " in Resend." : "Resend didn't list webhooks (" + list.status + "); the key may be sending-only.");
    console.log("In Resend → Webhooks, edit the one for " + ENDPOINT + " and tick " + EVENTS.join(", ") + ". The signing secret stays the same.");
    process.exit(1);
  }
  const events = [...new Set([...(hook.events ?? []), ...EVENTS])];
  const res = await fetch("https://api.resend.com/webhooks/" + hook.id, { method: "PATCH", headers: auth, body: JSON.stringify({ events }) });
  console.log(res.ok ? "Webhook " + hook.id + " now sends " + events.join(", ") + "." : "Resend didn't update the webhook (" + res.status + "). Tick " + EVENTS.join(", ") + " on it in Resend → Webhooks.");
  process.exit(res.ok ? 0 : 1);
} else if (process.argv.includes("--stdin")) {
  let input = "";
  for await (const c of process.stdin) input += c;
  store(input.trim());
} else {
  const ENDPOINT = endpoint();
  const key = keychain(KEY_SERVICE);
  if (!key) { console.log("No Resend key in the Keychain (service " + KEY_SERVICE + ")."); process.exit(1); }
  const res = await fetch("https://api.resend.com/webhooks", { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: JSON.stringify({ endpoint: ENDPOINT, events: EVENTS }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.signing_secret !== "string") {
    console.log("Resend didn't create the webhook (" + res.status + (body.message ? ": " + body.message : "") + ").");
    console.log("In Resend → Webhooks, add " + ENDPOINT + " for " + EVENTS.join(", ") + ", copy its signing secret, then run:");
    console.log("  pbpaste | node scripts/resend-webhook.mjs --stdin");
    process.exit(1);
  }
  console.log("Created webhook " + body.id + " for " + ENDPOINT + ".");
  store(body.signing_secret);
}
