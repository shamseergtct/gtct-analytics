# GTCT Restaurant Pilot - USB Caller ID modem agent (Conexant CX93010).
# Opens the modem COM port, enables CID (AT+GCI=B5 then AT+VCID=1), POSTs
# ringing numbers to http://127.0.0.1:8787/v1/caller-id/incoming.
#
# CX93010 tip: set country B5 BEFORE enabling VCID.
#
# Examples:
#   .\caller-id-modem.ps1
#   .\caller-id-modem.ps1 -ComPort COM3
#   .\caller-id-modem.ps1 -Diagnose
#   .\caller-id-modem.ps1 -TestPost -Phone 3450414

param(
  [string]$ComPort = "",
  [string]$PosUrl = "http://127.0.0.1:8787",
  [string]$CountryCode = "",
  [int]$BaudRate = 115200,
  [string]$Phone = "",
  [switch]$TestPost,
  [switch]$Diagnose,
  [switch]$InstallTask,
  [switch]$StopAll,
  [switch]$UninstallTask
)

$ErrorActionPreference = "Continue"
$TaskName = "GTCT Restaurant Caller ID Modem"
$ConfigDir = Join-Path $env:LOCALAPPDATA "GTCT\RestaurantPilot"
$ConfigPath = Join-Path $ConfigDir "caller-id.json"
$LogDir = Join-Path $ConfigDir "logs"
$LogPath = Join-Path $LogDir "caller-id-modem.log"
$StatusPath = Join-Path $ConfigDir "caller-id-status.txt"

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

function Write-Status([string]$msg) {
  try {
    Ensure-Dir $ConfigDir
    Set-Content -LiteralPath $StatusPath -Value ("$(Get-Date -Format o)`r`n$msg") -Encoding ASCII
  } catch {}
}

function Test-ComPortName([string]$name) {
  return [bool]($name -match '^(?i)COM[0-9]+$')
}

function Add-ComCandidate($list, [string]$com, [string]$why) {
  if (-not (Test-ComPortName $com)) { return }
  $key = $com.ToUpperInvariant()
  if ($list.Contains($key)) { return }
  [void]$list.Add($key)
  Write-AgentLog ("COM candidate " + $key + " (" + $why + ")")
}

function Find-ModemComPorts {
  # Always return a real array (PowerShell unwraps single-item return values).
  $found = New-Object System.Collections.Generic.List[string]

  try {
    Get-CimInstance -ClassName Win32_POTSModem -ErrorAction SilentlyContinue | ForEach-Object {
      $name = [string]$_.Name
      $att = [string]$_.AttachedTo
      Write-AgentLog ("POTSModem: " + $name + " AttachedTo=" + $att)
      if ($att -match '(?i)(COM[0-9]+)') {
        Add-ComCandidate $found $Matches[1] ("POTSModem " + $name)
      }
    }
  } catch {}

  try {
    Get-CimInstance -ClassName Win32_PnPEntity -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match '(?i)(Conexant|CX930|Modem).*\(COM[0-9]+\)|\(COM[0-9]+\).*(Conexant|CX930|Modem)' -or ($_.Name -match '(?i)Conexant|CX930' -and $_.Name -match '(?i)\(COM[0-9]+\)') } |
      ForEach-Object {
        $name = [string]$_.Name
        if ($name -match '(?i)\((COM[0-9]+)\)') {
          Add-ComCandidate $found $Matches[1] ("PnP " + $name)
        }
      }
  } catch {}

  # Broader PnP scan: any device name ending with (COMx) that looks like a modem.
  try {
    Get-CimInstance -ClassName Win32_PnPEntity -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match '(?i)\(COM[0-9]+\)' -and $_.Name -match '(?i)modem|conexant|cx930|softv92' } |
      ForEach-Object {
        $name = [string]$_.Name
        if ($name -match '(?i)\((COM[0-9]+)\)') {
          Add-ComCandidate $found $Matches[1] ("PnP-modem " + $name)
        }
      }
  } catch {}

  try {
    $modemClass = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4D36E96D-E325-11CE-BFC1-08002BE10318}'
    if (Test-Path $modemClass) {
      Get-ChildItem $modemClass -ErrorAction SilentlyContinue | ForEach-Object {
        $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue
        $driver = [string]$p.DriverDesc
        $att = [string]$p.AttachedTo
        if (-not $att) { $att = [string]$p.PortName }
        Write-AgentLog ("Registry modem: " + $driver + " AttachedTo/PortName=" + $att)
        if ($att -match '(?i)(COM[0-9]+)') {
          Add-ComCandidate $found $Matches[1] ("Registry " + $driver)
        }
      }
    }
  } catch {}

  # Callers wrap the result in @(...), so 0/1/many items all become a flat array.
  # (Returning ", @(...)" here made a nested array: the whole list was sent as
  # one "AT+GCI=00 07 09 ..." command and the modem answered ERROR.)
  return $found.ToArray()
}

