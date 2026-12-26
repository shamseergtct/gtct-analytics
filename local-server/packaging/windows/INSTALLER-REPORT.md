# Plug & Play Windows Installer — Report

## Rollback point
- Commit: `8d66b47` / tag `windows-pilot-bat-rollback`

## Approach
Bundled Node 24 + NSIS (not Electron). Existing Node backend, SQLite, browser UI unchanged in architecture. TEST guards preserved.

## Artifacts
See `dist/GTCT-Restaurant-POS-Setup-0.1.55.exe` after build (from `f8059a9`).

Includes:
- Send bill: professional invoice picture and PDF (shop colour header, big TOTAL, green PAID or orange AMOUNT DUE, shop logo when one is uploaded). The printed receipt does not change.
- Shop settings → Receipt → Customer copy: invoice colour (navy by default) and optional invoice title and thank-you line in any local language.
- Adds 3 new shop settings columns (migration 091); applied automatically on first start, nothing existing changes.
- Send bill is also in the order Details window on the Orders board.
- Send bill opens the WhatsApp Desktop app directly on the customer's chat (WhatsApp Web link as a backup).
- Send bill to customer: from Orders (bill details) and right after payment, send the exact cashier receipt on WhatsApp as a picture (copied, paste with Ctrl+V), as a PDF, or as text. Unpaid bills show "Amount due".
- Orders search: find bills by amount (with a dot, e.g. 2.500 or BD 2.5) and by item name; each result shows why it matched.
- Voided bills count as Done on the Orders board, not Pending.
- On-screen keyboard: typing no longer closes the keyboard after each key.
- QR menu: the POS sends a light menu copy with sub-categories a few minutes after any menu change. No costs, recipes or sales.
- Daily database backup on the shop PC (at start-up and every 24 h, keeps the newest 14)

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
