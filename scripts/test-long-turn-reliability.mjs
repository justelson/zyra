import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { normalizeOpenAIManifest } from '../src/openai-model-catalog.mjs';
import { applySessionReasoningPayload, installSessionReasoningOptions } from '../src/session-reasoning-options.mjs';
import { persistentTurn } from '../src/persistent-mode.mjs';
import { ModelDiscovery } from '../src/agent-server/model-discovery.mjs';
import { TurnReceipts } from '../src/agent-server/turn-receipts.mjs';
import { collectActiveRequests, taskHandoff } from '../src/runtime/engine/src/core/compaction/active-task.js';

const raw = { slug: 'fixture', supported_reasoning_levels: ['high','xhigh','max','ultra','persistent'].map(effort => ({ effort })),
  multi_agent_reasoning_effort: 'xhigh', model_messages: { persistent_turn_budget: { budget_seconds: 86400, refresh_interval_seconds: 43200 } } };
const info = normalizeOpenAIManifest({ models: [raw] }, 'openai-codex')[0];
const model = { id: raw.slug, provider: 'openai-codex', api: 'openai-codex-responses', zyraSupportedEfforts: info.supportedEfforts, zyraModelInfo: info };
const choice = 'variant:persistent';
const payload = { model: raw.slug, reasoning: { summary: 'auto' } };
assert.deepEqual(applySessionReasoningPayload(payload, model, choice).reasoning, { effort: 'disabled', summary: 'auto' });
assert.equal(applySessionReasoningPayload(payload, model, 'variant:ultra').reasoning.effort, 'xhigh');
const start = Date.now() - 30000;
const turn = persistentTurn(model, choice, start);
assert.equal(turn.deadline, start + 86400000);
assert.equal(persistentTurn(model, 'high'), null);
assert.equal(persistentTurn({ ...model, provider: 'other' }, choice), null);
const session = { agent: { streamFunction: (_, context) => context.systemPrompt }, zyraPersistentTurn: turn };
installSessionReasoningOptions(session, choice);
const deadline = new Date(turn.deadline).toISOString();
let previous = [], summary = '';
for (let i = 1; i <= 20; i++) {
  const correction = 'Keep section ' + i + ' unchanged. No publishing.';
  previous = collectActiveRequests([{ role: 'user', content: correction }], previous);
  summary = taskHandoff(summary + 'x'.repeat(100000), previous, 'file'.repeat(40000));
  assert.ok(summary.length <= 16000 && summary.indexOf(correction) >= 0 && summary.indexOf(correction) < 300);
  assert.ok(session.agent.streamFunction(model, { systemPrompt: 'Fixture' }).includes(deadline));
}
console.log('Direct Codex policy and 20 successive bounded handoffs passed');
let now = 0, calls = 0, cancelled = 0, done;
const worker = {
  request: async type => {
    if (type === 'generate_text') return new Promise(resolve => { done = resolve; });
    calls++;
    throw Object.assign(new Error('timeout'), { code: 'AGENT_SERVER_TIMEOUT' });
  },
  dispose() { cancelled++; },
};
const server = { utilityWorker: worker, getUtilityWorker() { return this.utilityWorker; } };
const discovery = new ModelDiscovery(server, () => now);
const generation = discovery.generate({}, 20000);
await Promise.all(Array.from({ length: 20 }, () => assert.rejects(discovery.refresh({}), /timeout/)));
assert.equal(calls, 1);
await assert.rejects(discovery.refresh({}), /temporarily/);
now = 61000;
await assert.rejects(discovery.refresh({}), /timeout/);
assert.equal(cancelled, 0);
done('answer');
assert.equal(await generation, 'answer');
assert.equal(cancelled, 1);
assert.equal(server.utilityWorker, null);
console.log('Discovery timeout, deduplication, cooldown and graceful rotation passed');
const tmp = mkdtempSync(join(tmpdir(), 'zyra-turn-test-'));
try {
  const journal = { file: join(tmp, 'test') };
  const a = new TurnReceipts(journal);
  assert.ok(a.accept('one', 1));
  assert.equal(a.accept('one', 1), false);
  a.record('one', { stopRequested: true });
  const b = new TurnReceipts(journal);
  assert.notEqual(b.owner, a.owner);
  assert.equal(b.status('one').stopRequested, true);
  assert.equal(b.accept('one', 5), false);
  b.observe({ event: { type: 'zyra_server_turn_completed', turnId: 'one', outcome: 'interrupted' }, sequence: 6 });
  b.observe({ event: { type: 'zyra_server_turn_completed', turnId: 'one', outcome: 'completed' }, sequence: 8 });
  assert.equal(new TurnReceipts(journal).status('one').state, 'interrupted');
} finally { rmSync(tmp, { recursive: true, force: true }); }
console.log('Submission identity, stop persistence and late completion protection passed');