function Read-Config {
  $cfg = [ordered]@{
    comPort = ""
    posUrl = "http://127.0.0.1:8787"
    baudRate = 115200
    countryCodes = @("97", "B5", "B4", "00", "B3", "98", "A5")
    # Country code that has delivered a real caller number on this line (never rotated away).
    confirmedGci = ""
  }
  if (Test-Path -LiteralPath $ConfigPath) {
    try {
      $raw = Get-Content -LiteralPath $ConfigPath -Raw -ErrorAction Stop | ConvertFrom-Json
      if ($raw.comPort) { $cfg.comPort = [string]$raw.comPort }
      if ($raw.posUrl) { $cfg.posUrl = [string]$raw.posUrl }
      if ($raw.baudRate) { $cfg.baudRate = [int]$raw.baudRate }
      if ($raw.confirmedGci -and ([string]$raw.confirmedGci -match '^[0-9A-Fa-f]{2}$')) {
        $cfg.confirmedGci = ([string]$raw.confirmedGci).ToUpperInvariant()
      }
      if ($raw.countryCodes) {
        $list = @()
        foreach ($c in @($raw.countryCodes)) {
          if ($c) { $list += [string]$c }
        }
        if ($list.Count -gt 0) { $cfg.countryCodes = $list }
      }
    } catch {
      Write-AgentLog "WARN: could not read caller-id.json - using defaults"
    }
  }
  if ($cfg.comPort -and -not (Test-ComPortName $cfg.comPort)) {
    Write-AgentLog ("Ignoring invalid saved comPort '" + $cfg.comPort + "'")
    $cfg.comPort = ""
  } else {
    $cfg.comPort = $cfg.comPort.ToUpperInvariant()
  }
  return $cfg
}

function Save-Config($cfg) {
  Ensure-Dir $ConfigDir
  if ($cfg.comPort -and -not (Test-ComPortName $cfg.comPort)) {
    throw ("Refusing to save invalid comPort: " + $cfg.comPort)
  }
  $obj = [pscustomobject]@{
    comPort = [string]$cfg.comPort
    posUrl = [string]$cfg.posUrl
    baudRate = [int]$cfg.baudRate
    countryCodes = @($cfg.countryCodes)
    confirmedGci = [string]$cfg.confirmedGci
  }
  ($obj | ConvertTo-Json -Depth 4) | Set-Content -LiteralPath $ConfigPath -Encoding ASCII
}

function Wait-PosReady([string]$baseUrl, [int]$seconds = 90) {
  $uri = ($baseUrl.TrimEnd('/')) + "/health"
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    try {
      $h = Invoke-RestMethod -Method Get -Uri $uri -TimeoutSec 3
      if ($h.ok) {
        Write-AgentLog ("POS host ready (" + $uri + ")")
        return $true
      }
    } catch {}
    Start-Sleep -Seconds 2
  }
  Write-AgentLog ("WARN: POS host not reachable at " + $uri + " yet - will keep trying on each call")
  return $false
}

function Post-CallerPhone([string]$baseUrl, [string]$number, [string]$source) {
  $uri = ($baseUrl.TrimEnd('/')) + "/v1/caller-id/incoming"
  $body = @{ phone = $number; source = $source } | ConvertTo-Json -Compress
  return Invoke-RestMethod -Method Post -Uri $uri -ContentType "application/json; charset=utf-8" -Body $body -TimeoutSec 8
}

