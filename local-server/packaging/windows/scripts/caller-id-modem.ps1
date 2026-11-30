# GTCT Restaurant Pilot — USB Caller ID modem agent (Conexant / Hayes AT).
# Reads NMBR from the COM modem and POSTs to http://127.0.0.1:8787/v1/caller-id/incoming.
#
# Only one program can open the modem COM port. Close any other Caller ID
# software that uses the same USB modem before starting this agent.
#
# Examples:
#   .\caller-id-modem.ps1
#   .\caller-id-modem.ps1 -ComPort COM3
#   .\caller-id-modem.ps1 -TestPost -Phone 3450414
#   .\caller-id-modem.ps1 -InstallTask

param(
  [string]$ComPort = "",
  [string]$PosUrl = "http://127.0.0.1:8787",
  [string]$CountryCode = "",
  [int]$BaudRate = 115200,
  [string]$Phone = "",
  [switch]$TestPost,
  [switch]$InstallTask,
  [switch]$UninstallTask
)

$ErrorActionPreference = "Stop"
$TaskName = "GTCT Restaurant Caller ID Modem"
$ConfigDir = Join-Path $env:LOCALAPPDATA "GTCT\RestaurantPilot"
$ConfigPath = Join-Path $ConfigDir "caller-id.json"
$LogDir = Join-Path $ConfigDir "logs"
$LogPath = Join-Path $LogDir "caller-id-modem.log"

function Ensure-Dir([string]$path) {
  if (-not (Test-Path -LiteralPath $path)) {
    New-Item -ItemType Directory -Path $path -Force | Out-Null
  }
}

function Write-AgentLog([string]$msg) {
  $line = "$(Get-Date -Format o) $msg"
  Write-Host $line
  try {
    Ensure-Dir $LogDir
    Add-Content -LiteralPath $LogPath -Value $line -ErrorAction SilentlyContinue
  } catch {}
}

function Read-Config {
  $cfg = [ordered]@{
    comPort = ""
    posUrl = "http://127.0.0.1:8787"
    baudRate = 115200
    countryCodes = @("B3", "B5", "98", "B4")
  }
  if (Test-Path -LiteralPath $ConfigPath) {
    try {
      $raw = Get-Content -LiteralPath $ConfigPath -Raw -ErrorAction Stop | ConvertFrom-Json
      if ($raw.comPort) { $cfg.comPort = [string]$raw.comPort }
      if ($raw.posUrl) { $cfg.posUrl = [string]$raw.posUrl }
      if ($raw.baudRate) { $cfg.baudRate = [int]$raw.baudRate }
      if ($raw.countryCodes) {
        $list = @()
        foreach ($c in @($raw.countryCodes)) {
          if ($c) { $list += [string]$c }
        }
        if ($list.Count -gt 0) { $cfg.countryCodes = $list }
      }
    } catch {
      Write-AgentLog "WARN: could not read caller-id.json — using defaults"
    }
  }
  return $cfg
}

function Save-Config($cfg) {
  Ensure-Dir $ConfigDir
  $obj = [pscustomobject]@{
    comPort = [string]$cfg.comPort
    posUrl = [string]$cfg.posUrl
    baudRate = [int]$cfg.baudRate
    countryCodes = @($cfg.countryCodes)
  }
  ($obj | ConvertTo-Json -Depth 4) | Set-Content -LiteralPath $ConfigPath -Encoding UTF8
}

function Find-ModemComPorts {
  $found = New-Object System.Collections.Generic.List[string]

  try {
    Get-CimInstance -ClassName Win32_POTSModem -ErrorAction SilentlyContinue | ForEach-Object {
      $att = [string]$_.AttachedTo
      if ($att -match 'COM\d+') {
        $com = $Matches[0].ToUpperInvariant()
        if (-not $found.Contains($com)) { [void]$found.Add($com) }
      }
    }
  } catch {}

  try {
    $ports = [System.IO.Ports.SerialPort]::GetPortNames() | ForEach-Object { $_.ToUpperInvariant() }
    foreach ($p in $ports) {
      if ($p -match '^COM\d+$' -and -not $found.Contains($p)) {
        # Prefer Conexant / USB modem friendly names from PnP when available
        [void]$found.Add($p)
      }
    }
  } catch {}

  try {
    Get-PnpDevice -Class Modem -Status OK -ErrorAction SilentlyContinue | ForEach-Object {
      $name = [string]$_.FriendlyName
      if ($name -match '(Conexant|CX930|USB.*Modem|SoftV92|HSF)') {
        Write-AgentLog "Modem device: $name"
      }
    }
  } catch {}

  return @($found)
}

