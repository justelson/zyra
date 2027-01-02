// Independent stdio peer. Shapes follow Meta's MSP golden transcripts
// (text-run-single-turn, reasoning-committed-stream, approval-round-trip)
// and the 1.5.5 experimental AccountState/EffectivePermissionState schemas.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';

const [, , scenario, ...args] = process.argv;
const probe = scenario.startsWith('discover');
const sessionId = '0198f0aa-1111-7000-8000-0000000000aa';
const turnId = '0198f0aa-2222-7000-8000-0000000000bb';
const approvalId = '0198f0aa-3333-7000-8000-0000000000cc';
const itemId = '0198f0aa-4444-7000-8000-0000000000dd';
const modelId = 'muse-spark-1.3';
const sentinel = 'private-fixture-marker';
const ask = { state: 'accountLogin', credentialRequired: true, label: sentinel };
const policy = { profileId: null, reviewerAttached: false, reviewerAuthority: 'human' };
const catalog = { providerId: 'meta', source: 'bundledCatalog', profileId: null, models: [
  { providerId: 'meta', modelId: 'muse-ember-1.1', displayLabel: '  ', contextLimit: null },
  { providerId: 'other', modelId: 'elsewhere', isActive: true },
  { providerId: 'meta', modelId, displayLabel: ' Spark 1.3 ', isDefault: true, contextLimit: 1048576, description: sentinel },
  { providerId: 'meta', modelId, displayLabel: 'duplicate' },
] };
const usage = { inputTokens: 12, outputTokens: 5, cachedTokens: 6, reasoningTokens: 1 };
const tool = { itemId, kind: 'toolCall', tool: 'bash', callId: 'call_A', args: '{"command":"npm test"}' };
const request = { sessionId, turnId, itemId, approvalId, toolName: tool.tool, toolCallId: tool.callId,
  taskId: 'task1', rawArgs: tool.args, subject: { kind: 'shell', command: 'npm test' },
  protectedWrite: false, judgeEscalated: false, currentRequirementId: { approvalId, sourceIndex: 0 },
  availableChoices: [
    { choiceId: 'never', decision: 'approvedForSession', label: 'Allow for session', scope: 'session' },
    { choiceId: 'always', decision: 'approvedPolicyAmendment', label: 'Always', scope: 'localPersistent' },
    { choiceId: 'one', decision: 'approved', label: 'Once', scope: 'once' },
    { choiceId: 'no', decision: 'abort', label: 'Abort', scope: 'once' },
  ] };
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]();
let lastId = 0, lastCommand = '', cursor = 0;
const wire = value => JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n';
const send = frame => process.stdout.write(wire(frame));
const reply = (id, result) => send({ id, result });
const event = (method, params) => ({ method, params: { sessionId, viewCursor: `v18:${sessionId}:${++cursor}`, ...params } });
const item = (method, fields) => event(`item/${method}`, { item: { turnId, revision: 1, status: 'inProgress', ...fields } });
const done = (fields = {}) => event('turn/completed', { turnId, terminal: 'completed', finishReason: 'stop', ...fields });
const text = (value, id = 'answer') => item('completed', { kind: 'agentMessage', itemId: id, text: value, status: 'completed' });