# Raw caller ID message (AT+VCID=2 / AT+VRID=1): "MESG=80 1A 01 08 ..." hex bytes.
# MDMF (0x80): parameters [type][len][data]; type 0x02 = calling number.
# SDMF (0x04): 8 bytes month/day/hour/minute, then the number.
function Parse-Mesg([string]$text) {
  if (-not $text) { return $null }
  if ($text -notmatch '(?i)MESG\s*=\s*([0-9A-F\s]+)') { return $null }
  $hex = ($Matches[1] -replace '\s', '')
  if ($hex.Length -lt 4) { return $null }
  $bytes = New-Object System.Collections.Generic.List[int]
  for ($i = 0; $i + 1 -lt $hex.Length; $i += 2) {
    [void]$bytes.Add([Convert]::ToInt32($hex.Substring($i, 2), 16))
  }
  $toText = {
    param($from, $count)
    $sb = New-Object System.Text.StringBuilder
    for ($k = $from; $k -lt [Math]::Min($bytes.Count, $from + $count); $k++) {
      [void]$sb.Append([char]$bytes[$k])
    }
    $sb.ToString()
  }
  if ($bytes[0] -eq 0x80 -and $bytes.Count -ge 4) {
    $end = [Math]::Min($bytes.Count, 2 + $bytes[1])
    $i = 2
    while ($i + 1 -lt $end) {
      $type = $bytes[$i]; $len = $bytes[$i + 1]
      if ($type -eq 0x02) {
        $num = (& $toText ($i + 2) $len) -replace '[^\d+]', ''
        if ($num.Length -ge 3) { return $num }
        $raw = & $toText ($i + 2) $len
        if ($raw -match '^[OP]$') { return $raw }
      }
      $i += 2 + $len
    }
  }
  if ($bytes[0] -eq 0x04 -and $bytes.Count -ge 12) {
    $num = (& $toText 10 ($bytes[1] - 8)) -replace '[^\d+]', ''
    if ($num.Length -ge 3) { return $num }
  }
  # Unknown layout: longest run of ASCII digits.
  $all = & $toText 0 $bytes.Count
  $runs = [regex]::Matches($all, '\d{5,20}') | Sort-Object Length -Descending
  if ($runs) { return $runs[0].Value }
  return $null
}

function Parse-Nmbr([string]$text) {
  if (-not $text) { return $null }
  $mesg = Parse-Mesg $text
  if ($mesg) { return $mesg }
  if ($text -match '(?i)NMBR\s*[:=]\s*([\d+#*P]+)') {
    return ($Matches[1] -replace '[^\d+#*]', '')
  }
  if ($text -match '(?i)\+CLIP:\s*"?([\d+#*]+)"?') {
    return $Matches[1]
  }
  if ($text -match '(?i)CALLER\s*(?:ID|NUMBER)?\s*[:=]\s*([\d+#*]+)') {
    return $Matches[1]
  }
  return $null
}

function Send-At($port, [string]$cmd, [int]$waitMs = 500) {
  try { $port.DiscardInBuffer() } catch {}
  try { $port.DiscardOutBuffer() } catch {}
  $port.Write($cmd + "`r")
  Start-Sleep -Milliseconds $waitMs
  $buf = ""
  $idle = 0
  while ($idle -lt 3) {
    try {
      if ($port.BytesToRead -gt 0) {
        $buf += $port.ReadExisting()
        $idle = 0
      } else {
        $idle++
        Start-Sleep -Milliseconds 60
      }
    } catch {
      break
    }
  }
  return $buf
}

# Wait for the modem's final answer (OK / ERROR) instead of a fixed sleep.
# CX93010 can take 1-3 s to switch country (AT+GCI); a short wait made a good
# country look "failed" and the agent skipped to the next one.
function Send-AtWait($port, [string]$cmd, [int]$timeoutMs = 4000) {
  # Keep (never discard) anything already received - it may be the caller's NMBR.
  try { if ($port.BytesToRead -gt 0) { $script:Stash += $port.ReadExisting() } } catch {}
  $port.Write($cmd + "`r")
  $buf = ""
  $deadline = (Get-Date).AddMilliseconds($timeoutMs)
  while ((Get-Date) -lt $deadline) {
    try {
      if ($port.BytesToRead -gt 0) {
        $buf += $port.ReadExisting()
        if ($buf -match '(?i)(^|[\r\n])(OK|ERROR)[\r\n]') { break }
      } else {
        Start-Sleep -Milliseconds 50
      }
    } catch { break }
  }
  # Caller ID lines that arrived together with the answer are kept for the listener.
  if ($buf -match '(?i)NMBR|MESG') { $script:Stash += "`r`n" + $buf + "`r`n" }
  return $buf
}

