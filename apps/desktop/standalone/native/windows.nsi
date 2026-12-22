; The Windows installer. One small window, no questions, no administrator: it
; puts Studio in place (or replaces the version that is there) and opens it.
;
; package_native.py passes what the !defines below do not set. A trial build adds
; TRIAL, which keeps every name and shortcut apart from an installed Studio.
Unicode true
ManifestDPIAware true
RequestExecutionLevel user
SetCompressor lzma
!addplugindir /x86-unicode "${PLUGINS}"

!include LogicLib.nsh
!include FileFunc.nsh
!include WinMessages.nsh
!include x64.nsh

!define APP "Grotto Studio Local"
!define PROGRAM "grotto-studio-local.exe"
!ifdef TRIAL
  !define ID "GrottoStudioTrial"
  !define PROTOCOL "grotto-studio-trial"
  !define HOME "$TEMP\${ID}\Programs\${APP}"
  !define EARLIER "$TEMP\${ID}\Programs\Grotto Studio Native"
  !define SETTINGS "$TEMP\${ID}\Settings"
  !define DESKTOP_FOLDER "$TEMP\${ID}\Desktop"
  !define START_FOLDER "$TEMP\${ID}\Start"
!else
  ; This name is as old as the first version, so an update takes that version's place in Windows' list of apps.
  !define ID "GrottoStudioNative"
  !define PROTOCOL "grotto-studio-local"
  !define HOME "$LOCALAPPDATA\Programs\${APP}"
  !define EARLIER "$LOCALAPPDATA\Programs\Grotto Studio Native"
  !define SETTINGS "$LOCALAPPDATA\Grotto Studio Native"
  !define DESKTOP_FOLDER "$DESKTOP"
  !define START_FOLDER "$SMPROGRAMS"
!endif
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\${ID}"
!define SITE "https://www.enterthegrotto.xyz/studio/local"

Name "${APP}"
Caption "${APP}"
UninstallCaption "${APP}"
OutFile "${OUTPUT}"
Icon "${ICON}"
UninstallIcon "${ICON}"
InstallDir "${HOME}"
BrandingText " "
AutoCloseWindow true
ShowInstDetails nevershow
ShowUninstDetails nevershow
AllowSkipFiles off
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APP}"
VIAddVersionKey "FileDescription" "${APP}"
VIAddVersionKey "CompanyName" "The Grotto"
VIAddVersionKey "LegalCopyright" "MIT License"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"

Page instfiles "" Look
UninstPage instfiles "" un.Look

Var Dpi
Var Page
Var Bar
Var FirstTime
Var Step

; ─── The window ──────────────────────────────────────────────────────────────

!macro Px OUT VALUE
  IntOp ${OUT} ${VALUE} * $Dpi
  IntOp ${OUT} ${OUT} / 96
!macroend
!define Px "!insertmacro Px"

!macro Place CONTROL X Y W H
  ${Px} $1 ${X}
  ${Px} $2 ${Y}
  ${Px} $3 ${W}
  ${Px} $4 ${H}
  System::Call 'user32::SetWindowPos(p ${CONTROL}, p 0, i r1, i r2, i r3, i r4, i 0x74)'
!macroend
!define Place "!insertmacro Place"

!macro Say TEXT
  SetDetailsPrint textonly
  DetailPrint "${TEXT}"
  SetDetailsPrint none
!macroend
!define Say "!insertmacro Say"

!macro Bar VALUE
  SendMessage $Bar ${PBM_SETPOS} ${VALUE} 0
!macroend
!define Bar "!insertmacro Bar"

!macro HideAll PARENT EXCEPT
  StrCpy $0 0
  ${Do}
    FindWindow $0 "" "" ${PARENT} $0
    ${If} $0 = 0
      ${ExitDo}
    ${EndIf}
    ${If} $0 <> ${EXCEPT}
      ShowWindow $0 ${SW_HIDE}
    ${EndIf}
  ${Loop}
!macroend

