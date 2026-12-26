import assert from "node:assert/strict";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendCanonicalMessage, findCanonicalMessageReceipt } from "../src/agent-server/canonical-message-ledger.mjs";
import { ZyraSessionFileManager } from "../src/agent-server/zyra-session-file.mjs";
import { ZyraSessionManager } from "../src/agent-server/zyra-session-manager.mjs";

const fixture = mkdtempSync(path.join(os.tmpdir(), "zyra-session-file-"));
const sessions = path.join(fixture, "sessions");
mkdirSync(sessions);
const sessionFile = path.join(sessions, "chat.jsonl");
const now = "2026-09-23T10:00:00.000Z";
const header = { type: "session", version: 3, id: "session_native_1", timestamp: now, cwd: fixture };
const entries = [
  { type: "message", id: "entry_user_1", parentId: null, timestamp: now, message: { role: "user", content: [{ type: "text", text: "old user" }] } },
  { type: "message", id: "entry_assistant_1", parentId: "entry_user_1", timestamp: now, message: { role: "assistant", content: [{ type: "text", text: "old assistant" }] } },
];
writeFileSync(sessionFile, `${[header, ...entries].map((entry) => JSON.stringify(entry)).join("\n")}\n`, "utf8");

function input(sequence) {
  return {
    operationId: `operation_${sequence}`,
    idempotencyKey: `voice:${sequence}`,
    conversationId: "conversation_native_1",
    messageId: `voice_user_${sequence}`,
    role: "user",
    producer: "user",
    modality: "voice",
    text: `spoken ${sequence}`,
    attachmentIds: [],
    providerItemId: `provider_${sequence}`,
    providerCompletedAt: now,
    payloadSha256: String(sequence).repeat(64),
    routeClaim: { foregroundRouteId: "route_native_1", routeEpoch: sequence, ownerClaimId: `claim_${sequence}` },
  };
}