function Open-ModemPort([string]$com, [int]$baud) {
  if (-not (Test-ComPortName $com)) {
    throw ("Invalid COM port name: '" + $com + "' (expected COMx)")
  }
  $port = New-Object System.IO.Ports.SerialPort $com, $baud, None, 8, One
  $port.Handshake = [System.IO.Ports.Handshake]::RequestToSend
  $port.NewLine = "`r`n"
  $port.ReadTimeout = 1500
  $port.WriteTimeout = 1500
  $port.DtrEnable = $true
  $port.RtsEnable = $true
  $port.Open()
  return $port
}

function Get-PreferredGciOrder([string[]]$configured, [string[]]$supported) {
  # Bahrain first (97), then profiles that usually unlock landline CID on CX93010.
  # Also cover ETSI-FSK (42, 3D) and DTMF (53, 7B) style caller ID countries.
  $priority = @("97", "B5", "B4", "00", "B3", "98", "A5", "42", "3D", "53", "7B", "B2", "A6", "FE")
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($c in @($configured + $priority)) {
    if (-not $c) { continue }
    $code = $c.ToUpperInvariant()
    if ($supported.Count -gt 0 -and ($supported -notcontains $code)) { continue }
    if (-not $out.Contains($code)) { [void]$out.Add($code) }
  }
  if ($out.Count -eq 0 -and $supported.Count -gt 0) {
    foreach ($code in $supported) {
      if (-not $out.Contains($code)) { [void]$out.Add($code) }
    }
  }
  if ($out.Count -eq 0) { [void]$out.Add("B5") }
  return $out.ToArray()
}

function Parse-SupportedGci([string]$gciQuery) {
  $list = New-Object System.Collections.Generic.List[string]
  if (-not $gciQuery) { return @() }
  # Examples: +GCI: (B5,B4,00,97)   or   +GCI: (00 B4 B5)
  $matches_ = [regex]::Matches($gciQuery, '(?i)\b([0-9A-F]{2})\b')
  foreach ($m in $matches_) {
    $code = $m.Groups[1].Value.ToUpperInvariant()
    if (-not $list.Contains($code)) { [void]$list.Add($code) }
  }
  return $list.ToArray()
}

function Set-ModemGciAndVcid($port, [string]$gciCode, [int]$vcidMode = 1) {
  $r = Send-AtWait $port ("AT+GCI=" + $gciCode) 5000
  Write-AgentLog ("AT+GCI=" + $gciCode + " => " + ($r -replace '[\r\n]', ' '))
  if ($r -match '(?i)ERROR' -and $r -notmatch '(?i)OK') {
    return $false
  }
  if ($r -notmatch '(?i)OK') {
    $cur = Send-AtWait $port "AT+GCI?" 2500
    Write-AgentLog ("AT+GCI? (confirm) => " + ($cur -replace '[\r\n]', ' '))
    if ($cur -notmatch ('(?i)' + [regex]::Escape($gciCode))) { return $false }
  }

  $r = Send-AtWait $port ("AT+VCID=" + $vcidMode) 2500
  Write-AgentLog ("AT+VCID=" + $vcidMode + " => " + ($r -replace '[\r\n]', ' '))
  if ($r -notmatch '(?i)OK' -and $vcidMode -eq 1) {
    $r2 = Send-AtWait $port "AT+VCID=2" 2500
    Write-AgentLog ("AT+VCID=2 => " + ($r2 -replace '[\r\n]', ' '))
  }

  [void](Send-AtWait $port "AT#CID=1" 1500)
  [void](Send-AtWait $port "AT-SCID=1" 1500)
  $check = Send-AtWait $port "AT+VCID?" 2000
  Write-AgentLog ("AT+VCID? => " + ($check -replace '[\r\n]', ' '))
  $cur = Send-AtWait $port "AT+GCI?" 2000
  Write-AgentLog ("AT+GCI? => " + ($cur -replace '[\r\n]', ' '))
  return $true
}