function Post-CallerPhone([string]$baseUrl, [string]$number, [string]$source) {
  $uri = ($baseUrl.TrimEnd('/')) + "/v1/caller-id/incoming"
  $body = @{ phone = $number; source = $source } | ConvertTo-Json -Compress
  $resp = Invoke-RestMethod -Method Post -Uri $uri -ContentType "application/json; charset=utf-8" -Body $body -TimeoutSec 8
  return $resp
}

function Parse-Nmbr([string]$text) {
  if (-not $text) { return $null }
  # Common Hayes / Conexant formats
  if ($text -match '(?i)NMBR\s*[:=]\s*([0-9+#*]+)') { return $Matches[1] }
  if ($text -match '(?i)\+CLIP:\s*"?([0-9+#*]+)"?') { return $Matches[1] }
  if ($text -match '(?i)CALLER\s*NUMBER\s*[:=]\s*([0-9+#*]+)') { return $Matches[1] }
  return $null
}

function Send-At($port, [string]$cmd, [int]$waitMs = 400) {
  try {
    $port.DiscardInBuffer()
  } catch {}
  $port.Write($cmd + "`r")
  Start-Sleep -Milliseconds $waitMs
  $buf = ""
  try {
    while ($port.BytesToRead -gt 0) {
      $buf += $port.ReadExisting()
      Start-Sleep -Milliseconds 40
    }
  } catch {}
  return $buf
}

function Open-ModemPort([string]$com, [int]$baud) {
  $port = New-Object System.IO.Ports.SerialPort $com, $baud, None, 8, One
  $port.Handshake = [System.IO.Ports.Handshake]::None
  $port.NewLine = "`r"
  $port.ReadTimeout = 800
  $port.WriteTimeout = 800
  $port.DtrEnable = $true
  $port.RtsEnable = $true
  try {
    $port.Open()
  } catch {
    throw "Cannot open $com — another Caller ID / modem program may already be using it. Close that program, then run Start Caller ID Modem again. ($($_.Exception.Message))"
  }
  return $port
}

function Init-Modem($port, [string[]]$countryCodes) {
  $ok = Send-At $port "AT" 500
  Write-AgentLog "AT => $($ok -replace '\r|\n',' ')"
  [void](Send-At $port "ATE0" 300)
  [void](Send-At $port "AT+VCID=1" 400)
  [void](Send-At $port "AT#CID=1" 300)
  [void](Send-At $port "AT+CLIP=1" 300)

  foreach ($code in $countryCodes) {
    if (-not $code) { continue }
    $r = Send-At $port ("AT+GCI=" + $code) 400
    Write-AgentLog "AT+GCI=$code => $($r -replace '\r|\n',' ')"
    [void](Send-At $port "AT+VCID=1" 300)
  }
}

# --- task helpers ---
if ($UninstallTask) {
  schtasks /Delete /TN $TaskName /F 2>$null | Out-Null
  Write-Host "Removed scheduled task: $TaskName"
  exit 0
}

