# For coding agents

Batavia is a self-hosted mail and calendar app. On your machine it stores one person's real mail. Read this before you change anything.

Start here and the rules assume an installed Batavia. With only a clone or the demo, the live ports, `~/batavia-live` and the logs folder don't exist yet: read the rules, then go to How to check.

## Start here

1. [docs/README.md](docs/README.md) covers message flow, ports, secrets and checks.
2. Then read the page for the service you're working on: [cloudflare.md](docs/cloudflare.md), [stalwart.md](docs/stalwart.md) or [resend.md](docs/resend.md).
3. To see what's broken right now, run `curl -s http://localhost:5190/api/ui/status`, then `node scripts/services.mjs status`, then read the logs in `~/Library/Logs/batavia/`.

To get every doc in one file, run `curl -s http://localhost:5190/llms-full.txt` (the index is at `/llms.txt`). Claude Code loads the `batavia-ops` skill from `.claude/skills/` on its own when asked to fix mail. Any other agent can read the same file, `.claude/skills/batavia-ops/SKILL.md`.

## Rules

- Mail is stored in `.stalwart/` and `data/`. Never delete, reset or overwrite anything there. Run `node scripts/backup.mjs run` before any step that could touch them.
- Secrets stay in the macOS Keychain, apart from the owner token in `.env`, Stalwart's account passwords in `.stalwart/secrets.json` and a copy of the Resend key in Stalwart's database. Pipe them into commands (`security find-generic-password -s <service> -w | <command>`). Never print, log or save them. Don't read `.env` files or `.stalwart/secrets.json`.
- The running services use their own checkout, `~/batavia-live`. Change code in your clone and commit. `node scripts/deploy.mjs <branch>` tries a branch live, and `node scripts/deploy.mjs` puts `origin/main` back.
- Change Stalwart only through `scripts/stalwart.mjs`. It stops the login service and restarts Stalwart in recovery mode to apply config. A second copy started by hand ends up sharing the port with the first.
- Nothing should listen beyond 127.0.0.1. The Tunnel reaches ingest (5299) and, behind Cloudflare Access, the app (5190) at `app.<domain>` and the agents door (5295) at `agents.<domain>`. Never add another hostname, and never point one at the API (5290), because the door exists so the owner API stays off the internet.
- Autopilot (an owner switch that lets replies passing every check send without asking) is owner only. Never add an MCP tool, agent REST route or agents door path that turns it on, changes its checks or undoes for the owner, and keep any new outbound path behind `execute`'s check. See docs/README.md, Approvals and Autopilot.
- `@batavia/core/access-token` is server only (it uses `node:crypto`). Import it from the API or the Vite config, never from browser code, and keep it out of the core package's main entry.

## How to check

```sh
npx -y pnpm@10.20.0 install
npx -y pnpm@10.20.0 build
npx -y pnpm@10.20.0 -r exec tsc --noEmit
npx -y pnpm@10.20.0 --filter @batavia/mcp exec tsx scripts/<name>-check.ts
```

The suites that drive the whole app run on a throwaway instance (mock mail, a fresh database in a temp folder, its own ports) through `scripts/test-instance.mjs`, so they never touch the live app or the real mailbox. Build first.

```sh
npx -y pnpm@10.20.0 check:ui         # scripts/acceptance.mjs, the app in a browser
npx -y pnpm@10.20.0 check:agents     # scripts/agent-demo.mjs, MCP and REST as an agent
npx -y pnpm@10.20.0 check:security   # scripts/security-checks.mjs, the attack cases in SECURITY.md
```

`npx -y pnpm@10.20.0 --filter @batavia/web dev` runs a branch on http://localhost:5380. It talks to the live API, so it shows real mail.

- Run checks against a test instance, never the live app or the real mailbox.
- Four scripts in `apps/mcp/scripts` use the real mail server or the live inbound port: `inbound-check.ts`, `drafts-check.ts`, `thread-link-live.ts` and `seed-stalwart.ts`. Leave them out by name, and never run `provider-contract.ts` with `stalwart` in `PROVIDERS`.
- Start every scripted browser step by checking `location.port`. The live app is on 5190.
- Approving a proposal answers 200 even when the send or answer then fails, and the proposal comes back with status `failed`. Read `status` on every approve result.
