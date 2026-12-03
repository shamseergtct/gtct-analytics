# GTCT Restaurant Pilot (TEST) - always-on host task.
# Run elevated (installer). Safe to re-run.
#
# Registers "GTCT Restaurant Host" for the signed-in user so the POS server:
#   - starts at logon
#   - is re-started every 5 minutes if it is not running (watchdog; one copy only)
#   - is NOT stopped after 3 days (Windows default task limit removed)
#   - runs on battery / laptop too, and restarts if the task fails
# Falls back to the old schtasks command if PowerShell task APIs are blocked.

param(
  [string]$InstallDir = "",
  [string]$TaskName = "GTCT Restaurant Host"
)

$ErrorActionPreference = "Stop"
$exe = Join-Path $InstallDir "GTCTRestaurantPilot.exe"
$LogDir = Join-Path $env:ProgramData "GTCT\RestaurantPilot"
$LogFile = Join-Path $LogDir "host-task.log"
function Write-Log([string]$msg) {
  Write-Host $msg
  try {
    New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
    Add-Content -LiteralPath $LogFile -Value "$(Get-Date -Format o) $msg"
  } catch {}
}

# The person using this PC (console session), not only the installer account.
$user = $null
try { $user = (Get-CimInstance Win32_ComputerSystem).UserName } catch {}
if (-not $user) { $user = "$env:USERDOMAIN\$env:USERNAME" }

try {
  $action = New-ScheduledTaskAction -Execute $exe -Argument "--host" -WorkingDirectory $InstallDir
  $atLogon = New-ScheduledTaskTrigger -AtLogOn -User $user
  # Watchdog: every 5 minutes, start the host if it is not running.
  $watch = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) `
    -RepetitionInterval (New-TimeSpan -Minutes 5)
  $settings = New-ScheduledTaskSettingsSet `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -DontStopOnIdleEnd `
    -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
    -MultipleInstances IgnoreNew
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($atLogon, $watch) `
    -Settings $settings -Principal $principal -Force | Out-Null
  # A repetition with no end date ("indefinitely") on some Windows builds needs this:
  $t = Get-ScheduledTask -TaskName $TaskName
  foreach ($tr in $t.Triggers) {
    if ($tr.Repetition -and $tr.Repetition.Interval) { $tr.Repetition.Duration = "" }
  }
  Set-ScheduledTask -InputObject $t | Out-Null
  Write-Log "Registered '$TaskName' for $user (logon + 5-min watchdog, no time limit, battery OK, restart on failure)."
  exit 0
} catch {
  Write-Log "PowerShell task registration failed: $($_.Exception.Message). Using schtasks fallback."
  & schtasks.exe /Delete /TN "$TaskName" /F 2>$null | Out-Null
  & schtasks.exe /Create /F /TN "$TaskName" /SC ONLOGON /RL LIMITED /TR "`"$exe`" --host" | Out-Null
  # Watchdog fallback: every 5 minutes (one copy only - the host exits if already running).
  & schtasks.exe /Delete /TN "$TaskName Watchdog" /F 2>$null | Out-Null
  & schtasks.exe /Create /F /TN "$TaskName Watchdog" /SC MINUTE /MO 5 /RL LIMITED /TR "`"$exe`" --host" | Out-Null
  exit 0
}
