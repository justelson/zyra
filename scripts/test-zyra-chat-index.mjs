import assert from "node:assert/strict";
import fs, { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { CanonicalChatCatalog } from "../src/agent-server/catalog.mjs";
import { CanonicalChatIndex } from "../src/agent-server/chat-index.mjs";
import { readSavedComposerConfiguration } from "../src/agent-server/composer-configuration.mjs";
import { MAX_EAGER_HISTORY_TOOL_RESULT_BYTES, historyQuestionCallIds, projectLoadedHistoryEntries } from "../src/agent-server/history-bodies.mjs";
import { getProjectSessionsDir } from "../src/project-paths.mjs";

const catalogSource = readFileSync(new URL('../src/agent-server/catalog.mjs', import.meta.url), 'utf8');
const chatIndexSource = readFileSync(new URL('../src/agent-server/chat-index.mjs', import.meta.url), 'utf8');
assert.doesNotMatch(catalogSource, /zyra-sdk\.mjs/, 'catalog startup must not import the full Zyra runtime');
assert.doesNotMatch(chatIndexSource, /zyra-sdk\.mjs/, 'chat indexing must keep its project path helper narrow');

const root = mkdtempSync(path.join(os.tmpdir(), "zyra-chat-index-test-"));
const project = path.join(root, "project");
const reassignedProject = path.join(root, "reassigned-project");
const stateDirectory = path.join(root, "state");
const sessionsDirectory = getProjectSessionsDir(project);
const sessionPath = path.join(sessionsDirectory, "canonical.jsonl");
const partialProject = path.join(root, "partial-project");
const partialSessionsDirectory = getProjectSessionsDir(partialProject);
const partialSessionPath = path.join(partialSessionsDirectory, "partial.jsonl");
const rewriteProject = path.join(root, "rewrite-project");
const rewriteSessionsDirectory = getProjectSessionsDir(rewriteProject);
const rewriteSessionPath = path.join(rewriteSessionsDirectory, "rewrite.jsonl");
mkdirSync(sessionsDirectory, { recursive: true });
mkdirSync(partialSessionsDirectory, { recursive: true });
mkdirSync(rewriteSessionsDirectory, { recursive: true });
mkdirSync(reassignedProject, { recursive: true });

const oversizedRecent = projectLoadedHistoryEntries([{
  type: "message",
  id: "entry:oversized-recent",
  message: {
    role: "toolResult",
    toolCallId: "tool:oversized-recent",
    toolName: "read",
    content: [{ type: "text", text: "x".repeat(MAX_EAGER_HISTORY_TOOL_RESULT_BYTES + 1) }]
  }
}], 0, { toolResultBodies: "lazy-v1", canonicalChatId: "canonical:oversized" });
assert.ok(oversizedRecent[0].historyBodyRef, "a recent body larger than the eager byte budget remains on demand");
assert.ok(JSON.stringify(oversizedRecent).length < 2_000, "oversized recent bodies cannot overflow the history response");

const lines = [
  { type: "session", id: "canonical:test", timestamp: "2026-07-01T00:00:00.000Z", cwd: project },
  {
    type: "message", id: "entry:user", timestamp: "2026-07-01T00:00:01.000Z",
    message: {
      id: "message:user", role: "user", timestamp: Date.parse("2026-07-01T00:00:01.000Z"),
      content: [{ type: "text", text: "Preserve every canonical event" }, { type: "image", mimeType: "image/png", data: "aGVsbG8=" }]
    }
  },
  {
    type: "message", id: "entry:assistant", timestamp: "2026-07-01T00:00:02.000Z",
    message: {
      id: "message:assistant", role: "assistant", timestamp: Date.parse("2026-07-01T00:00:02.000Z"),
      content: [
        { type: "thinking", thinking: "Check the source." },
        { type: "toolCall", id: "tool:1", name: "read", arguments: { path: "file.ts" } },
        { type: 'toolCall', id: 'tool:hidden-title', name: 'set_chat_title', arguments: { title: 'Hidden metadata' } }
      ]
    }
  },
  {
    type: "message", id: "entry:tool", timestamp: "2026-07-01T00:00:03.000Z",
    message: {
      id: "message:tool", role: "toolResult", toolCallId: "tool:1", toolName: "read", isError: false,
      timestamp: Date.parse("2026-07-01T00:00:03.000Z"), content: [{ type: "text", text: "file contents" }]
    }
  }
];
writeFileSync(sessionPath, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);

try {
  const index = new CanonicalChatIndex({ stateDirectory });
  const first = await index.listProjects([project]);
  assert.equal(first.length, 1);
  assert.equal(first[0].canonicalChatId, "canonical:test");
  assert.equal(first[0].displayMessageCount, 2);
  assert.equal(first[0].toolCallCount, 1, 'hidden title metadata is not a user-visible Action');
  assert.equal(first[0].imageCount, 1);

  const latest = index.history("canonical:test", { limit: 1 });
  assert.equal(latest.entries[0].message.role, "toolResult");
  assert.equal(latest.pageInfo.startCursor, "2");
  assert.equal(latest.pageInfo.hasOlder, true);
  const older = index.history("canonical:test", { before: latest.pageInfo.oldestCursor, limit: 2 });
  assert.equal(older.entries[0].message.role, "user");
  assert.equal(older.entries[1].message.content[1].type, "toolCall");

  appendFileSync(sessionPath, `${JSON.stringify({
    type: "message", id: "entry:error", timestamp: "2026-07-01T00:00:04.000Z",
    message: { id: "message:error", role: "assistant", stopReason: "error", errorMessage: "provider failed", content: [] }
  })}\n`);
  const appended = await index.listProjects([project]);
  assert.equal(appended[0].messageCount, 4);
  assert.equal(appended[0].errorCount, 1);

  const partialSession = JSON.stringify({ type: 'session', id: 'canonical:partial', timestamp: '2026-07-01T00:00:00.000Z', cwd: partialProject });
  const partialMessage = JSON.stringify({ type: 'message', id: 'entry:partial', message: { id: 'message:partial', role: 'user', content: [{ type: 'text', text: 'completed later' }] } });
  const partialSplit = Math.floor(partialMessage.length / 2);
  writeFileSync(partialSessionPath, `${partialSession}\n${partialMessage.slice(0, partialSplit)}`);
  let partial = await index.listProjects([partialProject]);
  assert.equal(partial[0].messageCount, 0, 'an unterminated partial JSONL tail is retained for the next scan');
  appendFileSync(partialSessionPath, `${partialMessage.slice(partialSplit)}\n`);
  partial = await index.listProjects([partialProject]);
  assert.equal(partial[0].messageCount, 1, 'completing a partial JSONL tail indexes the entry exactly once');

  const rewriteSession = JSON.stringify({ type: 'session', id: 'canonical:rewrite', timestamp: '2026-07-01T00:00:00.000Z', cwd: rewriteProject });
  const rewriteLine = (text) => JSON.stringify({ type: 'message', id: 'entry:rewrite', message: { id: 'message:rewrite', role: 'user', content: [{ type: 'text', text }] } });
  writeFileSync(rewriteSessionPath, `${rewriteSession}\n${rewriteLine('AAAA')}\n`);
  let rewritten = await index.listProjects([rewriteProject]);
  assert.equal(rewritten[0].title, 'AAAA');
  writeFileSync(rewriteSessionPath, `${rewriteSession}\n${rewriteLine('BBBB')}\n`);
  const rewriteTime = new Date(Date.now() + 2_000);
  utimesSync(rewriteSessionPath, rewriteTime, rewriteTime);
  rewritten = await index.listProjects([rewriteProject]);
  assert.equal(rewritten[0].title, 'BBBB', 'a same-size transcript rewrite forces a complete rescan');
  await checkSessionReplacement();
  await checkCheckpointIsolation();
  await checkAppendBoundaries();
  await checkFragmentedRecords();
  await checkSettingsRewrite();

  const catalog = new CanonicalChatCatalog({ stateDirectory });
  catalog.registerProject(project);
  const beforeUpdate = await catalog.list({ allProjects: true });
  assert.equal(beforeUpdate[0].title, "Preserve every canonical event");
  await catalog.updateChat("canonical:test", { title: "Canonical parity", project: reassignedProject });
  const afterUpdate = await catalog.find("canonical:test", { allProjects: true });
  assert.equal(afterUpdate.title, "Canonical parity");
  assert.equal(afterUpdate.project, path.resolve(reassignedProject));
  assert.equal(afterUpdate.sessionPath, path.resolve(sessionPath), "metadata changes must not move transcript storage");

  const liveMessage = { type: "message", id: "entry:live-voice", message: { id: "message:live-voice", role: "assistant", content: [{ type: "text", text: "Saved on the running PC" }] } };
  appendFileSync(sessionPath, `${JSON.stringify(liveMessage)}\n`);
  const historyAfterCommit = await catalog.history("canonical:test", { limit: 1, entryLocators: true });
  assert.deepEqual(historyAfterCommit.entries[0].message, liveMessage.message, "history must see a runtime append without a catalog listing first");
  assert.equal(historyAfterCommit.entries[0].historyEntryIndex, 4);
  assert.equal(historyAfterCommit.chat.title, "Canonical parity", "refreshing the file preserves catalog overrides");
  assert.equal(historyAfterCommit.chat.project, path.resolve(reassignedProject));

  const historicalToolEntries = [];
  for (let indexValue = 0; indexValue < 20; indexValue += 1) {
    const toolCallId = `tool:bulk:${indexValue}`;
    const toolName = indexValue === 0 ? "edit" : "read";
    historicalToolEntries.push({
      type: "message", id: `entry:bulk-assistant:${indexValue}`, timestamp: `2026-07-01T00:01:${String(indexValue).padStart(2, "0")}.000Z`,
      message: {
        id: `message:bulk-assistant:${indexValue}`, role: "assistant",
        content: [{ type: "toolCall", id: toolCallId, name: toolName, arguments: { path: `fixture-${indexValue}.txt` } }]
      }
    }, {
      type: "message", id: `entry:bulk-tool:${indexValue}`, timestamp: `2026-07-01T00:02:${String(indexValue).padStart(2, "0")}.000Z`,
      message: {
        id: `message:bulk-tool:${indexValue}`, role: "toolResult", toolCallId, toolName, isError: false,
        content: [
          { type: "text", text: `output-${indexValue}:${"x".repeat(10_000)}` },
          ...([0, 19].includes(indexValue) ? [{ type: "image", data: `fixture-image-${indexValue}`, mimeType: "image/png" }] : [])
        ]
      }
    });
  }
  appendFileSync(sessionPath, `${historicalToolEntries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  await index.listProjects([project]);
  const eagerHistory = index.history("canonical:test", { limit: 100 });
  const lazyHistory = index.history("canonical:test", { limit: 100, toolResultBodies: "lazy-v1" });
  const deferredEntries = lazyHistory.entries.filter((entry) => entry.historyBodyRef);
  const onDemandHistory = index.history("canonical:test", { limit: 100, toolResultBodies: "lazy-desktop-v2" });
  const onDemandResults = onDemandHistory.entries.filter(entry => entry.message?.role === "toolResult");
  assert.equal(onDemandResults.length, 21);
  assert.ok(onDemandResults.every(entry => entry.historyBodyRef && !("content" in entry.message)), "Desktop defers every saved output, including the newest results");
  const onDemandLoaded = projectLoadedHistoryEntries(historicalToolEntries, 0, { toolResultBodies: "lazy-desktop-v2", canonicalChatId: "canonical:test" });
  assert.ok(onDemandLoaded.filter(entry => entry.message?.role === "toolResult").every(entry => entry.historyBodyRef), "SDK-backed history uses the same on-demand policy");
  assert.equal(deferredEntries.length, 6, "only the latest 15 of 21 tool results should keep eager bodies");
  assert.equal("content" in deferredEntries[0].message, false, "deferred history must distinguish an omitted body from a canonical empty result");
  assert.equal(deferredEntries.some((entry) => entry.historyBodyRef.toolName === "edit"), true, "old mutation results follow the same lazy-body policy");
  const deferredImageEntry = deferredEntries.find((entry) => entry.id === "entry:bulk-tool:0");
  assert.equal(deferredImageEntry.historyBodyRef.imageCount, 1, "deferred references preserve image metadata without embedding image bytes");
  assert.deepEqual(deferredImageEntry.historyBodyRef.contentTypes, ["text", "image"]);
  const eagerImageEntry = lazyHistory.entries.find((entry) => entry.id === "entry:bulk-tool:19");
  assert.equal(eagerImageEntry.message.content[1].data, "fixture-image-19", "the newest 15 tool results remain complete, including images");
  const pairedLatest = index.history("canonical:test", { limit: 1, toolResultBodies: "lazy-v1" });
  assert.deepEqual(pairedLatest.entries.map((entry) => entry.id), ["entry:bulk-assistant:19", "entry:bulk-tool:19"], "lazy pages keep a boundary tool result paired with its assistant tool call");
  const newestPage = index.history("canonical:test", { limit: 30, toolResultBodies: "lazy-v1" });
  const olderPage = index.history("canonical:test", { before: newestPage.pageInfo.oldestCursor, limit: 30, toolResultBodies: "lazy-v1" });
  assert.equal(olderPage.entries.filter((entry) => entry.message?.role === "toolResult").every((entry) => entry.historyBodyRef), true, "older pages do not create another eager-output window");
  assert.ok(JSON.stringify(lazyHistory).length < JSON.stringify(eagerHistory).length * 0.8, "deferred history must avoid transporting old tool outputs");
  const sidecar = readFileSync(path.join(stateDirectory, "chat-index-v3.json"), "utf8");
  assert.equal(sidecar.includes("output-0:"), false, "the rebuildable sidecar must never duplicate canonical output bodies");
  const hydrated = index.entryBody("canonical:test", deferredEntries[0].historyBodyRef);
  assert.match(hydrated.entry.message.content[0].text, /^file contents$|^output-/, "an indexed body reference must hydrate the exact canonical entry");
  const hydratedImage = index.entryBody("canonical:test", deferredImageEntry.historyBodyRef);
  assert.equal(hydratedImage.entry.message.content[1].data, "fixture-image-0", "on-demand hydration preserves canonical image bodies exactly");
  assert.equal((await index.searchToolResults("canonical:test", "fixture-image-0")).length, 0, "deferred search skips image payload bytes");
  assert.throws(
    () => index.entryBody("canonical:test", { ...deferredEntries[0].historyBodyRef, entryId: "wrong-entry" }),
    /does not match|stale/,
    "body hydration must reject stale or forged entry references"
  );
  assert.throws(
    () => index.entryBody("canonical:test", { ...deferredEntries[0].historyBodyRef, entrySha256: "0".repeat(64) }),
    /stale/,
    "body hydration must bind the reference to the exact canonical line"
  );

  appendFileSync(sessionPath, `${[
    { type: "message", id: "control-call", timestamp: "2026-07-01T01:00:00.000Z", message: { role: "assistant", content: [{ type: "toolCall", id: "question-call", name: "request_user_input", arguments: { questions: [] } }] } },
    { type: "message", id: "control-result", timestamp: "2026-07-01T01:00:01.000Z", message: { role: "toolResult", toolCallId: "question-call", toolName: "request_user_input", details: { requestId: "owned-question", cancelled: true }, content: [] } },
    { type: "message", id: "unnamed-control-call", timestamp: "2026-07-01T01:00:02.000Z", message: { role: "assistant", content: [{ type: "toolCall", id: "unnamed-question-call", name: "request_user_input", arguments: { questions: [] } }] } },
    { type: "custom", id: "question-wait-note", timestamp: "2026-07-01T01:00:02.500Z", customType: "session-metadata", data: { waiting: true } },
    { type: "message", id: "unnamed-control-result", timestamp: "2026-07-01T01:00:03.000Z", message: { role: "toolResult", toolCallId: "unnamed-question-call", details: { requestId: "owned-unnamed-question" }, content: [] } }
  ].map(entry => JSON.stringify(entry)).join("\n")}\n`);
  await index.listProjects([project]);
  const controlHistory = index.history("canonical:test", { limit: 4, toolResultBodies: "lazy-desktop-v2" });
  const controlResult = controlHistory.entries.find(entry => entry.id === "control-result");
  assert.equal(controlResult.message.details.requestId, "owned-question", "indexed on-demand history preserves interactive request ownership");
  assert.equal(controlResult.message.details.cancelled, true, "indexed history cannot revive cancelled question controls");
  assert.equal(controlResult.historyBodyRef, undefined, "question control results remain available independently of output disclosure");
  assert.equal(controlHistory.entries.find(entry => entry.id === "unnamed-control-result").message.details.requestId, "owned-unnamed-question", "indexed legacy control ownership follows its actual tool call");
  const gapHistory = index.history("canonical:test", { limit: 2, toolResultBodies: "lazy-desktop-v2" });
  assert.equal(gapHistory.entries.find(entry => entry.id === "unnamed-control-result")?.message.details?.requestId, "owned-unnamed-question", "a metadata-start page retains the owning question identity outside the page");
  assert.equal(gapHistory.entries.length, 2, "question ownership does not widen the requested history page");
  assert.equal(gapHistory.entries[1].message.toolName, "request_user_input", "an isolated legacy result identifies itself to receipt recovery");
  assert.equal("questionCallIds" in gapHistory.chat, false, "private question index metadata stays out of catalog DTOs");
  const reopened = new CanonicalChatIndex({ stateDirectory });
  assert.equal(reopened.history("canonical:test", { limit: 2, toolResultBodies: "lazy-desktop-v2" }).entries[1].message.details.requestId, "owned-unnamed-question", "resolved identity survives a cold index reopen");
  const oldIndex = JSON.parse(readFileSync(path.join(stateDirectory, "chat-index-v3.json"), "utf8"));
  for (const chat of Object.values(oldIndex.chats)) {
    delete chat.questionCallIds;
    delete chat.questionIdentityScanOffset;
    for (const result of chat.deferredToolResults) if (result.entryId === "unnamed-control-result") result.toolName = "tool";
  }
  writeFileSync(path.join(stateDirectory, "chat-index-v3.json"), JSON.stringify(oldIndex));
  const legacyIndex = new CanonicalChatIndex({ stateDirectory });
  assert.equal(legacyIndex.history("canonical:test", { limit: 2, toolResultBodies: "lazy-desktop-v2" }).entries[1].message.toolName, "request_user_input", "unchanged legacy indexes backfill identity when that chat opens");
  const allEntries = readFileSync(sessionPath, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(entry => entry.type !== "session");
  const sdkStart = allEntries.length - 2;
  const sdkPage = projectLoadedHistoryEntries(allEntries.slice(sdkStart), sdkStart, { toolResultBodies: "lazy-desktop-v2", canonicalChatId: "canonical:test", questionCallIds: historyQuestionCallIds(allEntries, sdkStart) });
  assert.equal(sdkPage[1].message.details.requestId, "owned-unnamed-question", "SDK fallback preserves control ownership across page gaps");
  assert.equal(sdkPage[1].message.toolName, "request_user_input");
  const unnamedOutput = projectLoadedHistoryEntries([{ type: "message", id: "unnamed-output", message: { role: "toolResult", toolCallId: "ordinary-call", content: [{ type: "text", text: "large display output" }] } }], 0, { toolResultBodies: "lazy-desktop-v2", canonicalChatId: "canonical:test" });
  assert.ok(unnamedOutput[0].historyBodyRef, "ordinary unnamed outputs remain on demand instead of making legacy history eager");
  process.stdout.write("zyra incremental chat index tests passed\n");
} finally {
  rmSync(root, { recursive: true, force: true });
}

async function checkSessionReplacement() {
  const project = path.join(root, 'replacement-project');
  const directory = getProjectSessionsDir(project);
  const file = path.join(directory, 'same-name.jsonl');
  mkdirSync(directory, { recursive: true });
  const transcript = (id, text) => [
    { type: 'session', id, cwd: project },
    { type: 'message', id: 'tool', message: { role: 'toolResult', toolCallId: 'call', toolName: 'read', content: 'same tool output' } },
    { type: 'message', id: 'reply', message: { role: 'assistant', content: text } }
  ].map(JSON.stringify).join('\r\n') + '\r\n';
  const fixedTime = new Date('2025-01-01T00:00:00.000Z');
  for (const method of ['history', 'list', 'search', 'body', 'shorter', 'equal', 'same-time', 'missing-header', 'same-id']) {
    const options = { stateDirectory: path.join(root, 'replacement-' + method) };
    writeFileSync(file, transcript('old', 'before'));
    utimesSync(file, fixedTime, fixedTime);
    const saved = new CanonicalChatIndex(options);
    await saved.listProjects([project]);
    const ref = saved.history('old', { toolResultBodies: 'lazy-desktop-v2' }).entries[0].historyBodyRef;
    await saved.closeModelBackfill();
    const index = new CanonicalChatIndex(options);
    // Simulate an existing checkpoint rather than racing the clock's precision
    // on runners where two writes can share the same filesystem timestamp.
    if (method === 'same-time') index.record.chats.old.indexedAt = fixedTime.toISOString();
    const text = ['equal', 'same-time'].includes(method) ? 'after!' : method === 'shorter' ? 'new' : 'a much longer replacement';
    const id = method === 'same-id' ? 'old' : 'new';
    writeFileSync(file, method === 'missing-header' ? 'unreadable'.repeat(80) : transcript(id, text));
    const changedAt = method === 'same-time' ? fixedTime : new Date(Date.now() + 5000);
    utimesSync(file, changedAt, changedAt);
    if (method === 'search') assert.equal(await index.searchToolResults('old', 'same tool'), null);
    else if (method === 'body') assert.equal(index.entryBody('old', ref), null);
    else if (method === 'list' || method === 'missing-header') await index.listProjects([project]);
    else if (method !== 'same-id') assert.equal(index.history('old'), null, 'a reused path cannot expose the new transcript under its previous ID');
    if (method !== 'same-id') assert.equal(index.get('old'), null, method);
    if (method !== 'missing-header') {
      const page = index.history(id);
      assert.equal(page.entries.length, 2, method);
      assert.equal(page.entries[1].message.content, text, method);
    }
    await index.closeModelBackfill();
  }
  const other = path.join(directory, 'another-name.jsonl');
  const swapped = new CanonicalChatIndex({ stateDirectory: path.join(root, 'swapped') });
  writeFileSync(file, transcript('old', 'initial'));
  writeFileSync(other, transcript('new', 'initial'));
  await swapped.listProjects([project]);
  writeFileSync(file, transcript('new', 'new location'));
  writeFileSync(other, transcript('old', 'new location'));
  assert.equal(swapped.history('old')?.entries[1].message.content, 'new location', 'direct lookup follows a swapped ID');
  assert.equal(swapped.get('new')?.sessionPath, file);
  assert.equal(swapped.get('old')?.sessionPath, other);
  writeFileSync(file, transcript('old', 'swapped again'));
  writeFileSync(other, transcript('new', 'swapped again'));
  assert.equal((await swapped.searchToolResults('new', 'same tool'))?.length, 1);
  assert.equal(swapped.get('new')?.sessionPath, other);
  assert.equal(swapped.get('old')?.sessionPath, file);
  writeFileSync(file, transcript('new', 'list'));
  writeFileSync(other, transcript('old', 'list'));
  await swapped.listProjects([project]);
  assert.equal(swapped.get('new')?.sessionPath, file);
  assert.equal(swapped.get('old')?.sessionPath, other);
  await swapped.closeModelBackfill();
}

async function checkCheckpointIsolation() {
  const project = path.join(root, 'checkpoint-project');
  const directory = getProjectSessionsDir(project);
  const file = path.join(directory, 'session.jsonl');
  const options = { stateDirectory: path.join(root, 'checkpoint-state') };
  const transcript = text => [
    { type: 'session', id: 'checkpoint', cwd: project },
    { type: 'message', id: 'first', message: { role: 'toolResult', toolCallId: 'tool', toolName: 'read', content: text } },
    { type: 'message', id: 'second', message: { role: 'assistant', content: 'second reply' } }
  ].map(JSON.stringify).join('\n') + '\n';
  mkdirSync(directory, { recursive: true });
  const stamp = new Date('2024-09-10T00:00:00Z');
  writeFileSync(file, transcript('before'));
  utimesSync(file, stamp, stamp);
  const initial = new CanonicalChatIndex(options);
  await initial.listProjects([project]);
  const scanned = stamp.toISOString();
  initial.record.chats.checkpoint.indexedAt = scanned;
  const replacement = transcript('after!').replace('second reply', 'second rep').replace('after!', 'after!!!');
  assert.equal(Buffer.byteLength(replacement), initial.record.chats.checkpoint.fileSize);
  writeFileSync(file + '.new', replacement);
  utimesSync(file + '.new', stamp, stamp);
  renameSync(file + '.new', file);
  initial.update('checkpoint', { title: 'Metadata edit' });
  assert.equal(initial.record.chats.checkpoint.indexedAt, scanned, 'a metadata update never claims a transcript scan');
  const restored = new CanonicalChatIndex(options);
  const stored = restored.record.chats.checkpoint;
  stored.indexedAt = new Date(statSync(file).ctimeMs + 100).toISOString();
  const page = restored.history('checkpoint', { toolResultBodies: 'lazy-desktop-v2' });
  assert.equal(page.entries[1].message.content, 'second rep', 'same-size restore cannot reuse stale offsets');
  assert.equal('fileRevision' in page.chat, false, 'private revision information stays off the wire');
  const ref = page.entries[0].historyBodyRef;
  // A v3 checkpoint from before the revision stamp can still list chats cheaply.
  const legacy = new CanonicalChatIndex(options);
  const cached = legacy.record.chats.checkpoint;
  delete cached.fileRevision;
  cached.indexedAt = new Date(statSync(file).ctimeMs + 100).toISOString();
  await legacy.listProjects([project]);
  assert.equal(legacy.record.chats.checkpoint, cached, 'do not rescan all legacy chats during startup');
  assert.equal(legacy.history('checkpoint').entries.length, 2);
  assert.ok(legacy.record.chats.checkpoint.fileRevision, 'refresh the selected legacy chat');
  const errors = [];
  restored.on('checkpointError', error => errors.push(error.code));
  const persist = restored.persist;
  restored.persist = () => { throw Object.assign(new Error('Simulated snapshot failure'), { code: 'ENOSPC' }); };
  const append = id => appendFileSync(file, JSON.stringify({ type: 'message', id, message: { role: 'assistant', content: id } }) + '\n');
  append('search');
  assert.equal((await restored.searchToolResults('checkpoint', 'after!!!')).length, 1);
  append('body');
  assert.equal(restored.entryBody('checkpoint', ref).entry.message.content, 'after!!!');
  append('history');
  assert.equal(restored.history('checkpoint', { limit: 1 }).entries[0].id, 'history');
  assert.deepEqual(errors, ['ENOSPC', 'ENOSPC', 'ENOSPC']);
  restored.persist = persist;
  await restored.closeModelBackfill();
  assert.equal(new CanonicalChatIndex(options).get('checkpoint').entryCount, 5, 'the retry writes the latest snapshot');
}

async function checkAppendBoundaries() {
  const project = path.join(root, 'append-boundaries');
  const directory = getProjectSessionsDir(project);
  const file = path.join(directory, 'session.jsonl');
  const row = (id, text) => JSON.stringify({ type: 'message', id, message: { role: 'assistant', content: text } }) + '\n';
  mkdirSync(directory, { recursive: true });
  writeFileSync(file, JSON.stringify({ type: 'session', id: 'growing', cwd: project }) + '\n' + row('__proto__', 'start'));
  const index = new CanonicalChatIndex({ stateDirectory: path.join(root, 'growing-state') });
  await index.listProjects([project]);
  for (const size of [40_000, 1, 16_383, 16_384, 16_385, 70_000]) {
    const id = 'message-' + size;
    const previous = index.record.chats.growing;
    const chunk = row(id, 'x'.repeat(Math.max(0, size - row(id, '').length)));
    appendFileSync(file, chunk);
    assert.equal(index.history('growing', { limit: 1 }).entries[0].id, id);
    const current = index.record.chats.growing;
    assert.equal(Object.hasOwn(previous.modelLineage, id), false, 'older checkpoints retain their own lineage');
    assert.equal(current.modelLineage.__proto__, 0, 'entry IDs are data, including inherited property names');
    assert.equal(current.entryOffsets[0], previous.entryOffsets[0], 'append reused validated offsets');
    const fresh = new CanonicalChatIndex({ stateDirectory: path.join(root, 'growing-' + size) });
    await fresh.listProjects([project]);
    assert.deepEqual(current.fileRevision, fresh.record.chats.growing.fileRevision, 'incremental boundaries match a fresh scan');
    await fresh.closeModelBackfill();
  }
  await index.closeModelBackfill();
}

async function checkFragmentedRecords() {
  const project = path.join(root, 'fragmented-rows');
  const directory = getProjectSessionsDir(project);
  const file = path.join(directory, 'session.jsonl');
  const index = new CanonicalChatIndex({ stateDirectory: path.join(root, 'fragmented-state') });
  const header = JSON.stringify({ type: 'session', id: 'fragmented', cwd: project }) + '\r\n';
  const tool = content => JSON.stringify({
    type: 'message', id: 'result', message: { role: 'toolResult', toolName: 'read', toolCallId: 'call', content }
  });
  // Split a UTF-8 character across the first page and CRLF across the second.
  const page = 1024 * 1024;
  const marker = '\u{1f33b}';
  const left = 'x'.repeat(page - 1 - Buffer.from(header + tool(marker)).indexOf(marker));
  const right = 'y'.repeat(2 * page - 1 - Buffer.byteLength(header + tool(left + marker)));
  const line = tool(left + marker + right) + '\r\n';
  const tail = JSON.stringify({ type: 'message', id: 'later', message: { role: 'assistant', content: 'ready' } });
  mkdirSync(directory, { recursive: true });
  writeFileSync(file, header + line + tail.slice(0, -2));

  // Count bytes instead of timing the runner. Force short reads so repeatedly
  // copying a growing record would exceed the input size many times over.
  const { readSync } = fs;
  const { concat, from, alloc, allocUnsafe } = Buffer;
  let joined = 0;
  let allocated = 0;
  const track = allocate => (...args) => {
    const result = allocate(...args);
    if (result.length >= 128 * 1024) allocated += result.length;
    return result;
  };
  try {
    fs.readSync = (fd, buffer, offset, length, position) => readSync(fd, buffer, offset, Math.min(length, 128 * 1024), position);
    syncBuiltinESMExports();
    Buffer.from = track(from);
    Buffer.alloc = track(alloc);
    Buffer.allocUnsafe = track(allocUnsafe);
    Buffer.concat = (...args) => {
      const bytes = concat(...args);
      joined += bytes.length;
      return bytes;
    };
    await index.listProjects([project]);
  } finally {
    fs.readSync = readSync;
    syncBuiltinESMExports();
    Object.assign(Buffer, { concat, from, alloc, allocUnsafe });
  }
  assert.ok(joined <= Buffer.byteLength(line), 'join a fragmented record at most once');
  // Allow page storage, the joined record, and a spare page for hashing or
  // decoding. Reallocating the growing prefix at each short read exceeds this.
  assert.ok(allocated <= 3 * Buffer.byteLength(line), 'large buffer allocations stay linear in the record length');
  const current = index.record.chats.fragmented;
  assert.deepEqual(current.entryOffsets, [[Buffer.byteLength(header), Buffer.byteLength(line) - 1]]);
  assert.equal(current.scanOffset, Buffer.byteLength(header + line), 'an invalid tail stays pending');
  const ref = index.history('fragmented', { toolResultBodies: 'lazy-desktop-v2' }).entries[0].historyBodyRef;
  assert.equal(index.entryBody('fragmented', ref).entry.message.content, left + marker + right);
  appendFileSync(file, tail.slice(-2));
  assert.equal(index.history('fragmented', { limit: 1 }).entries[0].id, 'later');
  const updated = index.record.chats.fragmented;
  assert.equal(updated.entryOffsets[0], current.entryOffsets[0], 'the completed prefix survives append');
  assert.deepEqual(updated.entryOffsets[1], [current.scanOffset, Buffer.byteLength(tail)]);
  assert.equal(updated.scanOffset, updated.fileSize, 'a valid tail without LF is indexed');
  await index.closeModelBackfill();
}

async function checkSettingsRewrite() {
  const project = path.join(root, 'settings-project');
  const directory = getProjectSessionsDir(project);
  const file = path.join(directory, 'settings.jsonl');
  const options = { stateDirectory: path.join(root, 'settings-state') };
  const saved = { model: 'openai-codex/fixture', thinking: 'high', runtimeMode: 'full-access', codexServiceTier: 'priority' };
  const changed = { ...saved, runtimeMode: 'approval-required' };
  const setting = data => JSON.stringify({ type: 'custom', customType: 'zyra.chat-config.v1', data });
  const message = text => JSON.stringify({ type: 'message', id: 'other', message: { role: 'assistant', content: text } });
  const header = JSON.stringify({ type: 'session', id: 'settings', cwd: project });
  const padded = message('x'.repeat(setting(changed).length - message('').length));
  mkdirSync(directory, { recursive: true });
  for (const mode of ['small', 'middle', 'cold-restore']) {
    const gap = mode === 'middle' ? [message('x'.repeat(48 * 1024))] : [];
    const transcript = row => [header, ...gap, setting(saved), row, ...gap].join('\n') + '\n';
    const tool = JSON.stringify({ type: 'message', id: 'tool', message: {
      role: 'toolResult', toolName: 'read', toolCallId: 'call', content: 'x'.repeat(48 * 1024)
    } });
    const before = transcript(mode === 'cold-restore' ? tool : padded);
    const fill = 'y'.repeat(tool.length - setting(changed).length - message('').length - 1);
    // A stale range would hide the new setting inside what used to be a tool output.
    const after = transcript(mode === 'cold-restore' ? message(fill) + '\n' + setting(changed) : setting(changed));
    assert.equal(before.length, after.length);
    writeFileSync(file, before);
    const stamp = new Date('2025-01-01T00:00:00Z');
    utimesSync(file, stamp, stamp);
    let index = new CanonicalChatIndex(options);
    await index.listProjects([project]);
    const read = () => readSavedComposerConfiguration(file, index.record.chats.settings);
    assert.deepEqual(await read(), saved);
    if (mode === 'cold-restore') {
      assert.ok(index.record.chats.settings.deferredToolResults[0].bodyBytes > 16 * 1024);
      await index.closeModelBackfill();
      writeFileSync(file + '.new', after);
      utimesSync(file + '.new', stamp, stamp);
      renameSync(file + '.new', file);
      index = new CanonicalChatIndex(options);
      index.record.chats.settings.indexedAt = new Date(statSync(file).ctimeMs + 100).toISOString();
    } else {
      writeFileSync(file, after + message('new reply') + '\n');
      index.history('settings', { limit: 1 });
    }
    assert.deepEqual(await read(), changed, mode + ' rewrite must invalidate a retained hint');
    await index.closeModelBackfill();
  }
}
