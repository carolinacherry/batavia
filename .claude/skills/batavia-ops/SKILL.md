---
name: batavia-ops
description: Diagnose and fix a self-hosted Batavia instance on this Mac. Use when Mail status shows a red or amber row, mail stops arriving or sending, the Cloudflare Worker stops checking in, the Tunnel is down, Stalwart won't start, a bounce or backup fails, or the user pastes the "Ask your agent to fix this" prompt.
---

# Batavia operations

Batavia holds real mail on this Mac. Read `AGENTS.md` at the repo root first; its rules apply to every step here.

## 1. See what's broken

```sh
curl -s http://localhost:5190/api/ui/status
node scripts/services.mjs status
```

Each part of the status JSON matches a doc. Read that doc before changing anything:

| Status field | Read |
| --- | --- |
| `mailStore` | `docs/stalwart.md` |
| `tunnel` | `docs/cloudflare.md#the-tunnel` |
| `mx` | `docs/cloudflare.md#email-routing` |
| `worker` | `docs/cloudflare.md#the-worker` |
| `inbound` | `docs/cloudflare.md` |
| `outbound` | `docs/resend.md` |
| `backup` | `docs/cloudflare.md#backups` |

`docs/README.md` covers message flow, ports and Keychain services. All docs in one file: `curl -s http://localhost:5190/llms-full.txt`.

## 2. Check the common causes first

- Worker not checking in: the Mac was probably asleep. `pmset -g log | grep -E ' (Sleep|Wake) '` shows when. It recovers within five minutes of waking.
- An agent gets `401` "This key expired": the owner makes a new key in the app (Agents, the agent, Make a new key) and pastes it into the agent. Don't extend or edit the expiry in the database.
- An agent gets `429`: it hit 120 calls a minute or 30 proposals an hour. Look for `agent.limited` in the audit log (`curl -s http://localhost:5190/api/ui/audit`) and find why the agent is looping; don't raise the limits to make it pass.
- A service down: logs are in `~/Library/Logs/batavia/<name>.log` (`stalwart`, `api`, `web`, `tunnel`).
- `docs/cloudflare.md` and `docs/stalwart.md` each end with "Troubleshooting". Check them for the symptom.

## 3. Fix safely

- Run `node scripts/backup.mjs run` before anything that could touch `.stalwart/` or `data/`. Never delete or reset those folders.
- Pipe secrets from the Keychain into commands. Never print them, and don't read `.env` files.
- Change code in your clone, commit, then `node scripts/deploy.mjs <branch>`. Change Stalwart only through `scripts/stalwart.mjs`.

## 4. Confirm

Run `curl -s http://localhost:5190/api/ui/status` again and check every part is ok. Tell the user what you changed and why.
