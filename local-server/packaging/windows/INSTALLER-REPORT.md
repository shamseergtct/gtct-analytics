# Plug & Play Windows Installer — Report

## Rollback point
- Commit: `8d66b47` / tag `windows-pilot-bat-rollback`

## Approach
Bundled Node 24 + NSIS (not Electron). Existing Node backend, SQLite, browser UI unchanged in architecture. TEST guards preserved.

## Artifacts
See `dist/GTCT-Restaurant-POS-Setup-0.1.49.exe` after build (from `34b10f6`).

Includes:
- Day file sends the items sold to the office (for recipes and the usage check)
- Phone: Shop Settings and Menu Setup fit the screen (tabs scroll); Orders invoice numbers are easier to tap
- Phone: remove an item from the order ("−" at 1 with Undo, cart with bin and Clear, Remove in Edit)
- Phone: Reports, Rider Cash and the top bar fit the screen
- Closing / opening count: the Locker is not counted every time (worked out from transfers; can still be entered)
- Transfer: reserve bank accounts in From and To
- Quick payout: a purchase needs the bill photo and the supplier; salary needs the staff member and month
- Payouts list with dates; payouts can be edited while the shift is open; office alerts can be hidden
- Transfer from any account to any account
- Money → Pay out: pay supplier dues (list from the office), staff salary or advance, fixed bills
- Fixed bills (rent, electricity…) with a reminder when one is due
- Pay a supplier not on the office's list (office adds it to Parties)
- Reports: opening and balance for each bank account
- Reports: Cash accounts (drawer, locker, petty) with opening, in, out and balance
- Menu shows the same full list on every page, by login role
- Reports: opening & closing amounts per shift
- Receipts with many bills stay on screen
- Money → Transfer between drawer, locker, petty cash and banks
- Money → Opening amounts (check the shift's opening any time)
- Money menu: quick payouts, closing count / opening amounts, office sync and alerts
- Kitchen ticket fixes after edits; payment totals after edits; daily report adds up
- Safer start-up (a second copy never calls the cloud)
- POS documents, customer opening balances, floating bill, shop-paid review
- Print queue hardening and day-close sync improvements
- Lighter POS–cloud delivery bridge (inbox signal + caches)
- Credit customer pick; sales screen remembers last category
- Day-close summary / files / Fill from POS / weekly encrypted backup
- Customer advance payments, Remember me, Main PC or Second PC installer choice
- Prior rider-request alerts, delivered payment, reports PIN, call-back tools

## First-run
Launcher opens `/setup.html` when no Admin exists. Collects shop, BHD, Admin (no default password), backup folder. Printers via existing `/settings.html` after sign-in.

## Upgrade / uninstall
Program files replaced/removed. `%LOCALAPPDATA%\GTCT\RestaurantPilot` and backups **preserved**. Installer never resets an existing DB.

## Compatibility verification
| Item | Status |
|---|---|
| Setup EXE produced (PE) on macOS | Built by packager host |
| win-x64 + win-arm64 Node bundled | Staged in payload |
| better-sqlite3 `win32-x64` + `win32-arm64` prebuilds present | Staged |
| Launcher EXE x64 + arm64 cross-compiled | Built with Go |
| Run on Windows x64 hardware | **Not verified in this session** |
| Run on Windows 11 ARM64 (UTM) | **Not verified in this session** |

## Remaining pilot / production limits
- Still TEST-only; PRODUCTION HTTP server not implemented
- Physical print default OFF; auto-print requires authorization
- WINDOWS_SPOOLER not wired; use NETWORK_TCP / MJ330_RASTER
- Windows runtime verification pending on real/UTM Windows
- Not live-ready for unrestricted production billing