try {
  const legacyFile = path.join(sessions, "legacy.jsonl");
  const legacyHeader = JSON.stringify({ ...header, version: 2 });
  const firstRow = JSON.stringify(entries[0]);
  const secondRow = JSON.stringify(entries[1]);
  writeFileSync(legacyFile, " \r\n");
  const blank = ZyraSessionFileManager.open(legacyFile, sessions, { sessionId: header.id, cwd: fixture });
  assert.equal(blank.getEntries().length, 0);
  assert.equal(readFileSync(legacyFile, "utf8"), " \r\n");
  for (const damaged of [
    Buffer.from([legacyHeader, firstRow, "invalid", secondRow].join("\r\n")),
    Buffer.from([legacyHeader, firstRow, "false", secondRow].join("\n")),
    Buffer.from([legacyHeader, firstRow, '{"type":"message","id":"unfinished'].join("\n")),
    // Buffer.toString would silently replace this invalid byte inside otherwise valid JSON.
    Buffer.concat([Buffer.from(legacyHeader + '\n{"type":"label","label":"'), Buffer.from([0xff]), Buffer.from('"}\n')]),
  ]) {
    writeFileSync(legacyFile, damaged);
    const recovered = ZyraSessionManager.open(legacyFile, sessions);
    assert.equal(recovered.getHeader().version, 3);
    assert.deepEqual(recovered.getEntries(), damaged.includes(Buffer.from(secondRow)) ? entries : damaged.includes(Buffer.from(firstRow)) ? [entries[0]] : []);
    assert.deepEqual(readFileSync(legacyFile), damaged, "recovery must preserve every original byte");
  }

  const intact = [legacyHeader, firstRow, ""].join("\n");
  const appended = secondRow + "\n";
  writeFileSync(legacyFile, intact);
  // Race the first descriptor read with a real second process. A revision
  // test before rename can never protect a rewrite from every writer.
  const inode = fs.statSync(legacyFile, { bigint: true }).ino;
  const { readSync, renameSync, fsyncSync } = fs;
  let injected = false;
  fs.renameSync = () => assert.fail("opening must not replace any transcript");
  fs.readSync = (...args) => {
    const bytes = readSync(...args);
    if (!injected) {
      injected = true;
      execFileSync(process.execPath, ["--input-type=module", "-e", [
        "const { ZyraSessionFileManager } = await import(process.argv[1]);",
        "ZyraSessionFileManager.open(process.argv[2], process.argv[3]).appendEntry(JSON.parse(process.argv[4]));",
      ].join("\n"), new URL("../src/agent-server/zyra-session-file.mjs", import.meta.url).href, legacyFile, sessions, secondRow],
      { windowsHide: true, timeout: 15000 });
    }
    return bytes;
  };
  syncBuiltinESMExports();
  try {
    assert.deepEqual(ZyraSessionManager.open(legacyFile, sessions).getEntries(), entries);
  } finally {
    Object.assign(fs, { readSync, renameSync });
    syncBuiltinESMExports();
  }
  assert.ok(injected);
  assert.equal(fs.statSync(legacyFile, { bigint: true }).ino, inode);
  assert.equal(readFileSync(legacyFile, "utf8"), intact + appended);
  assert.equal(fs.readdirSync(sessions).some(name => name.endsWith(".tmp")), false);

  writeFileSync(legacyFile, intact + secondRow.slice(0, -1));
  const partial = ZyraSessionFileManager.open(legacyFile, sessions);
  assert.throws(() => partial.appendMessage({ role: "user", content: "wait" }), /incomplete final record/);
  assert.equal(readFileSync(legacyFile, "utf8"), intact + secondRow.slice(0, -1));
  appendFileSync(legacyFile, secondRow.slice(-1));
  partial.appendMessage({ role: "user", content: "ready" });
  assert.equal(partial.getEntries()[2].parentId, entries[1].id);

  // A second process starts a record before the final check or inside the write itself.
  for (const hook of ["readSync", "writeFileSync"]) {
    const original = fs[hook];
    const fragment = secondRow.slice(0, -1);
    writeFileSync(legacyFile, intact);
    const writer = ZyraSessionManager.open(legacyFile, sessions);
    let injected = false;
    fs[hook] = (...args) => {
      if (!injected) {
        injected = true;
        execFileSync(process.execPath, ["-e",
          "require('node:fs').appendFileSync(process.argv[1], process.argv[2], { flush: true })",
          legacyFile, fragment], { timeout: 15000 });
      }
      return original(...args);
    };
    syncBuiltinESMExports();
    try {
      assert.throws(() => writer.appendMessage({ role: "user", content: "local" }),
        hook === "readSync" ? /changed before appending/ : /uncertain/);
    } finally {
      fs[hook] = original;
      syncBuiltinESMExports();
    }
    assert.ok(injected);
    const bytes = readFileSync(legacyFile, "utf8");
    assert.ok(bytes.startsWith(intact + fragment));
    if (hook === "readSync") {
      assert.equal(bytes, intact + fragment);
      assert.throws(() => writer.appendMessage({ role: "user", content: "wait" }), /incomplete/);
      appendFileSync(legacyFile, "}");
      writer.appendMessage({ role: "user", content: "resumed" });
      assert.equal(writer.getEntries().at(-1).parentId, entries[1].id);
    } else {
      assert.equal(bytes.split('"local"').length - 1, 1, "never retry a possible write");
      assert.deepEqual(writer.getEntries(), entries.slice(0, 1));
    }
  }

  // An append that lands while fsync runs must be visible on the warm manager.
  writeFileSync(legacyFile, intact);
  const active = ZyraSessionFileManager.open(legacyFile, sessions);
  fs.fsyncSync = fd => {
    fsyncSync(fd);
    appendFileSync(legacyFile, JSON.stringify({ type: "custom", id: "peer" }) + "\n");
  };
  syncBuiltinESMExports();
  try { active.appendEntry(entries[1]); }
  finally { fs.fsyncSync = fsyncSync; syncBuiltinESMExports(); }
  assert.deepEqual(active.getEntries().map(row => row.id), [entries[0].id, entries[1].id, "peer"]);

  const label = { type: "label", id: "label", targetId: entries[0].id, label: "CafÃ© âœ“ \uFFFD" };
  writeFileSync(legacyFile, ["\uFEFF" + legacyHeader, firstRow, " \t", JSON.stringify(label)].join("\r\n"));
  const upgraded = ZyraSessionManager.open(legacyFile, sessions);
  assert.equal(upgraded.getHeader().version, 3);
  assert.deepEqual(upgraded.getEntries().at(-1), label);
  const beforeReceipt = readFileSync(legacyFile);
  const receipt = appendCanonicalMessage(upgraded, input(4));
  assert.deepEqual(readFileSync(legacyFile).subarray(0, beforeReceipt.length), beforeReceipt);
  assert.deepEqual(findCanonicalMessageReceipt(ZyraSessionManager.open(legacyFile, sessions), "operation_4"), receipt);
  const modernWithGap = [JSON.stringify(header), firstRow, "malformed", secondRow].join("\n");
  writeFileSync(legacyFile, modernWithGap);
  assert.deepEqual(ZyraSessionManager.open(legacyFile, sessions).getEntries(), entries);
  assert.equal(readFileSync(legacyFile, "utf8"), modernWithGap);

  const firstManager = ZyraSessionFileManager.open(sessionFile, sessions);
  const secondManager = ZyraSessionFileManager.open(sessionFile, sessions);
  assert.equal(firstManager.getHeader().id, header.id);
  assert.equal(firstManager.getEntries().length, 2);

  const firstReceipt = appendCanonicalMessage(firstManager, input(1));
  assert.equal(firstReceipt.canonicalSequence, 3);
  assert.match(firstReceipt.receiptId, /^zyra_entry_/);
  assert.equal(firstManager.getEntries()[2].parentId, "entry_assistant_1");

  const secondReceipt = appendCanonicalMessage(secondManager, input(2));
  assert.equal(secondReceipt.canonicalSequence, 4);
  assert.equal(secondManager.getEntries()[3].parentId, firstManager.getEntries()[2].id);
  assert.deepEqual(findCanonicalMessageReceipt(secondManager, "operation_1"), firstReceipt);
  assert.deepEqual(appendCanonicalMessage(secondManager, input(1)), firstReceipt);

  const stored = readFileSync(sessionFile, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.equal(stored.length, 5);
  assert.equal(stored[0].type, "session");
  assert.equal(stored.at(-1).message.zyraCanonicalMessage.operationId, "operation_2");

  // Legacy exports may lack a trailing newline. A warm append should only
  // examine the separator, even when an earlier tool returned megabytes.
  const largeFile = path.join(sessions, "long.jsonl");
  const largeEntry = { ...entries[0], message: { role: "user", content: "x".repeat(2 * 1024 * 1024) + "âœ“" } };
  writeFileSync(largeFile, [header, largeEntry].map(value => JSON.stringify(value)).join("\r\n"));
  const writer = ZyraSessionFileManager.open(largeFile, sessions);
  const reader = ZyraSessionFileManager.open(largeFile, sessions);
  const originalRead = fs.readFileSync;
  let rereads = 0;
  let bytesRead = 0;
  fs.readSync = (...args) => {
    const count = readSync(...args);
    bytesRead += count;
    return count;
  };
  fs.readFileSync = (...args) => { rereads++; return originalRead(...args); };
  syncBuiltinESMExports();
  try {
    writer.appendMessage({ role: "assistant", content: "first" });
    writer.appendMessage({ role: "user", content: "second" });
  } finally {
    fs.readSync = readSync;
    fs.readFileSync = originalRead;
    syncBuiltinESMExports();
  }
  assert.equal(bytesRead, 2, "only the final separator byte per warm append");
  assert.equal(rereads, 0, "unchanged transcripts must not be read in full at append");
  reader.appendMessage({ role: "assistant", content: "third" });
  const rows = readFileSync(largeFile, "utf8").trimEnd().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[1], largeEntry);
  assert.deepEqual(rows.slice(2).map(row => row.message.content), ["first", "second", "third"]);
  assert.equal(rows[4].parentId, rows[3].id);
  assert.equal(writer.getEntries().at(-1).id, rows[4].id);

  const outsideDirectory = path.join(fixture, "outside");
  mkdirSync(outsideDirectory);
  const outsideFile = path.join(outsideDirectory, "chat.jsonl");
  appendFileSync(outsideFile, "not a session");
  assert.throws(() => ZyraSessionFileManager.open(outsideFile, sessions), /inside its project session folder/);

  const { SessionManager } = await import("../src/runtime/engine/src/index.js");
  const compatible = SessionManager.open(sessionFile, sessions);
  assert.equal(compatible.getEntries().length, 4);
  assert.equal(compatible.getEntries().at(-1).message.zyraCanonicalMessage.operationId, "operation_2");

  const deferredSessions = path.join(fixture, "deferred-sessions");
  mkdirSync(deferredSessions);
  const deferredManager = SessionManager.create(fixture, deferredSessions, { id: "session_deferred_voice" });
  const deferredFile = deferredManager.getSessionFile();
  assert.equal(existsSync(deferredFile), false);
  const deferredReceipt = appendCanonicalMessage(deferredManager, input(3));
  assert.equal(deferredReceipt.canonicalSequence, 1);
  assert.equal(existsSync(deferredFile), true);
  assert.equal(deferredManager.getEntries().length, 1);
  assert.equal(deferredManager.getEntries()[0].message.zyraCanonicalMessage.operationId, "operation_3");

  deferredManager.appendMessage({ role: "assistant", content: [] });
  const deferredRecords = readFileSync(deferredFile, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.equal(deferredRecords.length, 3);
  assert.equal(deferredRecords.at(-1).message.role, "assistant");
} finally {
  rmSync(fixture, { recursive: true, force: true });
}

console.log("Zyra native session-file append and legacy-format interop: ok");
