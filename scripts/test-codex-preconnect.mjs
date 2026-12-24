import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { createChatGptPreconnect } from '../src/chatgpt-preconnect.mjs';
import { applyCodexServiceTier } from '../src/codex-service-tier-preference.mjs';
import {
  closeOpenAICodexWebSocketSessions, getOpenAICodexRequestDiagnostics, preconnectOpenAICodexWebSocket, stream,
} from '../src/runtime/providers/src/api/openai-codex-responses.js';

const fallback = globalThis.fetch, original = globalThis.WebSocket, realNow = Date.now;
let clock = Date.now(), lookupCount = 0, requests = 0;
const sockets = [];
const completed = JSON.stringify({ type: 'response.completed', response: { id: 'fixture-response', status: 'completed',
  output: [], usage: { input_tokens: 2, output_tokens: 1 } } });
class Socket extends EventTarget {
  readyState = 0;
  constructor(url, { headers }) {
    super();
    assert.equal(url, 'wss://chatgpt.com/backend-api/codex/responses');
    this.headers = headers;
    sockets.push(this);
  }
  open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  send(value) {
    assert.equal(this.readyState, 1);
    this.frame = JSON.parse(value);
    requests++;
    setImmediate(() => this.dispatchEvent(new MessageEvent('message', { data: completed })));
  }
}
const token = (id, generation = '1') => 'fixture.' + Buffer.from(JSON.stringify({
  'https://api.openai.com/auth': { chatgpt_account_id: id }, generation,
})).toString('base64url') + '.fixture';
const apiKey = token('first');
const model = { id: 'fixture-model', api: 'openai-codex-responses', provider: 'openai-codex', baseUrl: 'https://chatgpt.com/backend-api',
  reasoning: true, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 1000 };
const registry = { zyraOpenAIModelCatalog: new Map([[model.provider, [{ id: model.id, serviceTiers: ['fast', 'ultrafast'] }]]]) };
const pool = { async peekAvailableCredential() { lookupCount++; return { access: apiKey }; } };
const draft = createChatGptPreconnect(pool, registry, {});
const start = (id, tier = 'ultrafast') => draft.start(model, id, tier, 'auto');
const send = (sessionId, tier = 'ultrafast', options = {}, target = model) =>
  stream(target, { systemPrompt: 'fixture-only', messages: [{ role: 'user', content: 'synthetic secret', timestamp: clock }] },
    { sessionId, apiKey, transport: 'auto', maxRetries: 0, onPayload: body => applyCodexServiceTier(body, tier), ...options }).result();
const latest = () => sockets.at(-1);
async function newConnection(action) {
  const before = sockets.length;
  const result = action();
  await tick();
  assert.equal(sockets.length, before + 1);
  latest().open();
  return result;
}

