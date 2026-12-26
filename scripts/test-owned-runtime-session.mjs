import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { appendFile, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAgentSession, ModelRuntime, SettingsManager, DefaultResourceLoader } from '../src/runtime/engine/src/index.js';
import { AssistantMessageEventStream } from '../src/runtime/providers/src/utils/event-stream.js';
import { envApiKeyAuth } from '../src/runtime/providers/src/auth/helpers.js';
import { loadExtensions } from '../src/runtime/engine/src/core/extensions/loader.js';
import { ZyraSessionManager } from '../src/agent-server/zyra-session-manager.mjs';
import { SessionManager, migrateSessionEntries } from '../src/runtime/engine/src/core/session-manager.js';

async function checkLegacyOpen(directory) {
  const file = path.join(directory, 'legacy.jsonl');
  const header = { type: 'session', id: 'legacy-session', cwd: directory };
  const entries = [
    { type: 'message', message: { role: 'user', content: 'first ✓' } },
    { type: 'message', message: { role: 'hookMessage', content: 'legacy' } },
    { type: 'compaction', firstKeptEntryIndex: 2, summary: 'prior', tokensBefore: 4 },
    { type: 'label', id: 'legacy_1', targetId: 'chosen', label: 'fixed' },
    { type: 'custom', id: 'chosen', parentId: null, customType: 'branch-root' },
  ];
  const original = '\uFEFF' + [header, ...entries].map(JSON.stringify).join('\r\n');
  await writeFile(file, original);
  const opened = SessionManager.open(file, directory);
  assert.equal(opened.getSessionId(), header.id);
  assert.equal(opened.getCwd(), path.resolve(directory));
  assert.equal(opened.getHeader().version, 3);
  const view = opened.getEntries();
  assert.equal(new Set(view.map(row => row.id)).size, entries.length);
  assert.equal(view[0].parentId, null);
  assert.equal(view[1].parentId, view[0].id);
  assert.equal(view[1].message.role, 'custom');
  assert.equal(view[2].firstKeptEntryId, view[1].id);
  assert.equal(view[3].id, 'legacy_1');
  assert.equal(view[4].id, 'chosen');
  assert.equal(view[4].parentId, null);
  assert.equal(await readFile(file, 'utf8'), original, 'opening a legacy chat leaves the original bytes intact');
  const logical = structuredClone([header, ...entries]);
  migrateSessionEntries(logical);
  assert.deepEqual(view, logical.slice(1));
  const id = opened.appendCustomEntry('after-legacy', {});
  const bytes = await readFile(file, 'utf8');
  assert.ok(bytes.startsWith(original + '\n'));
  assert.equal(JSON.parse(bytes.slice(original.length)).parentId, 'chosen');
  const reopened = SessionManager.open(file, directory);
  assert.deepEqual(reopened.getEntries(), opened.getEntries());
  assert.equal(reopened.getLeafId(), id);
  const forked = SessionManager.forkFrom(file, directory, directory);
  assert.deepEqual(forked.getEntries(), reopened.getEntries());
  assert.equal(await readFile(file, 'utf8'), bytes);

  const broken = path.join(directory, 'partial.jsonl');
  const prefix = [JSON.stringify({ ...header, version: 2 }), JSON.stringify(view[0]), '{"type":"custom","id":"unfinished'].join('\n');
  await writeFile(broken, prefix);
  reopened.setSessionFile(broken);
  assert.deepEqual(reopened.getEntries(), [view[0]], 'intact records in a partial file remain readable');
  assert.throws(() => reopened.appendCustomEntry('must-not-append', {}), /incomplete/);
  assert.deepEqual(reopened.getEntries(), [view[0]]);
  assert.equal(await readFile(broken, 'utf8'), prefix);
  await appendFile(broken, '","parentId":null}');
  const completed = await readFile(broken);
  assert.throws(() => reopened.appendCustomEntry('stale'), /reload|reopen/i);
  assert.equal(reopened.getLeafId(), view[0].id);
  assert.deepEqual(reopened.getEntries(), [view[0]]);
  assert.deepEqual(await readFile(broken), completed);
  reopened.setSessionFile(broken);
  const resumed = reopened.appendCustomEntry('after-completion', {});
  assert.equal(SessionManager.open(broken, directory).getLeafId(), resumed);
  assert.equal(reopened.getEntries().at(-1).parentId, 'unfinished');

  const invalid = path.join(directory, 'invalid.jsonl');
  const invalidText = 'invalid\n' + JSON.stringify(header);
  await writeFile(invalid, invalidText);
  assert.throws(() => reopened.setSessionFile(invalid), /not a valid|invalid/i);
  assert.equal(reopened.getSessionFile(), broken, 'failed switch keeps the original session selected');
  assert.equal(await readFile(invalid, 'utf8'), invalidText);
  const empty = path.join(directory, 'empty.jsonl');
  await writeFile(empty, '');
  const initialized = SessionManager.open(empty, directory);
  assert.ok((await stat(empty)).size > 0);
  assert.equal(JSON.parse(await readFile(empty, 'utf8')).id, initialized.getSessionId());

  // A UTF-8 character straddles two 64 KiB reads. The last row spans several more.
  const large = path.join(directory, 'large.jsonl');
  const start = JSON.stringify({ ...header, version: 2 }) + '\r\n' + '{"type":"custom","id":"long","data":"';
  const payload = 'a'.repeat(65535 - Buffer.byteLength(start)) + '😀�' + 'x'.repeat(150000);
  const largeText = start + payload + '"}';
  await writeFile(large, largeText);
  const longRow = SessionManager.open(large, directory);
  assert.equal(longRow.getEntries()[0].data, payload);
  const child = longRow.appendCustomEntry('long-child', {});
  assert.ok((await readFile(large, 'utf8')).startsWith(largeText + '\n'));
  assert.equal(SessionManager.open(large, directory).getLeafId(), child);

  // Opening again while a UTF-8 sequence is split must not seal or replace the partial row.
  const partial = Buffer.concat([Buffer.from(start), Buffer.from([0xf0, 0x9f])]);
  await writeFile(large, partial);
  longRow.setSessionFile(large);
  assert.equal(longRow.getEntries().length, 0);
  assert.throws(() => longRow.appendCustomEntry('too-early'), /incomplete/);
  assert.deepEqual(await readFile(large), partial);
  await appendFile(large, Buffer.concat([Buffer.from([0x98, 0x80]), Buffer.from('"}')]));
  await appendFile(large, '\n');
  assert.throws(() => longRow.appendMessage({ role: 'user', content: 'retry' }), /reload|reopen/i);
  assert.deepEqual(longRow.getEntries(), []);
  longRow.setSessionFile(large);
  assert.equal(longRow.getEntries()[0].data, '😀');
  const afterSplit = longRow.appendCustomEntry('after-split');
  assert.deepEqual(SessionManager.open(large, directory).getBranch().map(row => row.id), ['long', afterSplit]);
}

