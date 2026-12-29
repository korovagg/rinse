; Installer hooks for Rinse.
; The UI runs non-elevated, so the logs folder, the Rust-owned settings/notification state and
; the local history next to the executable must be writable by Users. S-1-5-32-545 is
; BUILTIN\Users (locale-independent SID).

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
  IfFileExists "$INSTDIR\settings.json" RinseSettingsExistsInstall
    FileOpen $0 "$INSTDIR\settings.json" w
    FileWrite $0 "{}"
    FileClose $0
RinseSettingsExistsInstall:
  nsExec::ExecToLog 'icacls "$INSTDIR\settings.json" /grant *S-1-5-32-545:M /C'
  IfFileExists "$INSTDIR\notifications.json" RinseNotificationsExistsInstall
    FileOpen $0 "$INSTDIR\notifications.json" w
    FileWrite $0 "{}"
    FileClose $0
RinseNotificationsExistsInstall:
  nsExec::ExecToLog 'icacls "$INSTDIR\notifications.json" /grant *S-1-5-32-545:M /C'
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
  IfFileExists "$INSTDIR\settings.json" RinseSettingsExistsUpgrade
    FileOpen $0 "$INSTDIR\settings.json" w
    FileWrite $0 "{}"
    FileClose $0
RinseSettingsExistsUpgrade:
  nsExec::ExecToLog 'icacls "$INSTDIR\settings.json" /grant *S-1-5-32-545:M /C'
  IfFileExists "$INSTDIR\notifications.json" RinseNotificationsExistsUpgrade
    FileOpen $0 "$INSTDIR\notifications.json" w
    FileWrite $0 "{}"
    FileClose $0
RinseNotificationsExistsUpgrade:
  nsExec::ExecToLog 'icacls "$INSTDIR\notifications.json" /grant *S-1-5-32-545:M /C'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
!macroend

; The log, history, settings, notification state and legacy background preferences are created
; after install, so the uninstaller does not know about them. Remove them together with the
; now-empty installation folder.
!macro NSIS_HOOK_POSTUNINSTALL
  RMDir /r "$INSTDIR\logs"
  Delete "$INSTDIR\history.json"
  Delete "$INSTDIR\settings.json"
  Delete "$INSTDIR\notifications.json"
  Delete "$INSTDIR\background.json"
  RMDir "$INSTDIR"
!macroend
