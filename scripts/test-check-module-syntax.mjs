import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("./check-module-syntax.mjs", import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), "zyra-syntax-"));
const run = (...args) => spawnSync(process.execPath, args, { cwd, encoding: "utf8", windowsHide: true });

try {
  const cases = [
    ["entry point.mjs", "#!/usr/bin/env node\nimport './missing.mjs'; await Promise.resolve(); export const a = 1;"],
    ["other.mjs", "\uFEFFexport const a = '☁'; throw Error('evaluated');"],
    ["side-effect.mjs", "import fs from 'node:fs'; fs.writeFileSync('ran', 'yes')"],
    ["common.cjs", "module.exports = 1; return;"],
    ["duplicate.mjs", "const x = 1; export { x }; export { x };"],
    ["broken.mjs", "export const broken = ;"],
    ["return.mjs", "return;"],
    ["absent.mjs", null]
  ];
  for (const [path, source] of cases) if (source !== null) writeFileSync(join(cwd, path), source);
  const good = cases.slice(0, 4).map(([path]) => path);
  const batch = (...paths) => run("--experimental-vm-modules", checker, ...paths);
  const success = batch(...good);
  assert.equal(success.status, 0, success.stderr);
  assert.equal(run(checker, ...good).status, 0, "native fallback without vm modules");
  const invalid = run(checker, "broken.mjs");
  assert.notEqual(invalid.status, 0, "the native fallback must also reject invalid modules");
  assert.match(invalid.stderr, /broken\.mjs/);
  assert.match(invalid.stderr, /SyntaxError/);
  for (const [path] of cases.slice(4)) {
    const native = run("--check", path);
    assert.notEqual(native.status, 0);
    const result = batch(...good, path);
    assert.equal(result.status, native.status, path);
    assert.ok(result.stderr.includes(path), result.stderr);
    if (path !== "absent.mjs") assert.match(result.stderr, /SyntaxError/);
  }
  assert.equal(existsSync(join(cwd, "ran")), false, "syntax checks must not evaluate modules");
  console.log("Syntax checks preserve native diagnostics and never evaluate or link modules.");
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