async function receive() {
  const { value, done } = await lines.next();
  assert.equal(done, false);
  return JSON.parse(value);
}
async function read(method, command = false, received) {
  const frame = received ?? await receive();
  assert.equal(frame.jsonrpc, '2.0');
  assert.equal(frame.method, method);
  if (method === 'initialized') assert.deepEqual(frame, { jsonrpc: '2.0', method });
  else if (method) {
    assert.ok(Number.isSafeInteger(frame.id) && frame.id > lastId);
    lastId = frame.id;
    if (command) {
      const id = frame.params.commandId;
      assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.ok(id > lastCommand);
      lastCommand = id;
    }
  }
  return frame;
}
function ack({ id, params }, extra = {}) {
  reply(id, { status: 'accepted', commandId: params.commandId, ...extra });
}
async function interrupt(started) {
  const cmd = await read('turn/interrupt', true);
  assert.deepEqual(cmd.params, { sessionId, commandId: lastCommand, ...(started && { turnId }) });
}
async function approve() {
  if (scenario === 'unknown-subject') request.subject = { kind: 'futurePrivilege' };
  if (scenario === 'ambiguous') request.availableChoices.push({ ...request.availableChoices[2], choiceId: 'also' });
  if (scenario === 'session-only') request.availableChoices.splice(2, 1);
  if (scenario === 'no-choice') request.availableChoices.splice(3);
  if (scenario === 'bad-requirement') request.currentRequirementId.approvalId = 'wrong';
  if (scenario === 'subagent') request.subagentOrigin = { subagentId: 'nested' };
  if (scenario === 'malformed-args') request.rawArgs = '{';
  send(item('started', tool));
  // Same numeric id as a prior client request; the namespaces are distinct.
  send({ id: 1, method: 'approval/request', params: request });
  send(event('approval/requested', request));
  assert.deepEqual(await read(), { jsonrpc: '2.0', id: 1, result: {} });
  if (['no-choice', 'bad-requirement', 'abort-dialog'].includes(scenario)) return interrupt(true);
  const decision = await read('approval/decide', true);
  const choiceId = scenario === 'approve' ? 'one' : 'no';
  assert.deepEqual(decision.params, { commandId: lastCommand, sessionId, approvalId,
    requirementId: request.currentRequirementId, choiceId });
  if (scenario === 'approve') {
    const next = { ...request, currentRequirementId: { approvalId, sourceIndex: 1 } };
    // The next requirement may arrive before the first ack. The updated
    // notification, unlike the re-issued request, lacks turnId and rawArgs.
    send(event('approval/updated', { approvalId, change: { kind: 'stageResolved' },
      currentRequirementId: next.currentRequirementId, availableChoices: next.availableChoices, subject: next.subject }));
    send({ id: 2, method: 'approval/request', params: next });
    ack(decision, { approvalId, terminal: false });
    // approval/updated itself advances the stage. A fast dialog can decide
    // before the second presentation is even read from the other pipe.
    const pair = [await receive(), await receive()];
    assert.deepEqual(pair.find(f => !f.method), { jsonrpc: '2.0', id: 2, result: {} });
    const second = await read('approval/decide', true, pair.find(f => f.method));
    assert.deepEqual(second.params, { commandId: lastCommand, sessionId, approvalId,
      requirementId: next.currentRequirementId, choiceId: 'one' });
    ack(second, { approvalId, terminal: true });
  } else ack(decision, { approvalId, terminal: true });
  send(event('approval/resolved', { approvalId, itemId, turnId, decision: choiceId === 'one' ? 'approved' : 'abort' }));
  send(item('completed', { ...tool, status: choiceId === 'one' ? 'completed' : 'rejected', revision: 2,
    visibleOutput: choiceId === 'one' ? 'passed' : sentinel, failureReason: sentinel }));
  send(text(choiceId));
  send(done());
}

