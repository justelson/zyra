!include "WinMessages.nsh"
!include "${PROJECT_DIR}\build\terminal-command.nsh"
!include "${PROJECT_DIR}\build\accessory-shortcuts.nsh"
!define ZYRA_ASSISTED_HANDOFF
!include "${PROJECT_DIR}\build\agent-update-handoff.nsh"
; An in-app update has already selected the registered installation. Keep
; that scope through the assistant, including the UAC child for HKLM.
!macro customInstallMode
  ${If} ${isUpdated}
    ${If} $installMode == "all"
      StrCpy $isForceMachineInstall "1"
    ${Else}
      StrCpy $isForceCurrentInstall "1"
    ${EndIf}
  ${EndIf}
!macroend
; Assisted setup can show a directory page after elevation. Its standard
; pre-install callback may also append the product name to that directory.
; The elevated child skips CHECK_APP_RUNNING, so validate the final target
; before the old version can be retired, including on that path.
!macro customPageAfterChangeDir
  !ifdef allowToChangeInstallationDirectory
    Function ZyraCheckInstallDestination
      ${If} $ZyraAgentUpdateConfirmed == 1
        StrCmp "$INSTDIR" "$ZyraApprovedInstallDir" zyraDestinationOk zyraDestinationChanged
      ${EndIf}
      Call ${MUI_PAGE_CUSTOMFUNCTION_PRE}
      IfFileExists "$INSTDIR\resources\zyra-runtime\src\agent-server\update-maintenance.mjs" zyraDestinationChanged zyraDestinationOk
      zyraDestinationChanged:
        MessageBox MB_ICONSTOP|MB_OK "The selected folder does not match the installation reviewed by Zyra. Open that copy of Zyra and start its update again." /SD IDOK
        SetErrorLevel 2
        Quit
      zyraDestinationOk:
    FunctionEnd
    !define /redef MUI_PAGE_CUSTOMFUNCTION_PRE ZyraCheckInstallDestination
  !endif
!macroend

; Assisted installers usually wait at the final checkbox. A confirmed,
; successful in-app update already requested a restart. Keep progress visible
; and use the normal non-elevated launch path once the files are installed.
!macro customFinishPage
  Function ZyraLaunchInstalledDesktop
    StrCpy $1 ""
    ${If} ${isUpdated}
      StrCpy $1 "--updated"
    ${EndIf}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function ZyraFinishApprovedUpdate
    ${If} $ZyraAgentUpdateConfirmed == 1
    ${AndIf} $ZyraAgentUpdateCompleted == 1
    ${AndIf} ${isUpdated}
    ${AndIf} ${isForceRun}
    ${AndIfNot} ${Silent}
      HideWindow
      Call ZyraLaunchInstalledDesktop
      Abort ; Skip the finish page only. Silent mode launches via installSection.
    ${EndIf}
  FunctionEnd

  !ifndef HIDE_RUN_AFTER_FINISH
    !define MUI_FINISHPAGE_RUN
    !define MUI_FINISHPAGE_RUN_FUNCTION "ZyraLaunchInstalledDesktop"
  !endif
  !define MUI_PAGE_CUSTOMFUNCTION_PRE ZyraFinishApprovedUpdate
  !insertmacro MUI_PAGE_FINISH
!macroend

!macro customInit
  !insertmacro ZyraPrepareAgentUpdate
!macroend
!include "${PROJECT_DIR}\build\windows-file-icons.nsh"


; Existing Windows default-app choices can still refer to an old shared ProgID.
; Keep those choices valid, but use a generic file-type icon instead of the logo.
!macro ZyraLegacyFileIcon NAME ICON
  ReadRegStr $0 SHELL_CONTEXT "Software\Classes\${NAME}\shell\open\command" ""
  ${If} $0 == '$appExe "%1"'
  ${OrIf} $0 == '"$appExe" "%1"'
    WriteRegStr SHELL_CONTEXT "Software\Classes\${NAME}\DefaultIcon" "" "$INSTDIR\resources\zyra-file-${ICON}.ico"
  ${EndIf}
!macroend

!macro customInstall
  !insertmacro ZyraInstallAccessoryLinks ""
  !insertmacro ZyraInstallFileIcons
  !insertmacro ZyraLegacyFileIcon "Zyra Code and Text Preview" "document"
  !insertmacro ZyraLegacyFileIcon "Zyra Document Preview" "file"
  !insertmacro ZyraLegacyFileIcon "Zyra Image Preview" "image"
  !insertmacro ZyraLegacyFileIcon "Zyra Media Preview" "video"
  WriteRegStr SHELL_CONTEXT "Software\Classes\*\shell\Zyra" "" "Open with Zyra"
  WriteRegStr SHELL_CONTEXT "Software\Classes\*\shell\Zyra" "Icon" "$appExe,0"
  ; Remove the old pinned position on upgrades as well as fresh installs.
  DeleteRegValue SHELL_CONTEXT "Software\Classes\*\shell\Zyra" "Position"
  WriteRegStr SHELL_CONTEXT "Software\Classes\*\shell\Zyra\command" "" '"$appExe" "%1"'

  WriteRegStr SHELL_CONTEXT "Software\Classes\Directory\shell\Zyra" "" "Open with Zyra"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Directory\shell\Zyra" "Icon" "$appExe,0"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\Directory\shell\Zyra" "Position"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Directory\shell\Zyra\command" "" '"$appExe" "%1"'

  WriteRegStr SHELL_CONTEXT "Software\Classes\Directory\Background\shell\Zyra" "" "Open with Zyra"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Directory\Background\shell\Zyra" "Icon" "$appExe,0"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\Directory\Background\shell\Zyra" "Position"
  WriteRegStr SHELL_CONTEXT "Software\Classes\Directory\Background\shell\Zyra\command" "" '"$appExe" "%V"'

  !insertmacro ZyraInstallTerminal "stable"
  !insertmacro ZyraRecordAgentUpdateSuccess
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro ZyraRemoveAccessoryLinks ""
    !insertmacro ZyraUninstallFileIcons
    DeleteRegKey SHELL_CONTEXT "Software\Classes\*\shell\Zyra"
    DeleteRegKey SHELL_CONTEXT "Software\Classes\Directory\shell\Zyra"
    DeleteRegKey SHELL_CONTEXT "Software\Classes\Directory\Background\shell\Zyra"
    !insertmacro ZyraRemoveTerminal "stable"
  ${endIf}
!macroend
