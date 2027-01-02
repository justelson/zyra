// node scripts/test-memory-policy.mjs — leaf policy only, no server or SDK.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMixedThread, markMixedThread, readMemoryPolicy, saveMemoryPolicy } from "../src/memory/memory-policy.mjs";

const root = mkdtempSync(join(tmpdir(), "zyra-policy-"));
const defaults = { allowToolChats: false, minRemainingPercent: 25, consolidationModel: "auto" };
try {
  const settings = join(root, ".zyra");
  const file = join(settings, "memory-policy.json");
  const other = join(root, "other-host");
  assert.deepEqual(readMemoryPolicy(root), defaults);
  assert.equal(isMixedThread(root, "chat-1"), false);
  assert.equal(existsSync(settings), false);
  const pin = "opencode-harness/openai-codex/team/gpt-mini:1";
  await Promise.all([
    saveMemoryPolicy(root, { allowToolChats: true }),
    saveMemoryPolicy(root, { consolidationModel: `  ${pin} ` }),
    saveMemoryPolicy(root, { minRemainingPercent: 0 }),
  ]);
  const saved = { allowToolChats: true, minRemainingPercent: 0, consolidationModel: pin };
  assert.deepEqual(readMemoryPolicy(root), saved);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), saved);
  assert.deepEqual(readdirSync(settings), ["memory-policy.json"]);
  assert.deepEqual(readMemoryPolicy(other), defaults);
  for (const patch of [null, {}, [], 1, new Date(), Object.create({ allowToolChats: true }),
    { dataRoot: other }, { path: other, allowToolChats: false }, JSON.parse('{"__proto__":{}}'),
    ...[1, "false", undefined, null].map(allowToolChats => ({ allowToolChats })),
    ...[-1, 1.5, 101, "25", null, Infinity, NaN].map(minRemainingPercent => ({ minRemainingPercent })),
    ...[null, ["auto"], "", "model", "bad/ no", "foo/bar/../x", "foo//x", "../x"].map(consolidationModel => ({ consolidationModel }))]) {
    await assert.rejects(saveMemoryPolicy(root, patch));
  }
  assert.deepEqual(readMemoryPolicy(root), saved);
  assert.deepEqual(await saveMemoryPolicy(root, { minRemainingPercent: 100, consolidationModel: "auto" }),
    { ...saved, minRemainingPercent: 100, consolidationModel: "auto" });
  for (const damaged of ['{"allowToolChats":true,', '{"allowToolChats":"yes"}']) {
    writeFileSync(file, damaged);
    assert.deepEqual(readMemoryPolicy(root), defaults);
    await assert.rejects(saveMemoryPolicy(root, { minRemainingPercent: 5 }));
    assert.equal(readFileSync(file, "utf8"), damaged);
  }
  console.log("PASS: defaults, host isolation, locked partial writes, normalized IDs, strict validation and corruption safety");

  const mixed = join(settings, "memory", "mixed");
  for (const id of ["chat-1", "..", "NUL.txt", "../../outside", "a/b", "a:b", "a-b", "x".repeat(200)]) {
    assert.equal(isMixedThread(root, id), false);
    markMixedThread(root, id);
    markMixedThread(root, id);
    assert.equal(isMixedThread(root, id), true);
    assert.equal(isMixedThread(other, id), false);
  }
  assert.equal(readdirSync(mixed).length, 8);
  assert.equal(readFileSync(join(mixed, "chat-1"), "utf8"), "");
  assert.equal(existsSync(join(settings, "outside")), false);
  assert.equal(isMixedThread(root, undefined), false);
  assert.throws(() => markMixedThread(root, " "));
  const elsewhere = join(root, "unrelated");
  mkdirSync(elsewhere);
  mkdirSync(join(other, ".zyra", "memory"), { recursive: true });
  symlinkSync(elsewhere, join(other, ".zyra", "memory", "mixed"), "junction");
  assert.throws(() => markMixedThread(other, "chat-1"));
  const linked = join(root, "linked-host");
  mkdirSync(linked);
  symlinkSync(elsewhere, join(linked, ".zyra"), "junction");
  assert.deepEqual(readMemoryPolicy(linked), defaults);
  await assert.rejects(saveMemoryPolicy(linked, { allowToolChats: true }));
  assert.throws(() => markMixedThread(linked, "chat-1"));
  assert.deepEqual(readdirSync(elsewhere), []);
  console.log("PASS: scoped, idempotent, traversal- and junction-safe mixed thread markers");
} finally {
  rmSync(root, { recursive: true, force: true });
}
