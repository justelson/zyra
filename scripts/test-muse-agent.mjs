// Run with: node scripts/test-muse-agent.mjs (Node >= 22.19, no install,
// account, network, CLI binary, temp files or project data needed).
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { discoverMuse, runMuseTurn } from '../src/local-agents/muse.mjs';

const fixture = fileURLToPath(new URL('./fixtures/muse-serve.mjs', import.meta.url));
const childProcesses = channel('child_process');
const login = /browser sign-in|verify Muse Code login/;
const abort = { name: 'AbortError' };
const marker = 'private-fixture-marker';

async function exercise(scenario, { error, code = 0, ...overrides } = {}) {
  const controller = new AbortController();
  const text = [], thoughts = [], activity = [], permissions = [];
  let checks = 0, child;
  const observe = ({ process: proc }) => {
    proc.once('spawn', () => {
      if (!proc.spawnargs.includes(fixture)) return;
      child = proc;
      if (scenario === 'hang') child.stdout.once('data', () => controller.abort());
      if (scenario === 'pre-ack') child.stdout.on('data', chunk => {
        if (chunk.toString().includes('turn/started')) controller.abort();
      });
    });
  };
  const opts = {
    launch: { command: process.execPath, args: [fixture, scenario], env: {
      ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }), FIXTURE_ONLY: '1',
      MeTa_ApI_KeY: 'fixture', MUSE_API_KEY: 'fixture', MUSE_NO_AUTO_UPDATE: '0',
      MUSE_TRANSPORT_TRACE: '1', MUSE_PERMISSION_PROFILE_FAIL_OPEN: '1',
    } },
    cwd: process.cwd(), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
    modelId: 'muse-spark-1.3', text: 'history\n\ncurrent prompt', images: [{ data: 'QUJD', mimeType: 'image/png' }],
    onThought: str => thoughts.push(str), onActivity: event => activity.push(event),
    onText: str => {
      text.push(str);
      if (scenario === 'abort' || scenario === 'stubborn') controller.abort(new Error(marker));
    },
    checkConnection: () => { checks++; if (scenario === 'stale') throw new Error(marker); },
    onPermission: async request => {
      permissions.push(request);
      if (scenario === 'throw') throw new Error(marker);
      if (scenario === 'abort-dialog') { controller.abort(); return new Promise(() => {}); }
      return scenario !== 'deny';
    },
    ...overrides,
  };
  const call = scenario.startsWith('discover') ? discoverMuse : runMuseTurn;
  let result;
  childProcesses.subscribe(observe);
  try {
    if (error) {
      await assert.rejects(call(opts).catch(e => {
        assert.doesNotMatch(String(e.stack), /private-fixture-marker|current prompt/);
        assert.equal(e.cause, undefined);
        throw e;
      }), error);
    } else result = await call(opts);
  } finally {
    childProcesses.unsubscribe(observe);
    assert.ok(child, `expected a real child for ${scenario}`);
    if (code === 'killed') assert.ok(child.signalCode || child.exitCode === 1, 'expected forced shutdown');
    else assert.equal(child.exitCode, code, `${scenario}: fixture protocol check or cleanup failed`);
    assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' });
  }
  assert.doesNotMatch(JSON.stringify({ text, thoughts, activity, result }), /private-fixture-marker|current prompt/);
  return { result, text, thoughts, activity, permissions, checks };
}

test('MSP discovery selects only Meta rows, real context limits and explicit browser login', async () => {
  const { result, checks } = await exercise('discover');
  assert.deepEqual(result, { accountVerified: true, currentModelId: 'muse-spark-1.3', models: [
    { id: 'muse-ember-1.1', name: 'muse-ember-1.1', input: ['text', 'image'] },
    { id: 'muse-spark-1.3', name: 'Spark 1.3', input: ['text', 'image'], contextWindow: 1048576 },
  ] });
  assert.equal(checks, 0);
  assert.deepEqual((await exercise('discover-empty')).result.models, []);
  await exercise('discover-other', { error: /Meta model catalog/ });
});

test('no cached catalog or turn under logged-out, key, keyless, unknown or unsupported credentials', async () => {
  for (const scenario of ['discover-loggedOut', 'loggedOut', 'apiKey', 'envKey', 'keyless', 'futureLane', 'unsupported']) {
    await exercise(scenario, { error: login });
  }
});

