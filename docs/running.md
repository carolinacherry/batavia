# Running, connecting and checking

## Run Batavia

You need Node 22.13 or newer (for `node:sqlite`). To install Batavia for real on a new machine, run `npx -y pnpm@10.20.0 start` instead (README, Install). It does every step below that a real install needs, in the right order.

```sh
npx -y pnpm@10.20.0 install
cp .env.example .env          # then replace every change-me with a random value
npx -y pnpm@10.20.0 build
node apps/mcp/dist/http.js &  # API, MCP, and the live stream on 127.0.0.1:5290
npx -y pnpm@10.20.0 --filter @batavia/web dev   # app on http://localhost:5380
```

`npx -y pnpm@10.20.0 dev` runs both in watch mode instead.

### On a real mail server (Stalwart)

The same app can run on a local [Stalwart](https://stalw.art) mail server instead of the mock. The script downloads a pinned release and checks its checksum, keeps everything in `.stalwart/` (gitignored), and generates passwords into `.stalwart/secrets.json` without printing them.

```sh
node scripts/stalwart.mjs setup     # install, configure and start Stalwart on 127.0.0.1:18080
node scripts/stalwart.mjs samples   # three sample accounts on example.local
npx -y pnpm@10.20.0 --filter @batavia/mcp seed:stalwart -- --reset   # load the fixture mail, events and contacts
MAIL_PROVIDER=stalwart node apps/mcp/dist/http.js &   # API on Stalwart (its own agent store: data/batavia-stalwart.db)
npx -y pnpm@10.20.0 --filter @batavia/web dev
```

`node scripts/stalwart.mjs status` shows what is listening.

`samples` creates three accounts on a made-up domain: jackson@example.local (the owner), hana@example.local and marcus@example.local, so sending and invitations can be tried between them. Stalwart listens only on 127.0.0.1. Mail to any address outside example.local is routed to a closed local port, so it waits in the local queue and bounces instead of leaving the machine, until you run `node scripts/stalwart.mjs outbound resend`.

### Running for real

The live services (Stalwart, the API, the app and the Tunnel) run under launchd, so they start at login and restart if one stops.

- `dev.batavia.awake` keeps the machine from sleeping while it's on the charger (`caffeinate -s`). Mail that arrives while it sleeps waits at Cloudflare. On battery the machine sleeps as usual, and the display still turns off.
- The app is the built version on http://localhost:5190. The dev server for a branch uses 5380.
- The API and the app run from their own checkout, `~/batavia-live`, so editing or building a branch never changes the running mail server.
- Mail and settings stay in this checkout (`.env`, `.stalwart/`, `data/`).

```sh
node scripts/deploy.mjs              # build origin's main in ~/batavia-live and restart the API and the app from it
node scripts/deploy.mjs my-branch    # try a branch against the real mailbox; deploy main again afterwards
node scripts/services.mjs status     # what is running, which commit is live, where the logs are
```

After a deploy, open tabs pick up the new code ([how](README.md#updates-reach-open-tabs)).

The setup page's Receive step schedules a nightly backup and makes the first one. Backups are encrypted (AES-256-GCM) on your machine, and the newest 14 are kept in an R2 bucket. Stalwart keeps mail and attachments in SQLite, so they are taken while everything runs.

```sh
node scripts/backup.mjs run          # back up now; the first run creates the key in the Keychain (batavia-backup)
node scripts/backup.mjs list
node scripts/backup.mjs restore      # newest backup into a new folder, checked against its manifest; never over live data
node scripts/backup.mjs schedule     # nightly at 3:30
```

Save the key somewhere off your machine (`security find-generic-password -s batavia-backup -w | pbcopy`, then your password manager). Without it the backups cannot be opened.

The services run the Node that was current when they were installed. If you remove or switch that Node version (with nvm or another version manager), run `node scripts/deploy.mjs` and `node scripts/backup.mjs schedule` to point them at the one you have now; `node scripts/services.mjs status` says when a service's program is gone. Homebrew upgrades need nothing.

A deploy restarts the API, the app and the agent runners, and leaves Stalwart and the Tunnel running unless their service definitions changed. Mail that arrives while the API restarts waits in R2 and is delivered by the next retry.

### A machine with no screen

The installer and the setup page expect a browser on the machine itself. Over SSH from another computer, three things need a hand:

```sh
ssh -L 5777:127.0.0.1:5190 you@that-machine    # the app and its setup page, at http://localhost:5777 on your computer
ssh -L 8976:localhost:8976 you@that-machine    # Cloudflare's sign-in answers on this port; keep it open while you click Authorize
security unlock-keychain ~/Library/Keychains/login.keychain-db    # on that machine, in the SSH session you run commands from
```

The Keychain is locked in an SSH session, so commands that read a stored key fail there until you unlock it. It asks for the machine's login password. The background services aren't affected: they run in the login session, where the Keychain is open.

### Remove Batavia

Your mail and settings are in the folder you cloned (`.env`, `.stalwart/`, `data/`). Copy the folder somewhere first if you want to keep them.

1. Stop mail coming in. In Cloudflare, open Email Routing for your domain, then Settings, and choose **Disable Email Routing**. Cloudflare removes the MX and SPF records it added.
2. Stop the services. In the folder you cloned:

   ```sh
   node scripts/services.mjs uninstall   # stops each service and removes it from login, the nightly backup included
   ```

3. Delete what setup made in your Cloudflare account:
   - the Worker `batavia-inbound`
   - the Tunnel `batavia-ingest` and the Workers VPC service of the same name
   - the R2 buckets `batavia-spool` and `batavia-backups`. A bucket has to be empty first: open it, then Settings, **Empty**, then **Delete**. The backups go with the bucket.
   - if you set up [the app from your phone](cloudflare.md#the-app-from-your-phone) or [hosted agents](cloudflare.md#hosted-agents): their Access applications and service tokens, and the `app`, `agents` and `ingest` DNS records if they're still listed
   - the API token, if you made one
4. In Resend, delete the domain, the API key and the webhook if you added one. In Cloudflare's DNS records for the domain, delete `send`, `rsend`, `resend._domainkey`, `_dmarc` and `links` if they're still listed.
5. Clear your machine:

   ```sh
   (cd apps/inbound-worker && npx wrangler logout)       # signs wrangler out of Cloudflare
   security delete-generic-password -s batavia-ingest
   security delete-generic-password -s batavia-tunnel
   security delete-generic-password -s batavia-resend
   security delete-generic-password -s batavia-backup
   security delete-generic-password -s batavia-resend-webhook   # only there if you set up the bounce webhook
   security delete-generic-password -s batavia-cloudflare       # only there if you stored an API token
   security delete-generic-password -s batavia-agent            # once for each agent you connected with agent-runner.mjs
   ```

   Then delete the folder you cloned, `~/batavia-live` (the copy the services ran from), `~/Library/Logs/batavia` and `~/Library/Application Support/Batavia` (your analytics choice). `brew uninstall cloudflared` removes the tunnel program if nothing else on your machine uses it.

## Connect an agent

1. In the app, open Workspace and choose **Connect an agent**. The key is shown once.
2. Give the agent this address and header. The API must be running.

```text
http://127.0.0.1:5290/mcp
Authorization: Bearer <key from the app>
```

This is MCP over Streamable HTTP. The server keeps no session, so no request depends on an earlier one. The address is for agents on the same machine; hosted agents are in [README.md](README.md#agent-access).

The agent's status reads Connected after its first call, and Last seen once 10 minutes pass without one.

### Commands

Claude Code:

```sh
claude mcp add --transport http batavia http://127.0.0.1:5290/mcp --header "Authorization: Bearer <key from the app>"
```

Codex, in `~/.codex/config.toml`, with the key in an environment variable (`export BATAVIA_KEY=<key from the app>`):

```toml
[mcp_servers.batavia]
url = "http://127.0.0.1:5290/mcp"
bearer_token_env_var = "BATAVIA_KEY"
```

GitHub Copilot CLI:

```sh
copilot mcp add --transport http --header "Authorization: Bearer <key from the app>" batavia http://127.0.0.1:5290/mcp
```

Grok:

```sh
grok mcp add --transport http batavia http://127.0.0.1:5290/mcp --header "Authorization: Bearer <key from the app>"
```

Any other agent that speaks MCP takes the same address and header in its own settings.

- Grok has been run against Batavia with this command. Batavia's own runner drives Claude Code with the same address and header. The Codex and Copilot entries match each tool's own help (Codex 0.159.0, Copilot CLI 1.0.129) and haven't been run end to end.
- `copilot mcp add` is missing from Copilot CLI 0.0.330. Update the CLI if the command isn't found.
- The Claude Code, Copilot and Grok commands save the key in that tool's settings file as plain text. The Codex example reads it from the environment.

For a client that only runs local servers, use stdio (build first). The two extra settings point it at the installed mailbox; without them it serves sample mail.

```sh
claude mcp add batavia -e AGENT_TOKEN=<key from the app> -e MAIL_PROVIDER=stalwart -e STALWART_ACCOUNT=owner -- node <path to this repo>/apps/mcp/dist/stdio.js
codex mcp add batavia --env AGENT_TOKEN=<key from the app> --env MAIL_PROVIDER=stalwart --env STALWART_ACCOUNT=owner -- node <path to this repo>/apps/mcp/dist/stdio.js
```

### What an agent gets

An agent gets 18 tools.

- 11 read: `list_mailboxes`, `search_threads`, `get_thread`, `read_attachment`, `list_events`, `get_event`, `find_free_time`, `search_contacts`, `list_rooms`, `read_room` and `list_my_proposals`. Reads are limited to the mailboxes, calendar and contacts the agent was given.
- 7 act: `propose_send`, `propose_event`, `propose_rsvp`, `post_to_room`, `react_in_room`, `typing_in_room` and `wait_for_room_activity`.

There is no approve tool. Approval happens only in the app.

Rate limits and key expiry are in [README.md](README.md#agent-access).

### Keep an agent answering

An agent only answers while something runs it. `scripts/agent-runner.mjs` keeps one running without anyone starting a session:

```sh
node scripts/agent-runner.mjs connect <agent id>   # new key into the Keychain (the old key stops working)
node scripts/services.mjs install                  # starts dev.batavia.agent-<agent id>
```

With Touch ID on, a script can't make agent keys. Make the key in the app (Agents, the agent, Make a new key), copy it, then run `pbpaste | node scripts/agent-runner.mjs connect <agent id>`. For a Claude Code agent, the agent's page in the app shows the command with its id.

The runner waits on the agent's rooms and starts one short headless Claude Code session for each message meant for the agent, with only the Batavia tools. A message is meant for the agent when it mentions the agent, replies to one of its messages, or when the owner writes in a room where it is the only agent. Other harnesses aren't wired in yet.

- The key is in the Keychain. When it expires, connect again.
- The log is `~/Library/Logs/batavia/agent-<id>.log`.
- To stop it, run `node scripts/agent-runner.mjs disconnect <agent id>`, then `node scripts/services.mjs install`.

Every tool except `read_attachment` also exists as plain HTTP under `/api/agent/*` with the same key, for example `GET threads`, `GET threads/:id`, `GET events`, `GET rooms/:id/messages`, `GET proposals`, `POST proposals/send`, `POST proposals/event`, `POST proposals/rsvp`, `POST rooms/:id/messages`. Approve and reject return 403 for agents.

## Run the checks

These three start their own throwaway instance (mock mail, a new database, ports 5391 and 5481) and delete it afterwards, so they never touch the live app. Build first.

```sh
npx -y pnpm@10.20.0 build
npx -y pnpm@10.20.0 check:ui                   # drives the UI in Chrome: keyboard, reply, calendar, live queue, approve, reject, injection, design rules
npx -y pnpm@10.20.0 check:agents               # official MCP SDK client over HTTP and stdio: propose_send lands live, injected sends are held, agents cannot approve
npx -y pnpm@10.20.0 check:security             # other sites and agents cannot reach owner actions or inject mail headers
```

The browser scripts take the same throwaway instance. Run on its own, a browser script opens the live app on 5190.

```sh
node scripts/test-instance.mjs theme-flicker.mjs  # no in-between colors when switching light and dark
node scripts/test-instance.mjs mobile-checks.mjs  # no sideways overflow, tooltips not clipped, short screens keep room
node scripts/test-instance.mjs dialog-checks.mjs  # dialogs and sheets never scroll sideways
node scripts/test-instance.mjs shoot.mjs          # screenshots into screenshots/
```

One check needs a development Stalwart with the sample accounts (`node scripts/stalwart.mjs setup` and `samples`, then the seed above). Never run it on an install that holds real mail.

```sh
PROVIDERS=mock,stalwart npx -y pnpm@10.20.0 --filter @batavia/mcp test:providers   # the same behavior on the mock and on Stalwart
```

These checks change data. Never point them at your live app or its databases (`data/batavia-owner.db`, `data/workspace.db`).

## Layout

- `apps/web`: Vite, React 19, TypeScript. UI from the Arc UI registry (`@uiarc`), in `src/components/arc`.
- `apps/mcp`: MCP server (stdio and Streamable HTTP, official SDK) and the HTTP API.
- `packages/core`: JMAP and JSCalendar types, policy, injection detection, and the action pipeline. It uses no vendor SDKs.
- `packages/providers`: the JMAP provider (mail, calendar and contacts over JMAP, used with Stalwart), the mock provider, and Jitsi links.
- `packages/store`: SQLite (node:sqlite) for proposals, audit, rooms, and mock state.
- `docs/README.md`: how each part is built and checked (Cloudflare, Stalwart, Resend, where mail goes).