; NSIS draws a wizard. This keeps its text and its bar, and puts them in a small window under Studio's mark.
!macro Look un
Function ${un}Look
  FindWindow $Page "#32770" "" $HWNDPARENT
  System::Call 'user32::GetDpiForSystem() i.r0'
  StrCpy $Dpi $0
  !insertmacro HideAll $HWNDPARENT $Page
  !insertmacro HideAll $Page 0

  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)'
  SetCtlColors $HWNDPARENT "F5F5F4" "0A0A09"
  SetCtlColors $Page "F5F5F4" "0A0A09"
  ${Px} $3 420
  ${Px} $4 236
  System::Call '*(i 0, i 0, i r3, i r4) p.r1'
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -16) i.r2'
  System::Call 'user32::AdjustWindowRectExForDpi(p r1, i r2, i 0, i 0, i $Dpi)'
  System::Call '*$1(i.r3, i.r4, i.r5, i.r6)'
  System::Free $1
  IntOp $5 $5 - $3
  IntOp $6 $6 - $4
  System::Call 'user32::GetSystemMetrics(i 0) i.r3'
  System::Call 'user32::GetSystemMetrics(i 1) i.r4'
  IntOp $3 $3 - $5
  IntOp $3 $3 / 2
  IntOp $4 $4 - $6
  IntOp $4 $4 * 2
  IntOp $4 $4 / 5
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r3, i r4, i r5, i r6, i 0x34)'
  ${Place} $Page 0 0 420 236

  ; The mark.
  ${Px} $5 64
  System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\studio.ico", i 1, i r5, i r5, i 0x10) p.r6'
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x50000203, i 0, i 0, i 0, i 0, p $Page, p 0, p 0, p 0) p.r7'
  SendMessage $7 0x172 1 $6
  SetCtlColors $7 "" "0A0A09"
  ${Place} $7 178 34 64 64

  ; Its name.
  CreateFont $6 "Segoe UI Semibold" 13
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "${APP}", i 0x50000001, i 0, i 0, i 0, i 0, p $Page, p 0, p 0, p 0) p.r7'
  SendMessage $7 ${WM_SETFONT} $6 1
  SetCtlColors $7 "F5F5F4" "0A0A09"
  ${Place} $7 20 112 380 28

  ; What is happening, in NSIS's own line of text.
  CreateFont $6 "Segoe UI" 9
  GetDlgItem $7 $Page 1006
  System::Call 'user32::SetWindowLongW(p r7, i -16, i 0x50000001)'
  SendMessage $7 ${WM_SETFONT} $6 1
  SetCtlColors $7 "A8A29E" "0A0A09"
  ${Place} $7 20 142 380 20

  ; NSIS's own bar counts steps of this script. This one goes by how much is unpacked, from 0 to 1000.
  System::Call 'user32::CreateWindowExW(i 0, w "msctls_progress32", w "", i 0x50000001, i 0, i 0, i 0, i 0, p $Page, p 0, p 0, p 0) p.r7'
  StrCpy $Bar $7
  System::Call 'uxtheme::SetWindowTheme(p r7, w " ", w " ")'
  System::Call 'user32::SetWindowLongW(p r7, i -20, i 0)' ; without the edge of an old Windows bar
  SendMessage $7 ${PBM_SETRANGE32} 0 1000
  SendMessage $7 ${PBM_SETBARCOLOR} 0 0x1E63FA
  SendMessage $7 ${PBM_SETBKCOLOR} 0 0x302D2A
  ${Place} $7 90 184 240 4
FunctionEnd
!macroend
!insertmacro Look ""
!insertmacro Look "un."

; ─── A Studio that is open ───────────────────────────────────────────────────

; Whether a program is running: Windows lets nobody write to it then. Leaves 1 or 0 in $R9.
!macro Running FILE
  StrCpy $R9 0
  ${If} ${FileExists} "${FILE}"
    ClearErrors
    FileOpen $R8 "${FILE}" a
    ${If} ${Errors}
      StrCpy $R9 1
    ${Else}
      FileClose $R8
    ${EndIf}
  ${EndIf}
!macroend

; Whether Studio, or an earlier version of it, is open. Leaves 1 or 0 in $R9.
!macro IsOpen un
Function ${un}IsOpen
  !insertmacro Running "$INSTDIR\${PROGRAM}"
  ${If} $R9 = 1
    Return
  ${EndIf}
  FindFirst $R6 $R7 "${EARLIER}\*.*"
  ${DoUntil} $R7 == ""
    !insertmacro Running "${EARLIER}\$R7\${PROGRAM}"
    ${If} $R9 = 1
      ${ExitDo}
    ${EndIf}
    FindNext $R6 $R7
  ${Loop}
  FindClose $R6
FunctionEnd
!macroend
!insertmacro IsOpen ""
!insertmacro IsOpen "un."

