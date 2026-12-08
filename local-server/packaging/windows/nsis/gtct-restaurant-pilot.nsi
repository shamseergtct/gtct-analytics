; GTCT Restaurant POS — multi-architecture Windows installer
; Bundled Node runtimes for win-x64 and win-arm64. Selects matching launcher EXE.
; Registers always-on Host Scheduled Task (LAN HTTPS) at user logon.
; Does NOT enable PRODUCTION mode.
; Does NOT touch %LOCALAPPDATA%\GTCT\RestaurantPilot on uninstall/upgrade.

Unicode true
RequestExecutionLevel admin
SetCompressor /SOLID lzma

!define PRODUCT_NAME "GTCT Restaurant POS"
!define PRODUCT_NAME_FULL "GTCT Restaurant POS"
!define PRODUCT_PUBLISHER "GTCT"
!define PRODUCT_VERSION "0.1.39"
!define PRODUCT_DIR_REGKEY "Software\Microsoft\Windows\CurrentVersion\App Paths\GTCTRestaurantPilot.exe"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\GTCTRestaurantPilot"
!define HOST_TASK_NAME "GTCT Restaurant Host"
!define LAN_TASK_NAME "GTCT Restaurant LAN Prepare"
!define CALLER_ID_TASK_NAME "GTCT Restaurant Caller ID Modem"
!define TERMINAL_TASK_NAME "GTCT Restaurant Terminal"

!include "MUI2.nsh"
!include "x64.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "nsDialogs.nsh"

; "main" = this PC keeps the POS and its data (default, unchanged behaviour).
; "terminal" = second PC: finds the main PC on the network by itself.
Var Role
Var RoleMain
Var RoleTerminal

Name "${PRODUCT_NAME_FULL}"
OutFile "..\dist\GTCT-Restaurant-POS-Setup-${PRODUCT_VERSION}.exe"
InstallDir "$PROGRAMFILES64\GTCT\Restaurant Pilot"
InstallDirRegKey HKLM "${PRODUCT_DIR_REGKEY}" ""
ShowInstDetails show
ShowUnInstDetails show

!define MUI_ABORTWARNING
!define MUI_ICON "..\icons\gtct-restaurant.ico"
!define MUI_UNICON "..\icons\gtct-restaurant.ico"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "LICENSE-PILOT.txt"
Page custom RolePage RolePageLeave
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open GTCT Restaurant now"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenAfterInstall
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${If} ${IsNativeARM64}
    StrCpy $R9 "arm64"
  ${ElseIf} ${IsNativeAMD64}
    StrCpy $R9 "x64"
  ${Else}
    MessageBox MB_ICONSTOP "GTCT Restaurant POS requires 64-bit Windows (x64 or ARM64)."
    Abort
  ${EndIf}
  ; Upgrade keeps the role chosen last time.
  ReadRegStr $Role HKLM "${UNINST_KEY}" "InstallRole"
  ${If} $Role != "terminal"
    StrCpy $Role "main"
  ${EndIf}
FunctionEnd

Function RolePage
  !insertmacro MUI_HEADER_TEXT "Which PC is this?" "Choose once. The second PC finds the main PC by itself — no address to type."
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateRadioButton} 0 6u 100% 14u "Main POS PC  (keeps the orders and data — install this on one PC only)"
  Pop $RoleMain
  ${NSD_CreateLabel} 14u 22u 95% 18u "Printers, cash and the database live here. Phones, tablets and other PCs connect to this PC."
  Pop $0
  ${NSD_CreateRadioButton} 0 50u 100% 14u "Second PC (terminal)  — uses the POS from the main PC"
  Pop $RoleTerminal
  ${NSD_CreateLabel} 14u 66u 95% 30u "One desktop icon. It finds the main PC on the shop network automatically, also after a router restart or address change. Nothing to type or scan."
  Pop $0
  ${If} $Role == "terminal"
    ${NSD_Check} $RoleTerminal
  ${Else}
    ${NSD_Check} $RoleMain
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function RolePageLeave
  ${NSD_GetState} $RoleTerminal $0
  ${If} $0 == ${BST_CHECKED}
    ; A PC that already holds POS data is almost certainly the main PC.
    ${If} ${FileExists} "$LOCALAPPDATA\GTCT\RestaurantPilot\gtct-local.sqlite"
      MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "This PC already has GTCT POS data (orders, shifts).$\r$\n$\r$\nChoose 'Second PC' only if the POS has moved to another PC. The data is kept, but this PC will stop running the POS.$\r$\n$\r$\nMake this PC a second PC?" IDYES +2
      Abort
    ${EndIf}
    StrCpy $Role "terminal"
  ${Else}
    StrCpy $Role "main"
  ${EndIf}
