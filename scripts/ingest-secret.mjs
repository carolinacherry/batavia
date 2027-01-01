// Creates the shared secret for the inbound path and stores it in the macOS Keychain, never in a file.
//   node scripts/ingest-secret.mjs           create it if missing
//   node scripts/ingest-secret.mjs --rotate  replace it (then update the Worker\'s secret too)
// The secret is never printed. To give it to the Cloudflare Worker, pipe it straight in:
//   security find-generic-password -s batavia-ingest -w | npx wrangler secret put INGEST_SECRET
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { saveSecret } from "./keychain.mjs";

const SERVICE = "batavia-ingest";
const exists = () => { try { execFileSync("security", ["find-generic-password", "-s", SERVICE], { stdio: "ignore" }); return true; } catch { return false; } };
const rotate = process.argv.includes("--rotate");
if (exists() && !rotate) console.log("The inbound secret already exists in the Keychain (service " + SERVICE + ").");
else {
  saveSecret({ service: SERVICE, account: "batavia", secret: randomBytes(32).toString("base64url"), update: true });
  console.log((rotate ? "Rotated" : "Created") + " the inbound secret in the Keychain (service " + SERVICE + "). Restart the API to use it.");
}
