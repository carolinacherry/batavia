# How Batavia is built

Agents start at [AGENTS.md](../AGENTS.md).

Read the docs here in the repo, or from the running app at `http://localhost:5190/llms.txt` (index), `/llms-full.txt` (everything in one file) and `/docs/<page>.md` (`/AGENTS.md` and `/SECURITY.md` are at the root)

For fixing problems, Claude Code picks up the `batavia-ops` skill in `.claude/skills/` on its own; other agents can read `.claude/skills/batavia-ops/SKILL.md` directly.

| Page | Covers |
| --- | --- |
| [architecture.md](architecture.md) | What Batavia does today, how the parts fit, and what isn't built yet |
| [running.md](running.md) | Development setup, live services, deploys, backups, connecting agents, checks |
| [where-mail-goes.md](where-mail-goes.md) | Who can read your mail, in and out |
| [cloudflare.md](cloudflare.md) | Email Routing, Worker and R2 spool, Tunnel, backups, API token |
| [stalwart.md](stalwart.md) | Mail server on your machine: install, accounts, listeners, hostname, Resend relay, limits |
| [resend.md](resend.md) | Sending: account, DNS, key, bounce webhook, tracking |
| [../SECURITY.md](../SECURITY.md) | Threat model, the rules the code enforces, and how each is checked |

## Message flow

```mermaid
flowchart LR
  S[Sender] -->|MX| ER[Cloudflare Email Routing]
  ER --> W[Worker batavia-inbound]
  W -->|saves first| R2[(R2 spool)]
  W -->|signed POST| T[Cloudflare Tunnel]
  T --> I[Ingest, 127.0.0.1:5299]
  I -->|SMTP 127.0.0.1:2526| ST[(Stalwart)]
  ST <-->|JMAP| API[API, 127.0.0.1:5290]
  API <--> APP[App, localhost:5190]
  API <--> AG[Agents on your machine, MCP]
  HA[Hosted agents] -->|Access service token + key| T
  T --> D[Agents door, 127.0.0.1:5295]
  D --> API
  ST -->|SMTP relay| RS[Resend]
  RS --> RC[Recipient]
  RS -.->|bounce events| T
```

The Worker deletes its copy once your machine answers 200 and retries every five minutes until then. A message your machine refuses for good moves to `refused/` in the bucket and isn't retried. Resend reports bounces through the same Tunnel, at `ingest.<domain>`.

## Ports

