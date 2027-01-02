// Run with node scripts/test-memory-roundtrip.mjs. Only the model replies and
// elapsed queue time are simulated. The agent server and real bridge child
// are restarted in the same disposable namespace, with no spare worker pool.
// Git baselines are owned by production memory inside that disposable home.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureModel, isolateBridgeEnvironment } from './fixtures/agent-server-bridge-env.mjs';

const detail = 'polka-dot kestrel 731';
const source = `For future orchard maps, remember my legend: ${detail}.`;
// Query a term shared by the handbook and the source summary so the latter
// is a recorded hit too (plain summary injection has no source usage count).
const question = 'Which orchard convention applies?';
const calls = [];
const lookupQuestion = 'Consult your saved references for our convention.';
let lookupSent = false, returnedEvidence = false;
function answer({ messages }) {
  const text = messages.map(({ content }) => typeof content === 'string' ? content : (content ?? []).map(part => part.text).join('')).join('\n');
  const stage = text.includes('<stage1_input>') ? 'extract' : text.includes('<raw_memories>') ? 'consolidate' : 'chat';
  calls.push({ stage, text });
  if (stage === 'extract') {
    const legend = text.match(/remember my legend: ([^.]+)\./)?.[1];
    return JSON.stringify(legend ? { rollout_slug: 'orchard-maps', rollout_summary: 'Orchard map convention', raw_memory: `Map legend: ${legend}.` }
      : { rollout_slug: '', rollout_summary: '', raw_memory: '' });
  }
  if (stage === 'consolidate') {
    const legend = text.match(/<raw_memories>[\s\S]*?Map legend: ([^.]+)\./)?.[1];
    return JSON.stringify({ memory_summary: `v1\nOrchard maps use ${legend}.`, memory_handbook: `# Maps\nOrchard legend: ${legend}.` });
  }
  return 'Synthetic reply.';
}
const model = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(request.model, fixtureModel.split('/')[1]);
  assert.equal(request.stream, true);
  const content = answer(request);
  const call = calls.at(-1);
  call.tools = request.tools?.length ?? 0;
  if (process.argv.includes('--measure') && calls.length <= 5) {
    // Compare the two worker requests and the first matching off/on pair.
    // Count only message text and tool definitions, not provider-billed tokens.
    const messageChars = request.messages.reduce((sum, { content }) => sum + (typeof content === 'string'
      ? content.length : (content ?? []).reduce((n, part) => n + (part.text?.length ?? 0), 0)), 0);
    const toolChars = call.tools ? JSON.stringify(request.tools).length : 0;
    console.log(JSON.stringify({ request: calls.length, stage: call.stage, messageChars, tools: call.tools, toolChars, replyChars: content.length }));
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const lookup = !lookupSent && calls.at(-1).text.includes(lookupQuestion);
  if (lookup) {
    lookupSent = true;
    assert.ok(request.tools?.some(tool => tool.function?.name === 'memory_search'), 'lookup advertised on the real model request');
  }
  if (request.messages.some(message => message.role === 'tool' && JSON.stringify(message.content).includes(detail))) returnedEvidence = true;
  const delta = lookup ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_atlas', type: 'function',
    function: { name: 'memory_search', arguments: JSON.stringify({ query: 'orchard legend' }) } }] } : { role: 'assistant', content };
  for (const choice of [{ delta, finish_reason: null }, { delta: {}, finish_reason: lookup ? 'tool_calls' : 'stop' }]) {
    const frame = { id: 'chatcmpl-fixture', object: 'chat.completion.chunk', model: request.model, created: 1, choices: [{ index: 0, ...choice }] };
    res.write(`data: ${JSON.stringify(frame)}\n\n`);
  }
  res.end('data: [DONE]\n\n');
});

// The server owns one timer. Fire its real callback at the exact scheduled
// deadline; do not call observe(), execute(), or memory.run from this test.
function queueClock() {
  let now = Date.now(), timer;
  return {
    now: () => now,
    delay: () => timer?.ms,
    setTimer(fn, ms) { return timer = { fn, ms }; },
    clearTimer(handle) { assert.equal(handle, timer); timer = undefined; },
    async fire(server, ms) {
      assert.equal(timer?.ms, ms);
      now += ms;
      const { fn } = timer;
      timer = undefined;
      fn();
      assert.equal(server.memoryQueue.snapshot().phase, 'running');
      const until = Date.now() + 45_000;
      while (server.memoryQueue.active && Date.now() < until) await delay(10);
      assert.ok(!server.memoryQueue.active, 'memory worker did not settle');
    },
  };
}

