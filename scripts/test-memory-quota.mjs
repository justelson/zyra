import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryQuotaDelay } from '../src/memory/memory-quota.mjs';

const now = Date.parse('2026-06-01T12:00:00Z');
const iso = ms => new Date(now + ms).toISOString();
const low = { usedPercent: 90, resetAt: iso(30_000) };
const usage = { updatedAt: iso(-10_000), primary: low };
const model = 'openai-codex/memory-model';
const check = (sources, options = {}) => memoryQuotaDelay({ model, minimum: 25, ...options }, { now: () => now, ...sources });
const peek = value => ({ chatGptPool: { peekAvailableCredential: async () => ({ pool: { usage: value } }) } });

test('use only the previewed worker account, its actual windows, and the selected route', async () => {
  const previews = [];
  const sources = { chatGptPool: { peekAvailableCredential: async (id, session) => {
    previews.push([id, session]);
    return { pool: { usage: { ...usage, primary: { usedPercent: 10 }, secondary: low } } };
  } } };
  for (const other of ['openai/memory-model', 'opencode-harness/openai-codex/memory-model', 'custom/memory-model']) {
    assert.equal(await check(sources, { model: other }), 0);
  }
  assert.equal(await check(sources, { minimum: 0 }), 0);
  assert.equal(await check(sources, { sessionId: 'worker' }), 30_000);
  assert.deepEqual(previews, [['memory-model', 'worker']]);
  assert.equal(await check(peek({ ...usage, primary: { usedPercent: 75 } })), 0, 'equal to the floor');
  assert.equal(await check(peek({ ...usage, primary: { usedPercent: 75.01 } })), 290_000);
  assert.equal(await check(peek({ observedAt: iso(-1000), windows: { primary: { remainingPercent: 0, resetsAt: now + 5000 } } })), 5000);
});

test('missing, stale, future, expired, malformed, failed or unrelated reports do not pause', async () => {
  for (const value of [undefined, {}, { checkedAt: iso(0), primary: low }, { ...usage, updatedAt: iso(-300_001) },
    { ...usage, updatedAt: iso(1000) }, { ...usage, usageError: 'offline' }, { ...usage, freshness: 'stale' },
    { ...usage, primary: { ...low, resetAt: iso(0) } }, { ...usage, primary: { ...low, resetAt: 'bad' } },
    { ...usage, primary: { remainingPercent: null } }, { ...usage, primary: { usedPercent: '100' } },
    { ...usage, primary: { source: 'estimated', remainingPercent: 1 } }, { ...usage, freshness: 'unknown' },
    { ...usage, primary: { usedPercent: 101 } }, { ...usage, primary: { remainingPercent: -1 } },
    { updatedAt: iso(0), creditBalance: 0, codeReview: low, availableResetCount: 0 }]) {
    assert.equal(await check(peek(value)), 0);
  }
  const unavailable = () => { throw new Error('unreadable'); };
  assert.equal(await check({ chatGptPool: { peekAvailableCredential: unavailable } }), 0);
  assert.equal(await check({ readClaudeConnection: unavailable }, { model: 'claude-code/opus' }), 0);
});

test('an unavailable pool is low only with evidence for every enabled, selected account', async () => {
  const accounts = [{ id: 'eligible', enabled: true, usage }, { id: 'other', enabled: true },
    { id: 'disabled', enabled: false }, { id: 'signed-out', enabled: true, state: 'needs-sign-in' }];
  const policy = { accountMode: 'selected', accountIds: ['eligible', 'disabled', 'signed-out'] };
  const sources = { chatGptPool: { store: {}, list: async () => accounts, peekAvailableCredential: async () => {
    throw Object.assign(new Error('limited'), { code: 'ZYRA_CHATGPT_POOL_UNAVAILABLE' });
  } }, readRouting: async () => policy };
  assert.equal(await check(sources), 30_000);
  policy.accountIds = [];
  assert.equal(await check(sources), 0);
  policy.accountMode = 'all';
  assert.equal(await check(sources), 0);
  accounts[1].usage = { updatedAt: iso(-5000), secondary: { usedPercent: 100, resetAt: iso(15_000) } };
  assert.equal(await check(sources), 15_000);
});

test('Claude reports apply to the connected model and applicable family, not API or other plan windows', async () => {
  const report = { window: 'seven_day_opus', status: 'allowed_warning', utilization: .84, observedAt: now, resetsAt: now + 45_000 };
  const read = (limits, model = 'claude-code/claude-opus-4', minimum = 25) => check({ readClaudeConnection: () => ({
    verifiedAt: iso(-100_000), config: { models: [{ id: 'claude-opus-4' }, { id: 'sonnet' }] }, claudeLimits: limits,
  }) }, { model, minimum });
  assert.equal(await read([{ ...report, utilization: .55 }], undefined, 45), 0, 'avoid rounding below an equal floor');
  assert.equal(await read([{ ...report, observedAt: now - 150_000 }]), 0, 'ignore a prior connection');
  assert.equal(await read([report]), 45_000);
  assert.equal(await read([report], 'claude-code/sonnet'), 0);
  assert.equal(await read([report], 'anthropic/claude-opus-4'), 0);
  assert.equal(await read([report], 'claude-code/opus'), 0);
  assert.equal(await read([{ ...report, window: 'five_hour' }], 'claude-code/sonnet'), 45_000);
  for (const patch of [{ observedAt: now - 300_001 }, { resetsAt: now }, { status: 'rejected', utilization: undefined },
    { utilization: 1.1 }, { utilization: .75 }, { status: 'invalid' }, { window: 'seven_day_other' }]) {
    assert.equal(await read([{ ...report, ...patch }]), 0);
  }
});