try {
  Date.now = () => clock;
  globalThis.WebSocket = Socket;
  globalThis.fetch = () => { throw Error('Unexpected HTTP fallback'); };
  for (const [target, tier, transport] of [[model, 'priority', 'sse'], [model, 'flex', 'auto'],
    [{ ...model, id: 'unsupported' }, 'ultrafast', 'auto'], [{ ...model, provider: 'openai' }, 'default', 'auto']]) {
    assert.equal(await draft.start(target, 'skip', tier, transport), false);
  }
  assert.equal(await createChatGptPreconnect(pool, registry, { ZYRA_OFFLINE: '1' }).start(model, 'skip', 'default', 'auto'), false);
  assert.equal(lookupCount, 0);
  for (const change of [{ baseUrl: 'https://fixture.test' }, { headers: { custom: 'value' } }]) {
    assert.equal(await preconnectOpenAICodexWebSocket({ ...model, ...change }, { sessionId: 'skip', apiKey, tier: 'default' }), false);
  }
  const late = start('abandoned');
  draft.stopLookup();
  assert.equal(await late, false);
  assert.equal(sockets.length, 0);
  for (const tier of ['priority', 'default', 'ultrafast']) {
    const sessionId = 'test-' + tier;
    const before = requests;
    const pending = start(sessionId, tier);
    await tick();
    const socket = latest();
    assert.equal(socket.headers['x-codex-routing-hint'], 'model=fixture-model' + (tier === 'default' ? '' : ';tier=' + tier));
    assert.ok(!JSON.stringify(socket.headers).includes('synthetic secret'));
    const duplicate = start(sessionId, tier);
    await tick();
    assert.equal(latest(), socket);
    assert.deepEqual(getOpenAICodexRequestDiagnostics(sessionId), []);
    assert.equal(requests, before);
    if (tier !== 'priority') socket.open();
    const reply = send(sessionId, tier);
    await tick();
    if (tier === 'priority') socket.open(); // Send while the handshake is in flight.
    assert.equal(await pending, true);
    assert.equal(await duplicate, true);
    assert.equal((await reply).stopReason, 'stop');
    assert.equal(latest(), socket);
    assert.equal(requests, before + 1);
    assert.equal(socket.frame.service_tier, tier === 'default' ? undefined : tier);
    assert.equal(socket.frame.previous_response_id, undefined);
    assert.equal(socket.frame.store, false);
    assert.equal(await start(sessionId, tier), false, 'Already reusable sockets need no extra handshake.');
    closeOpenAICodexWebSocketSessions(sessionId);
    assert.equal(socket.readyState, 3);
  }

  for (const [name, options, tier, target] of [
    ['account', { apiKey: token('second') }], ['renewed', { apiKey: token('first', '2') }],
    ['headers', { headers: { 'x-custom': 'fixture' } }], ['tier', {}, 'priority'],
    ['model', {}, 'ultrafast', { ...model, id: 'other' }], ['expiry'], ['closed'],
  ]) {
    assert.ok(await newConnection(() => start(name)));
    const previous = latest();
    if (name === 'expiry') clock += 46_000;
    if (name === 'closed') previous.close();
    assert.equal((await newConnection(() => send(name, tier, options, target))).stopReason, 'stop');
    assert.equal(previous.readyState, 3);
    assert.equal(previous.frame, undefined);
  }
  assert.ok(await newConnection(() => start('old')));
  const old = latest();
  assert.ok(await newConnection(() => start('new')));
  assert.equal(old.readyState, 3);
  const replacement = latest();
  draft.cancel();
  await tick();
  assert.equal(replacement.readyState, 3);
  assert.ok(await newConnection(() => start('repeat')));
  latest().close();
  assert.ok(await newConnection(() => start('repeat')), 'a new draft replaces an idle socket closed by the provider');
  draft.cancel();
  await tick();
  const broken = start('broken');
  await tick();
  latest().close();
  assert.equal(await broken, false);
  assert.deepEqual(getOpenAICodexRequestDiagnostics('broken'), []);
  assert.equal((await newConnection(() => send('broken'))).stopReason, 'stop');
  const interrupted = start('inflight-failure');
  await tick();
  const failed = latest();
  const beforeFallback = requests;
  const recovery = send('inflight-failure');
  await tick();
  assert.equal(latest(), failed, 'Send must join the pending connection.');
  failed.close();
  assert.equal(await interrupted, false);
  await tick();
  assert.notEqual(latest(), failed, 'A rejected handshake must not swallow Send.');
  latest().open();
  assert.equal((await recovery).stopReason, 'stop');
  assert.equal(failed.frame, undefined);
  assert.equal(requests, beforeFallback + 1);
  const cancelled = start('abort');
  await tick();
  const controller = new AbortController();
  const reply = send('abort', 'ultrafast', { signal: controller.signal });
  await tick();
  controller.abort();
  assert.equal(await cancelled, false);
  assert.equal((await reply).stopReason, 'aborted');
  assert.equal(latest().readyState, 3);
  assert.equal(latest().frame, undefined);
  const stalled = start('short');
  await tick();
  const hung = latest();
  const socketsBefore = sockets.length;
  let httpRequests = 0;
  globalThis.fetch = async () => {
    httpRequests++;
    return new Response('data: ' + completed + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
  };
  const result = await send('short', 'ultrafast', { websocketConnectTimeoutMs: 25 });
  assert.equal(await stalled, false);
  assert.equal(hung.readyState, 3);
  assert.equal(hung.frame, undefined);
  assert.equal(sockets.length, socketsBefore, 'a joined handshake cannot restart the user connection deadline');
  assert.equal(httpRequests, 1);
  assert.equal(result.stopReason, 'stop');
  console.log('Draft connections: no frames before Send, in-flight reuse, tiers, isolation, idle expiry, abort and recovery passed.');
} finally {
  closeOpenAICodexWebSocketSessions();
  Date.now = realNow;
  globalThis.WebSocket = original;
  globalThis.fetch = fallback;
}
