// Focused, filesystem-backed regressions for what the idle runner can sample.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isolateBridgeEnvironment } from './fixtures/agent-server-bridge-env.mjs';
import { createZyraMemoryRunner } from '../src/memory/zyra-memory-runner.mjs';
import { ZyraSessionManager } from '../src/agent-server/zyra-session-manager.mjs';
import { getProjectSessionsDir } from '../src/project-paths.mjs';
import {
  claimGlobalPhase2Job, markGlobalPhase2JobFailed, markStage1JobFailed, markStage1JobSucceeded,
  markStage1JobSucceededNoOutput, prepareCurrentSessionStage1Job, readMemoryState, runMemoryStartup,
} from '../src/memory/zyra-memory-store.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'zyra-memory-inputs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'data');
  const project = join(dir, 'working');
  const sessions = getProjectSessionsDir(project);
  const create = id => ZyraSessionManager.create(project, sessions, { id });
  const sessionManager = create('current');
  return { dir, root, create, runtime: { project, sessions, session: { sessionManager } } };
}

function exchange(manager, text) {
  manager.appendMessage({ role: 'user', content: text });
  manager.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'Received.' }] });
}

function age(manager, minutes) {
  const when = new Date(Date.now() - minutes * 60_000);
  utimesSync(manager.getSessionFile(), when, when);
}

test('a completed no-output check rotates to the next idle source until that chat changes', t => {
  const { root, create, runtime } = fixture(t);
  const newer = create('newer');
  const older = create('older');
  exchange(older, 'Use my orchard legend.');
  exchange(newer, 'Good morning.');
  age(older, 45);
  age(newer, 35);
  const next = () => runMemoryStartup(root, runtime, { maxClaimed: 1 }).preparedJobs[0];
  const first = next();
  assert.equal(first.threadId, 'newer');
  assert.ok(markStage1JobSucceededNoOutput(root, first));
  const second = next();
  assert.equal(second.threadId, 'older');
  assert.ok(markStage1JobSucceededNoOutput(root, second));
  assert.equal(next(), undefined);
  exchange(newer, 'A new preference.');
  age(newer, 20);
  assert.equal(next().threadId, 'newer');
});

test('a subsequent pass never replays an already consumed startup ticket', async t => {
  const { dir, root, create, runtime } = fixture(t);
  const isolation = isolateBridgeEnvironment(dir);
  try {
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    const source = create('previous');
    exchange(source, 'Good morning.');
    age(source, 40);
    const sampled = [];
    const runner = createZyraMemoryRunner({ root });
    const options = { includeCurrent: false, maxStartupClaims: 1, stage1Sampler: ({ prep }) => {
      sampled.push(prep.threadId);
      return { rollout_summary: '', rollout_slug: '', raw_memory: '' };
    } };
    const pass = await runner.runConsolidation(runtime, options);
    assert.equal(pass.stage1.noOutput, 1);
    // Even with scanning suspended, runtime.memoryStartup still has its old receipt.
    await runner.runConsolidation(runtime, { ...options, skipStartup: true });
    assert.deepEqual(sampled, ['previous']);
    isolation.assertOffline();
  } finally { isolation.restore(); }
});

// Advance claim eligibility past each real retryAt without sleeping or writing the ledger.
function retryTime(attempt) {
  return new Date(Date.now() + attempt * 20 * 60_000).toISOString();
}

test('three failed attempts block the same input, not a later turn in that chat', t => {
  const { root, runtime } = fixture(t);
  const manager = runtime.session.sessionManager;
  exchange(manager, 'Use a striped legend.');
  age(manager, 20);
  const claim = i => prepareCurrentSessionStage1Job(root, runtime, { now: retryTime(i) });
  for (let i = 0; i < 3; i++) {
    const ticket = claim(i);
    assert.equal(ticket.status, 'prepared');
    assert.ok(markStage1JobFailed(root, ticket, 'synthetic worker failure'));
  }
  assert.equal(claim(3).status, 'skipped_retry_exhausted');
  const failed = readMemoryState(root).jobs.memory_stage1.current;
  assert.equal(failed.retryRemaining, 0);
  assert.equal(failed.leaseUntil, undefined);
  exchange(manager, 'Change to a dotted legend.');
  const next = claim(4);
  assert.ok(Date.parse(next.sourceUpdatedAt) > Date.parse(failed.sourceUpdatedAt));
  assert.equal(next.status, 'prepared');
  assert.equal(next.job.retryRemaining, 3);
});

test('a failed consolidation cannot lock out all newer Stage 1 inputs', t => {
  const { root, runtime } = fixture(t);
  const manager = runtime.session.sessionManager;
  function extract(legend, minutesAgo) {
    exchange(manager, legend);
    if (minutesAgo) age(manager, minutesAgo);
    const ticket = prepareCurrentSessionStage1Job(root, runtime);
    assert.ok(markStage1JobSucceeded(root, ticket, { rolloutSummary: 'Legend', rawMemory: legend }));
  }
  extract('stripes', 20);
  const claim = i => claimGlobalPhase2Job(root, { now: retryTime(i) });
  for (let i = 0; i < 3; i++) {
    const ticket = claim(i);
    assert.equal(ticket.status, 'claimed');
    assert.ok(markGlobalPhase2JobFailed(root, ticket, 'synthetic worker failure'));
  }
  assert.equal(claim(3).status, 'skipped_retry_unavailable');
  const failed = readMemoryState(root).jobs.memory_consolidate_global.global;
  assert.equal(failed.retryRemaining, 0);
  assert.equal(failed.leaseUntil, undefined);
  extract('dots');
  const queued = readMemoryState(root).jobs.memory_consolidate_global.global;
  assert.ok(queued.inputWatermark > failed.inputWatermark);
  assert.equal(queued.retryRemaining, 3);
  assert.equal(claim(4).status, 'claimed');
});

test('long persisted chats preserve both the opening and the latest correction in the bounded worker input', t => {
  const { root, runtime } = fixture(t);
  const manager = runtime.session.sessionManager;
  exchange(manager, 'My first orchard map.');
  for (let i = 0; i < 7; i++) exchange(manager, 'filler '.repeat(840));
  exchange(manager, 'detail '.repeat(1_000) + 'Correction: the orchard legend is polka-dot kestrel 731.');
  const { rendered } = prepareCurrentSessionStage1Job(root, runtime);
  assert.ok(rendered.includes('My first orchard map.'));
  assert.ok(rendered.includes('Correction: the orchard legend is polka-dot kestrel 731.'));
  assert.ok(rendered.length <= 30_000);
});
