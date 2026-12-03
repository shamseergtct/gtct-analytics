#!/usr/bin/env bash
# Restart the Mac LAN POS server (after code changes).
# If the always-on auto-start is installed (scripts/install-mac-autostart.sh),
# it is restarted through launchd; otherwise it runs here in this Terminal.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.gtct.pos"
DOMAIN="gui/$(id -u)"

if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
  echo "Restarting the always-on POS (launchd)…"
  # Stop any copy started by hand in a Terminal (only one may run).
  pkill -f start-mac-lan.sh 2>/dev/null || true
  sleep 1
  launchctl kickstart -k "$DOMAIN/$LABEL"
  for i in $(seq 1 40); do
    if curl -fsS -o /dev/null "http://127.0.0.1:8787/health" 2>/dev/null; then
      echo "POS is up: http://127.0.0.1:8787/"
      exit 0
    fi
    sleep 0.5
  done
  echo "POS is starting… check ~/Library/Logs/gtct-pos.log if it does not open."
  exit 0
fi

# Stop EVERY running copy (several copies fight over the port).
pkill -f start-mac-lan.sh 2>/dev/null || true
sleep 1
PIDS="$(lsof -tiTCP:8787 -sTCP:LISTEN 2>/dev/null || true)"
if [[ -n "$PIDS" ]]; then
  echo "Stopping POS on :8787 (pid $PIDS)…"
  # shellcheck disable=SC2086
  kill $PIDS 2>/dev/null || true
  sleep 1
  # Force if still listening
  PIDS="$(lsof -tiTCP:8787 -sTCP:LISTEN 2>/dev/null || true)"
  if [[ -n "$PIDS" ]]; then
    # shellcheck disable=SC2086
    kill -9 $PIDS 2>/dev/null || true
    sleep 1
  fi
fi
cd "$ROOT/local-server"
exec ./scripts/start-mac-lan.sh
