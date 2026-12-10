#!/bin/sh
# Usage: VPS_HOST=user@host server/deploy-vps.sh
set -eu
cd "$(dirname "$0")/.."
: "${VPS_HOST:?Set VPS_HOST=user@host}"
if [ "$(date +%s)" -ge "$(node -e 'console.log(Date.parse("2026-12-10T22:00:00+06:00")/1000)')" ]; then
  echo 'The contest deadline has passed. Deployment is locked.' >&2
  exit 1
fi
node server/build.mjs
ssh "$VPS_HOST" 'mkdir -p /opt/ruet-preli-triplets'
scp -q dist/server.mjs "$VPS_HOST:/opt/ruet-preli-triplets/server.mjs"
scp -q server/ruet-preli-triplets.service "$VPS_HOST:/etc/systemd/system/ruet-preli-triplets.service"
ssh "$VPS_HOST" 'systemctl daemon-reload && systemctl enable -q ruet-preli-triplets && systemctl restart ruet-preli-triplets'
echo deployed
