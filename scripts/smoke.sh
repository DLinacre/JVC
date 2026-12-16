#!/usr/bin/env bash
# Quick local check of a built executable: ./scripts/smoke.sh dist/JVC-Remote-Linux-x64
set -euo pipefail
bin="${1:?path to executable}"
PORT=8799 NO_OPEN=1 "$bin" > /tmp/jvc-smoke.log 2>&1 &
pid=$!
trap 'kill $pid 2>/dev/null || true' EXIT
sleep 4
curl -fsS http://127.0.0.1:8799/api/health && echo
curl -fsS -o /dev/null -w 'UI %{http_code}\n' http://127.0.0.1:8799/
curl -fsS -o /dev/null -w 'QR %{http_code}\n' http://127.0.0.1:8799/qr.svg
echo "OK - log in /tmp/jvc-smoke.log"
