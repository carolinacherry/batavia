# Resend

Batavia sends outside mail through Resend. It can't send straight from your machine, because home internet addresses are on spam blocklists and most providers block outgoing port 25, so receiving servers would refuse the mail or file it as spam. Resend sends from addresses with a good reputation, signs each message as your domain, and is free up to 3,000 emails a month.

## Why Resend

Incoming mail takes a different path, through Cloudflare ([cloudflare.md](cloudflare.md)). Cloudflare can send mail too, with Email Sending (in beta), but on the free plan it only sends to verified addresses in your own Cloudflare account. Sending to anyone else needs the Workers Paid plan, which includes 3,000 emails a month and then charges $0.35 per 1,000 ([Cloudflare pricing](https://developers.cloudflare.com/email-service/platform/pricing/)).

Batavia is built to run on free plans, so Cloudflare receives the mail and Resend sends it. If you already pay for Workers, Cloudflare can do both and Resend isn't needed. Batavia doesn't support sending through Cloudflare yet.

## Account

- Give Batavia a Resend account of its own. Sign up with an email address you can already read, and don't use the one Batavia will manage. Resend sends its sign-in codes to the account's address, and if that mailbox is ever unreachable you can't sign in.
- The free plan allows 3,000 emails a month, 100 a day, three domains and one webhook endpoint. A second team under one login costs money. The limits are per account, so a project sharing the account shares them, and a complaint against one hits both.
- Open and click tracking are off until you turn them on in Resend, under Domains, your domain, Configuration, with a tracking subdomain such as `links`. Click counts are accurate. Open counts aren't, because Gmail's image proxy and Apple Mail load the image when a message arrives, so the app counts an open within 5 seconds of delivery as the mail app, not a person (`autoOpens`). The app shows the furthest each sent message got: Not delivered, Clicked, Opened or Delivered. Approvals says Sent until `email.delivered` arrives.

## DNS (Cloudflare)

| Record | Type | Value | Purpose |
| --- | --- | --- | --- |
| `resend._domainkey` | TXT | `p=MIGf…` (from the Resend domain page) | DKIM. Resend signs each message as your domain |
| `send` | CNAME | `send.forge.rmta.net` (DNS only) | Return path: bounces, and SPF for the envelope sender |
| `rsend` | CNAME | `rsend.forge.rmta.net` (DNS only) | Return path's twin ("r" + return path). The envelope sender uses it, so Gmail shows "mailed-by: rsend.yourdomain.com" |
| `links` | CNAME | `links2.resend-dns.com` (DNS only) | Only with tracking on: tracking links and the open image. Proxying it breaks tracking |
| `_dmarc` | TXT | `v=DMARC1; p=none;` | DMARC, added by hand. Gmail shows "signed-by: yourdomain.com" |

After Auto configure, open the domain's Records tab in Resend and add any record it still shows as missing. DMARC is always yours to add. The return path is `send` unless you pick another when adding the domain, and it can't change afterwards. Any return path `X` needs two CNAMEs: `X` → `send.forge.rmta.net` and `rX` → `rsend.forge.rmta.net`.

Add the domain in Resend's dashboard (Domains, Add domain) and choose **Auto configure**. Setup leaves adding the domain to you. If Cloudflare asks you to log in on the way, it can land on your account home afterwards: go back to Resend and click Auto configure again.

## The sending key

- Setup asks for a full-access key, because it reads the domain's records from Resend and asks Resend to verify it. Once the domain is verified, replace it with a sending-only key limited to your domain: Resend, API keys, Create, permission "Sending access", and your domain instead of "All domains". If that key leaked, it could send mail from your domain and nothing else. It couldn't change domains, create webhooks or send from another domain on the account.
- The key is stored in the macOS Keychain as `batavia-resend`, and never in `.env`. Stalwart keeps a copy in its database to log in to the relay, so the encrypted backups hold it too. The Keychain gives it to any program running as you, without asking, so the key's own limits are what protect it on your machine.
- Stalwart relays outside mail to `smtp.resend.com:465` (implicit TLS), logging in as `resend` with the key as password.

To replace it, copy the new key from Resend, then run the first line and paste the key when it asks for a password. With `-w` last, the key is typed in and never appears on a command line, where other programs could read it.

```
security add-generic-password -U -a batavia -s batavia-resend -w
node scripts/stalwart.mjs outbound resend
```

The second command restarts Stalwart with the new key. For tests, `node scripts/stalwart.mjs outbound off` sends outside mail to a closed local port.

## Bounce webhook

Resend accepts every message at once and finds out later whether it arrived. Without the webhook, mail to a mistyped address looks sent and you never hear otherwise.

- The endpoint is `https://ingest.yourdomain.com/resend-events`, set to **All Events** (the app uses email.bounced, email.delivered, email.opened and email.clicked, and answers the rest with 200 and ignores them). It reaches ingest (`apps/mcp/src/ingest.ts`, port 5299) through the Tunnel, at a public hostname you add once: in the Cloudflare dashboard, open the Tunnel `batavia-ingest` and add a route (Published application) with subdomain `ingest`, your domain and service URL `http://localhost:5299`. Inbound mail doesn't use this hostname.
- Resend signs events the Svix way: HMAC-SHA256 over `id.timestamp.body` with the endpoint's signing secret (`whsec_…`). Ingest refuses a bad signature or an event more than five minutes old, and handles each event id once (`packages/core/src/resend-events.ts`).
- The signing secret is in the Keychain as `batavia-resend-webhook`. Without it, `/resend-events` answers 404 and does nothing else.
- When a message bounces:
  - A notice from `mailer-daemon@mail.yourdomain.com` lands in that message's conversation, with the address and Resend's reason. It keeps the original subject, since Stalwart threads only when references and subject both match. If the sent copy can't be found, the notice stands alone as "Not delivered: <subject>".
  - An agent send to that address with that subject in the past week is marked failed.
- When a message is opened or a link in it is clicked, the count and time are kept with that sent message (matched by conversation, recipient and send time). Who opened it (IP address, browser) is not kept, and only web links are.

The sending-only key can't create webhooks, so set this one up in the dashboard:

1. Resend, Webhooks, Add webhook (or Edit endpoint), with the endpoint above, and pick **All Events**. Picking single events doesn't work, because the dashboard's picker replaces the selection with the one event clicked instead of adding it. The signing secret stays the same when you edit.
2. Copy its signing secret, then run `pbpaste | node scripts/resend-webhook.mjs --stdin`.
3. Restart the API so ingest picks up the secret.

With a full-access key in the Keychain, `node scripts/resend-webhook.mjs` creates the webhook for you, and `--update` adds missing events to an existing one.

## Moving to a new domain

Add the new domain in the same Resend account with Auto configure. Make a new sending-only key, and point the webhook at the new ingest hostname. The free plan allows three domains, so the old one can stay until the move is done.

## How to check

- `node scripts/setup-sending.mjs <you>@<domain>` checks the key, the domain in Resend, its DNS records and the relay. The setup page's Send card runs it. With a sending-only key it can't ask Resend about domains, so it reads the domain's `resend._domainkey` record instead. Add `--apply` to verify the domain in Resend and turn on the relay.
- `npx -y pnpm@10.20.0 --filter @batavia/mcp exec tsx scripts/resend-events-check.ts` covers signatures (including a signature from Svix's public test file), stale and forged events, repeats, the bounce reader, the notice, and opens and clicks.
- Sending: mail a Gmail address and open the message details. Look for "mailed-by: rsend.yourdomain.com" (Resend's return path) and "signed-by: yourdomain.com".
- Bounces: send from the app (so a copy stays in Sent) to `bounced@resend.dev`, which always bounces. The notice joins that conversation within seconds, and Resend, Webhooks shows the event with 200 OK. Don't test with a made-up domain, since `x@example.invalid` stays "Sent" in Resend and never fires an event.
- Tracking: send from the compose editor (or with an `html` part) to Gmail and hover a link. With tracking on, it should start with `https://links.yourdomain.com/`. Plain-text-only messages have no links to rewrite, so they aren't tracked.
- Queue: `node scripts/stalwart.mjs queue` lists mail still waiting to go out. It stops and restarts Stalwart to read it.

## Troubleshooting

- Cloudflare displays TXT values in quotes. Paste Resend's value without them.
- Use Resend's copy button. The dashboard cuts long values short with `[…]`.
- Creating a webhook with the sending-only key returns 401, "restricted to only send emails". That's correct, so keep the key that way and make webhooks in the dashboard.
- Sends relayed from Stalwart show up in Resend, Logs as `POST /emails`.
- The tracking subdomain field shows `links` only as a placeholder. Type it in, or Resend creates no DNS record.