// Windows TEMP can use an 8.3 alias; the session writer records the native path.
const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'zyra-memory-roundtrip-'));
const project = join(root, 'project');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
let isolation, server, client;
const workers = new Set();
async function stop() {
  client?.close();
  const exits = [...workers].filter(worker => worker.child).map(worker => once(worker.child, 'close'));
  await server?.stop();
  await Promise.all(exits);
  workers.clear();
  server = client = undefined;
}
try {
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  isolation = isolateBridgeEnvironment(root, { modelPort: model.address().port });
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  mkdirSync(project);
  const { ZyraAgentServer } = await import('../src/agent-server/server.mjs');
  const { ZyraAgentServerClient } = await import('../src/agent-server/client.mjs');
  const { AgentBridgeWorker } = await import('../src/agent-server/bridge-worker.mjs');
  const common = { root: resolve(import.meta.dirname, '..'), stateDirectory: process.env.ZYRA_STATE_DIR, channel: `memory-${process.pid}` };
  const memory = join(process.env.ZYRA_DATA_ROOT, '.zyra', 'memory');
  const state = () => json(join(memory, 'state.json'));
  const status = () => json(join(server.paths.stateDirectory, 'memory-jobs.json'));
  const clock = queueClock();
  async function start() {
    server = new ZyraAgentServer({ ...common, memoryQueueOptions: clock, createWorker(options) {
      const worker = new AgentBridgeWorker(options);
      workers.add(worker);
      return worker;
    } });
    await server.start();
    client = new ZyraAgentServerClient({ ...common, autoStart: false, clientId: 'memory-test', surface: 'desktop' });
    await client.connect();
  }
  async function chat(localThreadId, prompt, memoryEnabled) {
    const { sessionKey, connected } = await client.attach({ project, cwd: project, localThreadId, memoryEnabled, model: fixtureModel });
    assert.equal(connected.model, fixtureModel);
    if (localThreadId === 'source') {
      // Leaving a new chat open before the first Send should not consume
      // the cooldown for its first real extraction.
      await clock.fire(server, 60_000);
      assert.equal(status().lastSuccessAt, null);
      assert.equal(calls.length, 0);
      assert.equal(status().lastCheckedAt, clock.now());
      assert.deepEqual(Object.keys(state().jobs.memory_stage1 ?? {}), []);
    }
    await client.request('session.request', { sessionKey, type: 'prompt', requestContext: { localThreadId, turnId: `turn:${localThreadId}` },
      payload: { prompt, model: fixtureModel, memoryEnabled } });
    return sessionKey;
  }
  await start();
  const first = await chat('source', source, true);
  const sessions = join(project, '.zyra', 'sessions');
  const [name] = readdirSync(sessions).filter(file => file.endsWith('.jsonl'));
  const file = join(sessions, name);
  const rows = readFileSync(file, 'utf8').trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(rows[0].id, first);
  assert.ok(rows.some(row => row.message?.role === 'user' && JSON.stringify(row.message.content).includes(source)));
  assert.ok(rows.some(row => row.message?.role === 'assistant' && JSON.stringify(row.message.content).includes('Synthetic reply.')));
  assert.equal(status().phase, 'waiting');
  assert.equal(status().queued, 1);
  assert.deepEqual(calls.map(call => call.stage), ['chat']);
  await clock.fire(server, 60_000);
  assert.equal(status().lastError, null);
  assert.deepEqual(calls.map(call => call.stage), ['chat', 'extract', 'consolidate']);
  assert.ok(calls[0].tools > 0, 'ordinary chat must retain its tools');
  assert.deepEqual(calls.slice(1).map(call => call.tools), [0, 0], 'memory requests must not advertise chat tools');
  assert.ok(calls[1].text.includes(source) && calls[1].text.includes('Synthetic reply.'));
  assert.ok(calls[2].text.includes(`Map legend: ${detail}.`));
  assert.equal(state().jobs.memory_stage1[first].status, 'succeeded');
  assert.equal(state().jobs.memory_stage1[first].sourcePath, file);
  assert.equal(state().jobs.memory_consolidate_global.global.status, 'succeeded');
  assert.deepEqual(state().phase2.selectedThreadIds, [first]);
  assert.equal(json(join(memory, 'stage1', `${first}.json`)).rawMemory, `Map legend: ${detail}.`);
  assert.ok(readFileSync(join(memory, 'memory_summary.md'), 'utf8').includes(detail));
  assert.ok(readFileSync(join(memory, 'MEMORY.md'), 'utf8').includes(detail));
  assert.equal(existsSync(join(project, '.zyra', 'memory')), false);
  assert.equal(status().lastSuccessAt, clock.now());
  assert.equal(status().phase, 'idle');
  await stop();
  await start();
  assert.equal(status().lastSuccessAt, clock.now());
  const off = await chat('disabled', question, false);
  assert.equal(status().queued, 0);
  assert.ok(calls.at(-1).text.includes(question));
  assert.ok(!calls.at(-1).text.includes(detail));
  assert.ok(!calls.at(-1).text.includes('Zyra memory is staged'));
  const citations = [];
  client.on('session-event', packet => {
    if (packet.event.type === 'memory_sources') citations.push(packet);
  });
  const on = await chat('recall', question, true);
  assert.equal(new Set([first, off, on]).size, 3);
  assert.deepEqual(calls.map(call => call.stage), ['chat', 'extract', 'consolidate', 'chat', 'chat']);
  const recall = calls.at(-1).text;
  assert.ok(recall.includes(question) && !recall.includes(source));
  assert.ok(recall.includes(`Orchard maps use ${detail}.`), 'consolidated detail missing from model request');
  assert.ok(recall.includes(`Orchard legend: ${detail}.`), 'handbook snippet missing from model request');
  assert.ok(recall.includes('Orchard map convention') && recall.includes('Source: rollout_summaries/'));
  assert.ok(state().stage1Outputs[first].usageCount > 0, 'source usage not recorded');
  assert.equal(citations[0]?.requestContext?.turnId, 'turn:recall');
  assert.ok(citations[0].event.sources.some(item => item.path.startsWith('rollout_summaries/') && item.lineStart > 0 && item.note.includes(first)));
  assert.ok(!JSON.stringify(citations[0].event).includes(question));
  await client.request('session.request', { sessionKey: on, type: 'memory.global.configure', payload: { enabled: false } });
  await client.request('session.request', { sessionKey: on, type: 'prompt', requestContext: { localThreadId: 'recall', turnId: 'turn:off' },
    payload: { prompt: 'What about now?', model: fixtureModel, memoryEnabled: false } });
  assert.equal(status().queued, 0);
  const afterOff = calls.at(-1).text;
  assert.ok(!afterOff.includes(detail), 'prior hidden memory still reached the model after disabling it');
  assert.ok(afterOff.includes(question) && afterOff.includes('Synthetic reply.') && afterOff.includes('What about now?'), 'ordinary history was lost');

  // Re-enable with an unavailable pinned worker. Production must fail closed
  // and keep the error through any foreground re-check during backoff.
  const successAt = status().lastSuccessAt;
  const { saveZyraMemoryModelPreference } = await import('../src/memory/zyra-memory-model-preferences.mjs');
  await saveZyraMemoryModelPreference('zyra-offline-fixture/missing');
  await client.request('session.request', { sessionKey: on, type: 'memory.global.configure', payload: { enabled: true } });
  assert.equal(citations.length, 1, 'disabled turn did not report stale citations');
  // Reopening eligibility is not permission to learn from a private turn.
  // Give the unavailable worker one fresh, eligible input to exercise backoff.
  await client.request('session.request', { sessionKey: on, type: 'prompt', requestContext: { localThreadId: 'recall', turnId: 'turn:eligible' },
    payload: { prompt: 'Record this new public decision.', model: fixtureModel, memoryEnabled: true, memoryUse: false, memoryContribute: true } });
  assert.ok(!calls.at(-1).text.includes(detail));
  assert.equal(citations.length, 1);
  const beforeFailure = calls.length;
  await clock.fire(server, 60_000);
  assert.equal(calls.length, beforeFailure, 'unavailable pinned worker must not use another model');
  assert.equal(state().jobs.memory_stage1[on].status, 'failed');
  const eligible = readFileSync(join(memory, 'stage1_inputs', `${on}.md`), 'utf8');
  assert.ok(eligible.includes('new public decision') && !eligible.includes('What about now?'));
  assert.match(state().jobs.memory_stage1[on].lastError, /zyra-offline-fixture\/missing.*unavailable/i);
  assert.ok(status().lastError);
  assert.equal(status().queued, 1);
  assert.ok(clock.delay() >= Date.parse(state().jobs.memory_stage1[on].retryAt) - Date.now(), 'queue retry precedes durable backoff');
  await client.request('session.request', { sessionKey: on, type: 'memory.global.configure', payload: { enabled: true, memoryUse: true } });
  await clock.fire(server, 60_000);
  assert.ok(status().lastError, 'a deferred retry cannot clear the worker failure');
  assert.equal(status().lastSuccessAt, successAt);
  assert.equal(calls.length, beforeFailure);
  await client.request('session.request', { sessionKey: on, type: 'prompt', requestContext: { localThreadId: 'recall', turnId: 'turn:read-only' },
    payload: { prompt: question, model: fixtureModel, memoryEnabled: true, memoryUse: true, memoryContribute: false } });
  assert.ok(calls.at(-1).text.includes(detail));
  assert.equal(status().queued, 0);
  assert.equal(citations.at(-1).requestContext.turnId, 'turn:read-only');
  const { clearSavedMemory, changeSavedNote } = await import('../src/memory/memory-actions.mjs');
  const send = async id => client.request('session.request', { sessionKey: on, type: 'prompt', requestContext: { localThreadId: 'recall', turnId: id },
    payload: { prompt: question, model: fixtureModel, memoryEnabled: true, memoryUse: true, memoryContribute: false } });
  await client.request('session.request', { sessionKey: on, type: 'prompt', requestContext: { localThreadId: 'recall', turnId: 'turn:search' },
    payload: { prompt: lookupQuestion, model: fixtureModel, memoryEnabled: true, memoryUse: true, memoryContribute: false } });
  assert.ok(lookupSent && returnedEvidence, 'actual model-directed search returns earlier evidence');
  assert.ok(citations.some(packet => packet.requestContext.turnId === 'turn:search' && packet.event.sources.some(item => item.note.startsWith('Looked up'))));
  const [note] = await changeSavedNote(process.env.ZYRA_DATA_ROOT, { action: 'remember', text: 'Orchard convention: fern 512.' });
  await send('turn:remember');
  assert.ok(calls.at(-1).text.includes('fern 512'));
  const [replacement] = await changeSavedNote(process.env.ZYRA_DATA_ROOT, { action: 'update', id: note.id, revision: note.revision, text: 'Orchard convention: juniper 900.' });
  await send('turn:update');
  assert.ok(!calls.at(-1).text.includes('fern 512') && calls.at(-1).text.includes('juniper 900'));
  await changeSavedNote(process.env.ZYRA_DATA_ROOT, { action: 'forget', id: replacement.id, revision: replacement.revision });
  await send('turn:forget');
  assert.ok(!calls.at(-1).text.includes('juniper 900'));
  await clearSavedMemory(process.env.ZYRA_DATA_ROOT);
  await send('turn:delete');
  assert.ok(!calls.at(-1).text.includes(detail) && existsSync(file));
  await stop();
  await start();
  await chat('after-delete', question, true);
  assert.ok(!calls.at(-1).text.includes(detail));
} finally {
  await stop();
  model.close();
  model.closeAllConnections();
  try { isolation?.assertOffline(); } finally {
    isolation?.restore();
    rmSync(root, { recursive: true, force: true });
  }
}
console.log('Memory roundtrip passed: blank draft → persisted chat → server idle → extraction → consolidation → restart → separate off/on inputs, read/learn switches, unavailable worker backoff, model-directed lookup, citations, note changes, deletion and restart.');