function Init-Modem($port, [string[]]$countryCodes) {
  $r = Send-AtWait $port "ATZ" 5000
  Write-AgentLog ("ATZ => " + ($r -replace '[\r\n]', ' '))
  $r = Send-AtWait $port "ATE0" 2000
  Write-AgentLog ("ATE0 => " + ($r -replace '[\r\n]', ' '))
  # Never let the modem answer the shop's calls.
  $r = Send-AtWait $port "ATS0=0" 2000
  Write-AgentLog ("ATS0=0 => " + ($r -replace '[\r\n]', ' '))

  $gciQuery = Send-AtWait $port "AT+GCI=?" 4000
  Write-AgentLog ("AT+GCI=? => " + ($gciQuery -replace '[\r\n]', ' '))
  $supported = @(Parse-SupportedGci $gciQuery)
  if ($supported.Count -gt 0) {
    Write-AgentLog ("Supported GCI: " + ($supported -join ','))
  }

  # Keep the try list short - long lists spam ERROR while testing.
  $codes = @(Get-PreferredGciOrder $countryCodes $supported)
  if ($codes.Count -gt 8) { $codes = $codes[0..7] }
  Write-AgentLog ("GCI try order: " + ($codes -join ','))

  $script:GciCodes = $codes
  $script:GciIndex = 0
  $script:VcidMode = 1
  $script:RingsWithoutNmbr = 0
  $script:ActiveGci = ""
  $script:LastRingAt = [datetime]::MinValue
  $script:PendingGciRotate = $false
  $script:VridTriedForCall = $false

  $gciOk = $false
  for ($i = 0; $i -lt $codes.Count; $i++) {
    if (Set-ModemGciAndVcid $port $codes[$i] 1) {
      $script:GciIndex = $i
      $script:ActiveGci = $codes[$i]
      $gciOk = $true
      break
    }
  }
  if (-not $gciOk) {
    Write-AgentLog "WARN: no AT+GCI accepted - enabling VCID on modem default country"
    [void](Send-AtWait $port "AT+VCID=1" 2500)
    $cur = Send-AtWait $port "AT+GCI?" 2000
    Write-AgentLog ("Default AT+GCI? => " + ($cur -replace '[\r\n]', ' '))
    if ($cur -match '(?i)\+GCI:\s*([0-9A-F]{2})') {
      $script:ActiveGci = $Matches[1].ToUpperInvariant()
    }
  } else {
    Write-AgentLog ("Active GCI=" + $script:ActiveGci + " - after missed CID, waits for call to end before switching country")
  }
}

function Rotate-ModemCidProfile($port) {
  if ($script:GciConfirmed) {
    # This country already gave real numbers: a call without one (withheld,
    # no caller ID) must not move us off the working setting.
    $script:PendingGciRotate = $false
    $script:RingsWithoutNmbr = 0
    Write-AgentLog ("Call had no number - keeping confirmed GCI=" + $script:ActiveGci)
    return
  }
  if (-not $script:GciCodes -or $script:GciCodes.Count -eq 0) { return }
  $next = $script:GciIndex + 1
  if ($next -ge $script:GciCodes.Count) {
    $script:VcidMode = if ($script:VcidMode -eq 1) { 2 } else { 1 }
    $next = 0
    Write-AgentLog ("Restarting GCI list with VCID=" + $script:VcidMode)
  }
  $code = $script:GciCodes[$next]
  Write-AgentLog ("Call ended with no NMBR - switching GCI to " + $code + " (then call again)")
  if (Set-ModemGciAndVcid $port $code $script:VcidMode) {
    $script:GciIndex = $next
    $script:ActiveGci = $code
    $script:RingsWithoutNmbr = 0
    $script:PendingGciRotate = $false
    $script:VridTriedForCall = $false
    Write-Status ("LISTENING on GCI=" + $code + " VCID=" + $script:VcidMode + " - call again")
  } else {
    Write-AgentLog ("GCI " + $code + " rejected - will try next after another call")
    $script:GciIndex = $next
    $script:PendingGciRotate = $false
    $script:RingsWithoutNmbr = 0
  }
}

# Conexant often buffers CID; fetch it with AT+VRID after RING (do not rotate mid-ring).
function Query-Vrid($port) {
  $all = ""
  foreach ($mode in @("0", "1")) {
    $r = Send-AtWait $port ("AT+VRID=" + $mode) 3000
    Write-AgentLog ("AT+VRID=" + $mode + " => " + ($r -replace '[\r\n]', ' '))
    $all += "`n" + $r
  }
  return $all
}

function Resolve-ComPort([string]$preferred) {
  if (Test-ComPortName $preferred) {
    return $preferred.ToUpperInvariant()
  }
  $ports = @(Find-ModemComPorts)
  if ($ports.Count -ge 1) {
    return [string]$ports[0]
  }
  return ""
}

