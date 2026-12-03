#!/usr/bin/env bash
# Keep the GTCT POS server always on, on this Mac.
#   bash scripts/install-mac-autostart.sh          install (start at login, restart if it stops)
#   bash scripts/install-mac-autostart.sh remove   uninstall
# The server keeps the Mac awake while it runs (caffeinate in start-mac-lan.sh).
# Log: ~/Library/Logs/gtct-pos.log
set -euo pipefail

LABEL="com.gtct.pos"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/${LABEL}.plist"
LOG="$HOME/Library/Logs/gtct-pos.log"
DOMAIN="gui/$(id -u)"

if [[ "${1:-}" == "remove" ]]; then
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  echo "Removed: the POS no longer starts by itself."
  exit 0
fi

NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "node was not found in PATH. Install Node.js first." >&2
  exit 1
fi
NODE_DIR="$(dirname "$NODE_BIN")"

# Stop a server started by hand from Terminal, so only one runs.
pkill -f start-mac-lan.sh 2>/dev/null || true
PIDS="$(lsof -tiTCP:8787 -sTCP:LISTEN 2>/dev/null || true)"
# shellcheck disable=SC2086
[[ -n "$PIDS" ]] && kill $PIDS 2>/dev/null || true
sleep 1

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
cat > "$PLIST" <<PLISTEOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${ROOT}/local-server/scripts/start-mac-lan.sh</string>
  </array>
  <key>WorkingDirectory</key><string>${ROOT}/local-server</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${NODE_DIR}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${LOG}</string>
  <key>StandardErrorPath</key><string>${LOG}</string>
</dict>
</plist>
PLISTEOF

launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl enable "$DOMAIN/$LABEL" 2>/dev/null || true

echo "Installed. The POS now:"
echo "  - starts by itself when you log in to this Mac"
echo "  - restarts by itself if it ever stops"
echo "  - keeps the Mac awake while it runs"
echo "Open: http://127.0.0.1:8787/"
echo "Restart after code changes: bash scripts/restart-pos.sh"
echo "Log: $LOG"