; Closes an open Studio, after asking.
!macro CloseStudio un ASK STUCK
Function ${un}CloseStudio
  Call ${un}IsOpen
  ${If} $R9 = 0
    Return
  ${EndIf}
  ${IfNot} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONINFORMATION "${ASK}" /SD IDOK IDOK`
    Quit
  ${EndIf}
  ${Do}
    ; While a build runs, Studio answers the first request to close with a question, and the second by closing.
    ${ForEach} $R5 1 60 + 1
      FindWindow $R4 "GrottoStudioLocal"
      ${If} $R4 = 0
        FindWindow $R4 "" "${APP}"
      ${EndIf}
      ${If} $R4 <> 0
      ${AndIf} $R4 <> $HWNDPARENT
        System::Call 'user32::PostMessageW(p R4, i ${WM_CLOSE}, p 0, p 0)'
      ${EndIf}
      Sleep 250
      Call ${un}IsOpen
      ${If} $R9 = 0
        Return
      ${EndIf}
    ${Next}
    ${IfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${STUCK}" /SD IDCANCEL IDRETRY`
      Quit
    ${EndIf}
  ${Loop}
FunctionEnd
!macroend
!insertmacro CloseStudio "" "${APP} is open. Installing closes it first, and a build that is running stops." "${APP} is still open. Close it, then try again."
!insertmacro CloseStudio "un." "${APP} is open. Removing it closes it first, and a build that is running stops." "${APP} is still open. Close it, then try again."

; One installer at a time: two of them would take each other's files away.
!macro OnlyOne
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "${ID}Setup") p.r1 ?e'
  Pop $R0
  ${If} $R0 = 183
    MessageBox MB_OK|MB_ICONINFORMATION "${APP} is already being installed or removed. Look for its window." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}
!macroend

; ─── Installing ──────────────────────────────────────────────────────────────

Function .onInit
  SetShellVarContext current
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "${APP} needs 64-bit Windows 10 or 11." /SD IDOK
    Quit
  ${EndIf}
  !insertmacro OnlyOne
  ; The version that is there goes only once this one is in place, so it frees no room before that.
  ${GetRoot} "$INSTDIR" $R0
  ${DriveSpace} "$R0\" "/D=F /S=M" $R1
  ${If} $R1 != ""
  ${AndIf} $R1 < ${NEEDED_MB}
    MessageBox MB_OK|MB_ICONSTOP "${APP} needs ${NEEDED_MB} MB of free space on $R0 This drive has $R1 MB left." /SD IDOK
    Quit
  ${EndIf}
  InitPluginsDir
  File "/oname=$PLUGINSDIR\studio.ico" "${ICON}"
  Call CloseStudio
  ReadRegStr $R0 HKCU "${UNINSTALL}" "UninstallString"
  StrCpy $FirstTime 0
  ${If} $R0 == ""
    StrCpy $FirstTime 1
  ${EndIf}
FunctionEnd

; Takes an earlier version away. It had a folder of its own for each version.
Function RemoveEarlier
  FindFirst $R6 $R7 "${EARLIER}\*.*"
  ${DoUntil} $R7 == ""
    ${If} $R7 != "."
    ${AndIf} $R7 != ".."
    ${AndIf} ${FileExists} "${EARLIER}\$R7\${PROGRAM}"
      RMDir /r "${EARLIER}\$R7\resources"
      Delete "${EARLIER}\$R7\${PROGRAM}"
      Delete "${EARLIER}\$R7\Uninstall.exe"
      RMDir "${EARLIER}\$R7"
    ${EndIf}
    FindNext $R6 $R7
  ${Loop}
  FindClose $R6
  RMDir "${EARLIER}"
FunctionEnd

; Moves a file or a folder. Leaves 1 in $R9 when it is in its new place.
!macro Move FROM TO
  ClearErrors
  Rename "${FROM}" "${TO}"
  StrCpy $R9 1
  ${If} ${Errors}
    StrCpy $R9 0
  ${EndIf}
!macroend

; The version that is there steps aside as a whole, and the new one takes its place. $Step says how far that is, so
; a file that is held for a moment, for example by a virus scanner, holds up one step and spoils nothing:
;   1  the old program is aside      2  so are its files
;   3  the new files are in place    4  so is the new program
Function StepOn
  StrCpy $R9 1
  ${If} $Step = 0
    RMDir /r "$INSTDIR\old"
    CreateDirectory "$INSTDIR\old"
    ${If} ${FileExists} "$INSTDIR\${PROGRAM}"
      !insertmacro Move "$INSTDIR\${PROGRAM}" "$INSTDIR\old\${PROGRAM}"
    ${EndIf}
  ${ElseIf} $Step = 1
    ${If} ${FileExists} "$INSTDIR\resources\*.*"
      !insertmacro Move "$INSTDIR\resources" "$INSTDIR\old\resources"
    ${EndIf}
  ${ElseIf} $Step = 2
    !insertmacro Move "$INSTDIR\next\resources" "$INSTDIR\resources"
  ${Else}
    !insertmacro Move "$INSTDIR\next\${PROGRAM}" "$INSTDIR\${PROGRAM}"
  ${EndIf}
  IntOp $Step $Step + $R9