async function checkAppendConflicts(directory) {
  const session = SessionManager.create(directory, directory);
  const file = session.getSessionFile();
  const user = session.appendMessage({ role: 'user', content: 'pending ✓' });
  const assistant = { role: 'assistant', content: [] };
  await assert.rejects(stat(file), { code: 'ENOENT' });
  await writeFile(file, 'occupied', { flag: 'wx' });
  assert.throws(() => session.appendMessage(assistant), { code: 'EEXIST' });
  assert.equal(await readFile(file, 'utf8'), 'occupied');
  assert.equal(session.getLeafId(), user);
  await rm(file);
  const reply = session.appendMessage(assistant);
  const peer = SessionManager.open(file, directory);
  assert.deepEqual(peer.getBranch().map(row => row.id), [user, reply]);
  const label = peer.appendLabelChange(user, 'peer');
  const before = await readFile(file);
  assert.throws(() => session.branchWithSummary(user, 'stale'), /reload|reopen/i);
  assert.equal(session.getLeafId(), reply);
  session.resetLeaf();
  assert.throws(() => session.appendLabelChange(user, 'local'), /reload|reopen/i);
  assert.equal(session.getLeafId(), null);
  assert.equal(session.getLabel(user), undefined);
  assert.deepEqual(await readFile(file), before);

  session.setSessionFile(file);
  assert.equal(session.getLabel(user), 'peer');
  const { readSync, readFileSync } = fs;
  const unexpectedRead = () => assert.fail('Appending to an unchanged session reread the transcript');
  let child, sibling, root;
  try {
    fs.readSync = fs.readFileSync = unexpectedRead;
    syncBuiltinESMExports();
    child = session.appendCustomEntry('child', '😀');
    session.branch(user);
    sibling = session.appendModelChange('fixture', 'fixture');
    session.resetLeaf();
    root = session.appendThinkingLevelChange('off');
  } finally {
    fs.readSync = readSync;
    fs.readFileSync = readFileSync;
    syncBuiltinESMExports();
  }
  const replay = SessionManager.open(file, directory);
  assert.deepEqual(replay.getBranch(child).map(row => row.id), [user, reply, label, child]);
  assert.deepEqual(replay.getBranch(sibling).map(row => row.id), [user, sibling]);
  assert.deepEqual(replay.getBranch().map(row => row.id), [root]);
}

