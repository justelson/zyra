// Structural budgets stay deterministic across slow disks and shared CI hosts.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getProjectSessionsDir } from '../src/project-paths.mjs';
import { CanonicalChatCatalog } from '../src/agent-server/catalog.mjs';
import { CanonicalChatIndex } from '../src/agent-server/chat-index.mjs';
import { readIndexedHistoryRecord, searchIndexedToolResults } from '../src/agent-server/history-bodies.mjs';
import { readSavedComposerConfiguration } from '../src/agent-server/composer-configuration.mjs';

const root = mkdtempSync(join(tmpdir(), 'zyra-history-io-'));
const settings = { model: 'openai-codex/fixture', thinking: 'high', codexServiceTier: 'ultrafast', runtimeMode: 'auto-review' };
const config = data => ({ type: 'custom', customType: 'zyra.chat-config.v1', data });
const message = (id, text) => ({ id, type: 'message', message: { role: 'assistant', content: [{ type: 'text', text }] } });
const lines = entries => entries.map(entry => JSON.stringify(entry) + '\n').join('');
const project = join(root, 'project');
const directory = getProjectSessionsDir(project);
const stateDirectory = join(root, 'state');
const file = join(directory, 'chat.jsonl');
const options = { stateDirectory };
const originalOpen = fs.open;
let bytes = 0, opens = 0, onRead;
fs.open = async function (path, ...args) {
  const handle = await originalOpen(path, ...args);
  if (path === file) {
    opens++;
    const read = handle.read.bind(handle);
    handle.read = async (...params) => {
      const result = await read(...params);
      bytes += result.bytesRead;
      onRead?.();
      return result;
    };
  }
  return handle;
};
syncBuiltinESMExports();
const catalog = new CanonicalChatCatalog(options);
const { index } = catalog;
try {
  mkdirSync(directory, { recursive: true });
  const header = { type: 'session', id: 'fixture', cwd: project };
  const result = { type: 'message', id: 'tool', message: { role: 'toolResult', toolName: 'bash', toolCallId: 'tool',
    content: [{ type: 'text', text: 'zyra.chat-config.v1' + 'X'.repeat(1024 * 1024) }] } };
  writeFileSync(file, lines([header, config({ ...settings, privateField: 'ignore-me' }), result, message('reply', 'Done')]));
  catalog.recordAttachment({ canonicalChatId: header.id, project, aliases: ['ui', 'cli'], surface: 'desktop' });
  const initial = await catalog.list({ allProjects: true });
  assert.equal(initial.length, 1);
  assert.deepEqual(initial[0].aliases, ['ui', 'cli']);
  initial[0].aliases.pop();
  assert.deepEqual((await catalog.find('ui')).aliases, ['ui', 'cli']);
  const firstIndex = readFileSync(index.file, 'utf8');
  assert(!firstIndex.includes('ignore-me'));
  await catalog.updateChat('cli', { settled: true });
  assert.equal((await new CanonicalChatCatalog(options).find('ui')).settled, true);
  assert.equal(readFileSync(index.file, 'utf8'), firstIndex, 'settlement never rewrites the history index');
  catalog.recordAttachment({ canonicalChatId: 'other', aliases: ['cli'] });
  assert.deepEqual((await catalog.find('ui')).aliases, ['ui'], 'reassigned aliases leave the old chat');

  // Cold after restart: use the persisted body ranges, even without in-memory hints.
  const cold = new CanonicalChatIndex(options);
  const get = () => readSavedComposerConfiguration(file, cold.record.chats.fixture);
  assert.deepEqual(await Promise.all([get(), get(), get()]), [settings, settings, settings]);
  assert.equal(opens, 1, 'concurrent reads for one revision share one handle');
  assert(bytes < 2048, 'the scanner seeks past large tools, without reading them');
  const mutable = await get();
  mutable.thinking = 'low';
  assert.deepEqual(await get(), settings);
  assert.equal(opens, 1, 'reopen validates the revision without opening the transcript');
  // After one cold lookup a plain append must not scan the same tail again.
  appendFileSync(file, lines([message('append', 'new content')]));
  cold.history('fixture', { limit: 1 });
  bytes = 0;
  assert.deepEqual(await get(), settings);
  assert.equal(bytes, Buffer.byteLength(JSON.stringify(config({ ...settings, privateField: 'ignore-me' }))), 'the disk lookup recovered the exact offset');
  const safer = { ...settings, runtimeMode: 'approval-required' };
  // Without a live index the reader walks backwards in 512 KiB blocks.
  // A record starting exactly at a block edge needs the preceding delimiter.
  const older = config({ ...settings, runtimeMode: 'full-access' });
  const padded = { ...safer, extra: '' };
  padded.extra = 'x'.repeat(16 * 1024 - Buffer.byteLength(JSON.stringify(config(padded))));
  for (const [label, latest, delta, expected] of [
    ['before', safer, 1, safer],
    ['at', safer, 0, safer],
    ['after', safer, -1, safer],
    ['maximum', padded, 0, safer],
    ['invalid', { model: 'incomplete' }, 0, null],
  ]) {
    const path = join(root, label + '.jsonl');
    const suffix = [config(latest), message('padding', '')];
    const length = 512 * 1024 + delta - Buffer.byteLength(lines(suffix));
    writeFileSync(path, lines([header, older, config(latest), message('padding', 'x'.repeat(length))]));
    assert.deepEqual(await readSavedComposerConfiguration(path), expected, label + ' boundary must not restore an older grant');
  }
  appendFileSync(file, lines([config(safer), { ...result, id: 'tool-2' }]));
  assert.deepEqual(await get(), safer, 'a stale index cannot mask the latest permission');
  await index.listProjects([project]);
  const current = () => readSavedComposerConfiguration(file, index.record.chats.fixture);
  appendFileSync(file, lines([message('more', 'after settings')]));
  index.history('fixture', { limit: 1 });
  // Filesystem and wall clocks may differ by a few milliseconds on a shared runner.
  index.record.chats.fixture.indexedAt = new Date(syncFs.statSync(file).ctimeMs - 5).toISOString();
  bytes = 0;
  assert.deepEqual(await current(), safer);
  assert.equal(bytes, Buffer.byteLength(JSON.stringify(config(safer))), 'append retained the exact configuration offset');
  appendFileSync(file, lines([config(settings)]));
  onRead = () => {
    onRead = null;
    appendFileSync(file, lines([config(safer)]));
  };
  assert.equal(await current(), null, 'a raced read cannot return the old mode');
  assert.deepEqual(await current(), safer);
  appendFileSync(file, lines([config({ ...settings, runtimeMode: 'read-only' })]));
  assert.equal(await current(), null, 'folder restrictions are not a chat mode and cannot revive stale permissions');
  appendFileSync(file, lines([config({ model: 'incomplete' })]));
  assert.equal(await current(), null, 'an invalid latest entry never revives an old permission');
  // Paged history carries the originating turn identity without returning
  // any text from outside the requested range. Exercise both scanner paths.
  const user = { id: 'follow-up', type: 'message', message: { role: 'user', content: 'Private follow-up',
    zyraUserTurn: { version: 1, rootMessageId: 'original-prompt' } } };
  appendFileSync(file, lines([user, { ...result, id: 'tool-3' }, message('tail', 'Latest')]));
  const latestOptions = { limit: 1, includeTurnAnchor: true, toolResultBodies: 'lazy-desktop-v2' };
  const assertTurn = (subject, id) => {
    const latest = subject.history('fixture', latestOptions);
    assert.equal(latest.pageInfo.leadingTurn?.sourceId, id);
    assert(!JSON.stringify(latest.pageInfo).includes('Private'));
    assert.equal(latest.entries.length, 1);
    assert(!('leadingTurn' in subject.history('fixture', { limit: 1 }).pageInfo));
  };
  assertTurn(index, 'original-prompt');
  assertTurn(new CanonicalChatIndex(options), 'original-prompt');
  appendFileSync(file, lines([{ type: 'custom_message', customType: 'zyra_thread_message', id: 'brief', details: {
    origin: 'delegation', messageId: 'id', senderThreadId: 'from', recipientThreadId: 'to', text: 'Private instructions' } },
    message('second-tail', 'Latest')]));
  assertTurn(index, 'brief');
  assertTurn(new CanonicalChatIndex(options), 'brief');
  const rest = Array.from({ length: 8300 }, (_, i) => message(String(i), 'example'));
  appendFileSync(file, lines(rest));
  const before = readFileSync(index.file, 'utf8');
  const window = index.history('fixture', { limit: 1 });
  assert.equal(window.entries[0].id, '8299');
  assert.equal(readFileSync(index.file, 'utf8'), before, 'the foreground read performs no large checkpoint');
  assertTurn(index, 'brief');
  const saving = index.checkpoint.flush();
  appendFileSync(file, lines([message('last', 'latest')]));
  assert.equal(index.history('fixture', { limit: 1 }).entries[0].id, 'last');
  await saving;
  assert.deepEqual(JSON.parse(readFileSync(index.file, 'utf8')), JSON.parse(JSON.stringify(index.record)));
  const restored = new CanonicalChatIndex(options);
  const originalRead = syncFs.readSync;
  let probes = 0;
  syncFs.readSync = function (...args) {
    probes++;
    return originalRead.apply(this, args);
  };
  syncBuiltinESMExports();
  try {
    assertTurn(restored, 'brief');
    assert(probes < 40, 'a long turn must not issue thousands of individual disk reads: ' + probes);
    const coldReads = probes;
    probes = 0;
    appendFileSync(file, lines([message('more', 'next line')]));
    assertTurn(restored, 'brief');
    assert(probes < 10, 'appending must retain the verified span: ' + probes);
    console.log('PASS long turn reads, restart:', coldReads, 'after append:', probes);
    appendFileSync(file, lines([user, message('later', 'Another answer')]));
    assertTurn(restored, 'original-prompt');
  } finally {
    syncFs.readSync = originalRead;
    syncBuiltinESMExports();
    await restored.closeModelBackfill();
  }
  appendFileSync(file, lines([message('overlap', 'overlap')]));
  index.history('fixture', { limit: 1 });
  const superseded = index.checkpoint.flush();
  index.update('fixture', { title: 'Newer title' });
  index.persist();
  await superseded;
  assert.equal(new CanonicalChatIndex(options).get('fixture').title, 'Newer title');
  assert(!readdirSync(stateDirectory).some(name => name.endsWith('.tmp')), 'no superseded checkpoint leaked');
  await cold.closeModelBackfill();
  await checkIndexedPageReads();
  await checkRestoredSettings();
  console.log('PASS chat lookup, settings revision, body seeks, write coalescing, shutdown and atomic replacement');
} finally {
  fs.open = originalOpen;
  syncBuiltinESMExports();
  await index.closeModelBackfill();
  rmSync(root, { recursive: true, force: true });
}

