!macro customInstall
  WriteRegStr HKCU "Software\Classes\grotto-studio-local" "" "URL:Grotto Studio Local"
  WriteRegStr HKCU "Software\Classes\grotto-studio-local" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\grotto-studio-local\shell\open\command" "" '"$INSTDIR\Grotto Studio Local.exe" "%1"'
!macroend

!macro customUnInstall
  ReadRegStr $0 HKCU "Software\Classes\grotto-studio-local\shell\open\command" ""
  StrCmp $0 '"$INSTDIR\Grotto Studio Local.exe" "%1"' 0 +2
  DeleteRegKey HKCU "Software\Classes\grotto-studio-local"
!macroend
