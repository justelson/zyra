!ifndef ZYRA_AGENT_UPDATE_HANDOFF
!define ZYRA_AGENT_UPDATE_HANDOFF
!include "LogicLib.nsh"
!include "${PROJECT_DIR}\build\installer-directory-swap.nsh"
!ifndef BUILD_UNINSTALLER
Var /GLOBAL ZyraAgentUpdateMutex
Var /GLOBAL ZyraAgentUpdateNonce
Var /GLOBAL ZyraAgentUpdateConfirmed
Var /GLOBAL ZyraAgentUpdateCompleted
Var /GLOBAL ZyraUpdateProfile
Var /GLOBAL ZyraApprovedInstallDir
!include "${PROJECT_DIR}\build\agent-update-proof.nsh"

; Runs in the initiating process even when the elevated install uses another
; account. The child never supplies a path to a user file or a receipt value.
Function ZyraWriteUserReceipt
  StrCpy $0 "failed"
  StrCmp $ZyraUpdateProfile "" zyraReceiptDone
  ${If} $ZyraAgentUpdateConfirmed != 1
    StrCpy $ZyraAgentUpdateNonce "bootstrap-complete"
  ${EndIf}
  CreateDirectory "$ZyraUpdateProfile\assistant\agent-server"
  ClearErrors
  FileOpen $R2 "$ZyraUpdateProfile\assistant\agent-server\install-success-${VERSION}.flag" w
  IfErrors zyraReceiptDone
  FileWrite $R2 "$ZyraAgentUpdateNonce"
  FileClose $R2
  IfErrors zyraReceiptDone
  StrCpy $0 "saved"
  zyraReceiptDone:
FunctionEnd

!ifdef ZYRA_ASSISTED_HANDOFF
Function ZyraReadUserApproval
  StrCpy $0 "invalid"
  StrCmp $ZyraAgentUpdateMutex "" zyraReadDone
  StrCmp $ZyraAgentUpdateConfirmed 1 0 zyraFresh
    StrCpy $0 "approved"
    StrCpy $1 "$ZyraApprovedInstallDir"
    Goto zyraReadDone
  zyraFresh:
    StrCpy $0 "bootstrap"
  zyraReadDone:
FunctionEnd
!endif
!endif