async function serve() {
  assert.deepEqual(args, ['serve', '--provider', 'meta', '--no-session-log', '--sandbox-network', 'proxy-only',
    ...(probe ? ['--disable-shell', '--disable-write'] : [])]);
  assert.equal(process.env.MUSE_NO_AUTO_UPDATE, '1');
  assert.equal(process.env.MUSE_SHELL_DROP_META_API_KEY, '1');
  assert.equal(process.env.FIXTURE_ONLY, '1');
  assert.equal(process.channel, undefined);
  assert.ok(!Object.keys(process.env).some(k => /^(META_API_KEY|MUSE_API_KEY|MUSE_TRANSPORT_TRACE|MUSE_PERMISSION_PROFILE_FAIL_OPEN)$/i.test(k)));
  process.stderr.write(sentinel);
  const init = await read('initialize');
  assert.match(init.params.clientInfo.name, /^[a-z0-9_]+$/);
  assert.deepEqual(init.params.capabilities, { experimentalApi: true, userInputDialogs: false, requestedCapabilities: [] });
  if (scenario === 'hang') { process.stdout.write('\n'); return; }
  if (scenario === 'invalid') { process.stdout.write(`${sentinel}\n`); return; }
  if (scenario === 'exit') process.exit(21);
  const schema = { version: scenario === 'version' ? 2 : 1, compatibilityEpoch: 2, fingerprint: 'sha256:' + 'a'.repeat(64) };
  process.stdout.write('\r\n');
  reply(init.id, { schema, experimentalApi: true, grantedCapabilities: [], sessionDurability: scenario === 'durable' ? 'durable' : 'ephemeral' });
  if (['durable', 'version'].includes(scenario)) return;
  await read('initialized');
  const account = await read('account/read');
  assert.equal(account.params, undefined);
  if (scenario === 'unsupported') {
    send({ id: account.id, error: { code: -32601, message: sentinel, data: { kind: 'methodNotFound' } } });
    return;
  }
  if (['loggedOut', 'apiKey', 'envKey', 'futureLane', 'discover-loggedOut', 'keyless'].includes(scenario)) {
    reply(account.id, scenario === 'keyless' ? { ...ask, credentialRequired: false } : { ...ask, state: scenario.replace('discover-', '') });
    return;
  }
  reply(account.id, ask);
  if (probe) {
    const query = await read('model/list');
    assert.deepEqual(query.params, {});
    if (scenario === 'discover-other') catalog.providerId = 'third-party';
    if (scenario === 'discover-empty') catalog.models = [];
    reply(query.id, catalog);
    return;
  }
  const start = await read('session/start', true);
  assert.deepEqual(start.params, { commandId: lastCommand, workspaceRoot: process.cwd(), modelId,
    providerId: 'meta', approvalMode: 'promptUnmatched' });
  const session = { sessionId, providerId: 'meta', modelId, status: 'idle', activeTurnId: null, path: '',
    approvalMode: { mode: 'promptUnmatched', source: 'startup', lastCommandId: null }, permissionState: policy };
  if (scenario === 'reviewer') policy.reviewerAttached = true;
  if (scenario === 'no-policy') delete session.permissionState;
  if (scenario === 'bypass') session.approvalMode.mode = 'allowAll';
  if (scenario === 'model') session.modelId = 'wrong';
  send({ method: 'session/started', params: { session } });
  reply(start.id, { session, viewCursor: '' });
  if (['stale', 'reviewer', 'no-policy', 'bypass', 'model'].includes(scenario)) return;
  const turn = await read('turn/start', true);
  if (scenario === 'native') {
    assert.equal(turn.params.sessionId, sessionId);
    assert.match(turn.params.input[0].text, /Current user message:\s+Check the local fixture/);
  } else assert.deepEqual(turn.params, { sessionId, commandId: lastCommand, input: [
    { type: 'text', text: 'history\n\ncurrent prompt' }, { type: 'image', base64Data: 'QUJD', mediaType: 'image/png' },
  ] });
  send(event('turn/started', { turnId, commandId: lastCommand }));
  if (scenario === 'stream') {
    send(item('completed', { itemId: 'u', kind: 'userMessage', status: 'completed', text: sentinel }));
    send(item('started', { itemId: 'r', kind: 'reasoning' }));
    send(event('item/delta', { itemId: 'r', field: 'summary.0', delta: 'Look' }));
  }
  if (scenario === 'pre-ack') return interrupt(false);
  if (scenario === 'early-terminal') {
    send(text('early'));
    send(done({ usage }));
  }
  ack(turn, { disposition: 'started', startedNewTurn: true, turnId });
  if (scenario === 'early-terminal') return;
  if (scenario === 'native') {
    send(text('Native muse'));
    send(done({ usage }));
    return;
  }
  if (scenario === 'stream') {
    send(item('completed', { itemId: 'r', kind: 'reasoning', status: 'completed', revision: 2, summary: ['Looking', 'Now'] }));
    const foreign = text(sentinel, 'foreign');
    foreign.params.sessionId = 'other';
    send(foreign);
    send(event('turn/completed', { turnId: 'unrelated', terminal: 'failed' }));
    send(item('started', { itemId: 'a', kind: 'agentMessage', text: '' }));
    const chunk = Buffer.from(wire(event('item/delta', { itemId: 'a', delta: 'Hi 🌍' })));
    const split = chunk.indexOf(Buffer.from('🌍')) + 1;
    process.stdout.write(chunk.subarray(0, split));
    await new Promise(resolve => setImmediate(resolve));
    process.stdout.write(chunk.subarray(split));
    send(item('updated', { itemId: 'a', kind: 'agentMessage', text: 'Hi 🌍!', revision: 2 }));
    send(item('completed', { itemId: 'a', kind: 'agentMessage', text: 'Hi 🌍!!', revision: 3, status: 'completed' }));
    send(text('Hi 🌍!!', 'a'));
    send(event('session/tokenUsage', { turnId, promptTokens: 12, usage }));
    send(done({ usage, finishReason: 'length' }));
  } else if (scenario === 'usage') {
    for (let i = 0; i < 2; i++) send(event('session/tokenUsage', { turnId, promptTokens: 16,
      usage: { ...usage, cacheReadTokens: 3, cacheWriteTokens: 1 } }));
    send(item('completed', { itemId: 'r', kind: 'reasoning', status: 'completed', text: 'Think' }));
    send(text('answer'));
    send(done());
  } else if (scenario === 'file') {
    send(event('approval/requested', { ...request, toolName: 'write_file', rawArgs: '{"path":"untrusted description"}',
      subject: { kind: 'fileAccess', access: 'write', path: 'package.json', toolName: 'write_file' },
      availableChoices: [...request.availableChoices, { scope: 'once', decision: 'denied', choiceId: 'deny', label: 'No' }] }));
    const decision = await read('approval/decide', true);
    assert.equal(decision.params.choiceId, 'deny');
    ack(decision, { approvalId, terminal: true });
    send(event('approval/resolved', { approvalId, turnId, decision: 'denied' }));
    send(done());
  } else if (scenario === 'error') {
    send(item('completed', { itemId: 'failed', kind: 'agentMessage', status: 'failed', text: sentinel }));
    send(done({ terminal: 'failed', error: { kind: 'modelError', message: sentinel } }));
  } else if (scenario === 'account-change') {
    send({ method: 'account/changed', params: { ...ask, state: 'apiKey' } });
    await interrupt(true);
  } else if (scenario === 'gap' || scenario === 'policy-change') {
    send(event(scenario === 'gap' ? 'view/gap' : 'session/approvalModeChanged', { mode: 'allowAll' }));
    await interrupt(true);
  } else if (scenario === 'abort' || scenario === 'stubborn') {
    send(text('ready'));
    await interrupt(true);
    if (scenario === 'stubborn') setTimeout(() => process.exit(23), 6000);
  } else if (scenario === 'unknown-request') {
    send({ id: 1, method: 'newPermission/request', params: { sessionId } });
    assert.equal((await read()).error.code, -32601);
    await interrupt(true);
  } else if (scenario === 'question') {
    send({ id: 2, method: 'userInput/request', params: { sessionId, turnId, userInputId: 'question' } });
    assert.deepEqual(await read(), { jsonrpc: '2.0', id: 2, result: {} });
    const cancel = await read('userInput/cancel', true);
    assert.equal(cancel.params.userInputId, 'question');
    ack(cancel, { userInputId: 'question' });
    send(done());
  } else await approve();
}

try {
  await serve();
  assert.equal((await lines.next()).done, true); // EOF, no replay or extra commands
} catch {
  // Never print protocol payloads, even when an assertion fails.
  process.exit(41);
}
