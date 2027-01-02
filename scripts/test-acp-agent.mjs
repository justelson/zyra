// Run directly: node scripts/test-acp-agent.mjs. All agents are fixture children.
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoverAcp, runAcpTurn } from '../src/local-agents/acp.mjs';

const fixture = fileURLToPath(new URL('./fixtures/acp-agent.mjs', import.meta.url));
const grok = 'grok-build', google = 'antigravity';
const image = { data: 'YWJj', mimeType: 'image/png' };
const marker = 'PRIVATE_FIXTURE_DIAGNOSTIC';
function options(scenario, provider = google) {
  return {
    provider, cwd: process.cwd(), signal: AbortSignal.timeout(5_000),
    launch: { command: process.execPath, args: [fixture, scenario, provider], env: { ACP_FIXTURE: 'only' } },
    checkConnection() {}, text: 'history\nuser message', images: [], modelId: 'second',
  };
}

// Observe exit codes without a second transport, temp files, or logging stdio.
// This also catches fixture assertion failures in intentionally rejected turns.
async function peer(action, expected = 0, onReady) {
  const children = [];
  const observe = ({ process: child }) => {
    children.push(child);
    if (onReady) child.once('spawn', () => child.stdout.once('data', onReady));
  };
  const spawns = channel('child_process');
  spawns.subscribe(observe);
  try { return await action(); }
  finally {
    spawns.unsubscribe(observe);
    assert.equal(children.length, 1, 'exactly one subprocess, no retry');
    const [child] = children;
    assert.equal(child.signalCode ?? child.exitCode, expected, 'fixture verified protocol and closed before return');
    if (expected === 'SIGKILL') assert.equal(child.killed, true);
  }
}

async function rejects(action, pattern) {
  await assert.rejects(action, error => {
    assert.ok(!String(error.stack).includes(marker) && !error.cause);
    assert.match(error.message, pattern);
    return true;
  });
}

test('grouped configuration overrides legacy; denied host requests cannot collide with client IDs', async () => {
  const data = await peer(() => discoverAcp(options('catalog')));
  assert.deepEqual(data, { accountVerified: true, currentModelId: 'first', models: [
    { id: 'first', name: 'First', input: ['text'] },
    { id: 'second', name: 'Second', input: ['text', 'image'], contextWindow: 100000 },
  ] });
  const unknown = await peer(() => discoverAcp(options('unverified')));
  assert.equal(unknown.accountVerified, false);
  assert.deepEqual(await peer(() => discoverAcp(options('empty'))), { models: [], accountVerified: false });
});

test('Grok requires headless cached-token auth, then uses initialize metadata or session legacy catalog', async () => {
  for (const scenario of ['early', 'catalog']) {
    const data = await peer(() => discoverAcp(options(scenario, grok)));
    assert.deepEqual(data, { accountVerified: true, currentModelId: 'first', models: [
      { id: 'first', name: 'First', input: ['text'] }, { id: 'second', name: 'Second', input: ['text'], contextWindow: 65536 },
    ] });
  }
});

test('auth failures, active API credentials and key-only agents never start a turn', async () => {
  await rejects(() => peer(() => discoverAcp(options('late-signout'))), /agy/);
  for (const [scenario, provider, message] of [['missing', grok, /grok login/], ['missing', google, /agy/],
    ['key', google, /API key/], ['key-only', grok, /grok login/], ['default-key', grok, /API key/],
    ['byok', grok, /API key/], ['signed-out', google, /agy/], ['status-change', google, /agy/]]) {
    await rejects(() => peer(() => runAcpTurn(options(scenario, provider))), message);
  }
});

test('reject unsafe launches, missing selection and pre-abort without spawning', async () => {
  const opts = options('invalid');
  await rejects(() => runAcpTurn({ ...opts, modelId: '' }), /Select/);
  await rejects(() => discoverAcp({ ...opts, signal: AbortSignal.abort(marker) }), /cancelled/);
  for (const [provider, key] of [[grok, 'XAI_API_KEY'], [grok, 'GROK_CODE_XAI_API_KEY'],
    [google, 'gemini_api_key'], [google, 'GOOGLE_APPLICATION_CREDENTIALS']]) {
    const input = options('invalid', provider);
    input.launch.env[key] = marker;
    await rejects(() => discoverAcp(input), /API key/);
  }
  opts.launch.args.push('--dangerously-skip-permissions');
  await rejects(() => discoverAcp(opts), /Unsafe/);
});

test('exact config choice and connection gate precede the only prompt; stream UTF-8, thoughts, image, usage', async () => {
  const trace = [];
  const result = await peer(() => runAcpTurn({ ...options('stream'), images: [image],
    checkConnection: () => trace.push('checked'), onThought: str => trace.push(str), onText: str => trace.push(str) }));
  assert.deepEqual(trace, ['checked', 'thought', 'hé', 'llo']);
  assert.deepEqual(result, { stopReason: 'length', usage: { input: 7, output: 4, cacheRead: 2, cacheWrite: 1 } });
});

