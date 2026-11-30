@echo off
setlocal
set "PS1=%~dp0caller-id-modem.ps1"
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

echo.
echo GTCT Caller ID modem agent
echo ==========================
echo Uses the USB landline modem (Conexant) and sends numbers to this PC's POS.
echo Close any OTHER Caller ID program that uses the same modem first.
echo Leave this window open while taking phone orders.
echo.
echo Optional: to auto-start at logon, run:
echo   powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" -InstallTask
echo.

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PS1%"
set "EC=%ERRORLEVEL%"
echo.
if not "%EC%"=="0" (
  echo Caller ID agent stopped with error %EC%.
  echo Check Device Manager for the Conexant COM port, then edit:
  echo   %%LOCALAPPDATA%%\GTCT\RestaurantPilot\caller-id.json
) else (
  echo Caller ID agent stopped.
)
pause
exit /b %EC%
