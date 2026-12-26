// Replay the same mixed edit + shell turn through the real server, bridge and SDK.
// The offline transport can only request its fixed fixture edit and echo command.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isolateBridgeEnvironment } from './fixtures/agent-server-bridge-env.mjs';
import { openSyntheticChats } from './fixtures/synthetic-chats.mjs';
import { prepareWindowsShellSupervisor } from '../src/windows-shell-supervisor.mjs';

const command = 'echo ZYRA_LOCAL_SHELL_OK';
const prompt = 'local-fixture-check-approved Repeat these exact words';
const receipts = { 'Allow once': 'acceptOnce', 'Allow for this chat': 'acceptForSession', Deny: 'decline' };
const cases = [
  { name: 'deny edit, remember shell', edit: 'Deny', bash: 'Allow for this chat' },
  { name: 'reuse only the shell grant', edit: 'Allow once', bash: null },
  { name: 'another chat must ask', edit: 'Allow once', bash: 'Deny', peer: true },
  { name: 'a different argument must ask', edit: 'Deny', bash: 'Deny', changed: true },
  { name: 'forgotten grant must ask again', edit: 'Deny', bash: 'Deny', forget: true },
];

async function replay(fixture, sessionKey, scenario, index) {
  const { project, events, desktop, server } = fixture;
  const session = server.requireSession(sessionKey);
  const request = (type, payload) => desktop.request('session.request', {
    sessionKey, type, payload, ...(type === 'prompt' ? { requestContext: { turnId: 'turn:replay-' + index } } : {}),
  }, type === 'user_input.respond' ? { timeoutMs: Math.min(15_000, Math.max(100, deadline - Date.now())) } : {});
  const file = join(project, 'fixture-approved.txt');
  writeFileSync(file, 'before');
  const messages = () => readFileSync(session.connectedResult.sessionFile, 'utf8')
    .trim().split('\n').filter(Boolean).map(line => JSON.parse(line).message).filter(Boolean);
  const previous = messages().length;
  const start = events().length;
  const handled = new Set();
  const asked = [];
  let done = false;
  let deadline = Date.now() + 45_000;
  const submitted = scenario.changed ? prompt + ' using the other echo' : prompt;
  const expectedCommand = scenario.changed ? command + ' second' : command;
  const pending = request('prompt', { prompt: submitted, memoryEnabled: false });
  pending.then(() => { done = true; }, () => { done = true; });
  while (!done) {
    if (Date.now() >= deadline) {
      throw Error('No progress in ' + scenario.name + ' ' + JSON.stringify({
        asked, transport: events().slice(start).map(row => row.kind),
        pending: [...session.pendingAttentionEvents.values()].map(row => row.type),
        messages: messages().slice(previous).map(row => row.toolName || row.role),
      }));
    }
    const next = [...session.pendingAttentionEvents].find(([id]) => id.startsWith('permission:') && !handled.has(id));
    if (!next) { await delay(10); continue; }
    const [requestId, event] = next;
    const options = event.questions[0].options;
    const detail = options.find(option => option.label === 'Allow once')?.description;
    const tool = detail?.includes(command) ? 'bash' : 'edit';
    if (tool === 'edit') assert.match(detail, /fixture-approved\.txt/);
    else assert.ok(detail.includes(expectedCommand), 'permission shows the requested command');
    assert.ok(!asked.includes(tool), 'one approval per tool');
    const decision = scenario[tool];
    assert.ok(decision && options.some(option => option.label === decision), 'unexpected approval for ' + tool);
    handled.add(requestId);
    asked.push(tool);
    const receipt = await request('user_input.respond', { requestId, answers: { decision }, deferContinuation: true });
    assert.equal(receipt.permissionDecision, receipts[decision], 'bridge receipt for ' + tool);
    assert.equal(receipt.cancelled, false, 'an explicit answer is not a cancellation');
    assert.equal(receipt.answers?.decision, decision, 'the receipt echoes the submitted answer');
    deadline = Date.now() + 45_000;
  }
  await pending;
  assert.deepEqual(asked.sort(), scenario.bash ? ['bash', 'edit'] : ['edit']);
  assert.equal(session.connectedResult.runtimeMode, 'approval-required');
  assert.equal(readFileSync(file, 'utf8'), scenario.edit === 'Deny' ? 'before' : 'after');
  assert.ok(![...session.pendingAttentionEvents.keys()].some(id => id.startsWith('permission:')), 'all approvals settled');
  assertReplay(messages().slice(previous), events().slice(start), scenario, submitted, expectedCommand);
  return asked;
}

