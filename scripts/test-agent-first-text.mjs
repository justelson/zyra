// Real local IPC, bridge, SDK, account selection, provider framing and deltas.
// No network, personal profile, quota, or absolute timing assertions.
import assert from 'node:assert/strict';
import { openSyntheticChats } from './fixtures/synthetic-chats.mjs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isolateBridgeEnvironment } from './fixtures/agent-server-bridge-env.mjs';

const directory = mkdtempSync(join(tmpdir(), 'zyra-first-text-'));
const isolation = isolateBridgeEnvironment(directory);
const clock = () => performance.timeOrigin + performance.now();
const exits = [];
let server, desktop, observer;
try {
  const { project, events, authPath, catalogPath, ...fixture } = await openSyntheticChats(directory, exits);
  ({ server, desktop, observer } = fixture);
  const localThreadId = 'local-first-text';
  const first = await desktop.attach({ project, cwd: project, localThreadId, thinking: 'high', profile: 'default',
    model: 'openai-codex/fixture-default', runtimeMode: 'approval-required', skipMemoryStartup: true });
  const { sessionKey } = first;
  assert.equal(first.connected.model, 'openai-codex/fixture-default');
  const route = { model: 'openai-codex/fixture-sol', codexServiceTier: 'ultrafast' };
  const hint = (client, payload) => client.request('session.request', { sessionKey, type: 'model.preconnect', payload });
  await observer.request('session.join', { session: sessionKey });
  await assert.rejects(hint(observer, route), error => error.code === 'AGENT_SERVER_AUTH_FAILED');
  assert.equal((await hint(desktop, { ...route, prompt: 'must not be accepted' })).accepted, false);
  assert.equal((await hint(desktop, { ...route, model: 'other/fixture' })).accepted, false);
  assert.deepEqual(events(), [], 'attaching, resuming and invalid hints must not contact the provider');
  const before = readFileSync(authPath);
  assert.equal((await hint(desktop, route)).accepted, true);
  const until = Date.now() + 5000;
  while (!events().length && Date.now() < until) await delay(10);
  assert.deepEqual(events().map(row => [row.kind, row.route]), [['handshake', 'model=fixture-sol;tier=ultrafast']]);
  assert.ok(readFileSync(authPath).equals(before), 'no account writes before Send');
  let textAt;
  desktop.on('session-event:' + sessionKey, ({ event }) => {
    if (event?.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta' &&
        event.assistantMessageEvent.delta) textAt ??= clock();
  });
  const repeats = Math.max(2, Math.min(50, Math.floor(Number(process.argv[2]) || 2)));
  const timings = [];
  for (let i = 0; i < repeats; i++) {
    textAt = undefined;
    const start = clock();
    await desktop.request('session.request', { sessionKey, type: 'prompt',
      requestContext: { turnId: 'turn:first-' + i, localThreadId },
      payload: { ...route, thinking: 'high', prompt: 'Synthetic prompt ' + i, memoryEnabled: false } });
    const frames = events();
    assert.equal(frames.filter(row => row.kind === 'handshake').length, 1, 'one connection across preconnect, Send and follow-ups');
    assert.equal(frames.length, i + 2, 'one frame per submitted prompt');
    const last = frames.at(-1);
    assert.equal(last.kind, 'send');
    assert.equal(last.model, 'fixture-sol');
    assert.equal(last.effort, 'high');
    assert.equal(last.tier, 'ultrafast');
    assert.equal(last.continuation, i > 0);
    assert.ok(textAt >= start, 'first real text delta returned to the client');
    timings.push({ dispatch: Math.round(last.at - start), text: Math.round(textAt - start) });
  }
  const previous = events();
  const current = JSON.parse(readFileSync(catalogPath, 'utf8'));
  current.models[1].serviceTiers = ['fast'];
  writeFileSync(catalogPath, JSON.stringify(current));
  await assert.rejects(desktop.request('session.request', { sessionKey, type: 'prompt',
    requestContext: { turnId: 'turn:changed', localThreadId },
    payload: { ...route, thinking: 'high', prompt: 'Unsupported speed', memoryEnabled: false } }),
  /Ultra Fast is unavailable/);
  assert.deepEqual(events(), previous, 'an open connection cannot override newly removed capabilities');
  const median = name => {
    const sorted = timings.slice(1).map(row => row[name]).sort((a, b) => a - b);
    return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
  };
  console.log('Local first text (simulated provider), ms', { first: timings[0], followUps: repeats - 1,
    medianDispatch: median('dispatch'), medianText: median('text') });
} finally {
  observer?.close();
  desktop?.close();
  await server?.stop();
  await Promise.allSettled(exits);
  try { isolation.assertOffline(); } finally {
    isolation.restore();
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('zyra-first-text-')) throw Error('Unsafe fixture path');
    rmSync(directory, { recursive: true, force: true });
  }
}
