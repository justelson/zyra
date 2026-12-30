// Real local IPC, bridge, SDK, account selection, provider framing and deltas.
// No network, personal profile, quota, or absolute timing assertions.
import assert from 'node:assert/strict';
import { openSyntheticChats } from './fixtures/synthetic-chats.mjs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isolateBridgeEnvironment } from './fixtures/agent-server-bridge-env.mjs';

const directory = mkdtempSync(join(tmpdir(), 'zyra-side-chat-'));
const isolation = isolateBridgeEnvironment(directory);
const exits = [];
let server, desktop, observer;
try {
  process.env.ZYRA_TEST_SIDE_CHAT = '1';
  const { project, events, ...fixture } = await openSyntheticChats(directory, exits);
  ({ server, desktop, observer } = fixture);

  const { createThreadTool } = await import('../src/threads/tool.mjs');
  const { readSavedComposerConfiguration } = await import('../src/agent-server/composer-configuration.mjs');
  const config = { project, cwd: project, thinking: 'high', profile: 'default', persistNewSession: true,
    model: 'openai-codex/fixture-sol', codexServiceTier: 'ultrafast', runtimeMode: 'full-access', memoryEnabled: false };
  const root = await desktop.attach({ ...config, localThreadId: 'source' });
  const source = server.requireSession(root.sessionKey);
  const tool = createThreadTool({ request: input => server.threads.request(source, { input }) })[0];
  const run = async (key, input) => JSON.parse((await tool.execute(key, input)).content[0].text);
  const waitFor = async predicate => {
    const start = Date.now();
    while (!predicate()) {
      if (Date.now() - start > 10000) throw Error('Timed out waiting for ' + String(predicate));
      await delay(10);
    }
  };
  const frames = () => events().filter(event => event.kind === 'send');
  const settle = async session => {
    await waitFor(() => !session.activeRequests && !server.threads.mailbox.delivering.size);
    assert.equal(session.latestTurn?.state, 'completed', JSON.stringify(session.latestTurn));
  };
  const prompt = (sessionKey, text, turnId) => desktop.request('session.request', { sessionKey, type: 'prompt',
    requestContext: { turnId }, payload: { prompt: text, memoryEnabled: false } });
  const settings = await run('discover', { action: 'models' });
  assert.equal(settings.defaults.permissionMode, 'full-access');
  const input = { action: 'start', label: 'Independent work', prompt: 'Review the project here.', tools: ['bash'] };
  const [first, again] = await Promise.all([run('new', input), run('new', input)]);
  const id = first.threadId;
  assert.equal(again.threadId, id);
  assert(!id.startsWith('agent-run:'));
  const target = server.requireSession(id);
  assert.equal(target.parentOwner, undefined);
  await settle(target);
  assert.equal(frames().length, 1);
  assert.equal(first.configuration.runtimeMode, 'full-access');
  assert.equal(first.configuration.codexServiceTier, 'ultrafast');
  assert.equal(target.connectedResult.config.model, config.model);
  assert.deepEqual(target.connectedResult.activeToolNames.slice().sort(), source.connectedResult.activeToolNames.slice().sort());
  assert.equal(Object.keys(source.latestFleetSnapshot?.agents || {}).length, 0);
  assert.equal((await run('new', input)).duplicate, true);
  await assert.rejects(run('new', { ...input, prompt: 'Different brief' }), /different settings/);
  const chat = await server.catalog.find(id, { project });
  assert.equal(chat.agentCreatedBy, source.sessionKey);
  assert.equal(chat.agentConversationKind, 'thread');
  assert.equal(chat.agentThread === true, false);
  const select = () => desktop.attach({ ...config, session: id });
  assert.equal((await select()).sessionKey, id);
  assert.equal(server.requireSession(id), target);
  const text = 'Repeat these exact words';
  await prompt(id, text, 'direct-1');
  await prompt(id, text, 'direct-2');
  const receipt = await run('peer', { action: 'send', threadId: id, prompt: text });
  await waitFor(() => server.threads.mailbox.get(receipt.messageId, source.sessionKey)?.status === 'delivered');
  const sent = frames();
  assert.equal(sent.length, 4);
  const inputs = events().filter(event => event.kind === 'inputs');
  assert.equal(inputs.length, sent.length);
  assert.deepEqual(inputs.map(event => event.repeats), sent.map((frame, i) => frame.continuation ? 1 : i),
    'each new model request adds exactly one matching prompt, including intentional repeats');
  const rows = () => readFileSync(chat.sessionPath, 'utf8').trim().split('\n').map(JSON.parse);
  const checkRoles = () => {
    const identical = rows().filter(row => row.details?.text === text || row.message?.content?.some?.(part => part.text === text));
    assert.deepEqual(identical.map(row => row.message?.role || row.details?.senderThreadId), ['user', 'user', root.sessionKey]);
    assert.equal(rows().filter(row => row.message?.role === 'assistant').length, 4);
  };
  checkRoles();
  console.log('PASS independent owner, exact settings, idempotent start, identical peer and direct sends, one recorded model turn each');
  const setMode = async (permissionMode, decision, beforeAnswer = undefined) => {
    const pending = run('mode-' + permissionMode + decision, { action: 'configure', threadId: id, permissionMode });
    pending.catch(() => {});
    const question = () => [...source.pendingAttentionEvents.keys()].find(key => key.startsWith('permission:'));
    await Promise.race([waitFor(question), pending.then(() => { throw Error('Missing question'); })]);
    const requestId = question();
    await beforeAnswer?.();
    assert.deepEqual(source.pendingAttentionEvents.get(requestId).questions[0].options.map(choice => choice.label), ['Deny', 'Allow once']);
    await desktop.request('session.request', { sessionKey: root.sessionKey, type: 'user_input.respond', payload: {
      requestId, answers: { decision }, deferContinuation: true,
    } });
    return pending;
  };
  await assert.rejects(run('no-silent-upgrade', { action: 'configure', threadId: id, permissionMode: 'read-only' }), /left unchanged/);
  assert.equal(target.connectedResult.runtimeMode, 'full-access');
  await assert.rejects(setMode('approval-required', 'Deny'), /declined/);
  assert.equal(target.connectedResult.runtimeMode, 'full-access');
  const reduced = await setMode('approval-required', 'Allow once');
  assert.equal(reduced.configuration.runtimeMode, 'approval-required');
  assert.equal((await readSavedComposerConfiguration(chat.sessionPath)).runtimeMode, 'approval-required');
  assert.equal(source.connectedResult.runtimeMode, 'full-access');
  checkRoles();
  await desktop.request('session.detach', { sessionKey: id });
  target.dispose('exercise idle reopen');
  server.removeSession(target);
  const reopened = await select();
  assert.equal(reopened.connected.runtimeMode, 'approval-required');
  assert.equal(reopened.sessionKey, id);
  checkRoles();
  // A separate chat or a peer message cannot elevate another session.
  await assert.rejects(server.threads.request(server.requireSession(id), {
    input: { action: 'configure', dedupeKey: 'wrong-recipient', threadId: root.sessionKey, permissionMode: 'edits-only' },
  }), /started here/);
  // Decisions must apply to the reviewed mode, even with two open clients.
  const localChange = runtimeMode => desktop.request('session.request', { sessionKey: id, type: 'configure', payload: { runtimeMode } });
  await assert.rejects(setMode('full-access', 'Allow once', () => localChange('edits-only')), /changed during confirmation/);
  assert.equal(server.requireSession(id).connectedResult.runtimeMode, 'edits-only');
  await localChange('approval-required');
  await desktop.request('session.detach', { sessionKey: id });
  const dormant = server.requireSession(id);
  dormant.dispose('exercise detached change');
  server.removeSession(dormant);
  const increased = await setMode('full-access', 'Allow once');
  assert.equal((await select()).sessionKey, id);
  assert.equal(increased.configuration.runtimeMode, 'full-access');
  assert.equal((await readSavedComposerConfiguration(chat.sessionPath)).runtimeMode, 'full-access');
  assert.equal(server.requireSession(id).connectedResult.sessionFile, chat.sessionPath);
  await desktop.request('session.request', { sessionKey: id, type: 'configure', payload: { runtimeMode: 'edits-only' } });
  assert.equal((await readSavedComposerConfiguration(chat.sessionPath)).runtimeMode, 'edits-only');
  checkRoles();
  console.log('PASS approval, denial, lowering, reopening, raising and target-side permissions preserve the same conversation');
  const checkTools = async (session, name, allowed) => {
    const file = join(project, 'fixture-' + name + '.txt');
    writeFileSync(file, 'before');
    const pending = prompt(session.sessionKey, 'local-fixture-check-' + name, 'tools-' + name);
    if (name === 'limited' || name === 'approved') {
      const handled = new Set();
      for (let i = 0; i < 2; i++) {
        const question = () => [...session.pendingAttentionEvents.keys()].find(key => key.startsWith('permission:') && !handled.has(key));
        await Promise.race([waitFor(question), pending.then(() => { throw Error('Missing approval for ' + name); })]);
        const requestId = question();
        const options = session.pendingAttentionEvents.get(requestId).questions[0].options;
        const command = options[1].description.includes('ZYRA_LOCAL_SHELL_OK');
        const decision = !allowed ? 'Deny' : command ? 'Allow for this chat' : 'Allow once';
        handled.add(requestId);
        await desktop.request('session.request', { sessionKey: session.sessionKey, type: 'user_input.respond',
          payload: { requestId, answers: { decision }, deferContinuation: true } });
      }
    }
    await pending;
    const transcript = readFileSync(session.connectedResult.sessionFile, 'utf8').trim().split('\n').map(JSON.parse);
    const results = transcript.filter(row => row.message?.role === 'toolResult').slice(-2).map(row => row.message);
    assert.equal(results.length, 2, 'Both fixed checks must reach the tool boundary ' + JSON.stringify({ last: events().slice(-2), saved: transcript.slice(-6).map(t => t.message?.role || t.type) }));
    assert.equal(readFileSync(file, 'utf8'), allowed ? 'after' : 'before', JSON.stringify(results));
    const command = results.find(row => row.toolName === 'bash');
    if (allowed) {
      assert.equal(results.some(row => row.isError), false, JSON.stringify(results));
      assert.match(JSON.stringify(command.content), /ZYRA_LOCAL_SHELL_OK/);
    } else {
      assert(results.every(row => row.isError && /declined/i.test(JSON.stringify(row.content))), JSON.stringify(results));
    }
  };
  await checkTools(source, 'manual', true);
  const live = server.requireSession(id);
  await setMode('approval-required', 'Allow once');
  await checkTools(live, 'limited', false);
  await checkTools(live, 'approved', true);
  const grants = (sessionKey, payload = {}) => desktop.request('session.request', { sessionKey, type: 'permissions.commands', payload });
  const { commands } = await grants(id);
  assert.deepEqual(commands.map(x => x.command), ['echo ZYRA_LOCAL_SHELL_OK']);
  assert.deepEqual((await grants(source.sessionKey)).commands, [], 'another chat cannot see the grant');
  await assert.rejects(grants(id, { agentRunId: 'other' }), /Invalid command approval request/);
  assert.deepEqual((await grants(id, { forgetId: commands[0].id })).commands, []);
  await assert.rejects(grants(id, { forgetId: commands[0].id }), /no longer active/);
  await setMode('full-access', 'Allow once');
  await checkTools(live, 'side', true);
  console.log('PASS real file edit and local shell check in both full chats, Supervised declines and then approves in the same conversation');
  const original = live.connectedResult.activeToolNames;
  try {
    live.connectedResult.activeToolNames = original.filter(name => name !== 'bash');
    assert.equal(server.projectCatalogChat(chat).presence.permissionLimit, 'shell');
    assert.equal(server.sessionPresence(id).permissionLimit, 'shell');
    await assert.rejects(run('missing-shell', { action: 'configure', threadId: id, permissionMode: 'full-access' }), /does not provide bash/);
    assert.equal(source.pendingAttentionEvents.size, 0);
  } finally { live.connectedResult.activeToolNames = original; }
  assert.equal(server.sessionPresence(id).permissionLimit, undefined);
  const count = frames().length;
  source.dispose('source idle'); server.removeSession(source);
  await prompt(id, 'Continue here', 'independent');
  assert.equal(frames().length, count + 1);
  console.log('PASS target continues after initiating chat closes');
} finally {
  observer?.close();
  desktop?.close();
  await server?.stop();
  await Promise.allSettled(exits);
  try { isolation.assertOffline(); } finally {
    isolation.restore();
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('zyra-side-chat-')) throw Error('Unsafe fixture path');
    rmSync(directory, { recursive: true, force: true });
  }
}