if ($StopAll) {
  # Installer/uninstaller: stop every running copy of this listener.
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -like '*caller-id-modem.ps1*' -and $_.ProcessId -ne $PID } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  exit 0
}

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
  Start-Process powershell.exe -ArgumentList @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $scriptPath
  ) -WindowStyle Minimized
  exit 0
}

Ensure-Dir $ConfigDir
Ensure-Dir $LogDir
$cfg = Read-Config

if (-not $TestPost -and -not $Diagnose) {
  $created = $false
  $script:AgentMutex = New-Object System.Threading.Mutex($true, "Global\GTCTRestaurantCallerIdModem", [ref]$created)
  if (-not $created) {
    Write-AgentLog "Caller ID listener is already running (started by the POS) - this copy exits."
    Write-Host "Caller ID already running in the background. See the log:"
    Write-Host "  $LogPath"
    exit 0
  }
}

if ($ComPort) {
  if (-not (Test-ComPortName $ComPort)) {
    throw ("Invalid -ComPort '" + $ComPort + "'. Use like COM3")
  }
  $cfg.comPort = $ComPort.ToUpperInvariant()
}
if ($PosUrl) { $cfg.posUrl = $PosUrl.TrimEnd('/') }
if ($BaudRate -gt 0) { $cfg.baudRate = $BaudRate }
if ($CountryCode) {
  $cfg.countryCodes = @($CountryCode) + @($cfg.countryCodes | Where-Object { $_ -ne $CountryCode })
}

if ($TestPost) {
  if (-not $Phone) { throw "Use -TestPost with -Phone <number>" }
  Write-AgentLog ("Test POST " + $cfg.posUrl + " phone=" + $Phone)
  $r = Post-CallerPhone $cfg.posUrl $Phone "usb-modem-test"
  Write-AgentLog ("OK matched=" + [bool]$r.customer + " phone=" + $r.call.phone)
  Write-Host ""
  Write-Host "If Sales shows this number, POS link is OK. Modem listen is separate."
  exit 0
}

if ($Diagnose) {
  Write-Host "=== GTCT Caller ID diagnose ==="
  Write-Host "Config: $ConfigPath"
  Write-Host "Log:    $LogPath"
  Write-Host "Status: $StatusPath"
  Write-Host ""
  $ports = @(Find-ModemComPorts)
  Write-Host ("Modem COM candidates: " + ($(if ($ports.Count) { $ports -join ', ' } else { '(none)' })))
  try {
    $allCom = @([System.IO.Ports.SerialPort]::GetPortNames())
    Write-Host ("All serial ports: " + ($(if ($allCom.Count) { $allCom -join ', ' } else { '(none)' })))
  } catch {}
  Write-Host ("Saved comPort: " + ($(if ($cfg.comPort) { $cfg.comPort } else { '(empty/invalid cleared)' })))
  Write-Host ""
  try {
    $h = Invoke-RestMethod -Method Get -Uri (($cfg.posUrl.TrimEnd('/')) + "/health") -TimeoutSec 3
    Write-Host ("POS health: OK (loopback=" + $h.loopback + ")")
  } catch {
    Write-Host "POS health: FAIL - start GTCT Restaurant Pilot host first"
  }
  Write-Host ""
  Write-Host "Next: leave the listener window open, then ring the landline."
  exit 0
}

$cfg.comPort = Resolve-ComPort $cfg.comPort
if ($cfg.comPort) {
  Write-AgentLog ("Using modem port " + $cfg.comPort)
  Save-Config $cfg
} else {
  Write-Status "WAITING: no COM modem found. Plug in Conexant USB CX93010."
  Write-AgentLog "No COM modem found yet - retrying every 5s. Check Device Manager Modems."
}

[void](Wait-PosReady $cfg.posUrl 60)

Write-AgentLog ("POS " + $cfg.posUrl + "  modem " + $cfg.comPort + " @" + $cfg.baudRate + "  GCI=" + ($cfg.countryCodes -join ','))
Write-AgentLog "Listening. Call the shop landline - watch for NMBR / Posted lines."
Write-Status ("STARTING on " + $cfg.comPort)

