import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Repo root, whether running from src/ (tsx) or dist/ (bundled). Both sit two levels under apps/mcp. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
/**
 * Where the data lives: .env, .stalwart and data/. The repo by default; the live services (scripts/deploy.mjs) run code
 * from their own checkout and point this at the main one, so a deploy never moves or copies mail.
 */
export const DATA = process.env.BATAVIA_DATA ? resolve(process.env.BATAVIA_DATA) : ROOT;
const envFile = resolve(DATA, ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(name + " is not set. Run pnpm start, which writes .env, or copy .env.example to .env.");
  return v;
}

/** "mock" serves fixtures; "stalwart" uses the local Stalwart over JMAP (scripts/stalwart.mjs). */
const mailProvider = process.env.MAIL_PROVIDER === "stalwart" ? "stalwart" : "mock";
/** The login of the real mailbox the app reads. Unset in development: the app then reads the sample owner (node scripts/stalwart.mjs samples). */
const stalwartAccount = process.env.STALWART_ACCOUNT || undefined;
const stalwartDb = stalwartAccount ? "data/batavia-" + stalwartAccount + ".db" : "data/batavia-stalwart.db";

export const config = {
  mailProvider,
  /** With the mock provider: "demo" serves the staged mailbox for `pnpm demo` instead of the checks' fixtures. */
  demoFixtures: mailProvider === "mock" && process.env.BATAVIA_FIXTURES === "demo",
  stalwartAccount,
  /** Whether mail can leave this machine. Stalwart parks outside mail on a closed port until a relay (Resend) is set up. */
  outbound: mailProvider === "mock" || process.env.OUTBOUND_READY === "1",
  jmapUrl: process.env.JMAP_URL ?? "http://127.0.0.1:18080",
  stalwartDir: resolve(DATA, ".stalwart"),
  // Each provider keeps its own agent store, so proposals never point at the other backend's threads.
  dbPath: resolve(DATA, process.env.DB_PATH ?? (mailProvider === "stalwart" ? stalwartDb : "data/batavia.db")),
  /** Agents and photos, shared by every real mailbox so switching mailboxes keeps them. The demo keeps its own. */
  workspaceDbPath: mailProvider === "stalwart" && stalwartAccount ? resolve(DATA, process.env.WORKSPACE_DB_PATH ?? "data/workspace.db") : undefined,
  apiPort: Number(process.env.API_PORT ?? 5290),
  /** Hosted agents' door: only /mcp and /api/agent, behind Cloudflare Access (agents.<domain> through the Tunnel). */
  agentPort: Number(process.env.AGENT_PORT ?? 5295),
  humanToken: need("HUMAN_TOKEN"),
  /** "agent-id:token,agent-id:token": the sample agents for development and the demo. A real install has none; agents get keys in the app. */
  agentTokens: new Map((process.env.AGENT_TOKENS ?? "").split(",").filter(p => p.includes(":")).map(pair => { const [id, token] = pair.split(":"); return [token!.trim(), id!.trim()] as const; })),
};