FunctionEnd

; Takes the steps back, so the version that was there is whole again.
Function StepBack
  StrCpy $R9 1
  ${If} $Step = 3
    !insertmacro Move "$INSTDIR\resources" "$INSTDIR\next\resources"
  ${ElseIf} $Step = 2
    ${If} ${FileExists} "$INSTDIR\old\resources\*.*"
      !insertmacro Move "$INSTDIR\old\resources" "$INSTDIR\resources"
    ${EndIf}
  ${ElseIf} ${FileExists} "$INSTDIR\old\${PROGRAM}"
    !insertmacro Move "$INSTDIR\old\${PROGRAM}" "$INSTDIR\${PROGRAM}"
  ${EndIf}
  IntOp $Step $Step - $R9
FunctionEnd

Function Swap
  StrCpy $Step 0
  ${Do}
    ${ForEach} $R5 1 40 + 1
      Call StepOn
      ${While} $R9 = 1
        ${If} $Step = 4
          Return
        ${EndIf}
        Call StepOn
      ${EndWhile}
      Sleep 250
    ${Next}
    ${IfNot} ${Cmd} `MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Some of Studio's files are in use. Close anything that has this folder open, then try again.$\n$\n$INSTDIR" /SD IDCANCEL IDRETRY`
      ${ForEach} $R5 1 40 + 1
        ${If} $Step = 0
          ${ExitFor}
        ${EndIf}
        Call StepBack
        ${If} $R9 = 0
          Sleep 250
        ${EndIf}
      ${Next}
      ${If} $Step = 0
        SetOutPath "$PLUGINSDIR"
        RMDir /r "$INSTDIR\next"
        RMDir /r "$INSTDIR\old"
        RMDir "$INSTDIR"
      ${EndIf}
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${Loop}
FunctionEnd

; An installation that broke off in the middle, for example because the power went, left the version before it aside.
Function Recover
  ${If} ${FileExists} "$INSTDIR\old\${PROGRAM}"
  ${AndIfNot} ${FileExists} "$INSTDIR\${PROGRAM}"
    ${If} ${FileExists} "$INSTDIR\old\resources\*.*"
      RMDir /r "$INSTDIR\resources"
      Rename "$INSTDIR\old\resources" "$INSTDIR\resources"
    ${EndIf}
    Rename "$INSTDIR\old\${PROGRAM}" "$INSTDIR\${PROGRAM}"
  ${EndIf}
FunctionEnd

; How far 7-Zip is: the bytes it has written, of all.
Function OnUnpacked
  Pop $R8
  Pop $R9
  ; In blocks of 64 KB, because NSIS counts to 2 GB.
  IntOp $R8 $R8 / 65536
  IntOp $R9 $R9 / 65536
  IntOp $R8 $R8 * 900
  IntOp $R8 $R8 / $R9
  IntOp $R8 $R8 + 30
  ${Bar} $R8
FunctionEnd

