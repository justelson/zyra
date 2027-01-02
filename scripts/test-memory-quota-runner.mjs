import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readMemoryState } from '../src/memory/zyra-memory-store.mjs';

// Exercise real claims, parsing, writes and retries in temporary roots. Replace
// only the three workspace operations which would invoke an external executable.
const memory = new URL('../src/zyra-memory.mjs', import.meta.url).href;
const workspace = `export * from ${JSON.stringify(memory)};
  export function prepareZyraMemoryWorkspace() {}
  export function resetZyraMemoryWorkspaceBaseline() {}
  export function prepareZyraPhase2Workspace(root, { changed = true } = {}) {
    return { selectedOutputs: [], diff: { hasChanges: changed } };
  }`;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/zyra-memory-runner.mjs') && specifier === '../zyra-memory.mjs') {
    return { url: `data:text/javascript,${encodeURIComponent(workspace)}`, shortCircuit: true };
  }
  return next(specifier, context);
} });
const { createZyraMemoryRunner } = await import('../src/memory/zyra-memory-runner.mjs');
hooks.deregister();

const extract = 'openai-codex/mini';
const merge = 'claude-code/sonnet';
const stage1 = JSON.stringify({ rollout_summary: 'Fixture text', raw_memory: 'Fixture text', rollout_slug: 'fixture' });
const phase2 = JSON.stringify({ memory_summary: 'v1\nSummary', memory_handbook: '# Handbook' });

