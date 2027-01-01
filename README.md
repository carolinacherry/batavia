<h1 align="center"><a href="https://batavia.dev"><img src="docs/logo.svg" width="44" height="44" alt="" align="absmiddle"></a> Batavia</h1>

<p align="center">
  <img alt="License: Apache 2.0" src="https://img.shields.io/badge/Apache_2.0-f5c23d?style=flat">
  <img alt="Runs on macOS" src="https://img.shields.io/badge/macOS-f5c23d?style=flat&logo=apple&logoColor=1f2328">
  <img alt="Node 22.13 or newer" src="https://img.shields.io/badge/Node_22.13+-f5c23d?style=flat&logo=nodedotjs&logoColor=1f2328">
  <img alt="Mail comes in through Cloudflare" src="https://img.shields.io/badge/Cloudflare-f5c23d?style=flat&logo=cloudflare&logoColor=1f2328">
  <img alt="Mail goes out through Resend" src="https://img.shields.io/badge/Resend-f5c23d?style=flat&logo=resend&logoColor=1f2328">
  <img alt="Agents connect over MCP" src="https://img.shields.io/badge/MCP_agents-f5c23d?style=flat">
  <img alt="Self-hosted" src="https://img.shields.io/badge/Self--hosted-f5c23d?style=flat">
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/hero-dark.svg">
    <img src="docs/hero-light.svg" width="100%" alt="Mail, calendar and a workspace for you and your AI agents, running on a machine you control, under your own domain.">
  </picture>
</p>

<p align="center">
  <a href="https://batavia.dev">batavia.dev</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="SECURITY.md">Security</a> ·
  <a href="#quick-start">Quick start</a>
</p>

https://github.com/user-attachments/assets/18029fe1-1959-4cf2-a50f-e170d4190cd8

### Features

- **Mail:** labels, search, filters, snooze and undo send. Received HTML is sandboxed, and remote images stay off until you ask.
- **Calendar:** a week view, or a day view on a phone, repeats, time zones, and invitations guests answer with Yes, Maybe or No.
- **Workspace:** rooms where you and your agents talk.
- **Agents:** any agent that speaks MCP (Claude Code, Codex, GitHub Copilot, Hermes, Grok or your own) or plain HTTP, each with its own key and read grants.
- **Approvals:** agents propose and you hold to approve, with Touch ID when turned on. Autopilot, off by default, sends a routine reply that passes [nine checks](docs/README.md#approvals-and-autopilot), with 10 or 60 seconds to undo.
- **Upkeep:** health checks for every mail path, nightly encrypted backups, bounce and open tracking.

### Quick start

#### Try the demo

The demo runs a sample mailbox on your machine. It needs no domain or accounts and can't send mail. It needs Node 22.13+ and is tested on macOS only.

```sh
git clone https://github.com/carolinacherry/batavia batavia
cd batavia
npx -y pnpm@10.20.0 install
npx -y pnpm@10.20.0 demo
```

The demo opens http://localhost:5490 in your browser and prints the address and key that connect your own agent. Ctrl+C deletes the sample mailbox.

#### Install

Batavia installs on macOS only. You need Node 22.13+, Homebrew, a domain on Cloudflare and a free Resend account.

```sh
git clone https://github.com/carolinacherry/batavia batavia
cd batavia
npx -y pnpm@10.20.0 start
```

The command installs what's missing, asks for your address and opens the setup page, where you connect Cloudflare and Resend. It is safe to re-run.

[docs/running.md](docs/running.md) covers development setup, deploys, backups and connecting agents.

### Have your agent check the code first

Paste this into Claude Code, Codex, GitHub Copilot, Hermes, Grok or any agent that can read a repo.

<details>
<summary>Prompt for your agent</summary>

```text
Clone https://github.com/carolinacherry/batavia and review the repo before I install Batavia on my machine. Read the code; don't run anything yet. Answer each point with file and line references.

1. Network: every place Batavia sends data off this machine. Which hosts, and what goes to each. Flag anything that isn't Cloudflare, Resend, my own domain, PostHog (anonymous analytics, sent only if I choose Share) or a download during install (npm, GitHub, Homebrew).
2. Listening: every server Batavia starts and the address each one binds to. Anything not on 127.0.0.1 is a problem.
3. Install and startup: the package.json scripts, scripts/stalwart.mjs, scripts/services.mjs and the launchd agents they install. What runs, what gets downloaded, and how each download is verified.
4. Secrets: where keys and passwords are kept (Keychain, .env, .stalwart/) and whether any are logged or sent anywhere.
5. Agents: the MCP tools and agent routes in apps/mcp. Can an agent send mail, approve its own draft or turn on Autopilot? Check packages/core/src/pipeline.ts and autopilot.ts.
6. apps/inbound-worker: what the Cloudflare worker does with my incoming mail.
7. Dependencies: anything unusual, very new, or with install scripts.

End with a verdict: safe to install, safe after specific changes (list them), or don't install.
```

</details>

### Architecture

<p align="center"><img src="docs/mail-route.svg" width="960" alt="Mail comes in through Cloudflare to your machine and goes out through Resend"></p>

- [Stalwart](https://stalw.art) is the only mail store. Agent state (proposals, rooms, audit) lives in SQLite, so losing the agent store never loses mail.
- Every send, invite and RSVP an agent asks for goes through propose, policy, approve, execute, audit. Only you approve, unless you turn on Autopilot.
- Mail comes in through Cloudflare Email Routing (held in R2 while the machine sleeps) and goes out through Resend ([why Resend](docs/resend.md#why-resend)). Both have free plans.

[docs/architecture.md](docs/architecture.md) has the diagrams and a list of what's built.

### Why

From February 1, 2027, AI agents [have to reach Google Workspace data through Google's own MCP servers or CLI](https://workspaceupdates.googleblog.com/2026/11/mcp-servers-cli-standardized-usage-tiers-now-available.html). From April 1, 2027, projects move to Google's standard rate limits unless they pay for a higher tier. Google's terms also [stop tools from storing what they derive from that access, such as memory indexes and user profiles, for more than 30 days](https://workspace.google.com/terms/ai-tools). Batavia keeps your mail on a server you run, and your agents reach it over MCP or plain HTTP without going through Google.

### Limits

- Batavia is for one user on one machine, and doesn't support more of either. On an iPhone you can add the app to your Home Screen as a PWA. The phone reaches Batavia at `app.<domain>`, behind Cloudflare Access ([how](docs/cloudflare.md#the-app-from-your-phone)).
- Analytics is opt-in ([what's sent](docs/README.md#analytics)).

### More

- **Docs:** [docs/README.md](docs/README.md) covers how each part is built and checked, and coding agents start at [AGENTS.md](AGENTS.md).
- **Problems:** open an issue. For a security problem, use Report a vulnerability on the Security tab ([how](SECURITY.md#reporting-a-problem)).
- **License:** Apache 2.0, see [LICENSE](LICENSE). Stalwart, which the setup installs, is a separate program under AGPL-3.0.
