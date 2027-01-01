# Stalwart

Stalwart is the mail server on your machine. It stores everything: messages, attachments, calendars, contacts and filters. The API connects to it over JMAP (RFC 8620/8621, plus JMAP for Calendars and Contacts). The adapter in `packages/providers/src/jmap.ts` uses plain JMAP, so another JMAP server with calendars, contacts and Sieve should work too. Only Stalwart has been tried.

## Files

| Path | Holds |
| --- | --- |
| `.stalwart/bin/stalwart` | Server binary, pinned to v1.3.2 and checked against its SHA-256 on install |
| `.stalwart/config.json` | Database location. All other config goes through Stalwart's admin API |
| `.stalwart/data/` | **Your mail**, in one SQLite database. Never delete or reset it |
| `.stalwart/secrets.json` | Generated admin and account passwords, mode 600, never printed |
| `.stalwart/logs/stalwart.log` | Log when started by hand. Under launchd: `~/Library/Logs/batavia/stalwart.log` |

`.stalwart/` is gitignored. Stalwart runs as the login service `dev.batavia.stalwart`.

## Commands

Everything goes through `scripts/stalwart.mjs`:

```sh
node scripts/stalwart.mjs install            # download the pinned release, check its checksum
node scripts/stalwart.mjs setup              # listeners and routes (safe to re-run)
node scripts/setup-address.mjs <you>@<domain> [--apply]   # checks the domain is on Cloudflare, then runs inbound and address below as needed
node scripts/stalwart.mjs inbound <domain>   # add the real domain and its mailbox, and the inbound port
node scripts/stalwart.mjs address <email>    # a new main address for that mailbox; the app sends from it
node scripts/stalwart.mjs hostname [name]    # the name it uses in bounces and greetings (default mail.<domain>)
node scripts/stalwart.mjs outbound resend    # relay outside mail through Resend; "off" sends it to a closed port
node scripts/stalwart.mjs queue              # outgoing mail still waiting, its route and last error; restarts Stalwart
node scripts/stalwart.mjs status | start | stop
```

To change config, the script stops Stalwart, starts it in recovery mode (admin API only, on 127.0.0.1), applies the change, and starts it normally again. When the login service is installed, the script does this through launchd, so launchd can't restart the old copy mid-change.

## Listeners

All listeners are on 127.0.0.1.

| Port | Protocol | Login |
| --- | --- | --- |
| 18080 | HTTP: JMAP, CalDAV, admin | Required |
| 2525 | SMTP | Required |
| 2526 | SMTP from ingest | None. Stalwart relays only for logged-in senders, so this port takes mail only for its own addresses. It skips the spam filter, since Cloudflare has already checked each message |

Stalwart accepts account passwords only from 127.0.0.1. `setup` and `start` stop the server if it listens anywhere else (SECURITY.md, G10).

## Accounts

- Real mailbox: one account, logged in as `owner@<domain>` (added by `inbound <domain>`). `owner@` is its login name and gets no routing rule, so mail from outside reaches it only if you add one. Its password is under `inbound` in `secrets.json`.
- Main address: set by `address you@yourdomain.com`. It is an alias on the same account with its own sending identity, so mail, drafts and filters stay where they are. The app sends from it.
- A new address also needs a Cloudflare Email Routing rule sending it to the Worker ([cloudflare.md](cloudflare.md#email-routing)).
- Sample accounts on `example.local`, for development only (added by `samples`, never by an install): `jackson` (owner), `hana` and `marcus`, for trying sends and invitations between them. Until `outbound resend` is run, their mail to outside addresses goes to a closed local port and bounces (G11).

## Sending

After `outbound resend`, Stalwart relays mail for any outside domain to `smtp.resend.com:465` (implicit TLS) as user `resend`, with the key from the Keychain (`batavia-resend`). The details are in [resend.md](resend.md).

## Filters

The app writes every filter and mute into one Sieve script, `batavia`, and uploads it over JMAP (`SieveScript/set`). Filters run on the server, so they work with the app closed. The script uses the `body`, `variables`, `imap4flags` and `fileinto` extensions (`packages/core/src/filters.ts`).

## Limits

These come from Stalwart's JMAP session (`/.well-known/jmap`):

| Limit | Value |
| --- | --- |
| Requests at once, per account | 4 |
| Method calls per request | 16 |
| Objects per get | 500 |
| Upload size | 50 MB |

A fifth concurrent request gets a 400. The adapter keeps at most 4 in flight per account, retries that 400 after a short wait (`packages/providers/src/jmap-client.ts`), and fetches message bodies 50 at a time.

## How to check

- In the app, Mail status has a Mail storage row.
- `node scripts/stalwart.mjs status`. `node scripts/stalwart.mjs queue` lists waiting mail, and stops and restarts Stalwart to read it.
- `npx -y pnpm@10.20.0 --filter @batavia/mcp exec tsx scripts/provider-contract.ts` runs the provider contract on the mock. The same contract runs on the JMAP adapter only against a development Stalwart ([running.md](running.md#run-the-checks)).
- `filters-check.ts` and `threading-check.ts`, run the same way, need no server. `drafts-check.ts` creates and deletes its own drafts in the real mailbox.

## Troubleshooting

- Requests land on an old copy of Stalwart. Stalwart opens 18080 with SO_REUSEPORT, so a second copy started by hand doesn't fail, and requests land on whichever copy answers. Find copies with `pgrep -x stalwart`, and start Stalwart only through the script or launchd.
- Bounce notices say "localhost". No hostname is set. `node scripts/stalwart.mjs hostname` sets it to `mail.<domain>`.
- A reply doesn't join its conversation. Stalwart threads two messages only when their references and base subject both match, so a reply has to keep the subject.
- `queue` shows the relay password as `<hidden, 4 chars>`. That's a mask, and the real key is longer.
