import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// This fixture only executes the handoff macros. It never modifies the registry,
// launches the app, installs files, prompts for elevation or uses a real profile.
export async function checkAssistedHandoff({ root, directory, executable, compilerEnv, plugins }) {
  const user = await mkdtemp(path.join(process.env.APPDATA, 'Zyra-only-fixture-'));
  const product = path.basename(user);
  const common = path.join(process.env.ProgramData, product);
  const installDir = path.join(directory, "Example & Co's App");
  const version = '0.8.7';
  const marker = path.join(installDir, 'resources/zyra-runtime/src/agent-server');
  const requests = path.join(user, 'updates');
  const agent = path.join(user, 'assistant/agent-server');
  const guard = path.join(agent, 'install-handoff-desktop.json');
  const success = path.join(agent, 'install-success-' + version + '.flag');
  const pending = path.join(requests, 'installer-pending-' + version + '.flag');
  const ready = path.join(requests, 'installer-ready-' + version + '.flag');
  const binary = path.join(directory, 'handoff-test.exe');
  const script = path.join(directory, 'handoff-test.nsi');
  const includeDir = path.join(root, 'node_modules/app-builder-lib/templates/nsis/include');
  const run = (file, args) => spawnSync(file, args, { encoding: 'utf8', timeout: 20_000, windowsHide: true, env: compilerEnv });
  try {
    assert.equal(existsSync(common), false);
    for (const dir of [marker, requests, agent]) await mkdir(dir, { recursive: true });
    await writeFile(path.join(marker, 'update-maintenance.mjs'), '');
    await writeFile(script, String.raw`Unicode true
!include "LogicLib.nsh"
!addincludedir "${includeDir}"
!addplugindir /x86-unicode "${plugins}"
!include "UAC.nsh"
!define PROJECT_DIR "${root}"
!define PRODUCT_NAME "${product}"
!define APP_EXECUTABLE_FILENAME "NonexistentFixture.exe"
!define VERSION "${version}"
!define isUpdated "1 = 1"
!define ZYRA_ASSISTED_HANDOFF
Var installMode
!macro setInstallModePerAllUsers
  SetShellVarContext all
  StrCpy $installMode "all"
!macroend
!include "${root}\build\agent-update-handoff.nsh"
OutFile "${binary}"
RequestExecutionLevel user
SilentInstall silent
Function .onInit
  StrCpy $INSTDIR "${installDir}"
  !insertmacro setInstallModePerAllUsers
  SetErrorLevel 41
  !insertmacro ZyraPrepareAgentUpdate
FunctionEnd
Section
  !insertmacro customCheckAppRunning
  StrCmp $ZyraAgentUpdateConfirmed 1 +2
    Abort
  StrCmp $APPDATA "${process.env.ProgramData}" +2
    Abort
  !insertmacro ZyraRecordAgentUpdateSuccess
  SetErrorLevel 0
SectionEnd
`);
    const compile = run(executable, ['/WX', '/V3', script]);
    assert.equal(compile.status, 0, compile.stdout + compile.stderr);
    const nonce = randomUUID();
    const value = { version: 1, prepared: true, requiresReceipt: true, receiptNonce: nonce, targetVersion: version, root: realpathSync.native(path.join(installDir, 'resources/zyra-runtime')).toLowerCase() };
    for (const [reason, change, key] of [
      ['missing guard', null, nonce],
      ['wrong ready', {}, randomUUID()],
      ['wrong nonce', { receiptNonce: randomUUID() }, nonce],
      ['wrong scope', { root: directory }, nonce],
      ['wrong target', { targetVersion: '0.8.9' }, nonce],
      ['not prepared', { prepared: false }, nonce],
      ['unverified pending', { requiresReceipt: false }, nonce],
      ['verified', {}, nonce],
    ]) {
      if (change) await writeFile(guard, JSON.stringify({ ...value, ...change }));
      await writeFile(pending, nonce);
      await writeFile(ready, key);
      const attempt = run(binary, ['/S']);
      assert.ifError(attempt.error);
      assert.equal(existsSync(common), false, 'no ProgramData request or receipt');
      if (reason === 'verified') {
        assert.equal(attempt.status, 0, 'verified user handoff failed');
        assert.equal(await readFile(success, 'utf8'), nonce);
        assert.equal(existsSync(ready) || existsSync(pending), false);
      } else {
        assert.notEqual(attempt.status, 0, reason);
        assert.equal(existsSync(success), false, reason);
        assert.equal(await readFile(pending, 'utf8'), nonce, reason);
        assert.equal(await readFile(ready, 'utf8'), key, reason);
      }
    }
    console.log('PASS assisted Windows handoff in all-users mode, exact user receipt, wrong proofs rejected, shell scope restored.');
  } finally { await rm(user, { recursive: true, force: true, maxRetries: 5 }); }
}
