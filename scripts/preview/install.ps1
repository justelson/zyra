# Read only. Match the per-user NSIS targets before letting the native installer
# handle the handoff. Never follow a redirected uninstall command or location.
$ErrorActionPreference = 'Stop'
$guid = 'f40d1c64-09fc-5a67-8c47-1ed366ac53d7' # app.zyra.desktop.preview
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\zyra-desktop'
$exe = Join-Path $root 'Zyra Preview.exe'
$remove = Join-Path $root 'Uninstall Zyra Preview.exe'
$installKey = "Software\$guid"
$removeKey = "Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
$machine = [Microsoft.Win32.Registry]::LocalMachine
$user = [Microsoft.Win32.Registry]::CurrentUser
if ($machine.OpenSubKey($installKey) -or $machine.OpenSubKey($removeKey) -or
    $user.OpenSubKey($installKey).GetValue('InstallLocation') -ne $root -or
    $root -ne (Join-Path $env:LOCALAPPDATA 'Programs\zyra-desktop') -or
    [Environment]::GetFolderPath('ApplicationData') -ne $env:APPDATA) {
    throw 'Unexpected Preview installation scope.'
}
$registration = $user.OpenSubKey($removeKey)
if ($registration.GetValue('UninstallString') -ne ('"' + $remove + '" /currentuser') -or
    [Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductName -ne 'Zyra Preview') {
    throw 'Unexpected Preview application identity.'
}
$registration.GetValue('DisplayVersion')