FunctionEnd

Function OpenAfterInstall
  ${If} $Role == "terminal"
    Exec '"$INSTDIR\GTCTRestaurantPilot.exe" --terminal'
  ${Else}
    Exec '"$INSTDIR\GTCTRestaurantPilot.exe"'
  ${EndIf}
FunctionEnd

Section "Install" SecInstall
  SetOutPath "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "InstallRole" "$Role"
  ${If} $Role == "terminal"
    Call InstallTerminal
    Goto install_registry
  ${EndIf}
  ; Main PC (again): a previous "second PC" install must not keep running.
  nsExec::ExecToLog 'schtasks /End /TN "${TERMINAL_TASK_NAME}"'
  nsExec::ExecToLog 'schtasks /Delete /TN "${TERMINAL_TASK_NAME}" /F'
  Delete "$DESKTOP\GTCT POS.lnk"
  Delete "$SMPROGRAMS\GTCT\GTCT POS.lnk"

  ; Stop a running host/app before overwriting native modules (better-sqlite3 .node).
  ; The always-on host keeps node.exe + win32-*.node locked during upgrade.
  DetailPrint "Stopping any running GTCT Restaurant POS host..."
  nsExec::ExecToLog 'schtasks /End /TN "${HOST_TASK_NAME}"'
  nsExec::ExecToLog 'taskkill /IM GTCTRestaurantPilot.exe /F'
  nsExec::ExecToLog 'taskkill /IM node.exe /F'
  Sleep 1500

  ; Shared application payload (JS/UI) + both Node runtimes for offline use.
  File /r "..\dist\payload\app"
  File /r "..\dist\payload\runtime"
  File "..\dist\payload\APP-INFO.txt"

  ; Architecture-correct windowed launcher (no BAT / no Terminal required).
  ${If} $R9 == "arm64"
    File /oname=GTCTRestaurantPilot.exe "..\dist\payload\GTCTRestaurantPilot-arm64.exe"
  ${Else}
    File /oname=GTCTRestaurantPilot.exe "..\dist\payload\GTCTRestaurantPilot-x64.exe"
  ${EndIf}

  ; App icon (shortcuts / Add/Remove Programs fallback)
  File /oname=gtct-restaurant.ico "..\icons\gtct-restaurant.ico"
  ; Optional ops TLS helper (host normally generates certs itself)
  File /oname=ensure-lan-cert.ps1 "..\scripts\ensure-lan-cert.ps1"
  File /oname=trust-lan-cert.ps1 "..\scripts\trust-lan-cert.ps1"
  File /oname=Trust-LAN-Certificate.cmd "..\scripts\Trust-LAN-Certificate.cmd"
  File /oname=prepare-lan-access.ps1 "..\scripts\prepare-lan-access.ps1"
  File /oname=register-host-task.ps1 "..\scripts\register-host-task.ps1"
  File /oname=Prepare-LAN-Access.cmd "..\scripts\Prepare-LAN-Access.cmd"
  File /oname=Reset-Staff-Password.cmd "..\scripts\Reset-Staff-Password.cmd"
  File /oname=caller-id-modem.ps1 "..\scripts\caller-id-modem.ps1"
  File /oname=Start-Caller-ID-Modem.cmd "..\scripts\Start-Caller-ID-Modem.cmd"
  File /oname=CALLER-ID.md "..\CALLER-ID.md"

  ; Create empty data/backup folders outside the install directory (never the DB).
  CreateDirectory "$LOCALAPPDATA\GTCT\RestaurantPilot"
  CreateDirectory "$LOCALAPPDATA\GTCT\RestaurantPilot-Backups"
  CreateDirectory "$LOCALAPPDATA\GTCT\RestaurantPilot\tls"
  CreateDirectory "$LOCALAPPDATA\GTCT\RestaurantPilot\logs"
  ; Reserved production path marker — installer never places the pilot DB here.
  CreateDirectory "$LOCALAPPDATA\GTCT\RestaurantProductionServer"

  ; Shortcuts — browser/app mode (no --host). Host starts via Scheduled Task.
  CreateDirectory "$SMPROGRAMS\GTCT"
  CreateShortCut "$SMPROGRAMS\GTCT\Open GTCT Restaurant.lnk" "$INSTDIR\GTCTRestaurantPilot.exe" "" "$INSTDIR\gtct-restaurant.ico" 0
  CreateShortCut "$SMPROGRAMS\GTCT\Reset Staff Password.lnk" "$INSTDIR\Reset-Staff-Password.cmd" "" "$INSTDIR\gtct-restaurant.ico" 0
  CreateShortCut "$SMPROGRAMS\GTCT\Trust LAN Certificate.lnk" "$INSTDIR\Trust-LAN-Certificate.cmd" "" "$INSTDIR\gtct-restaurant.ico" 0
  CreateShortCut "$SMPROGRAMS\GTCT\Prepare LAN Access.lnk" "$INSTDIR\Prepare-LAN-Access.cmd" "" "$INSTDIR\gtct-restaurant.ico" 0
  Delete "$SMPROGRAMS\GTCT\Start Caller ID Modem.lnk"
  CreateShortCut "$SMPROGRAMS\GTCT\Caller ID Status.lnk" "$INSTDIR\Start-Caller-ID-Modem.cmd" "" "$INSTDIR\gtct-restaurant.ico" 0
  ; Renamed from "GTCT Restaurant Pilot": remove the old shortcuts on upgrade.
  Delete "$SMPROGRAMS\GTCT\Uninstall GTCT Restaurant Pilot.lnk"
  Delete "$DESKTOP\GTCT Restaurant Pilot.lnk"
  CreateShortCut "$SMPROGRAMS\GTCT\Uninstall GTCT Restaurant POS.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\gtct-restaurant.ico" 0
  CreateShortCut "$DESKTOP\GTCT Restaurant POS.lnk" "$INSTDIR\GTCTRestaurantPilot.exe" "" "$INSTDIR\gtct-restaurant.ico" 0

  ; Plug & play LAN: firewall rules + GPO fallback (may turn Firewall OFF for TEST).
  DetailPrint "Preparing LAN access for phones/tablets (no manual CMD)..."
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\prepare-lan-access.ps1" -InstallDir "$INSTDIR" -Port 8787'

  ; Permanent LAN: re-apply prepare at every boot as SYSTEM (survives reboot + firewall turned back on).
  DetailPrint "Registering Scheduled Task: ${LAN_TASK_NAME}"
  nsExec::ExecToLog 'schtasks /Delete /TN "${LAN_TASK_NAME}" /F'
  nsExec::ExecToLog 'schtasks /Create /F /TN "${LAN_TASK_NAME}" /SC ONSTART /RU SYSTEM /RL HIGHEST /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"$INSTDIR\prepare-lan-access.ps1\" -InstallDir \"$INSTDIR\" -Port 8787"'

  ; Caller ID: remove the old separate listener (logon task + any running copy).
  ; The host starts the listener itself, hidden - two copies would fight for COM3.
  nsExec::ExecToLog 'schtasks /End /TN "${CALLER_ID_TASK_NAME}"'
  nsExec::ExecToLog 'schtasks /Delete /TN "${CALLER_ID_TASK_NAME}" /F'
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\caller-id-modem.ps1" -StopAll'

  ; Always-on host: at logon + 5-minute watchdog, no 3-day limit, battery OK,
  ; restart on failure (register-host-task.ps1; falls back to schtasks).
  DetailPrint "Registering Scheduled Task: ${HOST_TASK_NAME}"
  nsExec::ExecToLog 'schtasks /Delete /TN "${HOST_TASK_NAME}" /F'
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\register-host-task.ps1" -InstallDir "$INSTDIR" -TaskName "${HOST_TASK_NAME}"'
  ; Start host now so other devices can connect without reboot
  DetailPrint "Starting always-on host..."
  Exec '"$INSTDIR\GTCTRestaurantPilot.exe" --host'

  ; Caller ID: the host now runs the modem listener itself (hidden, one copy).
  ; (Old versions used a separate logon task with a visible window - removed above.)

  install_registry:
  ; Uninstaller / ARP
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${PRODUCT_DIR_REGKEY}" "" "$INSTDIR\GTCTRestaurantPilot.exe"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "${PRODUCT_NAME_FULL}"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\gtct-restaurant.ico"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher" "${PRODUCT_PUBLISHER}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKLM "${UNINST_KEY}" "EstimatedSize" "$0"

  ${If} $Role == "terminal"
    DetailPrint "Second PC installed: desktop icon 'GTCT POS' finds the main PC by itself."
    Return
  ${EndIf}
  DetailPrint "Architecture installed: $R9"
  DetailPrint "Host starts at Windows logon (Scheduled Task)."
  DetailPrint "Tablets: https://<this-pc-lan-ip>:8787/pair.html"
  DetailPrint "Persistent database folder: $LOCALAPPDATA\GTCT\RestaurantPilot"
  DetailPrint "If phone cannot connect later: Start Menu → GTCT → Prepare LAN Access"
  DetailPrint "Caller ID runs hidden inside the host (Start Menu: GTCT > Caller ID Status)."
