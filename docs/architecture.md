# Architecture and status

## What Batavia does today

Batavia runs one real mailbox on its own domain, with mail coming in through Cloudflare and going out through Resend. These parts work now.

**Mail**

- Inbox, Starred, Snoozed, Sent, Archive, Spam, Trash and your own labels, with search.
- In a conversation, messages you've read fold. Received HTML is shown in a sandbox with no scripts, and pictures from the web stay off until you ask. Mail follows the app's light or dark theme.
- A formatting editor for new mail and replies, attachments, a signature, and five seconds to undo a send.
- Archive, delete, snooze and report spam, each with Undo (also Z). Star, label, and mark read or unread. Opening a conversation marks it read.
- Mute a conversation so later replies skip the Inbox. Filters by sender, recipient, subject, words or size skip the Inbox, mark read, star, label or delete. Both run on the mail server, and a new filter can also apply to the mail you already have.
- When a message names a date, a line under the sender offers to add it to your calendar.
- Keyboard shortcuts work throughout. Press ? for the list.

**Calendar**

- Week view on a wide screen, day view on a phone, and a three-day view between 600 and 760 pixels wide. Create an event by clicking a slot or dragging.
- All-day events, repeats (including custom ones), and This event / This and following / All events when you change or delete one occurrence.
- A time zone per event, and reminders as a notification on the machine and a toast in the app.
- Your own time zone is the one your machine is set to. The server reads it when it starts, and the app shows times in it on every device.
- Jitsi video calls.
- Guests get an invitation that Gmail shows with Yes, Maybe and No (Outlook and Apple Calendar are not tested yet), then updates and cancellations. Their answers appear beside each name.

**Running Batavia**

- Mail status in the account menu shows mail storage, the Tunnel, the domain's MX records, receiving, sending and backups. Anything broken shows in the sidebar, with a prompt you can paste into your coding agent (Claude Code, Codex, GitHub Copilot or any other) to fix it.
- Nightly encrypted backups to R2.

## How Batavia works

The app has two modes, switched with Cmd+period.

- **Mail** is for you: inbox, threads, a week calendar, Approvals, and an agent panel next to each thread showing what agents proposed and did there.
- **Workspace** is where you and your agents talk: rooms such as "Inbox triage" or "Scheduling", with each room's pending proposals beside the conversation.

Every action an agent asks for goes through one pipeline:

1. **Propose.** The agent calls `propose_send`, `propose_event` or `propose_rsvp` (answer someone's invitation).
2. **Policy.** The server scores risk. It flags recipients who were not on the thread or are not in your contacts, credentials or account numbers in the body, more than five recipients, forwarded history, and threads that contain instructions aimed at agents. The score is there to explain the risk. Without Autopilot, every proposal needs your approval regardless of score. With it, a reply that passes every check sends itself after a 10 or 60 second window to undo (see [README.md](README.md#approvals-and-autopilot)).
3. **Approve.** You decide in the app, with your fingerprint once Touch ID is on. Approval exists only in the owner API, and no tool an agent can call includes it.
4. **Execute.** Only an approved proposal runs, or a reply Autopilot released.
5. **Audit.** Every step is written to an append-only log.

Mail content reaches agents wrapped as untrusted data, and threads with injected instructions are marked in the UI and to the agent.

## Architecture

```mermaid
flowchart TB
  subgraph Agents["Agents: any agent that speaks MCP (Claude Code, Codex, GitHub Copilot, Hermes, Grok, ...)"]
    AG["stdio or Streamable HTTP + per-agent key"]
  end
  subgraph Owner["You"]
    WEB["Web app (PWA): Mail mode and Workspace mode"]
  end
  subgraph Server["Batavia server (Node)"]
    MCP["MCP + REST mirror: read, propose, post to room. No approve tool."]
    OAPI["Owner API + SSE. The only place approve exists."]
    SVC["Service layer: propose, policy, approve, outbox, execute, audit"]
    LOG["Event log: SSE to the UI"]
  end
  DB[("SQLite: proposals, audit, rooms, events, grants")]
  ST[("Stalwart: the only mail store. JMAP, CalDAV, SMTP")]
  AG --> MCP --> SVC
  WEB --> OAPI --> SVC
  SVC --> DB
  SVC --> LOG
  SVC -- "JMAP" --> ST
```

The design follows four rules:

- Mail, calendars and contacts are stored only in [Stalwart](https://stalw.art), an open-source mail server. Agent state (proposals, audit, rooms, events) is stored only in SQLite. The two never sync, so losing the agent store never loses mail.
- One adapter does mail, calendar and contacts over plain JMAP. Stalwart is the only server it has been run against.
- Every agent write goes through one pipeline, and only the owner API can approve.
- Anything that leaves your mailbox or cannot be undone needs your approval, or, with Autopilot on, has to pass every Autopilot check.

### Outside mail

Mail from other people comes in on a domain you own:

```mermaid
flowchart LR
  EXT["Outside senders"] --> CFR["Cloudflare Email Routing"]
  CFR --> EW["Email Worker: write raw message to R2 first"]
  EW --> SPOOL[("R2 spool")]
  EW -- "signed POST" --> TUN["Cloudflare Tunnel"]
  CRON["The same Worker, every five minutes: retry anything not yet delivered"] --> SPOOL
  CRON --> TUN
  TUN --> ING["Ingest endpoint on your machine"]
  ING -- "local SMTP" --> ST["Stalwart"]
  ST -- "SMTP relay" --> RS["Resend (free tier)"]
  RS --> OUT["Recipients"]
  RS -- "bounce + delivery webhook" --> TUN
```

A message Resend can't deliver still looks sent in the app until you add Resend's webhook ([resend.md](resend.md#bounce-webhook)).

Everything here fits free plans today, so the domain is the only cost. Workers VPC is free only while Cloudflare has it in beta ([cloudflare.md](cloudflare.md#the-tunnel)).

## Not built yet

- Event log with webhooks that wake agents
- Agent autonomy under owner grants
- A real owner login (the owner token is in `.env`)
- A CalDAV adapter for servers without JMAP calendars

## Design

The UI is built from [Arc UI](https://uiarc.dev) components (`@uiarc`), copied into `apps/web/src/components/arc`. It has light and dark themes, is keyboard first (j and k, e, /, Cmd+K), and is checked at desktop, phone and foldable sizes.