Section
  SetShellVarContext current
  ${Say} "Installing…"
  ${Bar} 10
  Call Recover
  RMDir /r "$INSTDIR\next"
  SetOutPath "$INSTDIR\next"
  SetCompress off
  File "/oname=$PLUGINSDIR\studio.7z" "${PAYLOAD}"
  SetCompress auto
  ${Bar} 30
  GetFunctionAddress $R0 OnUnpacked
  nsis7z::ExtractWithCallback "$PLUGINSDIR\studio.7z" $R0
  SetOutPath "$INSTDIR"
  Delete "$PLUGINSDIR\studio.7z"
  ; 7-Zip does not say when it fails, so Studio's own Node looks whether everything is there.
  nsExec::Exec '"$INSTDIR\next\resources\node.exe" "$INSTDIR\next\resources\check.cjs"'
  Pop $R0
  ${If} $R0 != 0
    RMDir /r "$INSTDIR\next"
    SetOutPath "$PLUGINSDIR"
    RMDir "$INSTDIR"
    MessageBox MB_OK|MB_ICONSTOP "Some of Studio's files could not be written. The drive may be full, or a virus scanner may have stopped them.$\n$\nNothing was changed. Try again once that is solved." /SD IDOK
    SetErrorLevel 2
    Quit
  ${EndIf}

  ${Bar} 940
  Call Swap
  RMDir /r "$INSTDIR\next"
  RMDir /r "$INSTDIR\old"
  Call RemoveEarlier
  ${Bar} 970
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "${START_FOLDER}"
  CreateShortcut "${START_FOLDER}\${APP}.lnk" "$INSTDIR\${PROGRAM}" "" "" 0 SW_SHOWNORMAL "" "Build Worlds and games with B.O.B. on this computer"
  Delete "${START_FOLDER}\Grotto Worlds Local.lnk"
  ; On the desktop once. Whoever takes it away does not get it back with an update.
  ${If} $FirstTime = 1
    CreateDirectory "${DESKTOP_FOLDER}"
    CreateShortcut "${DESKTOP_FOLDER}\${APP}.lnk" "$INSTDIR\${PROGRAM}"
  ${ElseIf} ${FileExists} "${DESKTOP_FOLDER}\${APP}.lnk"
    CreateShortcut "${DESKTOP_FOLDER}\${APP}.lnk" "$INSTDIR\${PROGRAM}"
  ${EndIf}

  WriteRegStr HKCU "Software\Classes\${PROTOCOL}" "" "URL:${APP}"
  WriteRegStr HKCU "Software\Classes\${PROTOCOL}" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\${PROTOCOL}\DefaultIcon" "" "$INSTDIR\${PROGRAM},0"
  WriteRegStr HKCU "Software\Classes\${PROTOCOL}\shell\open\command" "" '"$INSTDIR\${PROGRAM}" "%1"'

  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "${APP}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\${PROGRAM},0"
  WriteRegStr HKCU "${UNINSTALL}" "Publisher" "The Grotto"
  WriteRegStr HKCU "${UNINSTALL}" "URLInfoAbout" "${SITE}"
  WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL}" "EstimatedSize" ${INSTALLED_KB}
  WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1

  ${Bar} 1000
  ${IfNot} ${Silent}
    ; Windows looks at a program it does not know before it runs for the first time. That can take 20 seconds.
    ${Say} "Opening Studio… Windows may check it first."
    Exec '"$INSTDIR\${PROGRAM}"'
    ; Its window is on screen before this one goes.
    ${ForEach} $R5 1 30 + 1
      FindWindow $R4 "GrottoStudioLocal"
      ${If} $R4 <> 0
        ${ExitFor}
      ${EndIf}
      Sleep 100
    ${Next}
  ${EndIf}
SectionEnd

; ─── Removing ────────────────────────────────────────────────────────────────

Function un.onInit
  SetShellVarContext current
  !insertmacro OnlyOne
  ${IfNot} ${Cmd} `MessageBox MB_OKCANCEL|MB_ICONQUESTION "Remove ${APP} from this computer?$\n$\nYour Worlds and games stay in your $\"Grotto Studio$\" folder." /SD IDOK IDOK`
    Quit
  ${EndIf}
  InitPluginsDir
  File "/oname=$PLUGINSDIR\studio.ico" "${ICON}"
  Call un.CloseStudio
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  SetAutoClose true
  ${Say} "Removing…"
  ${Bar} 100
  Delete "$INSTDIR\${PROGRAM}"
  RMDir /r "$INSTDIR\resources\codex"
  ${Bar} 500
  RMDir /r "$INSTDIR\resources"
  ${Bar} 900
  RMDir /r "$INSTDIR\next"
  RMDir /r "$INSTDIR\old"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "${START_FOLDER}\${APP}.lnk"
  Delete "${DESKTOP_FOLDER}\${APP}.lnk"
  ReadRegStr $0 HKCU "Software\Classes\${PROTOCOL}\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\${PROGRAM}" "%1"'
    DeleteRegKey HKCU "Software\Classes\${PROTOCOL}"
  ${EndIf}
  DeleteRegKey HKCU "${UNINSTALL}"
  ${If} ${FileExists} "${SETTINGS}\*.*"
  ${AndIf} ${Cmd} `MessageBox MB_YESNO|MB_DEFBUTTON2|MB_ICONQUESTION "Also remove Studio's settings and unsent drafts?$\n$\nKeep them if you may install Studio again." /SD IDNO IDYES`
    RMDir /r "${SETTINGS}"
  ${EndIf}
SectionEnd
