// Replay the same mixed edit + shell turn through the real server, bridge and SDK.
// The offline transport can only request its fixed fixture edit and echo command.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isolateBridgeEnvironment } from './fixtures/agent-server-bridge-env.mjs';
import { openSyntheticChats } from './fixtures/synthetic-chats.mjs';

const command = 'echo ZYRA_LOCAL_SHELL_OK';
const prompt = 'local-fixture-check-approved Repeat these exact words';
const cases = [
  { name: 'deny edit, remember shell', edit: 'Deny', bash: 'Allow for this chat' },
  { name: 'reuse only the shell grant', edit: 'Allow once', bash: null },
  { name: 'another chat must ask', edit: 'Allow once', bash: 'Deny', peer: true },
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
  const pending = request('prompt', { prompt, memoryEnabled: false });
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
    assert.ok(!asked.includes(tool), 'one approval per tool');
    const decision = scenario[tool];
    assert.ok(decision && options.some(option => option.label === decision), 'unexpected approval for ' + tool);
    handled.add(requestId);
    asked.push(tool);
    await request('user_input.respond', { requestId, answers: { decision }, deferContinuation: true });
    deadline = Date.now() + 45_000;
  }
  await pending;
  assert.deepEqual(asked.sort(), scenario.bash ? ['bash', 'edit'] : ['edit']);
  assert.equal(session.connectedResult.runtimeMode, 'approval-required');
  const turn = messages().slice(previous);
  assert.equal(turn.filter(row => row.role === 'user').length, 1);
  assert.equal(turn.filter(row => row.role === 'assistant' && row.content.some(part => part.text === 'Hello')).length, 1);
  const results = turn.filter(row => row.role === 'toolResult');
  assert.deepEqual(results.map(result => result.toolName).sort(), ['bash', 'edit']);
  for (const result of results) {
    const denied = scenario[result.toolName] === 'Deny';
    assert.equal(Boolean(result.isError), denied, result.toolName);
    if (denied) assert.match(JSON.stringify(result.content), /declined/i);
    else if (result.toolName === 'bash') assert.match(JSON.stringify(result.content), /ZYRA_LOCAL_SHELL_OK/);
  }
  assert.equal(readFileSync(file, 'utf8'), scenario.edit === 'Deny' ? 'before' : 'after');
  const frames = events().slice(start);
  assert.deepEqual(frames.filter(row => row.kind === 'inputs').map(row => row.repeats), [1, 0],
    'one prompt followed by one tool continuation, including intentional repeats');
  assert.deepEqual(frames.filter(row => row.kind === 'send').map(row => [row.model, row.effort, row.tier]),
    Array(2).fill(['fixture-sol', 'high', 'ultrafast']));
  return asked;
}

const directory = mkdtempSync(join(tmpdir(), 'zyra-permission-replay-'));
const exits = [];
const scores = [];
let isolation, fixture;
try {
  isolation = isolateBridgeEnvironment(directory);
  process.env.ZYRA_TEST_SIDE_CHAT = '1';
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
