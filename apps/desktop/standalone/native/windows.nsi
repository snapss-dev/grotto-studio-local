Unicode True
Name "Grotto Studio Local"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\Grotto Studio Native\${VERSION}"
RequestExecutionLevel user
Icon "${ICON}"
SetCompressor zlib
Page instfiles
Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File /r "${APPDIR}\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\Grotto Studio Local.lnk" "$INSTDIR\grotto-studio-local.exe"
  CreateShortcut "$SMPROGRAMS\Grotto Studio Local.lnk" "$INSTDIR\grotto-studio-local.exe"
  CreateShortcut "$SMPROGRAMS\Grotto Worlds Local.lnk" "$INSTDIR\grotto-studio-local.exe" "--worlds"
  WriteRegStr HKCU "Software\Classes\grotto-studio-local" "" "URL:Grotto Studio Local"
  WriteRegStr HKCU "Software\Classes\grotto-studio-local" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\grotto-studio-local\shell\open\command" "" '"$INSTDIR\grotto-studio-local.exe" "%1"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GrottoStudioNative" "DisplayName" "Grotto Studio Local (Rust)"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GrottoStudioNative" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GrottoStudioNative" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd
Section "Uninstall"
  SetShellVarContext current
  ReadRegStr $0 HKCU "Software\Classes\grotto-studio-local\shell\open\command" ""
  StrCmp $0 '"$INSTDIR\grotto-studio-local.exe" "%1"' 0 ownFiles
  DeleteRegKey HKCU "Software\Classes\grotto-studio-local"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\GrottoStudioNative"
  Delete "$DESKTOP\Grotto Studio Local.lnk"
  Delete "$SMPROGRAMS\Grotto Studio Local.lnk"
  Delete "$SMPROGRAMS\Grotto Worlds Local.lnk"
ownFiles:
  Delete "$INSTDIR\grotto-studio-local.exe"
  RMDir /r "$INSTDIR\resources"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