function Handle-CallerNumber([string]$nmbr) {
  if (-not $nmbr) { return $false }
  $script:LastNmbrAt = Get-Date
  if ($nmbr -match '(?i)^(O|P|PRIVATE|WITHHELD|UNKNOWN)$') {
    Write-AgentLog "Private/unknown caller - skipped"
    return $false
  }
  $script:RingsWithoutNmbr = 0
  $script:PendingGciRotate = $false
  # Number found for this call: no more AT queries while it keeps ringing.
  $script:VridTriedForCall = $true
  $now = Get-Date
  # The modem sends caller ID once per call, so every NMBR is a call - even the
  # same number calling straight back. Only an echo of the same burst
  # (same number within 5 s, e.g. also seen in an AT answer) is skipped.
  if ($nmbr -eq $script:LastPhone -and ($now - $script:LastPhoneAt).TotalSeconds -lt 5) {
    Write-AgentLog ("Debounced duplicate " + $nmbr)
    return $true
  }
  $script:LastPhone = $nmbr
  $script:LastPhoneAt = $now
  $script:PostedThisCall = $true
  try {
    $r = Post-CallerPhone $cfg.posUrl $nmbr "usb-modem"
    $who = if ($r.customer -and $r.customer.name) { $r.customer.name } else { "unknown" }
    Write-Status ("LAST CALL " + $nmbr + " (" + $who + ") GCI=" + $script:ActiveGci)
    Write-AgentLog ("Posted " + $nmbr + " -> Sales (" + $who + ") GCI=" + $script:ActiveGci)
    if ($script:ActiveGci) {
      $cfg.countryCodes = @($script:ActiveGci) + @($cfg.countryCodes | Where-Object { $_ -ne $script:ActiveGci })
      $cfg.confirmedGci = $script:ActiveGci
      $script:GciConfirmed = $true
      Save-Config $cfg
    }
  } catch {
    Write-AgentLog ("POST failed: " + $_.Exception.Message + " - is GTCT host running?")
    Write-Status "POST FAILED - start GTCT Restaurant Pilot host"
  }
  return $true
}

$port = $null
$buffer = ""
$script:LastPhone = ""
$script:LastPhoneAt = [datetime]::MinValue
$script:LastRingAt = [datetime]::MinValue
$script:LastNmbrAt = [datetime]::MinValue
$script:PendingGciRotate = $false
$script:VridTriedForCall = $false
$script:RingsWithoutNmbr = 0
$script:GciConfirmed = $false
$script:PostedThisCall = $false
$script:Stash = ""
# Modem health: every few minutes while no call is ringing, check that the modem
# still answers "AT". A modem that went quiet (USB sleep, stuck) is reopened and
# set up again here - no PC restart needed.
$script:LastHealthAt = Get-Date
$HealthEveryMin = 5

