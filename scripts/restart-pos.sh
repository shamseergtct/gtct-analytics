#!/usr/bin/env bash
# Stop whatever is on :8787 and start the Mac LAN POS server.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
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