SectionEnd

Function InstallTerminal
  DetailPrint "Installing as SECOND PC (terminal)..."
  ; This PC no longer runs the POS server (its data folder is never touched).
  nsExec::ExecToLog 'schtasks /End /TN "${HOST_TASK_NAME}"'
  nsExec::ExecToLog 'schtasks /Delete /TN "${HOST_TASK_NAME}" /F'
  nsExec::ExecToLog 'schtasks /Delete /TN "${HOST_TASK_NAME} Watchdog" /F'
  nsExec::ExecToLog 'schtasks /End /TN "${LAN_TASK_NAME}"'
  nsExec::ExecToLog 'schtasks /Delete /TN "${LAN_TASK_NAME}" /F'
  nsExec::ExecToLog 'schtasks /End /TN "${TERMINAL_TASK_NAME}"'
  nsExec::ExecToLog 'taskkill /IM GTCTRestaurantPilot.exe /F'
  Sleep 800

  ${If} $R9 == "arm64"
    File /oname=GTCTRestaurantPilot.exe "..\dist\payload\GTCTRestaurantPilot-arm64.exe"
  ${Else}
    File /oname=GTCTRestaurantPilot.exe "..\dist\payload\GTCTRestaurantPilot-x64.exe"
  ${EndIf}
  File /oname=gtct-restaurant.ico "..\icons\gtct-restaurant.ico"
  File "..\dist\payload\APP-INFO.txt"
  CreateDirectory "$LOCALAPPDATA\GTCT\RestaurantTerminal"

  ; Replies from the main PC (UDP 8790) reach the terminal launcher.
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="GTCT POS Terminal Discovery"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="GTCT POS Terminal Discovery" dir=in action=allow program="$INSTDIR\GTCTRestaurantPilot.exe" protocol=UDP profile=any enable=yes'

  ; Old main-PC shortcuts would start a server here: replace them.
  Delete "$DESKTOP\GTCT Restaurant Pilot.lnk"
  Delete "$DESKTOP\GTCT Restaurant POS.lnk"
  Delete "$SMPROGRAMS\GTCT\Uninstall GTCT Restaurant POS.lnk"
  Delete "$SMPROGRAMS\GTCT\Open GTCT Restaurant.lnk"
  Delete "$SMPROGRAMS\GTCT\Prepare LAN Access.lnk"
  Delete "$SMPROGRAMS\GTCT\Trust LAN Certificate.lnk"
  Delete "$SMPROGRAMS\GTCT\Caller ID Status.lnk"
  Delete "$SMPROGRAMS\GTCT\Reset Staff Password.lnk"
  CreateDirectory "$SMPROGRAMS\GTCT"
  CreateShortCut "$DESKTOP\GTCT POS.lnk" "$INSTDIR\GTCTRestaurantPilot.exe" "--terminal" "$INSTDIR\gtct-restaurant.ico" 0
  CreateShortCut "$SMPROGRAMS\GTCT\GTCT POS.lnk" "$INSTDIR\GTCTRestaurantPilot.exe" "--terminal" "$INSTDIR\gtct-restaurant.ico" 0
  Delete "$SMPROGRAMS\GTCT\Uninstall GTCT Restaurant Pilot.lnk"
  CreateShortCut "$SMPROGRAMS\GTCT\Uninstall GTCT Restaurant POS.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\gtct-restaurant.ico" 0

  ; Start the finder at every Windows logon (no window; the icon opens the browser).
  nsExec::ExecToLog 'schtasks /Delete /TN "${TERMINAL_TASK_NAME}" /F'
  nsExec::ExecToLog 'schtasks /Create /F /TN "${TERMINAL_TASK_NAME}" /SC ONLOGON /RL LIMITED /TR "\"$INSTDIR\GTCTRestaurantPilot.exe\" --terminal --background"'
