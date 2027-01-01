# Cloudflare

Cloudflare receives mail for the domain, carries it to your machine, and stores encrypted backups. All of it fits the free plan today. Workers VPC is free only while Cloudflare has it in beta (below).

Your machine has no open ports and sometimes sleeps, so Cloudflare holds each message and delivers it through a Tunnel the machine opens from the inside.

Batavia doesn't send mail through Cloudflare. Sending goes through Resend ([why](resend.md#why-resend)).

| Part | Job |
| --- | --- |
| Email Routing | MX records point here. Routes the mailbox's address to the Worker. |
| Worker `batavia-inbound` | Saves each message to R2, then posts it, signed, through the Tunnel. Retries every five minutes. |
| R2 bucket `batavia-spool` | A private bucket that holds each message until your machine confirms it. |
| Tunnel | Connects your machine to Cloudflare without opening a port. The Worker reaches ingest through a private route on it (a Workers VPC service) that names one port. |
| R2 bucket `batavia-backups` | Stores nightly encrypted backups and keeps the newest 14. |

## Setup

`scripts/setup-cloudflare.mjs` checks every part below and makes what's missing. Without `--apply` it only reads.

```sh
node scripts/setup-cloudflare.mjs yourdomain.com you@yourdomain.com           # what's there, what's missing
node scripts/setup-cloudflare.mjs yourdomain.com you@yourdomain.com --apply   # make what's missing
```

The setup page in the app (`#/setup`) runs this script for its Receive card and `scripts/setup-address.mjs` ([stalwart.md](stalwart.md)) for its Address card, one row per step.

Add `--json` for all results at the end, or `--jsonl` for one line per step as it finishes. It exits 0 when everything is in place, 2 when something is left.

- It makes the R2 buckets, the inbound secret, the Tunnel and its token, the Worker's private route to your machine, the Worker and its secret, turns on Email Routing, adds a rule for your address, schedules the nightly backup and makes the first one.
- Two things stay by hand, and it says so: putting the domain on Cloudflare (nameservers at your registrar) and turning on R2 once in the dashboard.
- It uses the API token in the Keychain if there is one, which covers R2. Email Routing, the Tunnel, the private route and the Worker need wrangler's browser sign-in: `npx wrangler login --browser=false --use-keyring` in `apps/inbound-worker`, then open the printed link in the browser you use for Cloudflare and click Authorize within a few minutes. The sign-in is kept in the Keychain. Until then those steps show `?`.

## Email Routing

- MX records: `route1`, `route2` and `route3.mx.cloudflare.net`. Root SPF: `v=spf1 include:_spf.mx.cloudflare.net ~all`.
- A routing rule sends your address to `batavia-inbound`. Add a rule for any other address: Email Routing, Routing rules, Create routing rule. Email pattern: the name and the domain. Action: Send to a Worker. Destination: `batavia-inbound`. Keep Catch-all disabled, so only listed addresses get through.
- Cloudflare checks SPF, DKIM and DMARC, and writes the result into the topmost `Authentication-Results` header. The app acts on calendar replies and cancellations only when that header says DMARC passed (SECURITY.md, G15 and G19).

## The Worker

The code is in `apps/inbound-worker/src/index.ts` and its settings are in `apps/inbound-worker/wrangler.toml`.

- It writes each message to R2 before doing anything else, so mail that arrives while your machine is asleep or off waits there. A message leaves R2 only after ingest answers 200. Anything over 25 MB is refused. If your machine refuses a message for good (its envelope address is malformed), the Worker moves it under `refused/` in the same bucket and stops retrying it, so it is kept but never delivered. The ingest log names it.
- Each POST carries an id, the envelope, a timestamp, and an HMAC-SHA256 signature made with the shared secret (Keychain `batavia-ingest`). Ingest refuses a bad signature or a timestamp more than five minutes off (`packages/core/src/inbound.ts`), and delivers each id once (`apps/mcp/src/ingest.ts`). A second signature covers the same fields and the message's length without the message itself. Ingest checks it before it reads the upload, so only the Worker can make your machine read one.
- A cron runs every five minutes. It retries whatever is still in R2, then posts a signed, empty check-in to `/heartbeat`. After 15 minutes without a check-in, Mail status turns the Worker red.
- `workers_dev = false`, so the Worker has no public address. It handles only email and its cron.
- It reaches your machine through a binding named `MAC`, the private route below. The route's id differs per account, so `wrangler.toml` doesn't name it. The setup script deploys from a copy of that file with the binding added.

The setup script deploys the Worker the first time. After its code changes, upload it again:

```sh
node scripts/setup-cloudflare.mjs <domain> <address> --apply --redeploy
```

