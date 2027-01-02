// Exercise the session worker that feeds the Desktop composer, with local IPC
// and simulated ChatGPT responses only.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { isolateBridgeEnvironment } from './fixtures/agent-server-bridge-env.mjs';
import { openSyntheticChats } from './fixtures/synthetic-chats.mjs';

const directory = mkdtempSync(join(tmpdir(), 'zyra-session-models-'));
const isolation = isolateBridgeEnvironment(directory);
const exits = [];
let server, desktop, observer;
try {
  const { project, catalogPath, events, ...fixture } = await openSyntheticChats(directory, exits);
  ({ server, desktop, observer } = fixture);
  const { normalizeOpenAIManifest } = await import('../src/openai-model-catalog.mjs');
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));
  const [astra] = normalizeOpenAIManifest({ models: [{
    slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', context_window: 272000,
    supported_reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'].map(effort => ({ effort })),
    model_messages: { persistent_turn_budget: { budget_seconds: 86400, refresh_interval_seconds: 43200 } },
    service_tiers: ['priority'],
  }] }, 'openai-codex');
  catalog.models.push(astra);
  writeFileSync(catalogPath, JSON.stringify(catalog));
  const model = 'openai-codex/' + astra.id, other = 'openai-codex/fixture-sol';
  const persistent = 'variant:persistent';
  const localThreadId = 'session-models';
  const { sessionKey, connected } = await desktop.attach({ project, cwd: project, localThreadId, model,
    thinking: 'high', profile: 'default', runtimeMode: 'approval-required', skipMemoryStartup: true });
  const changes = [];
  desktop.on('session-event:' + sessionKey, ({ event }) => {
    if (event?.type === 'session_config') changes.push(event);
  });
  const configure = (model, thinking) => desktop.request('session.request', {
    sessionKey, type: 'configure', payload: { model, thinking },
  });
  const selected = await configure(undefined, persistent);
  assert.deepEqual(connected.modelInfo.supportedEfforts, astra.supportedEfforts, 'attachment exposes all account efforts');
  assert.deepEqual(connected.availableModels.find(m => m.id === other).supportedEfforts, ['low', 'high']);
  assert.equal(selected.config.thinking, persistent);
  assert.equal((await configure(other, 'high')).config.thinking, 'high');
  assert.equal((await configure(model, persistent)).config.thinking, persistent);
  assert.deepEqual(changes.at(-1).modelInfo.supportedEfforts, astra.supportedEfforts);
  assert.deepEqual(events(), [], 'selection alone does not send a prompt');
  await desktop.request('session.request', { sessionKey, type: 'prompt',
    requestContext: { turnId: 'turn:catalog', localThreadId },
    payload: { model, thinking: persistent, prompt: 'Synthetic test', memoryEnabled: false } });
  const sent = events().find(row => row.kind === 'send');
  assert.equal(sent.model, astra.id);
  assert.equal(sent.effort, 'disabled');
  assert.equal(sent.persistent, true, 'the accepted turn includes the Persistent instructions and deadline');
  // Discovery runs in a separate worker. A chat can stay attached while
  // the account's published options change underneath it.
  await configure(undefined, 'high');
  const publish = entry => {
    catalog.models[catalog.models.length - 1] = entry;
    catalog.updatedAt = Date.now();
    writeFileSync(catalogPath, JSON.stringify(catalog));
  };
  publish({ ...astra, supportedEfforts: ['low', 'high'], persistentBudget: undefined });
  assert.equal((await configure(undefined, persistent)).config.thinking, 'default', 'a real removal takes effect without restarting');
  assert.deepEqual(changes.at(-1).modelInfo.supportedEfforts, ['low', 'high']);
  publish(astra);
  assert.equal((await configure(undefined, persistent)).config.thinking, persistent, 'a newly published effort is selectable immediately');
  assert.deepEqual(changes.at(-1).modelInfo.supportedEfforts, astra.supportedEfforts);
  console.log('Session attach, model switching, Persistent selection and simulated send passed.');
} finally {
  observer?.close();
  desktop?.close();
  await server?.stop();
  await Promise.allSettled(exits);
  try { isolation.assertOffline(); } finally {
    isolation.restore();
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('zyra-session-models-')) throw Error('Unsafe fixture path');
    rmSync(directory, { recursive: true, force: true });
  }
}
