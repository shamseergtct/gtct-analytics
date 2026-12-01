@echo off
setlocal
rem Caller ID now runs hidden inside the GTCT host (no window to keep open).
rem This window only SHOWS what the listener is doing. Closing it is safe.
set "PS1=%~dp0caller-id-modem.ps1"
set "LOG=%LOCALAPPDATA%\GTCT\RestaurantPilot\logs\caller-id-modem.log"
set "STATUS=%LOCALAPPDATA%\GTCT\RestaurantPilot\caller-id-status.txt"

echo.
echo GTCT Caller ID - status
echo =======================
echo Caller ID runs automatically in the background with GTCT Restaurant Pilot.
echo You do NOT need to keep this window open. Closing it is safe.
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS1%" -Diagnose
echo.
if exist "%STATUS%" (
  echo Current status:
  type "%STATUS%"
  echo.
)
echo Live log (call the shop landline to test; press Ctrl+C or close to stop watching):
echo.
if exist "%LOG%" (
  powershell.exe -NoProfile -Command "Get-Content -LiteralPath $env:LOG -Tail 30 -Wait"
) else (
  echo No log yet. Start GTCT Restaurant Pilot first.
  pause
)
