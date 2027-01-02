import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { clearMemoryInputs } from '../src/memory/zyra-memory-inputs.mjs';
import {
  buildMemoryContext, ensureMemoryWorkspace, forgetMemory, getMemoryPaths, readMemoryState,
  readStage1Output, searchMemory, setThreadMemoryMode, upsertStage1Output,
} from '../src/memory/zyra-memory-store.mjs';

// Count writes, not milliseconds. Antivirus, storage and host load vary in CI.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zyra-prompt-memory-'));
const paths = getMemoryPaths(root);
function retrieve(query, session) {
  const original = fs.writeFileSync;
  const read = fs.readFileSync;
  const reads = [];
  fs.readFileSync = (file, ...args) => {
    if (typeof file === 'string') reads.push(file);
    return read(file, ...args);
  };
  const writes = [];
  fs.writeFileSync = (file, ...args) => {
    if (typeof file === 'string') writes.push(path.relative(paths.root, file));
    return original(file, ...args);
  };
  syncBuiltinESMExports();
  try {
    return { context: buildMemoryContext(root, { query, session }), writes, reads };
  } finally {
    fs.writeFileSync = original;
    fs.readFileSync = read;
    syncBuiltinESMExports();
  }
}

try {
  const first = retrieve('nothing-here-yet');
  assert.ok(first.context.prompt);
  assert.ok(readMemoryState(root).migrations.legacyLayersAt);
  assert.deepEqual(retrieve('another-miss').writes, [], 'reading a prepared workspace must not rewrite it');
  for (let i = 0; i < 6; i++) {
    upsertStage1Output(root, {
      threadId: 'sample-' + i, rolloutSlug: 'task-' + i,
      sourceUpdatedAt: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
      rolloutSummary: 'topicneedle source ' + i, rawMemory: 'A prior result ' + i,
    });
  }
  const initial = readMemoryState(root);
  assert.equal(initial.phase2.selectedThreadIds.length, 6);
  const session = {};
  const sourceReads = result => result.reads.filter(file => [paths.stage1, paths.rolloutSummaries].includes(path.dirname(file)));
  assert.equal(sourceReads(retrieve('unrelatedmiss', session)).length, 12);
  const warm = retrieve('unrelatedmiss', session);
  assert.equal(sourceReads(warm).length, 0, 'reuse unchanged files within the same session');
  assert.ok(!warm.reads.some(file => [paths.summary, paths.handbook, paths.rawMemories].includes(file)),
    'reuse unchanged summary, handbook and raw inputs without caching hits or modes');
  assert.equal(sourceReads(retrieve('unrelatedmiss', {})).length, 12, 'a separate session has its own input snapshot');
  clearMemoryInputs(session);
  assert.equal(sourceReads(retrieve('unrelatedmiss', session)).length, 12, 'turning memory off must release the snapshot');
  const swapped = path.join(paths.stage1, 'sample-5.json');
  const original = fs.readFileSync(swapped, 'utf8');
  const stats = fs.statSync(swapped);
  const replacement = original.replace('topicneedle', 'otherneedle');
  assert.notEqual(replacement, original);
  assert.equal(replacement.length, original.length);
  fs.writeFileSync(swapped + '.tmp', replacement);
  fs.utimesSync(swapped + '.tmp', stats.atime, stats.mtime);
  fs.renameSync(swapped + '.tmp', swapped);
  assert.ok(sourceReads(retrieve('unrelatedmiss', session)).includes(swapped));
  assert.ok(searchMemory(root, { queries: ['otherneedle'] }).matches.length);
  fs.writeFileSync(swapped, original);
  retrieve('unrelatedmiss', session);
  assert.deepEqual(retrieve('unrelatedmiss').writes, []);
  const { context, writes, reads } = retrieve('topicneedle');
  const inputReads = reads.filter(file => path.dirname(file) === paths.rolloutSummaries || file === paths.rawMemories);
  assert.equal(inputReads.length, 7, 'each generated input should be checked once and reused for prompt retrieval');
  assert.equal(reads.filter(file => path.dirname(file) === paths.stage1).length, 11,
    'one scan of six sources plus fresh reads of the five being updated');
  assert.equal(context.matches.length, 5);
  assert.deepEqual(context.citation.rolloutIds, ['sample-5', 'sample-4', 'sample-3', 'sample-2', 'sample-1'],
    'equally relevant evidence should prefer recent sessions, not the oldest filenames');
  const state = readMemoryState(root);
  for (const threadId of context.citation.rolloutIds) {
    assert.equal(readStage1Output(root, threadId).usageCount, 1);
    assert.equal(state.stage1Outputs[threadId].usageCount, 1);
    assert.ok(state.stage1Outputs[threadId].lastUsage);
  }
  assert.equal(state.stage1Outputs['sample-0'].usageCount, 0);
  assert.equal(writes.filter(file => file.startsWith('.state.json.')).length, 1, 'commit usage metadata once');
  assert.equal(writes.length, 6, 'only touched sources and a single state write');
  assert.deepEqual(retrieve('unrelatedmiss').writes, []);

  // A different process may change source data and modes between any two turns.
  const source = path.join(paths.stage1, 'sample-5.json');
  const output = { ...readStage1Output(root, 'sample-5'), rolloutSummary: 'freshcontent\nfreshcontent', rawMemory: 'newrawmemory' };
  fs.writeFileSync(source, JSON.stringify(output));
  const refreshed = retrieve('freshcontent', session).context;
  assert.deepEqual(refreshed.citation.rolloutIds, ['sample-5']);
  assert.equal(readStage1Output(root, 'sample-5').usageCount, 2, 'count a source only once per prompt');
  assert.ok(searchMemory(root, { queries: ['newrawmemory'] }).matches.length);
  const summary = path.join(paths.root, refreshed.matches[0].path);
  fs.unlinkSync(summary);
  assert.ok(retrieve('freshcontent', session).context.prompt.includes('freshcontent'), 'repair missing projections');
  assert.ok(fs.existsSync(summary));
  assert.equal(forgetMemory(root, 'sample-5'), true);
  assert.deepEqual(retrieve('freshcontent', session).context.matches, []);
  assert.deepEqual(retrieve('newrawmemory').context.matches, []);
  setThreadMemoryMode(root, 'sample-1', 'disabled');
  assert.ok(!retrieve('topicneedle', session).context.citation.rolloutIds.includes('sample-1'));
  fs.writeFileSync(paths.summary, 'edited summary');
  fs.writeFileSync(paths.handbook, 'current item');
  const revised = retrieve('current').context;
  assert.ok(revised.prompt.includes('edited summary'));
  assert.equal(revised.matches[0].path, 'MEMORY.md');
  assert.deepEqual(retrieve('another-miss').writes, []);
  assert.deepEqual(ensureMemoryWorkspace(root).phase2.selectedThreadIds, readMemoryState(root).phase2.selectedThreadIds);
  console.log('Fresh prompt memory, citations, usage batching, repair, disabled sources and read-only misses passed.');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