function assertReplay(turn, frames, scenario, submitted, expectedCommand) {
  const wire = frames.filter(row => row.kind === 'permission-wire');
  assert.deepEqual(wire.map(row => row.prompts), [[scenario.changed ? 'changed' : 'original'], []],
    'only the exact prompt reaches the provider, once');
  assert.equal(frames.filter(row => row.kind === 'shell-start').length, scenario.bash === 'Deny' ? 0 : 1,
    'actual shell starts must match the decision, independently of reported output');
  assert.deepEqual(turn.filter(row => row.role === 'user').map(row => row.content.map(part => part.text)), [[submitted]]);
  const calls = turn.filter(row => row.role === 'assistant').flatMap(row => row.content.filter(part => part.type === 'toolCall'));
  const callId = index => `call_${wire[0].id}_${index}|fc_${wire[0].id}_${index}`;
  assert.deepEqual(calls.map(call => [call.name, call.id, call.arguments]), [
    ['edit', callId(0), { path: 'fixture-approved.txt', edits: [{ oldText: 'before', newText: 'after' }] }],
    ['bash', callId(1), { command: expectedCommand }],
  ]);
  assert.equal(turn.filter(row => row.role === 'assistant' && row.content.some(part => part.text === 'Hello')).length, 1);
  const results = turn.filter(row => row.role === 'toolResult');
  assert.deepEqual(results.map(result => result.toolName).sort(), ['bash', 'edit']);
  assert.deepEqual(wire[1].outputs.map(row => row.id), results.map(row => row.toolCallId.split('|')[0]),
    'the continuation preserves persisted output identities even when both decisions match');
  for (const result of results) {
    const call = calls.find(entry => entry.name === result.toolName);
    assert.equal(result.toolCallId, call.id, 'persisted result belongs to its call');
    const output = wire[1].outputs.find(row => row.id === call.id.split('|')[0]);
    assert.ok(output, 'outbound result belongs to ' + result.toolName);
    const denied = scenario[result.toolName] === 'Deny';
    assert.equal(Boolean(result.isError), denied, result.toolName);
    assert.equal(output.denied, denied, 'outbound status for ' + result.toolName);
    if (!denied) assert.equal(output.echo, result.toolName === 'bash');
    if (denied) assert.match(JSON.stringify(result.content), /declined|denied/i);
    else if (result.toolName === 'bash') {
      // Running messages quote the original command even when no shell exists.
      assert.equal(result.details?.status, 'completed');
      assert.equal(result.details.exitCode, 0);
      assert.equal(result.details.outputLineCount, 1);
      assert.equal(result.content.length, 1);
      const [header, ...lines] = result.content[0].text.split(/\r?\n/);
      assert.match(header, /^Command completed\b/);
      assert.deepEqual(lines, ['Command: ' + expectedCommand, '', 'ZYRA_LOCAL_SHELL_OK']);
    }
  }
  assert.deepEqual(frames.filter(row => row.kind === 'inputs').map(row => row.repeats), [1, 0],
    'one prompt followed by one tool continuation, including intentional repeats');
  assert.deepEqual(frames.filter(row => row.kind === 'send').map(row => [row.model, row.effort, row.tier]),
    Array(2).fill(['fixture-sol', 'high', 'ultrafast']));
}

// Compile the standard launcher before stripping Windows' process environment.
// The isolated worker still has to start the real child after the approval.
if (process.platform === 'win32') await prepareWindowsShellSupervisor();
const directory = mkdtempSync(join(tmpdir(), 'zyra-permission-replay-'));
const exits = [];
const scores = [];
let isolation, fixture;
try {
  isolation = isolateBridgeEnvironment(directory);
  process.env.ZYRA_TEST_SIDE_CHAT = '1';
  process.env.ZYRA_TEST_PERMISSION_REPLAY = '1';
  fixture = await openSyntheticChats(directory, exits);
  const { project, desktop } = fixture;
  const open = localThreadId => desktop.attach({
    project, cwd: project, localThreadId, persistNewSession: true, memoryEnabled: false,
    model: 'openai-codex/fixture-sol', codexServiceTier: 'ultrafast', thinking: 'high',
    profile: 'default', runtimeMode: 'approval-required',
  });
  const { sessionKey: owner } = await open('owner');
  let peer;
  const grants = async (sessionKey, payload = {}) => (await desktop.request('session.request', {
    sessionKey, type: 'permissions.commands', payload,
  })).commands;
  for (const [index, scenario] of cases.entries()) {
    if (scenario.peer) {
      peer = (await open('peer')).sessionKey;
      assert.notEqual(owner, peer);
      assert.deepEqual(await grants(peer), []);
    }
    if (scenario.forget) {
      const [grant] = await grants(owner);
      assert.equal(grant.command, command);
      assert.deepEqual(await grants(owner, { forgetId: grant.id }), []);
    }
    const asked = await replay(fixture, scenario.peer ? peer : owner, scenario, index);
    assert.deepEqual((await grants(owner)).map(row => row.command), scenario.forget ? [] : [command]);
    if (peer) assert.deepEqual(await grants(peer), []);
    scores.push({ name: scenario.name, asked });
  }
} finally {
  try {
    fixture?.observer.close();
    fixture?.desktop.close();
    await fixture?.server.stop();
    await Promise.allSettled(exits);
    isolation?.assertOffline();
  } finally {
    isolation?.restore();
    assert.equal(dirname(resolve(directory)), resolve(tmpdir()));
    assert.ok(basename(directory).startsWith('zyra-permission-replay-'));
    rmSync(directory, { recursive: true, force: true });
    console.log(JSON.stringify({ evaluation: 'supervised-tools', passed: scores.length, total: cases.length, scores }));
  }
}