while ($true) {
  try {
    if (-not (Test-ComPortName $cfg.comPort)) {
      $cfg.comPort = Resolve-ComPort ""
      if (Test-ComPortName $cfg.comPort) {
        Save-Config $cfg
        Write-AgentLog ("Found modem port " + $cfg.comPort)
      } else {
        Write-Status "WAITING: plug in Conexant USB modem"
        Start-Sleep -Seconds 5
        continue
      }
    }

    if (-not $port -or -not $port.IsOpen) {
      try {
        if ($port) { try { $port.Dispose() } catch {} }
        $port = Open-ModemPort $cfg.comPort $cfg.baudRate
        $initCodes = @($cfg.countryCodes)
        if ($cfg.confirmedGci) {
          $initCodes = @($cfg.confirmedGci) + @($initCodes | Where-Object { $_ -ne $cfg.confirmedGci })
        }
        Init-Modem $port $initCodes
        $script:GciConfirmed = [bool]($cfg.confirmedGci -and $script:ActiveGci -eq $cfg.confirmedGci)
        if ($script:GciConfirmed) { Write-AgentLog ("Using confirmed GCI=" + $script:ActiveGci + " (worked before on this line)") }
        Write-Status ("LISTENING on " + $cfg.comPort + " GCI=" + $script:ActiveGci + " - ring the landline")
        Write-AgentLog ("Listening for Caller ID on " + $cfg.comPort + ".")
        $buffer = ""
      } catch {
        Write-Status ("COM BUSY/ERROR on " + $cfg.comPort + " - " + $_.Exception.Message)
        Write-AgentLog ("Cannot open " + $cfg.comPort + " - " + $_.Exception.Message)
        Write-AgentLog ("Fix: Device Manager > Modems > Conexant > note COMx, then set comPort in " + $ConfigPath)
        if ($_.Exception.Message -match 'does not start with COM|Invalid COM') {
          $cfg.comPort = ""
          try { Save-Config $cfg } catch {}
        }
        Start-Sleep -Seconds 5
        continue
      }
    }

    # After the call ends (no RING for 20s - RING repeats ~every 10s) and we never
    # got NMBR, switch country once.
    if (
      $script:PendingGciRotate -and
      $script:LastRingAt -ne [datetime]::MinValue -and
      ((Get-Date) - $script:LastRingAt).TotalSeconds -ge 20
    ) {
      Rotate-ModemCidProfile $port
    }

    if (
      ((Get-Date) - $script:LastHealthAt).TotalMinutes -ge $HealthEveryMin -and
      ($script:LastRingAt -eq [datetime]::MinValue -or ((Get-Date) - $script:LastRingAt).TotalSeconds -ge 60) -and
      $port.BytesToRead -eq 0
    ) {
      $script:LastHealthAt = Get-Date
      $hc = Send-AtWait $port "AT" 2500
      if ($hc -notmatch '(?i)OK') {
        Write-AgentLog "Modem did not answer the health check - reconnecting it"
        Write-Status ("RECONNECTING modem on " + $cfg.comPort)
        throw "Modem not answering"
      }
    }

    if ($script:Stash) {
      $buffer += $script:Stash
      $script:Stash = ""
    }
    if ($port.BytesToRead -gt 0 -or $buffer -match '[\r\n]') {
      $chunk = if ($port.BytesToRead -gt 0) { $port.ReadExisting() } else { "" }
      $buffer += $chunk
      while ($buffer -match '[\r\n]') {
        $parts = $buffer -split '[\r\n]+', 2
        $line = $parts[0]
        $buffer = if ($parts.Count -gt 1) { $parts[1] } else { "" }
        if (-not $line) { continue }
        # Empty caller-ID frames ("MESG = 0000") come in floods on some lines: ignore them.
        if ($line -match '(?i)^\s*MESG\s*=\s*[0\s]*$') { continue }
        if ($line -match '(?i)^\s*OK\s*$') { continue }
        Write-AgentLog ("MODEM " + $line)

        if ($line -match '(?i)^RING$') {
          if ($script:LastRingAt -eq [datetime]::MinValue -or ((Get-Date) - $script:LastRingAt).TotalSeconds -ge 12) {
            # New call.
            $script:RingsWithoutNmbr = 0
            $script:VridTriedForCall = $false
            $script:PostedThisCall = $false
            # Caller ID sent BEFORE the first ring already belongs to this call.
            if ($script:LastNmbrAt -ne [datetime]::MinValue -and ((Get-Date) - $script:LastNmbrAt).TotalSeconds -lt 15) {
              $script:VridTriedForCall = $true
              $script:PostedThisCall = $true
              $script:PendingGciRotate = $false
            }
          }
          $script:LastRingAt = Get-Date
          $script:RingsWithoutNmbr++
          if ($script:PostedThisCall) { continue }   # number already shown for this call
          Write-AgentLog ("RING#" + $script:RingsWithoutNmbr + " GCI=" + $script:ActiveGci)
          # The number normally arrives on its own (NMBR line) right after ring 1 and is
          # posted at once. Only at ring 2, if it still has not come, ask the modem once.
          # Only while still searching for the format: once confirmed, the number
          # always arrives by itself, and AT+VRID could return the PREVIOUS caller
          # (e.g. on a withheld call).
          if (-not $script:GciConfirmed -and -not $script:VridTriedForCall -and $script:RingsWithoutNmbr -ge 2) {
            $script:VridTriedForCall = $true
            $vrid = Query-Vrid $port
            $nmbrV = Parse-Nmbr ($script:Stash + "`n" + $vrid)
            if ($nmbrV) {
              [void](Handle-CallerNumber $nmbrV)
            } else {
              $script:PendingGciRotate = $true
              Write-AgentLog "No NMBR by ring 2 for this call"
            }
          }
          continue
        }

        $nmbr = Parse-Nmbr $line
        if ($nmbr) { [void](Handle-CallerNumber $nmbr) }
      }
    } else {
      Start-Sleep -Milliseconds 150
    }
  } catch {
    Write-AgentLog ("Loop error: " + $_.Exception.Message + " - retry in 3s")
    try { if ($port -and $port.IsOpen) { $port.Close() } } catch {}
    try { if ($port) { $port.Dispose() } } catch {}
    $port = $null
    Start-Sleep -Seconds 3
  }
}
