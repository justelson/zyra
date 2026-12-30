!ifndef ZYRA_AGENT_UPDATE_PROOF
!define ZYRA_AGENT_UPDATE_PROOF

; The Desktop that initiated this update may still be 0.8.0. Verify its
; existing, per-profile, versioned guard before touching the installation.
; No path, nonce or data from a file is interpolated into a command.
!macro ZyraProofValue key value
  StrCpy $7 "${value}"
  System::Call 'kernel32::SetEnvironmentVariableW(w "ZYRA_INSTALL_${key}", w r7) i .r0'
  StrCmp $0 0 zyraAgentUpdateAbort
!macroend

!macro ZyraVerifyUpdateProof
  ; Match the guard's long, absolute runtime path even with an 8.3 install path.
  GetFullPathName $7 "$INSTDIR\resources\zyra-runtime"
  StrCmp $7 "" zyraAgentUpdateAbort
  !insertmacro ZyraProofValue ROOT "$7"
  !insertmacro ZyraProofValue GUARD "$ZyraUpdateProfile\assistant\agent-server\install-handoff-desktop.json"
  !insertmacro ZyraProofValue NONCE "$ZyraAgentUpdateNonce"
  !insertmacro ZyraProofValue VERSION "${VERSION}"
  nsExec::ExecToStack /TIMEOUT=15000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "\
    $$ErrorActionPreference=$\'Stop$\'; \
    $$g=[IO.File]::ReadAllText($$env:ZYRA_INSTALL_GUARD)|ConvertFrom-Json; \
    if ($$g.version -eq 1 -and $$g.prepared -is [bool] -and $$g.prepared -and $$g.requiresReceipt -is [bool] -and $$g.requiresReceipt -and \
      $$g.root -ieq [IO.Path]::GetFullPath($$env:ZYRA_INSTALL_ROOT) -and \
      $$g.receiptNonce -is [string] -and $$g.receiptNonce -in @(([guid]$$g.receiptNonce).ToString($\'D$\'),([guid]$$g.receiptNonce).ToString($\'B$\')) -and \
      $$g.receiptNonce -ceq $$env:ZYRA_INSTALL_NONCE -and $$g.targetVersion -ceq $$env:ZYRA_INSTALL_VERSION) {exit 0}; exit 1"'
  Pop $0
  Pop $1
  System::Call 'kernel32::SetEnvironmentVariableW(w "ZYRA_INSTALL_ROOT", p 0)'
  System::Call 'kernel32::SetEnvironmentVariableW(w "ZYRA_INSTALL_GUARD", p 0)'
  System::Call 'kernel32::SetEnvironmentVariableW(w "ZYRA_INSTALL_NONCE", p 0)'
  System::Call 'kernel32::SetEnvironmentVariableW(w "ZYRA_INSTALL_VERSION", p 0)'
  StrCmp $0 "0" 0 zyraAgentUpdateAbort
!macroend
!endif