const directory = await mkdtemp(path.join(tmpdir(), 'zyra-owned-session-'));
let session;
try {
  await checkLegacyOpen(directory);
  await checkAppendConflicts(directory);
  const model = { id: 'fixture', name: 'Fixture', provider: 'fixture', api: 'fixture', baseUrl: 'https://fixture.invalid', reasoning: false, input: ['text'], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 8192, maxTokens: 1024 };
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const message = (content, stopReason = 'stop') => ({ role: 'assistant', content, api: model.api, provider: model.provider, model: model.id, usage, stopReason, timestamp: Date.now() });
  let request = 0;
  let providerCalls = 0;
  let cancelMode = false;
  let signalReceived;
  let lastModelMessages;
  const stream = (_model, context, options) => {
    lastModelMessages = context.messages;
    providerCalls++;
    const result = new AssistantMessageEventStream();
    signalReceived = options.signal;
    if (cancelMode) {
      const cancelled = () => { result.push({ type: 'error', reason: 'aborted', error: { ...message([]), stopReason: 'aborted', errorMessage: 'Cancelled' } }); result.end(); };
      if (options.signal.aborted) cancelled();
      else options.signal.addEventListener('abort', cancelled, { once: true });
      return result;
    }
    const final = request++ === 0
      ? message([{ type: 'toolCall', id: 'fixture-tool', name: 'fixture_echo', arguments: { text: 'tool result' } }], 'toolUse')
      : message([{ type: 'text', text: 'Finished with the tool result.' }]);
    if (request === 2) assert.equal(context.messages.findLast(entry => entry.role === 'toolResult').content[0].text, 'tool result');
    queueMicrotask(() => {
      result.push({ type: 'start', partial: final });
      if (final.stopReason === 'stop') result.push({ type: 'text_delta', contentIndex: 0, delta: final.content[0].text, partial: final });
      result.push({ type: 'done', reason: final.stopReason, message: final });
      result.end();
    });
    return result;
  };
  const runtime = await ModelRuntime.create({ authPath: path.join(directory, 'auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  runtime.registerNativeProvider({ id: 'fixture', auth: { apiKey: envApiKeyAuth('Fixture', []) }, getModels: () => [model], stream, streamSimple: stream });
  await runtime.setRuntimeApiKey('fixture', 'synthetic-test-key');
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({ cwd: directory, agentDir: directory, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, systemPrompt: 'Synthetic runtime test.' });
  await resourceLoader.reload();
  const sessionManager = ZyraSessionManager.create(directory, path.join(directory, 'sessions'));
  ({ session } = await createAgentSession({ cwd: directory, agentDir: directory, modelRuntime: runtime, model, settingsManager, resourceLoader, sessionManager, tools: ['fixture_echo'], customTools: [{ name: 'fixture_echo', label: 'Echo', description: 'Echo fixture', parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, execute: async (_id, args) => ({ content: [{ type: 'text', text: args.text }], details: {} }) }] }));
  const events = [];
  session.subscribe(event => events.push(event));
  await session.prompt('Run the fixture tool.');
  assert.ok(events.some(event => event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta'));
  assert.equal(events.find(event => event.type === 'tool_execution_end').isError, false);
  assert.equal(request, 2);
  const reopened = ZyraSessionManager.open(sessionManager.getSessionFile());
  assert.deepEqual(reopened.buildSessionContext().messages.map(entry => entry.role), ['user', 'assistant', 'toolResult', 'assistant']);
  assert.equal(reopened.buildSessionContext().messages.at(-1).content[0].text, 'Finished with the tool result.');
  cancelMode = true;
  signalReceived = undefined;
  const pending = session.prompt('Wait for cancellation.');
  for (let i = 0; !signalReceived; i++) {
    if (i > 100) throw new Error('Session did not begin the cancellation fixture.');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const queuedSkillMessages = [];
  const followUp = session.agent.followUp;
  session.agent.followUp = function (message) { queuedSkillMessages.push(message); return followUp.call(this, message); };
  try {
    await session.prompt('/skill:fixture queued', { streamingBehavior: 'followUp', expandPromptTemplates: false,
      contextMessages: [{ customType: 'queued_skill_context', display: false, content: 'Queued fixture instructions' }],
      preflightResult: accepted => { if (accepted) { assert.equal(queuedSkillMessages.length, 1); assert.deepEqual(queuedSkillMessages.flat().map(message => message.role), ['user', 'custom']); } } });
  } finally { session.agent.followUp = followUp; }
  assert.equal(session.agent.followUpMode, 'one-at-a-time');
  const drainedSkill = session.agent.followUpQueue.drain();
  assert.deepEqual(drainedSkill.map(message => message.role), ['user', 'custom'], 'One-at-a-time drains the skill request and its hidden instructions together');
  assert.deepEqual(session.agent.followUpQueue.drain(), [], 'Skill context cannot remain as a standalone follow-up continuation');
  session.agent.followUp(drainedSkill);
  await session.prompt('/skill:fixture steered', { streamingBehavior: 'steer', expandPromptTemplates: false,
    contextMessages: [{ customType: 'steered_skill_context', display: false, content: 'Steered fixture instructions' }] });
  const steeredSkill = session.agent.steeringQueue.drain();
  assert.deepEqual(steeredSkill.map(message => message.role), ['user', 'custom'], 'One-at-a-time steering also drains a whole skill request batch');
  assert.deepEqual(session.agent.steeringQueue.drain(), []);
  session.agent.steer(steeredSkill);
  const callsBeforeStop = providerCalls;
  await session.sendCustomMessage({ customType: 'zyra_thread_message', content: 'Queued peer evidence', display: true,
    details: { messageId: 'queued-peer-stop' } }, { triggerTurn: true, deliverAs: 'followUp' });
  let stopDeadline;
  try {
    await Promise.race([session.abort(), new Promise((_, reject) => {
      stopDeadline = setTimeout(() => reject(new Error('Stop restarted the queued peer message instead of settling')), 250);
    })]);
  } finally { clearTimeout(stopDeadline); }
  await pending;
  assert.equal(providerCalls, callsBeforeStop, 'An aborted run must not restart for a queued peer message');
  assert.equal(signalReceived.aborted, true);
  assert.equal(session.isStreaming, false);
  session.clearQueue();
  cancelMode = false;
  let releaseMaintenance;
  const checkCompaction = session._checkCompaction;
  session._checkCompaction = () => session.isStreaming
    ? new Promise(resolve => { releaseMaintenance = () => resolve(true); })
    : Promise.resolve(false);
  const maintenance = session.prompt('Complete before context maintenance.');
  for (let i = 0; !releaseMaintenance; i++) {
    if (i > 100) throw new Error('Session did not reach post-run maintenance.');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const maintenanceCalls = providerCalls;
  await session.sendCustomMessage({ customType: 'zyra_thread_message', content: 'Peer arriving during maintenance', display: true },
    { triggerTurn: true, deliverAs: 'followUp' });
  const maintenanceStop = session.abort();
  releaseMaintenance();
  await Promise.all([maintenanceStop, maintenance]);
  assert.equal(providerCalls, maintenanceCalls, 'Stop during post-run maintenance must cancel its continuation');
  assert.equal(session.isStreaming, false);
  session._checkCompaction = checkCompaction;
  session.clearQueue();
  for (const [method, queueName, modeName] of [['steer', 'steeringQueue', 'steeringMode'], ['followUp', 'followUpQueue', 'followUpMode']]) {
    for (const mode of ['one-at-a-time', 'all']) {
      session.agent[modeName] = mode;
      const user = { role: 'user', content: [{ type: 'text', text: 'Batch fixture' }], timestamp: Date.now() };
      const context = { role: 'custom', customType: 'batch_fixture', content: 'Batch instructions', display: false, timestamp: Date.now() };
      session.agent[method]([user, context]); session.agent[method](user);
      assert.deepEqual(session.agent[queueName].drain().map(message => message.role), mode === 'all' ? ['user', 'custom', 'user'] : ['user', 'custom']);
      assert.equal(session.agent[queueName].drain().length, mode === 'all' ? 0 : 1);
      assert.deepEqual(session.agent[queueName].drain(), []);
    }
    session.agent[modeName] = 'one-at-a-time';
  }
  const hiddenSkill = { customType: 'zyra_skill_context', display: false, content: 'Instructions for the accepted fixture skill.', details: { originalPrompt: '/skill:fixture accepted' } };
  const entriesBeforeRejectedContext = sessionManager.getEntries().length;
  session._checkCompaction = async () => { throw Error('Synthetic native preflight failure'); };
  await assert.rejects(session.prompt('/skill:fixture rejected', { expandPromptTemplates: false, contextMessages: [hiddenSkill] }), /Synthetic native preflight failure/);
  assert.equal(sessionManager.getEntries().length, entriesBeforeRejectedContext, 'Native preflight rejection cannot persist hidden skill context or its user request');
  assert.equal(session.state.messages.some(message => message.customType === hiddenSkill.customType), false);
  session._checkCompaction = checkCompaction;
  await session.prompt('/skill:fixture accepted', { expandPromptTemplates: false, contextMessages: [hiddenSkill] });
  assert.equal(lastModelMessages.filter(message => message.role === 'user' && JSON.stringify(message.content).includes('/skill:fixture accepted')).length, 1);
  assert.equal(lastModelMessages.filter(message => message.role === 'user' && JSON.stringify(message.content).includes(hiddenSkill.content)).length, 1, 'Accepted hidden context reaches the actual model transformer once');
  const skillReplay = ZyraSessionManager.open(sessionManager.getSessionFile()).buildSessionContext().messages;
  assert.equal(skillReplay.filter(message => message.customType === hiddenSkill.customType).length, 1, 'Accepted skill context persists through native session replay');
  assert.equal(skillReplay.some(message => JSON.stringify(message.content).includes('/skill:fixture rejected')), false, 'Rejected request leaves no replay entry');
  for (const [name, specifier] of [['zyra', '@zyra/engine'], ['legacy', '@earendil-works/pi-coding-agent']]) {
    const extension = path.join(directory, `${name}.ts`);
    await writeFile(extension, `import { DynamicBorder } from '${specifier}'; import { Text } from '@zyra/terminal'; export default function(api) { if (typeof DynamicBorder !== 'function' || typeof Text !== 'function') throw Error('Missing local runtime'); api.registerCommand('fixture_${name}', { description: 'Fixture', handler: async () => {} }); }`);
    const loaded = await loadExtensions([extension], directory);
    assert.deepEqual(loaded.errors, []);
    assert.ok(loaded.extensions[0].commands.has(`fixture_${name}`));
  }
  console.log('Owned runtime session: streaming, tool execution, persisted replay, cancellation, own and legacy extensions: ok');
} finally {
  session?.dispose();
  await rm(directory, { recursive: true, force: true });
}