FunctionEnd

Section "Uninstall"
  ; Stop host / app (best-effort).
  nsExec::ExecToLog 'schtasks /End /TN "${HOST_TASK_NAME}"'
  nsExec::ExecToLog 'schtasks /Delete /TN "${HOST_TASK_NAME}" /F'
  nsExec::ExecToLog 'schtasks /Delete /TN "${HOST_TASK_NAME} Watchdog" /F'
  nsExec::ExecToLog 'schtasks /End /TN "${LAN_TASK_NAME}"'
  nsExec::ExecToLog 'schtasks /Delete /TN "${LAN_TASK_NAME}" /F'
  nsExec::ExecToLog 'schtasks /End /TN "${CALLER_ID_TASK_NAME}"'
  nsExec::ExecToLog 'schtasks /Delete /TN "${CALLER_ID_TASK_NAME}" /F'
  nsExec::ExecToLog 'powershell -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\caller-id-modem.ps1" -StopAll'
  nsExec::ExecToLog 'schtasks /End /TN "${TERMINAL_TASK_NAME}"'
  nsExec::ExecToLog 'schtasks /Delete /TN "${TERMINAL_TASK_NAME}" /F'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="GTCT POS Terminal Discovery"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="GTCT Restaurant Pilot Discovery"'
  Delete "$DESKTOP\GTCT POS.lnk"
  Delete "$SMPROGRAMS\GTCT\GTCT POS.lnk"
  ExecWait 'taskkill /IM GTCTRestaurantPilot.exe /F'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="GTCT Restaurant Pilot HTTPS"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="GTCT Restaurant Pilot Node x64"'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="GTCT Restaurant Pilot Node ARM64"'
  ClearErrors

  Delete "$DESKTOP\GTCT Restaurant Pilot.lnk"
  Delete "$DESKTOP\GTCT Restaurant POS.lnk"
  Delete "$SMPROGRAMS\GTCT\Uninstall GTCT Restaurant POS.lnk"
  Delete "$SMPROGRAMS\GTCT\Open GTCT Restaurant.lnk"
  Delete "$SMPROGRAMS\GTCT\GTCT Restaurant Pilot.lnk"
  Delete "$SMPROGRAMS\GTCT\Reset Staff Password.lnk"
  Delete "$SMPROGRAMS\GTCT\Trust LAN Certificate.lnk"
  Delete "$SMPROGRAMS\GTCT\Prepare LAN Access.lnk"
  Delete "$SMPROGRAMS\GTCT\Start Caller ID Modem.lnk"
  Delete "$SMPROGRAMS\GTCT\Caller ID Status.lnk"
  Delete "$SMPROGRAMS\GTCT\Uninstall GTCT Restaurant Pilot.lnk"
  RMDir "$SMPROGRAMS\GTCT"

  ; Remove application files only — NEVER delete RestaurantPilot data/backups.
  RMDir /r "$INSTDIR"
  DeleteRegKey HKLM "${UNINST_KEY}"
  DeleteRegKey HKLM "${PRODUCT_DIR_REGKEY}"

  MessageBox MB_ICONINFORMATION \
    "GTCT Restaurant POS was removed.$\r$\n$\r$\nYour restaurant database and backups were preserved under:$\r$\n$LOCALAPPDATA\GTCT\RestaurantPilot$\r$\n$LOCALAPPDATA\GTCT\RestaurantPilot-Backups"
SectionEnd
