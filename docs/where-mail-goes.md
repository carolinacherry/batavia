# Where your mail goes

Batavia runs on your machine, and there is no hosted Batavia service. Two outside services, Cloudflare and Resend, carry your mail on the way in and out. Both see each full message while it passes through.

## Stored

| Where | Holds | Who can read it |
| --- | --- | --- |
| Your machine, `.stalwart/data/` | Every message, attachment, calendar and contact | Anyone with access to your machine's user account. Encrypted only if FileVault is on |
| Your machine, `data/` | App records. `workspace.db`: agents, their keys (hashed) and photos. `batavia-owner.db`: approvals, audit log, settings | Same |
| Cloudflare R2, `batavia-backups` | Nightly backups of both, with Stalwart's settings and account passwords | Only someone with the backup key. Archives are encrypted on your machine (AES-256-GCM) before upload. The key is in your machine's Keychain and wherever you saved a copy |

## Incoming

| Step | Sees |
| --- | --- |
| Sender's mail provider | The message, as with any email |
| Cloudflare Email Routing and Worker | Full message, headers and body |
| Cloudflare R2, `batavia-spool` | Full message, unencrypted, until your machine confirms it. That usually takes seconds, and longer while the machine is asleep or off |
| Cloudflare Tunnel | Full message, in transit to your machine |

## Outgoing

| Step | Sees |
| --- | --- |
| Resend | Every outgoing email and calendar invitation, in full. Resend sends through Amazon SES, which sees them too. Resend's dashboard logs each message's recipient, subject and status |
| Open and click tracking, while on | Each message gets a hidden image, and its links are rewritten through `links.<domain>`. Resend records when a message is opened and which links are clicked, with the reader's IP address and browser. It sends each event to the app, which keeps only counts, times and web links per sent message and drops the IP address and browser. Turn tracking off in Resend under Domains, your domain, Configuration |
| Recipient's mail provider | The message, as with any email |

Mail between two addresses on your own domain stays inside Stalwart, on your machine.

## Agents

Each agent has its own key and read grants, which say which mailboxes it can read and whether it can see the calendar and contacts. You set them when you connect the agent, and every tool call checks them. An agent can propose sending mail, but nothing goes out until you approve it. With Autopilot on (off by default), a reply that passes every check is sent without your approval ([README.md](README.md#approvals-and-autopilot)). Revoking a key in Workspace, Agents cuts off that agent at once.

An agent's model provider sees whatever the agent reads. If the agent runs on a cloud model, the mail it reads goes to that provider.

## Stays on your machine

- The API, the app, and the database of agents and approvals.
- Keys and tokens (in the Keychain), the owner token (in `.env`) and Stalwart's account passwords (in `.stalwart/secrets.json`).
- Reminders, shown as macOS notifications.

## How to check

- `curl -s http://127.0.0.1:20241/config` (the next port up if 20241 was taken) shows the Tunnel's public hostnames: none for mail, `ingest` if you set up Resend's delivery events, the app if you use it from your phone, and `agents` if hosted agents connect.
- `lsof -iTCP -sTCP:LISTEN -n -P | grep -E ':(5190|5290|5295|5299|18080|2525|2526) '` shows every Batavia port on 127.0.0.1.
- Resend dashboard, Logs, lists every message that went out.
- Cloudflare dashboard, R2, `batavia-spool` should be empty, or hold only mail waiting for your machine.