async function checkRestoredSettings() {
  const project = join(root, 'restored-settings');
  const folder = getProjectSessionsDir(project);
  const file = join(folder, 'restore.jsonl');
  const header = { type: 'session', id: 'restored', cwd: project };
  const previous = [header, config(settings)];
  const next = { ...settings, thinking: 'medium' };
  const restored = lines([...previous, config(next)]);
  const padding = Buffer.byteLength(restored) - Buffer.byteLength(lines([...previous, message('pad', '')]));
  const stamp = new Date('2025-01-01T00:00:00Z');
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, lines([...previous, message('pad', 'x'.repeat(padding))]));
  syncFs.utimesSync(file, stamp, stamp);
  const local = new CanonicalChatIndex({ stateDirectory: join(root, 'restore-state') });
  try {
    await local.listProjects([project]);
    const scanned = local.record.chats.restored;
    assert.equal(scanned.fileSize, Buffer.byteLength(restored));
    assert.deepEqual(await readSavedComposerConfiguration(file, scanned), settings);
    writeFileSync(file + '.next', restored);
    syncFs.utimesSync(file + '.next', stamp, stamp);
    syncFs.renameSync(file + '.next', file);
    const stats = syncFs.statSync(file);
    assert.equal(stats.mtimeMs, scanned.fileMtimeMs);
    const index = { ...scanned, indexedAt: new Date(stats.ctimeMs + 10).toISOString() };
    assert.deepEqual(await readSavedComposerConfiguration(file, index), next, 'restored files invalidate the old offset');
  } finally {
    await local.closeModelBackfill();
  }
}