test('matching current model, legacy mode + model setters, token_usage vs context occupancy', async () => {
  assert.deepEqual(await peer(() => runAcpTurn({ ...options('same'), modelId: 'first' })), { stopReason: 'stop' });
  assert.deepEqual(await peer(() => runAcpTurn(options('legacy-mode'))), { stopReason: 'stop' });
  assert.deepEqual(await peer(() => runAcpTurn(options('usage'))), { stopReason: 'stop', usage: { input: 12, output: 6, cacheRead: 4 } });
});

test('legacy Grok model switch, late chunks, whole-prompt accounting and correlated completion', async () => {
  const chunks = [];
  const result = await peer(() => runAcpTurn({ ...options('late', grok), onText: str => chunks.push(str) }));
  assert.deepEqual(chunks, ['late text']);
  assert.deepEqual(result, { stopReason: 'stop', usage: { input: 15, output: 12, cacheRead: 9, cacheWrite: 1 } });
  assert.deepEqual(await peer(() => runAcpTurn(options('fallback', grok))), { stopReason: 'stop' });
  assert.deepEqual(await peer(() => runAcpTurn({ ...options('init-only', grok), modelId: 'first' })), { stopReason: 'stop' });
});

test('unavailable IDs, unsafe modes, unconfirmed switches, unsupported images and stale connections fail closed', async () => {
  for (const [scenario, pattern, overrides] of [
    ['not-exact', /not available/, { modelId: 'Second' }], ['unsafe', /supervised/], ['drift', /confirm/],
    ['legacy-drift', /confirm/], ['no-config-ack', /invalid/], ['rejected-model', /set_config_option/],
    ['coalesced', /confirm/], ['mode-drop', /supervised/], ['no-session', /open an ACP session/], ['no-model', /not available/],
    ['no-image', /image/, { images: [image] }], ['stale', /connection changed/, { checkConnection() { throw new Error(marker); } }],
  ]) {
    const opts = options(scenario, scenario === 'legacy-drift' ? grok : google);
    await rejects(() => peer(() => runAcpTurn({ ...opts, ...overrides })), pattern);
  }
});

test('concurrent permissions: one approval only, deny/reject/unknown host, no double activity', async () => {
  const activity = [], requests = [];
  await peer(() => runAcpTurn({ ...options('tools'), onActivity: event => activity.push(event),
    onPermission: async request => {
      requests.push(request);
      return request.toolCallId === 'cmd';
    } }));
  assert.deepEqual(requests, [
    { toolCallId: 'cmd', toolName: 'bash', input: { command: 'example' } },
    { toolCallId: 'write', toolName: 'edit', input: { path: 'example.txt' } },
    { toolCallId: 'reserved', toolName: 'acp:settings', input: { action: 'inspect' } },
    { toolCallId: 'native', toolName: 'bash', input: { CommandLine: 'run', Cwd: 'work', command: 'run', cwd: 'work' } },
    { toolCallId: 'exempt', toolName: 'acp:browser:control', input: { url: 'example' } },
  ]);
  for (const id of ['cmd', 'write', 'remember']) {
    const events = activity.filter(e => e.toolCallId === id);
    assert.deepEqual(events.map(e => e.type), ['tool_execution_start', 'tool_execution_end']);
    assert.equal(events[1].isError, id !== 'cmd');
    if (id === 'cmd') assert.deepEqual(events[1].result, { content: 'done' });
  }
  assert.ok(!JSON.stringify(activity).includes(marker));
});

test('no permission handler, callback error, or truthy non-boolean never approves', async () => {
  for (const onPermission of [undefined, async () => { throw new Error(marker); }, async () => 'yes']) {
    await peer(() => runAcpTurn({ ...options('deny'), onPermission }));
  }
});

test('abort cancels the active session and pending approval on the wire, and closes the child', async () => {
  const stop = new AbortController();
  const events = [];
  await assert.rejects(() => peer(() => runAcpTurn({ ...options('cancel'), signal: AbortSignal.any([stop.signal, AbortSignal.timeout(3_000)]),
    onActivity: event => events.push(event), onPermission: () => {
      stop.abort(marker);
      return new Promise(() => {});
    } })), { name: 'AbortError' });
  assert.equal(events.at(-1).isError, true);
  const stalled = new AbortController();
  const signal = AbortSignal.any([stalled.signal, AbortSignal.timeout(5000)]);
  await assert.rejects(() => peer(() => discoverAcp({ ...options('stall'), signal }), 'SIGKILL', () => stalled.abort()), { name: 'AbortError' });
  assert.equal(stalled.signal.aborted, true);
});

test('transport, protocol and turn errors are bounded and do not expose agent diagnostics', async () => {
  for (const [scenario, pattern] of [['quit', /disconnected/], ['invalid', /invalid/], ['malformed', /invalid/],
    ['version', /version/], ['rpc-error', /session\/prompt/], ['cancelled', /cancelled/], ['refusal', /refused/], ['problem', /did not complete/]]) {
    await rejects(() => peer(() => runAcpTurn(options(scenario))), pattern);
  }
  const opts = options('none');
  opts.launch.command = fixture + '.does-not-exist';
  await rejects(() => discoverAcp(opts), /start/);
});
