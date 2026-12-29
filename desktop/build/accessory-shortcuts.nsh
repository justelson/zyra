; Keep Start, pinned relaunch commands and native window AppUserModelIDs in sync.
!macro ZyraAccessoryLink KIND LABEL SUFFIX
  CreateShortCut "$SMPROGRAMS\Zyra Accessories${SUFFIX}\Zyra ${LABEL}${SUFFIX}.lnk" "$appExe" "--zyra-accessory=${KIND}" "$INSTDIR\resources\accessories\${KIND}.ico" 0 "" "" "Zyra ${LABEL}${SUFFIX}"
  WinShell::SetLnkAUMI "$SMPROGRAMS\Zyra Accessories${SUFFIX}\Zyra ${LABEL}${SUFFIX}.lnk" "${APP_ID}.${KIND}"
!macroend

!macro ZyraRemoveAccessoryLink KIND LABEL SUFFIX
  WinShell::UninstAppUserModelId "${APP_ID}.${KIND}"
  WinShell::UninstShortcut "$SMPROGRAMS\Zyra Accessories${SUFFIX}\Zyra ${LABEL}${SUFFIX}.lnk"
  Delete "$SMPROGRAMS\Zyra Accessories${SUFFIX}\Zyra ${LABEL}${SUFFIX}.lnk"
!macroend

!macro ZyraInstallAccessoryLinks SUFFIX
  CreateDirectory "$SMPROGRAMS\Zyra Accessories${SUFFIX}"
  !insertmacro ZyraAccessoryLink "browser" "Browser" "${SUFFIX}"
  !insertmacro ZyraAccessoryLink "terminal" "Terminal" "${SUFFIX}"
  !insertmacro ZyraAccessoryLink "files" "File Explorer" "${SUFFIX}"
  !insertmacro ZyraAccessoryLink "devscope" "DevScope" "${SUFFIX}"
!macroend

!macro ZyraRemoveAccessoryLinks SUFFIX
  !insertmacro ZyraRemoveAccessoryLink "browser" "Browser" "${SUFFIX}"
  !insertmacro ZyraRemoveAccessoryLink "terminal" "Terminal" "${SUFFIX}"
  !insertmacro ZyraRemoveAccessoryLink "files" "File Explorer" "${SUFFIX}"
  !insertmacro ZyraRemoveAccessoryLink "devscope" "DevScope" "${SUFFIX}"
  RMDir "$SMPROGRAMS\Zyra Accessories${SUFFIX}"
!macroend