if ($InstallTask) {
  $scriptPath = $MyInvocation.MyCommand.Path
  if (-not $scriptPath) { throw "Cannot resolve script path for scheduled task." }
  $tr = "powershell.exe -NoProfile -WindowStyle Minimized -ExecutionPolicy Bypass -File `"$scriptPath`""
  schtasks /Delete /TN $TaskName /F 2>$null | Out-Null
  schtasks /Create /F /TN $TaskName /SC ONLOGON /RL LIMITED /TR $tr | Out-Null
  Write-Host "Registered scheduled task: $TaskName (runs at logon)"
  Write-Host "Starting agent now..."
  Start-Process powershell.exe -ArgumentList @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $scriptPath
  ) -WindowStyle Minimized
  exit 0
}

Ensure-Dir $ConfigDir
Ensure-Dir $LogDir
$cfg = Read-Config

if ($ComPort) { $cfg.comPort = $ComPort.ToUpperInvariant() }
if ($PosUrl) { $cfg.posUrl = $PosUrl.TrimEnd('/') }
if ($BaudRate -gt 0) { $cfg.baudRate = $BaudRate }
if ($CountryCode) {
  $cfg.countryCodes = @($CountryCode) + @($cfg.countryCodes | Where-Object { $_ -ne $CountryCode })
}

if ($TestPost) {
  if (-not $Phone) { throw "Use -TestPost with -Phone <number>" }
  Write-AgentLog "Test POST $($cfg.posUrl) phone=$Phone"
  $r = Post-CallerPhone $cfg.posUrl $Phone "usb-modem-test"
  Write-AgentLog ("OK matched=" + [bool]$r.customer + " phone=" + $r.call.phone)
  exit 0
}

if (-not $cfg.comPort) {
  $ports = Find-ModemComPorts
  if ($ports.Count -eq 1) {
    $cfg.comPort = $ports[0]
    Write-AgentLog "Auto-selected modem port $($cfg.comPort)"
  } elseif ($ports.Count -gt 1) {
    Write-AgentLog "Multiple COM ports found: $($ports -join ', ')"
    Write-AgentLog "Set comPort in $ConfigPath or pass -ComPort COMx"
    # Prefer a port that looks like a modem attachment if Win32_POTSModem listed any
    $cfg.comPort = $ports[0]
    Write-AgentLog "Trying $($cfg.comPort) first"
  } else {
    throw "No COM modem found. Plug in the Conexant USB modem, check Device Manager, then set comPort in $ConfigPath"
  }
}

Save-Config $cfg
Write-AgentLog "POS $($cfg.posUrl)  modem $($cfg.comPort) @$($cfg.baudRate)  GCI=$($cfg.countryCodes -join ',')"
Write-AgentLog "Close any other Caller ID software using this modem before continuing."

$port = $null
try {
  $port = Open-ModemPort $cfg.comPort $cfg.baudRate
  Init-Modem $port $cfg.countryCodes
  Write-AgentLog "Listening for Caller ID on $($cfg.comPort). Leave this window open (or use Install Task)."

  $buffer = ""
  $lastPhone = ""
  $lastAt = [datetime]::MinValue

  while ($true) {
    try {
      if ($port.BytesToRead -gt 0) {
        $chunk = $port.ReadExisting()
        $buffer += $chunk
        # Process complete lines
        while ($buffer -match "[\r\n]") {
          $parts = $buffer -split "[\r\n]+", 2
          $line = $parts[0]
          $buffer = if ($parts.Count -gt 1) { $parts[1] } else { "" }
          if (-not $line) { continue }
          Write-AgentLog "MODEM $line"
          $nmbr = Parse-Nmbr $line
          if (-not $nmbr) { continue }
          $now = Get-Date
          if ($nmbr -eq $lastPhone -and ($now - $lastAt).TotalSeconds -lt 8) {
            Write-AgentLog "Debounced duplicate $nmbr"
            continue
          }
          $lastPhone = $nmbr
          $lastAt = $now
          try {
            $r = Post-CallerPhone $cfg.posUrl $nmbr "usb-modem"
            $who = if ($r.customer -and $r.customer.name) { $r.customer.name } else { "unknown" }
            Write-AgentLog "Posted $nmbr → Sales ($who)"
          } catch {
            Write-AgentLog "POST failed: $($_.Exception.Message) — is GTCT Restaurant Pilot host running?"
          }
        }
      } else {
        Start-Sleep -Milliseconds 200
      }
    } catch {
      Write-AgentLog "Read error: $($_.Exception.Message) — reopening in 3s"
      try { if ($port -and $port.IsOpen) { $port.Close() } } catch {}
      Start-Sleep -Seconds 3
      try {
        $port = Open-ModemPort $cfg.comPort $cfg.baudRate
        Init-Modem $port $cfg.countryCodes
      } catch {
        Write-AgentLog "Reopen failed: $($_.Exception.Message)"
        Start-Sleep -Seconds 5
      }
    }
  }
} finally {
  try { if ($port -and $port.IsOpen) { $port.Close() } } catch {}
  try { if ($port) { $port.Dispose() } } catch {}
}
