// Saves a secret in the login Keychain without putting it on a command line, where any program on the Mac can read it
// (ps shows every argument). The Keychain tool reads the command from stdin instead.
import { spawnSync } from "node:child_process";

// The tool splits its input on spaces and reads quotes and backslashes, so only values that need no quoting are accepted.
const PLAIN = /^[A-Za-z0-9+\/=_.:@-]+$/;

/** update: replace an item that is already there. Without it, an existing item makes this throw, so a key can't be overwritten by accident. */
export function saveSecret({ service, account, secret, update = false }) {
  for (const [name, value] of Object.entries({ service, account, secret })) {
    if (typeof value !== "string" || !PLAIN.test(value) || value.startsWith("-")) throw new Error("The Keychain " + name + " has characters that can't be saved this way.");
  }
  const r = spawnSync("/usr/bin/security", ["-i"], { input: "add-generic-password " + (update ? "-U " : "") + "-a " + account + " -s " + service + " -w " + secret + "\n", stdio: ["pipe", "ignore", "ignore"] });
  if (r.status !== 0) throw new Error("The secret couldn't be saved in the Keychain.");
}
