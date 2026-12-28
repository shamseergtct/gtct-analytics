# GTCT POS — Android tablet (feasibility test)

The same POS server that runs on the shop PC, running **inside an Android app**:

- **Engine:** nodejs-mobile (Node.js 18 LTS built for Android). The PC uses Node 24; the POS code runs on both.
- **Database:** SQLite compiled to WebAssembly (`node-sqlite3-wasm`) behind a small `better-sqlite3`
  compatible layer (`nodejs/better-sqlite3/`). Android apps cannot load the PC's native SQLite module.
- **Dates / time zones:** the Android engine has no ICU (no `Intl`). `nodejs/intl-lite.mjs` adds the date, time-zone,
  number-format and sorting features the POS uses, with the world time-zone rules (tz 2026f, fetched by prepare.sh).
  Checked against real ICU: 91,532 / 91,532 identical (12 zones, 4 years, summer-time switch days).
- **Screens:** the normal POS pages in a full-screen WebView on `http://127.0.0.1:8787`.
- **Always on:** a foreground service with a permanent notification ("GTCT POS is running") and a CPU wake lock,
  so orders, kitchen tickets and printing keep working with the screen off.
- **Data:** in the app's private folder (`files/pos-data`, backups in `files/pos-data-backups`). An app update replaces
  the program files only; the shop data stays.

TEST only: `GTCT_OPERATING_MODE=TEST`, cloud sync OFF, loopback only (other devices cannot connect yet).

## Checked on the server side (before any tablet)

All 80 POS acceptance tests pass on Node 18 + the WASM database (same result as the PC). Includes cash / bank
payments, two payments at the same moment, kitchen + bill printing to a network printer (port 9100), backups
and restore. Saving one order (5 lines) takes about 0.6 ms on the server here (PC: 0.02 ms); a tablet will be slower but
far below what anyone can notice.

## Build and run (Mac)

1. Install **Android Studio** (free): https://developer.android.com/studio
   In Android Studio → Settings → Android SDK → SDK Tools, tick **NDK (Side by side)** and **CMake**.
2. Prepare the app (downloads the Node engine from npm and packs the POS server):
   ```bash
   cd ~/gtct-analytics
   bash local-server/packaging/android/scripts/prepare.sh
   ```
   Run it again after any change in `local-server/src` or `local-server/public`.
3. Android Studio → **Open** → `local-server/packaging/android/app-project`. Let it finish "Gradle sync"
   (first time it downloads Gradle and the Android build tools).
4. Run on:
   - **a real tablet** (best): Settings → About → tap *Build number* 7× → Developer options → **USB debugging** ON,
     connect by USB, pick it in the device list, press ▶ Run; or
   - **the emulator**: Device Manager → create a *Pixel Tablet* (Android 14) → ▶ Run.
5. Logs: Android Studio → **Logcat**, filter `GTCT-POS`.

## Test checklist

1. First start shows "Starting the POS…", then the login / first-run setup page.
2. First-run setup: shop, BHD, admin.
3. Take an order, pay cash.
4. Printer: Printer Settings → a **network** printer with the printer's IP and port 9100 → print a test, then a bill
   and a kitchen ticket.
5. Swipe the app away from recent apps → the notification stays and printing still works → open the app again: same data.
6. Restart the tablet → open the app → the earlier orders are still there.
7. Screen off for 10 minutes → screen on → POS still answers at once.

## Not in this test (next steps)

- Other phones / tablets joining the main tablet over Wi-Fi.
- Backups to the cloud / Google Drive, cloud sync to Analytics.
- Camera button for bill photos straight to Documents.
- App icon, Play Store / direct-install release, signing.