async function checkIndexedPageReads() {
  const project = join(root, 'page-reads');
  const directory = getProjectSessionsDir(project);
  const file = join(directory, 'history.jsonl');
  const entries = Array.from({ length: 480 }, (_, i) => i % 160 === 0
    ? { id: String(i), type: 'message', message: { role: 'user', content: 'Prompt ' + i } }
    : message(String(i), 'café 🎵 ' + i));
  entries[350] = { id: 'tool', type: 'message', message: { role: 'toolResult', toolCallId: 't', toolName: 'read', content: 'collapsed' } };
  mkdirSync(directory, { recursive: true });
  const preceding = [{ type: 'session', id: 'page-reads', cwd: project }, ...entries.slice(0, 201)].map(JSON.stringify).join('\r\n') + '\r\n';
  const gap = 'invalid JSON\r\n';
  writeFileSync(file, preceding + gap + entries.slice(201).map(JSON.stringify).join('\r\n'));
  const index = new CanonicalChatIndex({ stateDirectory: join(root, 'page-index') });
  await index.listProjects([project]);
  const skipped = [[Buffer.byteLength(preceding), Buffer.byteLength(gap)], index.record.chats['page-reads'].entryOffsets[350]];
  const { openSync, closeSync, readSync } = syncFs;
  const { entryOffsets, deferredToolResults } = index.record.chats['page-reads'];
  assert.equal(entryOffsets[1][0], entryOffsets[0][0] + entryOffsets[0][1] + 1, 'CR is included in the indexed length, only LF separates rows');
  let opened = 0, closed = 0, reads = 0, short = false;
  let maxRead = Infinity, failRead = false;
  const ranges = [];
  syncFs.openSync = (...args) => { opened++; return openSync(...args); };
  syncFs.closeSync = fd => { closed++; return closeSync(fd); };
  syncFs.readSync = (fd, buffer, offset, length, start) => {
    reads++;
    ranges.push([start, length]);
    if (short && length > 4096) { short = false; length--; }
    if (failRead) throw Object.assign(new Error('synthetic IO failure'), { code: 'EIO' });
    return readSync(fd, buffer, offset, Math.min(length, maxRead), start);
  };
  syncBuiltinESMExports();
  try {
    const read = (toolResultBodies, limit) => index.history('page-reads', { toolResultBodies, limit, entryLocators: true });
    const mobile = read('lazy-mobile-v1', 40);
    assert.equal(mobile.entries.length, 480);
    assert.equal(mobile.entries[350].historyBodyRef.toolCallId, 't');
    assert.equal(mobile.entries[351].historyEntryIndex, 351);
    assert.deepEqual(mobile.entries[351].message, entries[351].message);
    assert.equal(opened, closed);
    assert(opened <= 2, 'mobile prompt lookup must reuse its file descriptor, opened ' + opened);
    opened = closed = reads = 0;
    assert.deepEqual(read('lazy-mobile-v1', 480), mobile);
    assert.equal(opened, 1, 'a full page needs no prompt search');
    assert(reads <= 6, 'contiguous page rows should share reads, got ' + reads);
    const fullReads = reads;
    reads = 0;
    short = true;
    assert.deepEqual(read('lazy-desktop-v2', 480), mobile, 'a short batch must not drop valid rows');
    assert(!short, 'test must exercise the short batch fallback');
    assert.equal(reads, fullReads + 1, 'resume at the first missing byte');
    maxRead = 97;
    assert.deepEqual(read('lazy-mobile-v1', 40), mobile, 'repeated short reads retain the prompt, all rows and their UTF-8 text');
    assert.deepEqual(readIndexedHistoryRecord(file, entryOffsets[351]).entry, entries[351]);
    maxRead = Infinity;
    failRead = true;
    assert.throws(() => readIndexedHistoryRecord(file, entryOffsets[351]), { code: 'EIO' });
    assert.throws(() => read('lazy-mobile-v1', 40), { code: 'EIO' });
    failRead = false;
    assert.equal(opened, closed);
    for (const [at, size] of ranges) {
      assert(skipped.every(([start, length]) => at + size <= start || at >= start + length), 'never read unindexed gaps or deferred tools');
    }
    const search = current => searchIndexedToolResults(file, deferredToolResults, entryOffsets, 'collapsed', 5, current);
    assert.equal((await search(() => true))[0].entryId, 'tool');
    assert.equal(await search(() => false), null, 'reject a replacement between refresh and open');
    let validations = 0;
    assert.equal(await search(() => ++validations === 1), null, 'reject a change during the search');
    const altered = deferredToolResults.map(row => ({ ...row, entrySha256: 'stale' }));
    assert.equal(await searchIndexedToolResults(file, altered, entryOffsets, 'collapsed'), null, 'do not reuse stale tool identities');
  } finally {
    Object.assign(syncFs, { openSync, closeSync, readSync });
    syncBuiltinESMExports();
    await index.closeModelBackfill();
  }
}
