#!/usr/bin/env bash
# Prepares the Android test app: fetches the Node engine for Android (nodejs-mobile, Node 18 LTS)
# and packs the POS server (local-server/src + public) into the app's assets.
# Run from anywhere:  bash local-server/packaging/android/scripts/prepare.sh
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"          # local-server/packaging/android
LS="$(cd "$HERE/../.." && pwd)"                    # local-server
APP="$HERE/app-project/app"
NODE_MOBILE_VERSION="18.20.4"
SQLITE_WASM_VERSION="0.9.0"
TZDATA_VERSION="0.6.6"            # moment-timezone: tz database 2026f
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "1/3  Node engine for Android (nodejs-mobile $NODE_MOBILE_VERSION)"
if [ ! -f "$APP/libnode/bin/arm64-v8a/libnode.so" ]; then
  (cd "$TMP" && npm pack "nodejs-mobile-react-native@$NODE_MOBILE_VERSION" --silent >/dev/null && tar xzf nodejs-mobile-react-native-*.tgz)
  mkdir -p "$APP/libnode/bin"
  cp -R "$TMP/package/android/libnode/include" "$APP/libnode/"
  for abi in arm64-v8a x86_64; do
    mkdir -p "$APP/libnode/bin/$abi"
    cp "$TMP/package/android/libnode/bin/$abi/libnode.so" "$APP/libnode/bin/$abi/"
  done
else
  echo "     already there"
fi

echo "2/3  POS server files"
STAGE="$TMP/nodejs-project"
mkdir -p "$STAGE/node_modules"
# Server code without test scripts and without the private licensing tools.
mkdir -p "$STAGE/src" "$STAGE/public"
(cd "$LS/src" && tar --exclude './scripts' --exclude './licensing' --exclude '.DS_Store' -cf - .) | (cd "$STAGE/src" && tar -xf -)
(cd "$LS/public" && tar --exclude '.DS_Store' -cf - .) | (cd "$STAGE/public" && tar -xf -)
cp "$LS/package.json" "$STAGE/package.json"
cp "$HERE/nodejs/android-boot.mjs" "$STAGE/android-boot.mjs"
# Dates / time zones / number format / sorting for the engine without ICU + the world time-zone rules.
cp "$HERE/nodejs/intl-lite.mjs" "$STAGE/intl-lite.mjs"
(cd "$TMP" && npm pack "moment-timezone@$TZDATA_VERSION" --silent >/dev/null && mkdir -p tz && tar xzf moment-timezone-*.tgz -C tz)
cp "$TMP/tz/package/data/packed/latest.json" "$STAGE/tzdata.json"
# Database: better-sqlite3 API on WASM SQLite (no native module can load on Android).
cp -R "$HERE/nodejs/better-sqlite3" "$STAGE/node_modules/better-sqlite3"
(cd "$TMP" && npm pack "node-sqlite3-wasm@$SQLITE_WASM_VERSION" --silent >/dev/null && mkdir -p wasm && tar xzf node-sqlite3-wasm-*.tgz -C wasm)
cp -R "$TMP/wasm/package" "$STAGE/node_modules/node-sqlite3-wasm"

echo "3/3  Packing into the app"
mkdir -p "$APP/src/main/assets"
rm -f "$APP/src/main/assets/nodejs-project.zip"
(cd "$STAGE" && zip -qr -X "$APP/src/main/assets/nodejs-project.zip" .)
ls -lh "$APP/src/main/assets/nodejs-project.zip" | awk '{print "     nodejs-project.zip " $5}'
echo "Done. Open $HERE/app-project in Android Studio and press Run."
