#!/usr/bin/env node
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { desktopTuiLauncher } from "../src/desktop-tui-install.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageVersion = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
const expected = `zyra ${packageVersion}`;
const project = mkdtempSync(path.join(os.tmpdir(), "zyra-version-"));

try {
  for (const argument of ["--version", "-v", "version"]) {
    const result = spawnSync(process.execPath, [path.join(root, "bin", "zyra.mjs"), argument], {
      cwd: project,
      env: { ...process.env, ZYRA_CALLER_CWD: project },
      encoding: "utf8",
      timeout: 5000,
    });

    assert.notEqual(result.error?.code, "ETIMEDOUT", `${argument} must return without starting an agent turn`);
    assert.equal(result.status, 0, `${argument} should exit successfully: ${result.stderr}`);
    assert.equal(result.stdout.trim(), expected, `${argument} should print the package-backed Zyra version`);
    assert.equal(result.stderr, "", `${argument} should not emit an error`);
    assert.equal(existsSync(path.join(project, ".zyra")), false, `${argument} must not create project state`);
  }

  const direct = spawnSync(process.execPath, [path.join(root, "src", "zyra.mjs"), "--version"], {
    cwd: project,
    env: { ...process.env, ZYRA_CALLER_CWD: project },
    encoding: "utf8",
    timeout: 5000,
  });
  assert.notEqual(direct.error?.code, "ETIMEDOUT", "direct source version must return without starting an agent turn");
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(direct.stdout.trim(), expected);
  assert.equal(direct.stderr, "");
  assert.equal(existsSync(path.join(project, ".zyra")), false, "direct source version must not create project state");

  if (process.platform === "win32") {
    const installSource = readFileSync(path.join(root, "install.ps1"), "utf8");
    assert.match(
      installSource,
      /zyra-standalone-launcher:v2[\s\S]*\$launcherLine[\s\S]*exit \/b %ERRORLEVEL%/,
      "the standalone installer must generate a launcher that forwards arguments and the binary exit code",
    );
    assert.doesNotMatch(
      installSource,
      /zyra-standalone-launcher:v2[\s\S]*\(.*%ERRORLEVEL%.*\)/,
      "the standalone launcher cannot expand ERRORLEVEL inside a parenthesized CMD block",
    );

    const nsisInstallerSource = readFileSync(path.join(root, "desktop", "build", "installer.nsh"), "utf8");
    assert.ok(nsisInstallerSource.includes('!insertmacro ZyraInstallTerminal "stable"'));
    const terminalInstaller = readFileSync(path.join(root, "desktop", "build", "terminal-command.nsh"), "utf8");
    assert.ok(terminalInstaller.includes("desktop-tui-install-cli.mjs\" install"));

    const directDesktopFailure = spawnSync(process.execPath, ["--tui"], { encoding: "utf8" });
    assert.notEqual(directDesktopFailure.status, 0, "the regression fixture needs a failing executable invocation");
    const shimPath = path.join(project, "desktop-exit-code.cmd");
    const shim = desktopTuiLauncher(
      { platform: "win32", channel: "stable", command: shimPath, home: project, appData: project },
      { executable: process.execPath, namespace: { stateDirectory: path.join(project, "state"), channel: "desktop" } },
    );
    assert.ok(shim.endsWith('" %*\r\nexit /b %ERRORLEVEL%\r\n'));
    writeFileSync(shimPath, shim, "ascii");
    const shimFailure = spawnSync(shimPath, ["--tui"], { encoding: "utf8", shell: true });
    assert.equal(shimFailure.status, directDesktopFailure.status, "the desktop shim must return the TUI binary's actual exit code");
  }
} finally {
  rmSync(project, { recursive: true, force: true });
}

console.log("zyra version command: ok");