The secret is set once by the same script. After `node scripts/ingest-secret.mjs --rotate`, give both sides the new secret. Until both have it, incoming mail waits in R2.

```sh
node scripts/services.mjs install --restart api
cd apps/inbound-worker && security find-generic-password -s batavia-ingest -w | npx wrangler secret put INGEST_SECRET
```

## The Tunnel

The setup script makes it. There are three parts:

- A Tunnel named `batavia-ingest`.
- Its token, in the Keychain as `batavia-tunnel`. The Tunnel service on your machine waits for the token and connects within a few seconds of it arriving.
- A Workers VPC service, also named `batavia-ingest`. It lets a Worker bound to it reach `127.0.0.1:5299` through the Tunnel, and nothing else. Mail gets no public address.

How it runs:

- The login service is `dev.batavia.tunnel` (`scripts/tunnel.sh`). The token reaches cloudflared through an environment variable, so it never appears in the process list.
- The Worker's route needs no rule on the Tunnel. Rules are only for public hostnames, and the setup script allows three: `app.<domain>` (the app, below) and `agents.<domain>` (hosted agents, below), each behind Cloudflare Access, and `ingest.<domain>` to `http://localhost:5299` for Resend's delivery events ([resend.md](resend.md#bounce-webhook)). It flags any other hostname. `curl -s http://127.0.0.1:20241/config` (the next port up if 20241 was taken) prints the live rules.
- Mail status counts the Tunnel's connections from cloudflared's metrics (ports 20241 to 20245).

Workers VPC is free while Cloudflare has it in beta, and Cloudflare hasn't said what it will cost after. The Worker also works without it. Add a route to the Tunnel in the dashboard (Published application: subdomain `ingest`, your domain, service URL `http://localhost:5299`), then from `apps/inbound-worker` run `npx wrangler deploy --var INGEST_URL:https://ingest.<your domain>/ingest`. The setup script accepts that route in place of the private one.

## The app from your phone

`app.<domain>` opens the app from anywhere, behind Cloudflare Access. Access asks for your email and sends a one-time code, and only your address gets in. It's free for up to 50 people.

The app checks Access's signed token on every request that didn't start on your machine, except for the six icon and manifest files below (`apps/web/access-gate.ts`, SECURITY.md G23). If the dashboard setting were ever wrong, strangers would still get a 403.

Setup, once:

1. Zero Trust: choose the Free plan. Cloudflare may ask for a credit card even on the free plan. The team domain (`<team>.cloudflareaccess.com`) is shown under Access controls, Access settings.
2. Integrations, Identity providers, Add an identity provider, One-time PIN. New accounts start with only the "Cloudflare" provider (sign in with a Cloudflare account), which hides the PIN.
3. Access controls, Applications, Create new application, Self-hosted and private, Public DNS. Put `app` in Public hostnames (not Private hostnames), domain `<domain>`, no path. Create a policy: Allow, Include, Emails, your address. Under Authentication, turn off "Accept all available identity providers", choose One-time PIN only, and turn on instant authentication.
4. Open the application again and copy the Application Audience (AUD) tag (Additional settings, at the bottom).
5. Networking, Tunnels, the existing Tunnel, Add route, Published application: `app`, `<domain>`, service URL `http://localhost:5190`. Cloudflare adds the DNS record.
6. On your machine, write `data/access.json` and restart the API and the app (`node scripts/services.mjs install --restart api,web`):

```json
{ "teamDomain": "https://<team>.cloudflareaccess.com", "aud": "<AUD tag>", "hostname": "app.<domain>" }
```

None of these values is secret. Without the file, the app refuses every outside request, and `setup-cloudflare.mjs` flags the Tunnel.

Sign in with exactly the address in the policy. For any other address, Access says it sent a code but sends nothing.

To show the app's icon on a phone's home screen, let its icon files through without a sign-in:

1. Access controls, Applications, Create new application, Self-hosted and private.
2. Public hostnames: `app.<domain>`, once per path: `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `favicon.svg`, `favicon-32.png`, `manifest.webmanifest`.
3. Add a policy with the action Bypass and an Include rule Everyone.

These files contain only the icon and the app's name. Without this, the phone shows a letter instead of the icon.

Then put the same address in `data/access.json` as `"emails": ["you@example.com"]`, so a policy widened by mistake still lets nobody else in. Without `emails`, any sign-in Access lets through is accepted.

## Hosted agents

An agent that doesn't run on your machine (a hosted bot, a script on a server) comes in through `agents.<domain>`. It reaches a separate listener in the API, port 5295, that serves only `/mcp`, `/api/agent` and `/health`. The owner API on 5290 is never on the Tunnel.

Each request needs a Cloudflare Access service token for that agent and the agent's own key from the app. Access checks the token at Cloudflare and again on your machine (`@batavia/core/access-token`), and the key is checked as for any agent. Revoking or pausing the agent in the app stops it, whatever its service token.

1. Zero Trust, Access controls, Service credentials, Create service token, one per agent. Copy its Client ID and Client Secret, because Cloudflare shows the secret once. Make the token first, since the policy in step 2 picks it from a list.
2. Access controls, Applications, Create new application, Self-hosted and private: subdomain `agents`, domain `<domain>`. Create a policy with the action Service Auth and an Include rule Service Token, the token from step 1. Then click Save on the application itself. A policy that is listed but not saved on the application leaves every token refused with a Cloudflare 403. The AUD tag is under Additional settings, near the bottom.
3. Networking, Tunnels, the existing Tunnel, Add route, Published application: `agents`, `<domain>`, service URL `http://localhost:5295`.
4. On your machine, write `data/access-agents.json` with the application's AUD tag and restart the API (`node scripts/services.mjs install --restart api`):

```json
{ "teamDomain": "https://<team>.cloudflareaccess.com", "aud": "<AUD tag>", "hostname": "agents.<domain>" }
```

5. In the app, make the agent with the Hosted agent option. Its connect details show the address and the two headers to add, `CF-Access-Client-Id` and `CF-Access-Client-Secret`, beside its key.

To check it, send `initialize` to `https://agents.<domain>/mcp`. With no service token Cloudflare answers 403, with the token but no key the door answers 401, and with both the MCP server answers. Without `data/access-agents.json` the listener refuses every agent request. The agent's client has to send both headers on every request.

## The API token

An API token is optional. Without one, wrangler and `scripts/backup.mjs` use the browser sign-in the setup page makes. A token stored in the Keychain as `batavia-cloudflare` is used first, and has three account-level permissions:

- Account Settings: Read
- Workers Scripts: Edit
- Workers R2 Storage: Edit

It can't touch DNS, Email Routing or the Tunnel. The setup script turns on Email Routing and makes the Tunnel through wrangler's own browser sign-in.

## Backups

`scripts/backup.mjs` copies Stalwart's and the app's SQLite databases while both keep running, with Stalwart's settings and account passwords. It leaves out `.env`, `data/access*.json` and `data/agent-runners.json`, so keep your own copy of those. It encrypts the archive with AES-256-GCM (key in the Keychain as `batavia-backup`) and uploads it to `batavia-backups`, in the account that has that bucket. When more than one account on the sign-in has it, the script uses the account that holds the install's domain, and stops if it can't tell. It runs nightly at 3:30 under launchd, or on wake if the machine slept through 3:30.

```sh
node scripts/backup.mjs run       # back up now
node scripts/backup.mjs list
node scripts/backup.mjs restore   # newest backup into a new folder, never over live data
```

## How to check

- Cloudflare's Email Routing activity log isn't a reliable sign that mail arrived. It can mark mail as Dropped that the Worker took and delivered. Go by Mail status in the app.
- In the app, Mail status has rows for the Tunnel, mail routing (MX) and the Worker. The Worker checks in every five minutes through the private route, so a recent check-in means the Tunnel, the route and ingest are all up.
- `npx -y pnpm@10.20.0 --filter @batavia/mcp exec tsx scripts/inbound-check.ts` runs the real Worker delivery code, ingest and the local Stalwart end to end, with a throwaway secret. It delivers test messages into the real mailbox.
- Logs are in `~/Library/Logs/batavia/tunnel.log` and `api.log`.

## Troubleshooting

- `wrangler login` fails with "OAuth error: request_forbidden ... No CSRF value available in the session cookie". It opened the default browser, and a different browser is signed in to Cloudflare. `wrangler login --browser=false` prints the link to open in the right browser. Click Authorize within a few minutes, or wrangler stops waiting ("Timed out waiting for authorization code") and needs a fresh link.
- `wrangler tunnel list` prints "No tunnels found" while the Tunnel runs. The stored token can't see tunnels. The setup script checks the running Tunnel on your machine.
- R2 takes a moment to activate after you enable it. Buckets can't be made until then.
- In the current dashboard, Tunnels are under Networking as well as Zero Trust.
- The Tunnel's service URL needs `http://` in front of `localhost:5299`.
- The Tunnel token is the same on every OS, whichever install command the dashboard shows.
- Mail status shows the Worker red with nothing broken. The machine was probably asleep, so check-ins couldn't arrive. Mail waits in R2 and comes in on wake. The login service `dev.batavia.awake` keeps the machine awake on the charger. Check `pmset -g log` for sleep times before changing anything else.