function fixture(t, policy = {}, services = {}) {
  const root = mkdtempSync(join(tmpdir(), 'zyra-memory-quota-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'current.jsonl');
  writeFileSync(file, JSON.stringify({ type: 'session', id: 'current' }));
  mkdirSync(join(root, '.zyra'));
  writeFileSync(join(root, '.zyra', 'memory-policy.json'), JSON.stringify(policy));
  const runtime = { project: root, session: { model: { provider: 'unrelated', id: 'chat' },
    sessionManager: { getSessionId: () => 'current', getSessionFile: () => file } } };
  const calls = [], reads = [];
  const low = new Set();
  const runner = createZyraMemoryRunner({
    root, resolveModelSelection: () => ({ model: extract, thinking: 'medium' }),
    quotaSources: {
      chatGptPool: { peekAvailableCredential: async (id, sessionId) => {
        reads.push([id, sessionId]);
        return { pool: { usage: { updatedAt: new Date().toISOString(), primary: { usedPercent: low.has(extract) ? 90 : 10 } } } };
      } },
      readClaudeConnection: () => {
        reads.push(['claude']);
        return { config: { models: [{ id: 'sonnet' }] }, claudeLimits: [
          { window: 'five_hour', status: 'allowed', observedAt: Date.now(), utilization: low.has(merge) ? .95 : .1 }] };
      },
    },
    runTextPrompt: ({ source, model }) => { calls.push([source, model]); return source === 'memory-stage1' ? stage1 : phase2; },
    ...services,
  });
  const run = (options = {}) => runner.runConsolidation(runtime, { skipStartup: true, automatic: true, ...options });
  return { root, low, calls, reads, run, runner, runtime };
}

test('the Desktop cooldown and background startup guard automatic runs without consuming retries', async t => {
  const { low, calls, run, root, runner, runtime } = fixture(t);
  low.add(extract);
  const result = await run({ automatic: undefined, phase2CooldownSeconds: 900 });
  assert.equal(result.lowQuota, true);
  assert.ok(result.quotaRetryAfterMs > 0);
  assert.equal(result.retryAfterMs, undefined);
  assert.equal(result.stage1.skipped, 1);
  assert.equal(result.stage1.failed, 0);
  assert.equal(result.phase2.status, 'skipped_low_quota');
  const { jobs } = readMemoryState(root);
  for (const job of [jobs.memory_stage1.current, jobs.memory_consolidate_global.global]) {
    assert.equal(job.status, 'low_quota');
    assert.equal(job.leaseUntil, undefined);
    assert.equal(job.ownershipToken, undefined);
    assert.equal(job.retryRemaining, 3);
  }
  const background = await runner.startBackgroundStartup(runtime, { delayMs: 0, maxStartupClaims: 0 });
  assert.equal(background.lowQuota, true);
  assert.deepEqual(calls, []);
  low.clear();
  assert.equal((await run()).phase2.status, 'succeeded');
  assert.deepEqual(calls, [['memory-stage1', extract], ['memory-phase2', extract]]);
});

test('a low phase 2 pin pauses only consolidation and does not replay a completed extraction', async t => {
  const { low, calls, run } = fixture(t, { consolidationModel: merge });
  low.add(merge);
  const result = await run();
  assert.equal(result.stage1.succeeded, 1);
  assert.equal(result.phase2.status, 'skipped_low_quota');
  assert.equal((await run()).lowQuota, true);
  assert.deepEqual(calls, [['memory-stage1', extract]]);
  low.clear();
  assert.equal((await run()).phase2.status, 'succeeded');
  assert.deepEqual(calls, [['memory-stage1', extract], ['memory-phase2', merge]]);
});

test('phase 2 can use a separate healthy route; no workspace changes need no quota', async t => {
  const { low, calls, run, reads } = fixture(t, { consolidationModel: merge });
  low.add(extract);
  const result = await run();
  assert.equal(result.lowQuota, true);
  assert.equal(result.phase2.status, 'succeeded');
  assert.deepEqual(calls, [['memory-phase2', merge]]);
  const count = reads.length;
  const noop = await run({ includeCurrent: false, phase2WorkspaceOptions: { changed: false } });
  assert.equal(noop.phase2.status, 'succeeded_no_workspace_changes');
  assert.equal(noop.lowQuota, undefined);
  assert.equal(reads.length, count);
});

test('manual and disabled passes skip quota reads; repairs follow their exact phase, including nested IDs', async t => {
  for (const automatic of [false, true]) {
    const pin = 'opencode-harness/openai-codex/group/mini';
    const { low, reads, run } = fixture(t, { consolidationModel: pin, minRemainingPercent: automatic ? 0 : 25 }, {
      runTextPrompt: ({ source, model }) => {
        seen.push([source, model]);
        if (source !== 'memory-json-repair') return 'invalid';
        return model === extract ? stage1 : phase2;
      },
    });
    const seen = [];
    low.add(extract);
    const result = await run({ automatic, phase2CooldownSeconds: 900 });
    assert.equal(result.stage1.succeeded, 1);
    assert.equal(result.phase2.status, 'succeeded');
    assert.deepEqual(reads, []);
    assert.deepEqual(seen, [['memory-stage1', extract], ['memory-json-repair', extract], ['memory-phase2', pin], ['memory-json-repair', pin]]);
  }
});

test('recheck each phase before repair, even for custom samplers', async t => {
  for (const route of [extract, merge]) {
    const { low, calls, run, root } = fixture(t, { consolidationModel: merge });
    let repairs = 0;
    const broken = () => { low.add(route); return 'invalid'; };
    const result = await run({ stage1Sampler: route === extract ? broken : undefined,
      phase2Sampler: route === merge ? broken : undefined,
      repairSampler: () => { repairs++; return phase2; } });
    assert.equal(result.lowQuota, true);
    assert.equal(result.retryAfterMs, undefined);
    assert.equal(repairs, 0);
    assert.equal(calls.some(([, model]) => model === route), false);
    const { jobs } = readMemoryState(root);
    const deferred = route === extract ? jobs.memory_stage1.current : jobs.memory_consolidate_global.global;
    assert.equal(deferred.status, 'low_quota');
    assert.equal(deferred.retryRemaining, 3);
  }
});

test('recheck just before worker dispatch and dispose without sending when the route changed', async t => {
  let disposed = 0, sent = 0;
  const { reads, run, low } = fixture(t, {}, { runTextPrompt: undefined, createWorkerSession: async () => {
    low.add(extract);
    return { sessionManager: { getSessionId: () => 'worker' }, prompt() { sent++; }, dispose() { disposed++; } };
  } });
  const result = await run({ phase2WorkspaceOptions: { changed: false } });
  assert.equal(result.lowQuota, true);
  assert.deepEqual(reads, [['mini', undefined], ['mini', 'worker']]);
  assert.equal(disposed, 1);
  assert.equal(sent, 0);
});

test('a mismatched worker cannot fall back; errors retain real durable backoff even alongside low quota', async t => {
  let sent = 0;
  const { low, root, run } = fixture(t, { consolidationModel: merge }, { runTextPrompt: undefined,
    createWorkerSession: async () => ({ model: { provider: 'anthropic', id: 'sonnet' }, prompt() { sent++; } }) });
  low.add(extract);
  const result = await run();
  assert.equal(result.lowQuota, true);
  assert.equal(result.phase2.status, 'failed');
  assert.equal(sent, 0);
  assert.ok(result.retryAfterMs > 0);
  assert.equal(readMemoryState(root).jobs.memory_consolidate_global.global.retryRemaining, 2);
  const retry = await run();
  assert.equal(retry.phase2.status, 'skipped_retry_unavailable');
  assert.ok(retry.retryAfterMs > 0);
});
