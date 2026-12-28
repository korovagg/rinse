; Installer hooks for Rinse.
; The UI runs non-elevated, so the logs folder and the local history next to the executable
; must be writable by Users. S-1-5-32-545 is BUILTIN\Users (locale-independent SID).

!macro NSIS_HOOK_PREINSTALL
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CreateDirectory "$INSTDIR\logs"
  nsExec::ExecToLog 'icacls "$INSTDIR\logs" /grant *S-1-5-32-545:(OI)(CI)M /T /C'
  IfFileExists "$INSTDIR\history.json" RinseHistoryExistsInstall
    FileOpen $0 "$INSTDIR\history.json" w
    FileWrite $0 "[]"
    FileClose $0
RinseHistoryExistsInstall:
  nsExec::ExecToLog 'icacls "$INSTDIR\history.json" /grant *S-1-5-32-545:M /C'
  IfFileExists "$INSTDIR\background.json" RinseBackgroundExistsInstall
    FileOpen $0 "$INSTDIR\background.json" w
    FileWrite $0 "{}"
    FileClose $0
RinseBackgroundExistsInstall:
  nsExec::ExecToLog 'icacls "$INSTDIR\background.json" /grant *S-1-5-32-545:M /C'
!macroend

!macro NSIS_HOOK_PREUPGRADE
!macroend

!macro NSIS_HOOK_POSTUPGRADE
  CreateDirectory "$INSTDIR\logs"
  nsExec::ExecToLog 'icacls "$INSTDIR\logs" /grant *S-1-5-32-545:(OI)(CI)M /T /C'
  IfFileExists "$INSTDIR\history.json" RinseHistoryExistsUpgrade
    FileOpen $0 "$INSTDIR\history.json" w
    FileWrite $0 "[]"
    FileClose $0
RinseHistoryExistsUpgrade:
  nsExec::ExecToLog 'icacls "$INSTDIR\history.json" /grant *S-1-5-32-545:M /C'
  IfFileExists "$INSTDIR\background.json" RinseBackgroundExistsUpgrade
    FileOpen $0 "$INSTDIR\background.json" w
    FileWrite $0 "{}"
    FileClose $0
RinseBackgroundExistsUpgrade:
  nsExec::ExecToLog 'icacls "$INSTDIR\background.json" /grant *S-1-5-32-545:M /C'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
!macroend

; The log, history and background preferences are created after install, so the uninstaller does
; not know about them. Remove them together with the now-empty installation folder.
!macro NSIS_HOOK_POSTUNINSTALL
  RMDir /r "$INSTDIR\logs"
  Delete "$INSTDIR\history.json"
  Delete "$INSTDIR\background.json"
  RMDir "$INSTDIR"
!macroend
