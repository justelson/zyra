import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { checkAssistedHandoff } from './check-assisted-handoff.mjs';
const root = path.resolve(import.meta.dirname, '..');
const source = await readFile(path.join(root, 'build/agent-update-handoff.nsh'), 'utf8');
assert.match(source, /!macro customCheckAppRunning/);
assert.doesNotMatch(source, /taskkill|Stop-Process|KILL_PROCESS/, 'the scoped handoff never kills app images');
assert.match(source, /installer-pending-\$\{VERSION\}.*[\s\S]*installer-ready-\$\{VERSION\}/);
assert.match(source, /SetShellVarContext current\s+StrCpy \$ZyraUpdateProfile "\$APPDATA\\\$\{PRODUCT_NAME\}"/,
  'An all-users install must resolve the initiating user before reading consent or writing a success receipt');
assert.doesNotMatch(source, /\$APPDATA\\\$\{PRODUCT_NAME\}\\(?:updates|assistant)/, 'A later change of installation mode must not redirect user files');
assert.match(source, /UAC_AsUser_Call Function ZyraWriteUserReceipt/, 'An elevated child must return the receipt through the original process');
if (process.platform !== 'win32') { console.log('SKIP NSIS compilation on non-Windows; handoff source safety assertions passed'); }
else {
  const { getMakeNsisPath, getNsisPluginsPath } = await import('app-builder-lib/out/toolsets/windows.js');
  const compiler = await getMakeNsisPath();
  const plugins = path.join(await getNsisPluginsPath(), 'x86-unicode');
  const executable = compiler.path;
  const compilerEnv = { ...process.env, ...compiler.env };
  if (!existsSync(executable)) throw new Error('NSIS compiler unavailable. Installer syntax gate remains pending.');
  const directory = await mkdtemp(path.join(tmpdir(), 'zyra-nsis-syntax-'));
  try {
    // Preview includes the product script before the standard NSIS headers.
    // Preloading LogicLib here would hide missing imports in top-level functions.
    await writeFile(path.join(directory, 'fixture.nsi'), `Unicode true
!define PROJECT_DIR "${root}"
!addplugindir /x86-unicode "${plugins}"
!define APP_ID "com.zyra.test.syntax"
!define APP_FILENAME "Zyra Syntax Fixture"
!define PRODUCT_NAME "Zyra Syntax Profile"
!define APP_EXECUTABLE_FILENAME "NonexistentFixture.exe"
!define VERSION "0.8.0-dev.1"
!include "\${PROJECT_DIR}\\build\\preview-installer.nsh"
!include "LogicLib.nsh"
Var appExe
Name "Syntax check only"
OutFile "${path.join(directory, 'fixture.exe')}"
InstallDir "$TEMP/Zyra Syntax Fixture"
RequestExecutionLevel user
Function .onInit
 !insertmacro customInit
FunctionEnd
Section
 !insertmacro customCheckAppRunning
 StrCpy $appExe "$INSTDIR\\\${APP_EXECUTABLE_FILENAME}"
 !insertmacro customInstall
SectionEnd
`);
    // electron-builder compiles a separate uninstaller pass and treats warnings
    // as errors. Never execute either generated fixture installer.
    await writeFile(path.join(directory, 'uninstaller.nsi'), `Unicode true
!define BUILD_UNINSTALLER
!define isUpdated "0 = 1"
!define PROJECT_DIR "${root}"
!addplugindir /x86-unicode "${plugins}"
!define APP_ID "com.zyra.test.syntax"
!define APP_FILENAME "Zyra Syntax Fixture"
!define PRODUCT_NAME "Zyra Syntax Profile"
!define APP_EXECUTABLE_FILENAME "NonexistentFixture.exe"
!define VERSION "0.8.0-dev.1"
!include "\${PROJECT_DIR}\\build\\preview-installer.nsh"
!include "LogicLib.nsh"
Name "Uninstaller syntax check only"
OutFile "${path.join(directory, 'uninstaller-fixture.exe')}"
InstallDir "$TEMP/Zyra Syntax Fixture"
RequestExecutionLevel user
Section
 WriteUninstaller "$INSTDIR\\unused-uninstaller.exe"
SectionEnd
Section "Uninstall"
 !insertmacro customCheckAppRunning
 !insertmacro customUnInstall
SectionEnd
`);
    const uninstall = spawnSync(executable, ['/WX', '/V2', path.join(directory, 'uninstaller.nsi')], { encoding: 'utf8', timeout: 15_000, windowsHide: true, env: compilerEnv });
    assert.equal(uninstall.status, 0, uninstall.stdout + uninstall.stderr);
    assert.equal(existsSync(path.join(directory, 'uninstaller-fixture.exe')), true);
    const result = spawnSync(executable, ['/WX', '/V4', path.join(directory, 'fixture.nsi')], { encoding: 'utf8', timeout: 15_000, windowsHide: true, env: compilerEnv });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(existsSync(path.join(directory, 'fixture.exe')), true);
    // /PPO skips plug-in registration. Inspect the real compiler trace instead.
    assert.ok(result.stdout.includes('$APPDATA\\Zyra Syntax Profile') && result.stdout.includes('$ZyraUpdateProfile\\updates\\installer-requests'), 'actual NSIS expansion must target the product profile, not the installation folder');
    assert.ok(!result.stdout.includes('$APPDATA\\Zyra Syntax Fixture\\updates'), 'installation folder identity must never locate consent flags');
    console.log('PASS actual NSIS installer/uninstaller compilation with warnings-as-errors, manual/automatic flags, exact-file wait and success receipt. No installer executed.');
    await checkAssistedHandoff({ root, directory, executable, compilerEnv, plugins });
  } finally { await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
}
