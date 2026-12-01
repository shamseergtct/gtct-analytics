#!/usr/bin/env bash
# Project-local Firebase CLI wrapper.
# Avoids the broken global `firebase` binary (not executable → "permission denied").
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLI="$ROOT/node_modules/firebase-tools/lib/bin/firebase.js"

if [[ ! -f "$CLI" ]]; then
  echo "firebase-tools not installed. Run: npm install" >&2
  exit 1
fi

cd "$ROOT"
# Firebase CLI needs a writable debug log in cwd; clear stale locked ones.
rm -f firebase-debug.log firebase-debug.*.log 2>/dev/null || true
touch firebase-debug.log 2>/dev/null || true

exec node "$CLI" "$@"