test('sends one message plus image; folds early events, split UTF-8, snapshots and aggregate usage once', async () => {
  const { text, thoughts, checks, result } = await exercise('stream');
  assert.deepEqual(text, ['Hi 🌍', '!', '!']);
  assert.equal(thoughts.join(''), 'Looking\nNow');
  assert.equal(checks, 1);
  assert.deepEqual(result, { stopReason: 'length', usage: { input: 6, cacheRead: 6, output: 5 } });
  const second = await exercise('usage');
  assert.deepEqual(second.thoughts, ['Think']);
  assert.deepEqual(second.text, ['answer']);
  assert.deepEqual(second.result, { stopReason: 'stop', usage: { input: 24, cacheRead: 6, cacheWrite: 2, output: 10 } });
});

test('turn terminal may precede the start ACK; loss of view or human approval mode interrupts the run', async () => {
  const { text, result } = await exercise('early-terminal');
  assert.deepEqual(text, ['early']);
  assert.deepEqual(result, { stopReason: 'stop', usage: { input: 6, output: 5, cacheRead: 6 } });
  for (const scenario of ['gap', 'policy-change']) await exercise(scenario, { error: /session changed/ });
});

test('receipts are separate from once-only decisions, including multi-stage and duplicate events', async () => {
  const { text, activity, permissions, checks } = await exercise('approve');
  assert.deepEqual(text, ['one']);
  assert.equal(checks, 3);
  assert.deepEqual(permissions, Array(2).fill({ toolCallId: 'call_A', toolName: 'bash', input: { command: 'npm test' } }));
  assert.deepEqual(activity.map(e => [e.type, e.toolCallId, e.toolName]), [
    ['tool_execution_start', 'call_A', 'bash'], ['tool_execution_end', 'call_A', 'bash'],
  ]);
  assert.equal(activity[1].isError, false);
  assert.deepEqual(activity[1].result, { content: 'passed' });
});

test('uses the real file subject for the gate, denies nonboolean answers with the offered denial', async () => {
  let prompt;
  await exercise('file', { onPermission: async request => { prompt = request; return 'yes'; } });
  assert.deepEqual(prompt, { toolCallId: 'call_A', toolName: 'write_file', input: { path: 'package.json', access: 'write' } });
});

test('denies missing, refusing or throwing gates and never elevates to persistent, nested or unknown grants', async () => {
  for (const scenario of ['deny', 'throw', 'missing', 'ambiguous', 'session-only', 'subagent', 'unknown-subject', 'malformed-args']) {
    const { text, activity, permissions } = await exercise(scenario, scenario === 'missing' ? { onPermission: undefined } : {});
    assert.deepEqual(text, ['no']);
    assert.equal(activity[1].isError, true);
    assert.equal(permissions.length, ['deny', 'throw'].includes(scenario) ? 1 : 0);
  }
  await exercise('no-choice', { error: /unsupported permission/, onPermission: undefined });
  await exercise('bad-requirement', { error: /unsupported permission/ });
  await exercise('question');
  await exercise('unknown-request', { error: /Unsupported/ });
});

test('rejects unsafe or stale sessions before turn/start, cancels changed accounts and masks provider errors', async () => {
  for (const scenario of ['stale', 'bypass', 'reviewer', 'no-policy', 'model', 'version', 'durable', 'account-change', 'invalid', 'error']) {
    await exercise(scenario, { error: /Muse/ });
  }
  await exercise('exit', { error: /disconnected/, code: 21 });
});

test('aborts startup, unacknowledged and active turns, unwinds a hung permission, and reaps a stuck host', async () => {
  for (const scenario of ['hang', 'pre-ack', 'abort', 'abort-dialog']) {
    const { activity } = await exercise(scenario, { error: abort });
    if (scenario === 'abort-dialog') assert.ok(activity.at(-1).isError);
  }
  await exercise('stubborn', { error: abort, code: 'killed' });
  await assert.rejects(discoverMuse({ signal: AbortSignal.abort(new Error(marker)) }), abort);
  await assert.rejects(discoverMuse({ launch: { command: 'muse', env: {}, args: [] }, cwd: process.cwd() }), /absolute/);
  await assert.rejects(discoverMuse({ launch: { command: process.execPath, args: [] }, cwd: process.cwd() }), /isolated/);
  await assert.rejects(discoverMuse({ launch: { command: fixture + '.missing', args: [], env: {} }, cwd: process.cwd() }), /Muse/);
});
