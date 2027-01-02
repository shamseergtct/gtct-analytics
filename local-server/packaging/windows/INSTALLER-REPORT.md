# Plug & Play Windows Installer — Report

## Rollback point
- Commit: `8d66b47` / tag `windows-pilot-bat-rollback`

## Approach
Bundled Node 24 + NSIS (not Electron). Existing Node backend, SQLite, browser UI unchanged in architecture. TEST guards preserved.

## Artifacts
See `dist/GTCT-Restaurant-POS-Setup-0.1.57.exe` after build (from `1293a47`).

Includes:
- Orders: Payment filter (tick one or more): Unpaid, Partial, Credit, Cash, Bank and each bank account, Multiple, Advance used, Void; split bills show under each way; totals line. Works on List and Board.
- Orders board: searching finds finished bills even with Hide finished on. Dine in has a Served button (served + paid = Done, served + unpaid = Ready until paid).
- Caller: Caller number + Recent calls open as a floating window (drag, Esc/outside closes); ✕ removes a line from Recent calls; one Select button puts the customer on the cart and the order type is asked at Review & Send.
- Bill: the order note can have several lines (300 max); the bill prints a bold "!!! DELIVERY NOTE !!!" heading with the note in normal font. VAT lines fixed: Net = Total − VAT (a taxable delivery charge's net part included), also on reprints of older bills.
- Review: All items full-screen view (quantity, edit, remove), order note collapsed to one line, print switches side by side; totals box shows Net and included VAT under the total.
- Payment: customer pays more by bank and gets change in cash (or the reverse) with a required note; change lines on the receipt (migration 093).
- Menu Setup → Kitchen Instructions: arrange the order (drag or up/down, Sort A–Z) and add an icon per option (picker, Suggest icons) for What change?, More of what? and Quick notes (migration 094). "Extras" renamed "Add-ons".
- Menu: Open in new window (Sales / Orders / Reports / Prep) on the PC.
- First-run setup can restore a GTCT backup file on a new PC. Cloud backup stays off in this build (no backup key).
- Migrations 093 and 094 apply automatically on first start; nothing existing changes.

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