Everything listens on 127.0.0.1. The Tunnel reaches ingest, the app at `app.<domain>` behind Cloudflare Access ([cloudflare.md](cloudflare.md#the-app-from-your-phone)), and the agents door at `agents.<domain>`, also behind Access ([cloudflare.md](cloudflare.md#hosted-agents)). The API on 5290 is never on the Tunnel.

| Port | Use |
| --- | --- |
| 5190 | App (built; login service `dev.batavia.web`) |
| 5290 | API, MCP, live stream |
| 5295 | Agents door: `/mcp`, `/api/agent` and `/health` only, for hosted agents (`agents.<domain>`); refuses everything else without `data/access-agents.json` |
| 5299 | Ingest: inbound mail, Worker check-ins, Resend events |
| 18080 | Stalwart JMAP and admin |
| 2525 | Stalwart SMTP (login required) |
| 2526 | Stalwart inbound SMTP (no login; own addresses only) |
| 5380 | Dev server for a branch |

## Secrets

Secrets stay in the macOS Keychain. Pipe them into commands, and never print them or write them to a file. Three things are kept outside it: Stalwart's account passwords in `.stalwart/secrets.json` (mode 600, gitignored), the owner token in `.env`, and a copy of the Resend key in Stalwart's database, which Stalwart needs to relay mail.

| Keychain service | Holds |
| --- | --- |
| `batavia-ingest` | Shared secret between Worker and ingest |
| `batavia-tunnel` | Cloudflare Tunnel token |
| `batavia-cloudflare` | Cloudflare API token, for wrangler |
| `batavia-resend` | Resend API key |
| `batavia-resend-webhook` | Resend webhook signing secret |
| `batavia-backup` | Backup encryption key (keep a copy off your machine too) |
| `batavia-agent` (account = agent id) | Key for an agent the runner keeps answering (`scripts/agent-runner.mjs`) |

## Agent access

Agents connect over MCP (`/mcp`) or the REST mirror (`/api/agent`), each with its own key from the app (account menu, Agents). Agents on your machine use the API on 5290; hosted agents use the door on 5295, which adds a Cloudflare Access service token to the key.

- **Keys.** A key is shown once and stored only as a SHA-256 hash. It works for 30 days, 90 days (default), 1 year or forever, chosen when it's made. An expired key gets a `401` that says it expired, and Make a new key brings the agent back.
- **Reads.** Each agent reads only the mailboxes, calendar and contacts it was given, checked on every call.
- **Limits.** Each agent gets 120 calls a minute and 30 proposals an hour. Past either one it gets `429` with `Retry-After`, and an `agent.limited` line goes in the audit log (at most one a minute). Over MCP the proposal limit comes back as a tool error, and stdio has no call limit.
- **Pause.** The owner can pause every agent or one (account menu, Agents page, an agent's page). A paused agent gets `423` on every call over REST and MCP, and a tool error over stdio, so a running session stops at its next call. After Resume, messages posted during the pause don't wake it, but they stay readable in the room.
- **Questions beside an email.** A question asked from the panel beside an email names one agent and carries that email (`threadId` on the room message). The agent's reply inherits it, so the panel shows the exchange (`/api/ui/threads/:id/asks`).
- **What no agent can do.** No agent can send, invite or approve. An agent proposes, and then either the owner decides in Approvals or Autopilot sends a reply that passes every check (below). No agent can turn Autopilot on.

Code: `packages/core/src/agent-limits.ts` (limits and expiry), `apps/mcp/src/context.ts` (key check and pause), `apps/mcp/src/service.ts` (read grants), `apps/mcp/src/http.ts` (the door). These are rules G1, G12, G13, G21, G22, G24 and G25 in [SECURITY.md](../SECURITY.md).

## Approvals and Autopilot

Every agent send and invite is a proposal. `packages/core/src/pipeline.ts` runs propose, then policy (risk flags), then approve, execute and audit. Only the owner approves or rejects, and execute runs only after that, or for Autopilot below. Approving a send writes an outbox row keyed by the Message-ID first, so a retry never sends twice.

The owner can decide where a proposal shows up: in Approvals, on the agent's draft card in its thread, or in the calendar sheet for an invite (`ProposalDecision` in `apps/web/src/screens/Decision.tsx`). Approvals can also take several waiting proposals at once. Pick them with the checkboxes and hold once, or reject them with one note. High-risk proposals can't be picked. The app still calls approve or reject once per proposal, so each gets its own checks, execute and audit line. An approval whose send then fails still answers 200, with the proposal `failed`, and the app reads that status and says so.

Autopilot is the owner's switch in the account menu, off by default (`autopilot.on` in the `kv` table; `POST /api/ui/settings/autopilot`). While it's on, each proposed reply gets nine checks (`packages/core/src/autopilot.ts`):

1. It replies in a thread the owner has written in (a message from the owner in Sent. One that arrived in the Inbox with the owner's address in From could be forged, so it doesn't count, and neither does a reply Autopilot sent), or the owner asked this agent beside that email in the last 10 minutes (`AUTOPILOT_ASK_MS`). The ask is a room message the owner API posts with the thread's id, so an agent can't make one. It covers one reply (`autopilot.askId`), and Undo frees it again. Approvals quotes the ask.
2. Everyone it goes to has written in that thread, in a message that passed the sender checks and isn't in Spam or Trash.
3. It has no attachments.
4. Quoted lines (`>`) of 12 characters or more all come from that thread, and it isn't a forward.
5. No recipient is a no-reply address, and nobody in the thread is an auto-reply or a mailing list (`Auto-Submitted`, `X-Autoreply`, `Precedence`, `List-Id`, `List-Unsubscribe`, read into `Email.automated`).
6. The injection scan (`packages/core/src/injection.ts`) found nothing in the thread or the draft: subjects, display names, attachment names, plain and HTML bodies, invitation titles, and the draft's subject and body. It's a list of known phrasings, so it's a best effort.
7. It contains no passwords, codes or account numbers (the policy's sensitive-content pattern).
8. The policy (`packages/core/src/policy.ts`) scored it low risk. Medium or high (more than five recipients, among others) always waits, with the first flag as the reason.
9. The agent has sent fewer than 20 on its own in the last 24 hours. An undone reply doesn't count.

- **Pass.** The reply is `held` with a `holdUntil` 10 or 60 seconds out, and the API's one-second timer (`releaseDue`) sends it with `decidedBy: { kind: "policy", rule: "autopilot" }`. The stdio MCP server never runs the timer, so only the API process sends.
- **Fail.** The reply waits as `pending` with every check's result in `proposal.autopilot`, which Approvals shows.
- **Hold time.** The owner picks it in the Turn on dialog and can change it from "Autopilot on" in the rail or Cmd+K, which logs `autopilot.hold`. It is stored as `autopilot.hold` and defaults to 60. A reply already held keeps its time.
- **Where a held reply shows.** In its thread and the thread's agent panel, with the countdown and Undo. The inbox marks its thread Sending.
- **Stopping one.** Undo (`POST /api/ui/proposals/:id/undo`), Pause all agents, pausing that agent and turning Autopilot off move held replies back to waiting, with the reason in `autopilot.heldBack`. The timer reads the switch and the pause again before sending. A hold more than 10 minutes overdue (the machine slept) waits instead.
- **RSVPs.** `propose_rsvp` (answering someone else's invitation) runs the six checks that apply to an answer with no text (thread, known, automated, injection, risk, cap) and is held the same way. Once approved it runs `answerInvitation` in `apps/mcp/src/invitation-answers.ts`, the code behind the owner's own Yes / Maybe / No.
- **Invites.** Invites an agent creates never go out on their own.

The audit names Autopilot as the actor for holding, sending and handing back. Check: `apps/mcp/scripts/autopilot-check.ts` (in memory, no real mailbox). This is rule G27 in [SECURITY.md](../SECURITY.md).

### Touch ID

Any program on the machine can reach the owner API through the app on 5190, because the app adds the owner token. So approving and the actions that give agents more power also need a passkey signature: approve, Autopilot on (and its time to undo), resuming paused agents, adding an agent, a new agent key and any change to an agent's access. Mail you send yourself, pausing, rejecting, turning Autopilot off and reading need nothing. That leaves the owner's own send open to a program on the machine (SECURITY.md, limit 4).

- The server answers 428 with the action (`approve:<id>`, `autopilot`, `unpause`...). The app asks `POST /api/ui/passkeys/challenge` for a one-time challenge, the device signs it with Touch ID, and the same request goes again with an `x-passkey` header (`apps/web/src/lib/api.ts`, `apps/web/src/lib/touch-id.ts`).
- `apps/mcp/src/passkeys.ts` checks it with node:crypto: ES256 only, user verification required, the challenge used once, for that action and that site, within 60 seconds. Passkeys (public keys only) are in the `kv` table as `passkeys`.
- A passkey belongs to a site: `localhost` on the machine (not `127.0.0.1`, because a passkey can't belong to an IP address) or `app.<domain>` on a phone. The first passkey turns Touch ID on. A later one is listed as waiting until a passkey already added approves it, so a script can't add its own. Removing one needs Touch ID.
- The switch in the Touch ID dialog (`POST /api/ui/passkeys/switch`, `passkeys.off` in `kv`) stops the asking and keeps the devices. Switching off needs Touch ID, switching on needs nothing, and adding, approving or removing a device needs it either way.
- Until the first passkey is added nothing changes, and the demo starts without one.

Check: `apps/mcp/scripts/passkeys-check.ts` and the Touch ID part of `scripts/security-checks.mjs`.

## Analytics

Analytics is opt-in. The owner is asked once per machine, in setup's last card or in `pnpm demo` (S or D, no default), and can change it from the account menu, Analytics. Nothing is sent until they choose Share. The choice is stored in `~/Library/Application Support/Batavia/usage.json`, and the API does the sending (`apps/mcp/src/usage.ts`).

| Event | When |
| --- | --- |
| `installed` | Once, after the owner chooses Share |
| `setup_finished` | Once, after setup's test reply arrives and the owner chooses Share |
| `demo_started` | Each time `pnpm demo` starts |
| `still_running` | Once a week while the app is on |

Each event goes to PostHog with a random ID made on the machine, the commit the app runs and the macOS version, and with no person profile or location. It never includes mail, contacts, calendar, addresses, the domain, agent names or what agents do. `DO_NOT_TRACK=1` or `BATAVIA_USAGE_COUNTS=off` turns it off for a run (test instances set it), and `pnpm demo --no-usage-counts` skips the question. Check: `apps/mcp/scripts/usage-check.ts`.

## Updates reach open tabs

`node scripts/deploy.mjs` rebuilds the app, but tabs already open keep running the old code. Each tab compares its entry file (`/assets/index-<hash>.js`, named after its contents) with the one the server serves now, when the live stream reconnects and when the tab comes back into view (`apps/web/src/lib/update.ts`). If they differ, a hidden tab reloads itself, and a tab you're looking at shows "Batavia updated" with Reload. Either waits while a dialog, compose window or typed text is open. A deploy that doesn't change the app's code changes no file name, so no tab is told anything.

## How to check

- Mail status in the app (account menu) shows each service: mail storage, the Tunnel and mail routing are checked live, the rest show their last recorded state. Agents can read the same data: `curl -s http://localhost:5190/api/ui/status`.
- `node scripts/services.mjs status` lists the login services, the live commit and the log folder (`~/Library/Logs/batavia/`).
- Check scripts are in `apps/mcp/scripts/`. Run one with `npx -y pnpm@10.20.0 --filter @batavia/mcp exec tsx scripts/<name>.ts`. Each page names the scripts for its service. Four of them use the real mail server ([AGENTS.md](../AGENTS.md), How to check).
