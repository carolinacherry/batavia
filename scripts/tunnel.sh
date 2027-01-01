#!/bin/bash
# Runs the Cloudflare Tunnel for inbound mail. The token comes from the Keychain through an environment variable,
# so it never appears on the command line or in the process list. Started by scripts/services.mjs, or by hand.
# Until Cloudflare is set up there is no token. Wait for it here: exiting would have launchd restart this every 10 seconds.
said=""
until TUNNEL_TOKEN="$(/usr/bin/security find-generic-password -s batavia-tunnel -w 2>/dev/null)"; do
  [ -z "$said" ] && echo "Waiting for the tunnel token in the Keychain (service batavia-tunnel). It arrives when Cloudflare is set up." && said=1
  sleep 5
done
export TUNNEL_TOKEN
exec "${CLOUDFLARED:-cloudflared}" tunnel --no-autoupdate run
