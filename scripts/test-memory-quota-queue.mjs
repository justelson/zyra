import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ServerMemoryQueue } from '../src/memory/server-memory-queue.mjs';
import { describeMemoryJob } from '../desktop/src/renderer/src/pages/settings/memory-job-status.ts';

function fixture(t, results) {
  let now = 100, timer;
  const queue = new ServerMemoryQueue({
    now: () => now, idleMs: 1, retryMs: [500], cooldownMs: 900_000,
    setTimer: (fire, delay) => timer = { fire, delay }, clearTimer: () => { timer = null; },
    run: async () => results.shift(),
  });
  t.after(() => queue.dispose());
  return { queue, async next(delay) {
    assert.equal(timer?.delay, delay);
    now += delay;
    timer.fire();
    await Promise.resolve();
    return queue.snapshot();
  } };
}

const pause = { lowQuota: true, checkedOnly: true, quotaRetryAfterMs: 2500 };

test('pause remains visible and retries without a new chat, failure budget or false success', async t => {
  const { queue, next } = fixture(t, [pause, pause, { failed: true }, { updated: true }]);
  queue.observe({}, false);
  const paused = await next(1);
  assert.deepEqual(paused, { phase: 'low_quota', queued: 1, lastCheckedAt: null, lastSuccessAt: null, lastError: null });
  const status = describeMemoryJob(true, paused, null);
  assert.match(status.label, /low quota/i);
  assert.match(status.detail, /retry automatically/i);
  assert.equal(describeMemoryJob(false, paused, null).label, 'Off');
  assert.equal((await next(2500)).phase, 'low_quota');
  assert.ok((await next(2500)).lastError);
  const recovered = await next(500);
  assert.equal(recovered.phase, 'idle');
  assert.equal(recovered.lastError, null);
  assert.ok(recovered.lastSuccessAt);
});

test('partial progress, bounded delays, disabled and removed sessions', async t => {
  const { queue, next } = fixture(t, [{ ...pause, updated: true, quotaRetryAfterMs: 0 },
    { ...pause, quotaRetryAfterMs: NaN }, pause, pause]);
  const chat = {};
  queue.observe(chat, false);
  const partial = await next(1);
  assert.equal(partial.phase, 'low_quota');
  assert.equal(partial.lastSuccessAt, 101);
  await next(1000);
  await next(300_000);
  queue.observe(chat, false, false);
  assert.equal(queue.snapshot().queued, 0);
  queue.observe(chat, false);
  await next(1);
  queue.remove(chat);
  assert.equal(queue.snapshot().phase, 'idle');
});

test('actual failures outrank quota, respecting durable retry deadlines and exhaustion', async t => {
  const { queue, next } = fixture(t, [{ ...pause, failed: true, retryAfterMs: 5000 }, { ...pause, failed: true, retryAfterMs: null }]);
  queue.observe({}, false);
  const waiting = await next(1);
  assert.equal(waiting.phase, 'waiting');
  assert.ok(waiting.lastError);
  const failed = await next(5000);
  assert.equal(failed.phase, 'error');
  assert.equal(failed.queued, 0);
});
