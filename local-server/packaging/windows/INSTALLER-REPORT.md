# Plug & Play Windows Installer — Report

## Rollback point
- Commit: `8d66b47` / tag `windows-pilot-bat-rollback`

## Approach
Bundled Node 24 + NSIS (not Electron). Existing Node backend, SQLite, browser UI unchanged in architecture. TEST guards preserved.

## Artifacts
See `dist/GTCT-Restaurant-POS-Setup-0.1.56.exe` after build (from `b3885fd`).

Includes:
- Office money-count question can be fixed at the shop (Admin, only for a day the office asked about): ✏ Correct the count (old amounts kept with the reason), ➕ Missing pay out / transfer added into that day (marked "added later"), ✔ Accept difference with type (missing, lost, counting error, extra, other) and reason. The POS answers the office automatically and sends that day again; offline it waits and sends later.
- Adds tables for count corrections, accepted differences and waiting answers, and an "added later" column on pay outs / transfers (migration 092). Applied automatically on first start; nothing existing changes.
- Money is now called Transactions; phone-friendly windows with Save / Cancel always in reach; Quick payout first, with icons.
- Bill photo editor in Send document, Pay out, Quick payout and Transfer: crop by corners and sides, rotate, retake, delete, Original / Clear / B&W filters, smaller files.
- Caller ID: one card per caller when landline, mobile and WhatsApp ring together (+N more), Recent calls list (last 20) with order / no order.
- Caller ID from the shop's Android phone (GTCT Calls app): Shop Settings → Currency & Regional → Caller ID from phones → Add phone (6-digit code). The POS opens Wi-Fi port 8790 (and 8791 for finding the POS) only after a phone is paired or a code is waiting; Windows may ask once to allow it in the firewall.
- First-run setup: currency list with decimals (and "Other" code).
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