; NSIS runs this hook again after elevation. Only the original process owns
; consent, the update mutex and the user profile. The elevated process checks
; the selected machine installation before allowing electron-builder to run.
!macro ZyraPrepareAgentUpdate
  !ifdef ZYRA_ASSISTED_HANDOFF
    ${If} ${UAC_IsInnerInstance}
      !insertmacro setInstallModePerAllUsers
      StrCpy $0 "invalid"
      !insertmacro UAC_AsUser_Call Function ZyraReadUserApproval ${UAC_SYNCREGISTERS}
      StrCmp $0 "bootstrap" zyraAgentCheckFresh
      StrCmp $0 "approved" 0 zyraAgentUpdateAbort
      StrCmp $1 "$INSTDIR" 0 zyraAgentUpdateAbort
      StrCpy $ZyraAgentUpdateConfirmed 1
      StrCpy $ZyraApprovedInstallDir "$INSTDIR"
      ; The assisted builder skips CHECK_APP_RUNNING inside an elevated child.
      !insertmacro ZyraWaitForImage
      Goto zyraAgentUpdateBootstrap
    ${EndIf}
  !endif
  SetShellVarContext current
  StrCpy $ZyraUpdateProfile "$APPDATA\${PRODUCT_NAME}"
  !ifdef ZYRA_ASSISTED_HANDOFF
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  !endif
  StrCpy $ZyraAgentUpdateConfirmed 0
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\ZyraAgentUpdate.${PRODUCT_NAME}") p .r0 ?e'
  Pop $1
  StrCpy $ZyraAgentUpdateMutex $0
  StrCmp $0 0 zyraAgentUpdateAbort
  StrCmp $1 183 zyraAgentUpdateAbort
  ; A standalone installer must not consume stale flags left by a failed
  ; online update. Require a new local request in that case.
  !ifdef ZYRA_ASSISTED_HANDOFF
    ${If} ${isUpdated}
      IfFileExists "$ZyraUpdateProfile\updates\installer-pending-${VERSION}.flag" zyraAgentAutomaticUpdate
      IfFileExists "$INSTDIR\resources\zyra-runtime\src\agent-server\update-maintenance.mjs" zyraAgentUpdateAbort
    ${EndIf}
  !else
    IfFileExists "$ZyraUpdateProfile\updates\installer-pending-${VERSION}.flag" zyraAgentAutomaticUpdate
  !endif
  ; Fresh and legacy installations bootstrap without the unavailable app protocol.
  IfFileExists "$INSTDIR\resources\zyra-runtime\src\agent-server\update-maintenance.mjs" 0 zyraAgentUpdateBootstrap
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 zyraAgentUpdateBootstrap
  System::Call 'ole32::CoCreateGuid(g .r0)'
  StrCpy $ZyraAgentUpdateNonce $0
  StrCpy $R1 "$ZyraUpdateProfile\updates\installer-requests"
  CreateDirectory "$R1"
  ClearErrors
  FileOpen $R2 "$R1\$ZyraAgentUpdateNonce.request" w
  IfErrors zyraAgentUpdateAbort
  FileWrite $R2 "${VERSION}"
  FileClose $R2
  IfErrors zyraAgentManualLater
  Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--zyra-prepare-update=$ZyraAgentUpdateNonce"'
  IfErrors zyraAgentManualLater
  StrCpy $R3 0
  zyraAgentManualWait:
    IfFileExists "$R1\$ZyraAgentUpdateNonce.later" zyraAgentManualLater
    IfFileExists "$R1\$ZyraAgentUpdateNonce.ready" zyraAgentManualReady
    Sleep 500
    IntOp $R3 $R3 + 1
    IntCmp $R3 600 zyraAgentManualLater zyraAgentManualWait zyraAgentManualLater
  zyraAgentManualReady:
    ClearErrors
    FileOpen $R2 "$R1\$ZyraAgentUpdateNonce.ready" r
    FileRead $R2 $R4
    FileClose $R2
    IfErrors zyraAgentManualLater
    StrCmp $R4 "${VERSION}" 0 zyraAgentManualLater
    !insertmacro ZyraVerifyUpdateProof
    Delete "$R1\$ZyraAgentUpdateNonce.ready"
    Delete "$R1\$ZyraAgentUpdateNonce.request"
    StrCpy $ZyraApprovedInstallDir "$INSTDIR"
    StrCpy $ZyraAgentUpdateConfirmed 1
    Goto zyraAgentUpdateBootstrap
  zyraAgentManualLater:
    Delete "$R1\$ZyraAgentUpdateNonce.request"
    Delete "$R1\$ZyraAgentUpdateNonce.later"
    Abort
  zyraAgentAutomaticUpdate:
    ClearErrors
    FileOpen $R2 "$ZyraUpdateProfile\updates\installer-pending-${VERSION}.flag" r
    FileRead $R2 $ZyraAgentUpdateNonce
    FileClose $R2
    IfErrors zyraAgentUpdateAbort
    StrCmp $ZyraAgentUpdateNonce "" zyraAgentUpdateAbort
    StrCpy $R3 0
  zyraAgentAutomaticWait:
    IfFileExists "$ZyraUpdateProfile\updates\installer-pending-${VERSION}.flag" 0 zyraAgentUpdateAbort
    IfFileExists "$ZyraUpdateProfile\updates\installer-ready-${VERSION}.flag" zyraAgentAutomaticReady
    Sleep 500
    IntOp $R3 $R3 + 1
    IntCmp $R3 600 zyraAgentUpdateAbort zyraAgentAutomaticWait zyraAgentUpdateAbort
  zyraAgentAutomaticReady:
    ClearErrors
    FileOpen $R2 "$ZyraUpdateProfile\updates\installer-ready-${VERSION}.flag" r
    FileRead $R2 $R4
    FileClose $R2
    IfErrors zyraAgentUpdateAbort
    StrCmpS $R4 $ZyraAgentUpdateNonce 0 zyraAgentUpdateAbort
    ClearErrors
    FileOpen $R2 "$ZyraUpdateProfile\updates\installer-pending-${VERSION}.flag" r
    FileRead $R2 $R4
    FileClose $R2
    IfErrors zyraAgentUpdateAbort
    StrCmpS $R4 $ZyraAgentUpdateNonce 0 zyraAgentUpdateAbort
    !insertmacro ZyraVerifyUpdateProof
    Delete "$ZyraUpdateProfile\updates\installer-ready-${VERSION}.flag"
    Delete "$ZyraUpdateProfile\updates\installer-pending-${VERSION}.flag"
    StrCpy $ZyraApprovedInstallDir "$INSTDIR"
    StrCpy $ZyraAgentUpdateConfirmed 1
    Goto zyraAgentUpdateBootstrap
  !ifdef ZYRA_ASSISTED_HANDOFF
    zyraAgentCheckFresh:
      IfFileExists "$INSTDIR\resources\zyra-runtime\src\agent-server\update-maintenance.mjs" zyraAgentUpdateAbort
      Goto zyraAgentUpdateBootstrap
  !endif
  zyraAgentUpdateAbort:
    Abort
  zyraAgentUpdateBootstrap:
!macroend

; Replace electron-builder's stop/force-kill fallback. The exact installed image
; must release its file lock naturally, or installation is aborted.
!macro ZyraWaitForImage
  IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 zyraImageReleased
  StrCpy $R5 0
  zyraWaitForImage:
    ClearErrors
    FileOpen $R6 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" a
    IfErrors zyraImageStillOpen
    FileClose $R6
    Goto zyraImageReleased
  zyraImageStillOpen:
    Sleep 100
    IntOp $R5 $R5 + 1
    IntCmp $R5 300 zyraImageReleaseFailed zyraWaitForImage zyraImageReleaseFailed
  zyraImageReleaseFailed:
    Abort
  zyraImageReleased:
!macroend

!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    ${If} $ZyraAgentUpdateConfirmed == 1
      StrCmp "$ZyraApprovedInstallDir" "$INSTDIR" 0 zyraImageReleaseFailed
    ${Else}
      IfFileExists "$INSTDIR\resources\zyra-runtime\src\agent-server\update-maintenance.mjs" zyraImageReleaseFailed
    ${EndIf}
  !endif
  !insertmacro ZyraWaitForImage
!macroend

!macro ZyraRecordAgentUpdateSuccess
  StrCpy $0 "failed"
  !ifdef ZYRA_ASSISTED_HANDOFF
    ${If} ${UAC_IsInnerInstance}
      !insertmacro UAC_AsUser_Call Function ZyraWriteUserReceipt ${UAC_SYNCREGISTERS}
    ${Else}
      Call ZyraWriteUserReceipt
    ${EndIf}
  !else
    Call ZyraWriteUserReceipt
  !endif
  StrCmp $0 "saved" +2
    Abort
  StrCpy $ZyraAgentUpdateCompleted 1
!macroend
!endif
