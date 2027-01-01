// Runs the live services (the API and the app) from their own checkout, so work on any branch never changes the running mail server.
//   node scripts/deploy.mjs            deploy the merged main (origin/main)
//   node scripts/deploy.mjs <ref>      deploy a branch or commit, to try backend changes on the real mailbox
// The data (.env, .stalwart, data/) stays in this checkout; the live one only holds code.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DATA = resolve(fileURLToPath(import.meta.url), "../..");
const LIVE = resolve(homedir(), "batavia-live");
const ref = process.argv[2] ?? "origin/main";
const run = (cmd, args, cwd = DATA, extraEnv = {}) => execFileSync(cmd, args, { cwd, stdio: "inherit", env: { ...process.env, ...extraEnv } });
/** For the long steps: nothing on screen unless the step fails, then everything it printed. */
const quiet = (cmd, args, cwd) => {
  try { execFileSync(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 }); }
  catch (e) { process.stdout.write(String(e.stdout ?? "") + String(e.stderr ?? "")); throw e; }
};
const read = (cmd, args, cwd = DATA) => execFileSync(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

run("git", ["fetch", "--quiet", "origin"]);
const commit = read("git", ["rev-parse", "--verify", ref + "^{commit}"]);

if (!existsSync(LIVE)) run("git", ["worktree", "add", "--quiet", "--detach", LIVE, commit]);
else {
  // The live checkout only ever holds deployed code; an edit there would be lost or deployed by accident.
  // The build rewrites tracked *.tsbuildinfo caches; anything else changed there is a real edit and stops the deploy.
  const edits = read("git", ["status", "--porcelain", "--untracked-files=no"], LIVE).split("\n").filter(l => l && !l.endsWith(".tsbuildinfo"));
  if (edits.length) throw new Error(LIVE + " has local changes. It should only be changed by this script:\n" + edits.join("\n"));
  run("git", ["checkout", "--quiet", "--force", "--detach", commit], LIVE);
}

console.log("Building " + ref + " (" + commit.slice(0, 7) + ") in " + LIVE);
// The pinned pnpm through npx, so a Mac without pnpm installed can deploy too.
const pnpm = ["-y", "pnpm@10.20.0"];
quiet("npx", [...pnpm, "install", "--frozen-lockfile", "--silent"], LIVE);
quiet("npx", [...pnpm, "build"], LIVE);

// New code sits behind the same file path, so the API restarts even though its service definition did not change. The
// agent runners too: they hold the old code in memory until restarted.
run(process.execPath, [resolve(LIVE, "scripts/services.mjs"), "install", "--restart", "api,web,agents"], LIVE, { BATAVIA_DATA: DATA });

for (const [what, port, log] of [["The API", 5290, "api"], ["The app", 5190, "web"]]) {
  let up = false;
  for (let i = 0; i < 30 && !up; i++) {
    try { up = read("curl", ["-s", "-m", "2", "-o", "/dev/null", "-w", "%{http_code}", "http://127.0.0.1:" + port + "/"]) !== "000"; } catch { /* not yet */ }
    if (!up) execFileSync("sleep", ["0.5"]);
  }
  if (!up) throw new Error(what + " did not come back. See ~/Library/Logs/batavia/" + log + ".log");
}

writeFileSync(resolve(DATA, ".live-ref.json"), JSON.stringify({ ref, commit, dir: LIVE, at: new Date().toISOString() }, null, 2) + "\n");
console.log("Live: " + ref + " at " + commit.slice(0, 7));
