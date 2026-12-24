import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ModelRuntime, ModelRegistry } from '../src/runtime/engine/src/index.js';
import { AssistantMessageEventStream } from '../src/runtime/providers/src/utils/event-stream.js';
import { envApiKeyAuth } from '../src/runtime/providers/src/auth/helpers.js';
import { AgentFleetController } from '../src/agents/runtime/fleet-controller.mjs';
import { ChildSessionFactory } from '../src/agents/runtime/child-session-factory.mjs';
import { attenuateAgentCapabilities } from '../src/agents/capability-policy.mjs';
import { ChildSessionHost } from '../src/agents/runtime/child-session-host.mjs';
import { createManagedBashState, listManagedBashJobs, stopManagedBashJobs } from '../src/managed-bash-tool.mjs';
import { ChildThreadWorker } from '../src/agent-server/child-thread-worker.mjs';
import { EventEmitter } from 'node:events';

// Real fleet -> factory -> owned AgentSession -> auth -> tool loop. No network,
// user credentials, or worktree edits: auth exists only on the parent runtime.
const directory = await mkdtemp(path.join(os.tmpdir(), 'zyra-child-runtime-'));
let fleet;
let host;
try {
  const model = { provider: 'fixture', id: 'child-fixture', name: 'Child fixture', api: 'fixture', baseUrl: 'https://fixture.invalid', reasoning: true, input: ['text'], contextWindow: 8192, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  let requests = 0;
  let failRequest = false;
  let conversationRead = false;
  let expectedKey = 'synthetic-parent-only-key';
  const stream = (_model, context, options) => {
    assert.equal(options.apiKey, expectedKey);
    requests++;
    const result = new AssistantMessageEventStream();
    const needsRead = !context.messages.some(entry => entry.role === 'toolResult');
    const message = { role: 'assistant', provider: model.provider, model: model.id, api: model.api, usage, timestamp: Date.now(),
      stopReason: failRequest ? 'error' : needsRead ? 'toolUse' : 'stop',
      ...(failRequest ? { errorMessage: 'Synthetic provider failure' } : {}),
      content: failRequest ? [] : needsRead ? [{ type: 'toolCall', id: `read-${requests}`, name: conversationRead ? 'app' : 'read', arguments: conversationRead ? { action: 'read', area: 'chats', target: 'foreign-chat', input: { messageId: 'foreign-message' } } : { path: 'evidence.txt' } }] : [{ type: 'text', text: `Verified child result ${requests}` }],
    };
    if (!needsRead && !failRequest) assert.match(context.messages.find(entry => entry.role === 'toolResult').content[0].text, conversationRead ? /Sibling Chat evidence/ : /Scoped evidence/);
    queueMicrotask(() => {
      result.push({ type: 'start', partial: message });
      result.push(failRequest ? { type: 'error', reason: 'error', error: message } : { type: 'done', reason: message.stopReason, message });
      result.end();
    });
    return result;
  };
  await writeFile(path.join(directory, 'evidence.txt'), 'Scoped evidence');
  const modelRuntime = await ModelRuntime.create({ authPath: path.join(directory, 'empty-auth.json'), modelsPath: null, allowModelNetwork: false, refreshOnCreate: false });
  modelRuntime.registerNativeProvider({ id: 'fixture', auth: { apiKey: envApiKeyAuth('Fixture', []) }, getModels: () => [model], stream, streamSimple: stream });
  await modelRuntime.setRuntimeApiKey('fixture', 'synthetic-parent-only-key');
  const modelRegistry = new ModelRegistry(modelRuntime);
  const missingRuntime = new ChildSessionFactory({ project: directory, transcriptDirectory: path.join(directory, 'children') });
  await assert.rejects(missingRuntime.create({ model }), /parent model runtime/);
  const factory = new ChildSessionFactory({ project: directory, agentDir: directory, transcriptDirectory: path.join(directory, 'children'), modelRuntime,
    settings: { compaction: { enabled: false }, retry: { enabled: false } } });
  host = new ChildSessionHost({ factory, maxTurns: 8 });
  await host.open({ model, tools: ['read'], readScope: ['.'], noSession: true });
  assert.ok(host.requireSession().modelRuntime === modelRuntime, 'The child must use parent auth and model registrations, not a default credential store.');
  const first = await host.run('Read the evidence and answer.');
  assert.equal(first.turns, 2);
  assert.match(first.text, /Verified child result/);
  assert.equal(requests, 2);
  host.dispose();
  host = null;

  const decisions = [];
  const { createZyraPermissionGateExtension } = await import('../src/zyra-permission-gate.mjs');
  let permissionMode = 'approval-required';
  const parentGate = createZyraPermissionGateExtension({ project:directory,
    getPermissionMode:() => permissionMode,
    requestPermission: async value => { decisions.push(value); return 'decline'; } });
  const guarded = new ChildSessionFactory({ project: directory, agentDir: directory,
    transcriptDirectory:path.join(directory, 'guarded'), modelRuntime,
    authorizeChild: async ({ name, input, toolCallId, label, agentRunId, signal, chatRuntimeMode, chatRevision }) => {
      const result = await parentGate.handlers.get('tool_call')[0]({ toolName:name, input, toolCallId, childAgent:{ label, id:agentRunId, chatRuntimeMode, chatRevision }, signal });
      if (result?.block) throw new Error(result.reason);
    } });
  const actor = await guarded.create({ model, tools:['read','edit','write','bash'], noSession:true,
    agentRunId:'fixture-writer', label:'Check colors', permissionMode:'writer', inheritedPolicy:true, writeScope:['.'] });
  try {
    const write = actor.session.getToolDefinition('write');
    const shell = actor.session.getToolDefinition('bash');
    await assert.rejects(write.execute('deny-write',{path:'local.txt',content:'test'}),/declined/);
    await assert.rejects(shell.execute('deny-shell',{command:'echo fixture'}),/declined/);
    assert.deepEqual(decisions.map(item => item.agentRunId), ['fixture-writer','fixture-writer']);
    assert.match(decisions[0].title,/Check colors/);
    permissionMode = 'edits-only';
    await write.execute('allow-write',{path:'local.txt',content:'test'});
    await assert.rejects(write.execute('escape',{path:'../outside.txt',content:'test'}),/outside/);
    assert.equal(decisions.length,2);
    permissionMode = 'approval-required';
    await assert.rejects(write.execute('deny-again',{path:'local.txt',content:'overwrite'}),/declined/);
    const { setWorkerChatMode } = await import('../src/agents/runtime/worker-chat-permissions.mjs');
    const manager = actor.session.sessionManager;
    const setMode = runtimeMode => setWorkerChatMode({
      providerSessionId: manager.getSessionId(), agentRunId: 'fixture-writer', selectedModel: 'fixture/model', effort:'high',
    }, manager, runtimeMode);
    setMode('full-access');
    await assert.rejects(write.execute('still-supervised',{path:'local.txt',content:'overwrite'}),/declined/);
    permissionMode = 'full-access';
    setMode('approval-required');
    await assert.rejects(write.execute('now-supervised',{path:'local.txt',content:'overwrite'}),/declined/);
    assert.throws(() => setMode('read-only'), /supported permission mode/);
    setMode('edits-only');
    await write.execute('allow-edit',{path:'local.txt',content:'edits-only'});
    await assert.rejects(shell.execute('ask-for-command',{command:'echo fixture'}),/declined/);
    setMode('full-access');
    await write.execute('allow-again',{path:'local.txt',content:'restored'});
    await assert.rejects(write.execute('no-new-folders',{path:'../denied.txt',content:'no'}),/outside/);
    assert.throws(() => setMode('invalid'), /supported permission mode/);
  } finally { actor.session.dispose(); }
  console.log('PASS real child edit and shell tools respect parent decisions and scope changes');

  const readerCapability = attenuateAgentCapabilities({ permissionMode: 'read-only', tools: ['read'], readScope: ['.'] });
  assert(readerCapability.tools.includes('app'));
  const conversationCalls = [];
  host = new ChildSessionHost({ factory, maxTurns: 8 });
  await host.open({ model, tools: readerCapability.tools, readScope: ['.'], noSession: true, permissionMode: 'read-only',
    threadClient: { request: async input => { conversationCalls.push(input); return { history: 'Sibling Chat evidence' }; } } });
  const conversationTool = host.requireSession().getToolDefinition('app');
  assert(conversationTool, 'the real child session exposes its read-only app bridge');
  await assert.rejects(conversationTool.execute('not-a-write', { action: 'rename', area: 'chats', target: 'foreign-chat' }), /read-only conversation/);
  await assert.rejects(host.requireSession().getToolDefinition('read').execute('no-file-grant', { path: '../outside.txt' }), /outside the child scope/);
  assert.equal(conversationCalls.length, 0, 'read-only chat capability grants neither mutations nor filesystem access');
  conversationRead = true;
  const conversationResult = await host.run('Read the sibling conversation and report.');
  assert.match(conversationResult.text, /Verified child result/);
  assert.equal(conversationCalls.length, 1);
  assert.equal(conversationCalls[0].domain, 'app');
  assert.equal(conversationCalls[0].operation, 'read');
  assert.equal(conversationCalls[0].params.target, 'foreign-chat');
  host.dispose(); host = null; conversationRead = false;
  console.log('PASS real supporting-agent tool loop reads sibling Chats through the app bridge without write or filesystem grants');

  // The real child factory overrides native Bash with app-owned managed Bash.
  const processes = createManagedBashState();
  const processFactory = new ChildSessionFactory({ project: directory, agentDir: directory,
    transcriptDirectory: path.join(directory, 'process-children'), modelRuntime, managedBash: processes,
    settings: { compaction: { enabled: false }, retry: { enabled: false } } });
  const childProcessSession = await processFactory.create({ model, tools: ['bash'], noSession: true, agentRunId: 'process-child' });
  try {
    const bash = childProcessSession.session.getToolDefinition('bash');
    assert.ok(bash.parameters.properties.background, 'delegated Bash supports explicit managed background handoff');
    const invocation = new AbortController();
    const background = await bash.execute('process-child:server', { command: 'sleep 30', background: true }, invocation.signal);
    invocation.abort();
    await childProcessSession.session.abort();
    childProcessSession.session.dispose();
    const job = listManagedBashJobs(processes).jobs.find(entry => entry.jobId === background.details.jobId);
    assert.equal(job.ownerAgentRunId, 'process-child');
    assert.equal(job.background, true);
    assert.equal(job.status, 'running', 'agent stop/disposal cannot terminate a handed-off server');
    const stopped = await stopManagedBashJobs(processes, { jobId: job.jobId, ownerAgentRunId: 'process-child' });
    assert.equal(stopped.jobs[0].status, 'stopped', 'explicit app control confirms process termination');
    const ownerWorker = Object.assign(new EventEmitter(), { isAlive: () => true, request: async (type, payload) => ({ type, payload }) });
    const childView = new ChildThreadWorker({ worker: ownerWorker, disposed: false, scheduleIdleStop() {} }, 'process-child');
    const scoped = await childView.request('managed_bash.stop', { all: true, ownerAgentRunId: 'foreign-child' });
    assert.equal(scoped.payload.ownerAgentRunId, 'process-child', 'child-view controls force server-assigned ownership');
    childView.dispose();
    console.log('PASS delegated managed Bash survives agent Stop and uses exact-owner app termination');
  } finally {
    childProcessSession.session.dispose();
    processes.abortAll('test cleanup');
    await Promise.all([...processes.jobs.values()].map(job => job.done));
  }

  fleet = new AgentFleetController({ project: directory, rootSessionId: 'fixture-root', rootSession: { model, modelRuntime, modelRegistry },
    modelCatalog: [{ key: 'fixture/child-fixture', provider: model.provider, id: model.id, model, eligible: true, authenticated: true, availability: 'available', rejectionReasons: [], reasoning: true, toolUse: true, contextWindow: 8192 }] });
  await fleet.initialize({ installRoot: path.resolve('.') });
  const spawned = await fleet.spawn({ prompt: 'Read the evidence.', model: 'inherit', tools: ['read'], readScope: ['.'], maxTurns: 2, background: true });
  const completed = await fleet.wait(spawned.agentRunId);
  assert.equal(completed.status, 'completed', completed.error?.message);
  const delegatedSession = fleet.completedHosts.get(spawned.agentRunId).requireSession();
  const delegatedEntry = delegatedSession.sessionManager.getEntries().find(entry => entry.type === 'custom_message' && entry.customType === 'zyra_thread_message');
  assert.equal(delegatedEntry?.details?.origin, 'delegation', 'Initial agent context persists its origin rather than becoming an ordinary user prompt.');
  assert.equal(delegatedEntry?.details?.text, 'Read the evidence.');
  assert.equal(delegatedSession.messages.some(message => message.role === 'user' && JSON.stringify(message.content).includes('Delegated goal:')), false);
  assert.ok(fleet.completedHosts.get(spawned.agentRunId).requireSession().modelRuntime === modelRuntime);
  assert.ok(delegatedSession.messages.some(message => message.customType === 'zyra_agent_handoff'), 'the final tool continuation receives the handoff reminder');
  await fleet.followup(spawned.agentRunId, 'Continue the evidence review.');
  assert.equal(fleet.status(spawned.agentRunId).usage.requests, 3, 'a new task has a fresh turn allowance but keeps lifetime usage');
  assert.match(fleet.status(spawned.agentRunId).result.text, /Verified child result/);
  const previousHost = fleet.completedHosts.get(spawned.agentRunId);
  const beforeInfo = requests;
  await fleet.inform(spawned.agentRunId,'Check this later.');
  fleet.completedHosts.evict(spawned.agentRunId);
  await fleet.inform(spawned.agentRunId,'Cold context.');
  assert.equal(requests,beforeInfo);
  assert.ok((await fleet.getTranscript(spawned.agentRunId)).entries.some(entry => entry.details?.text === 'Cold context.'));
  expectedKey = 'synthetic-refreshed-parent-key';
  await modelRuntime.setRuntimeApiKey('fixture', expectedKey);
  await fleet.resume(spawned.agentRunId, 'Resume the persisted evidence review.');
  const resumed = await fleet.wait(spawned.agentRunId);
  assert.equal(resumed.status, 'completed', resumed.error?.message);
  assert.equal(resumed.attempt, 2);
  assert.equal(resumed.sessionFile, completed.sessionFile);
  assert.equal(previousHost.sessionResult, null, 'Resume must dispose the replaced host.');
  console.log('PASS real child sessions inherit parent authentication and providers through tools, follow-up, and persisted resume');
  failRequest = true;
  const failing = await fleet.spawn({ prompt: 'Synthetic failure.', model: 'inherit', tools: ['read'], background: true });
  const failed = await fleet.wait(failing.agentRunId);
  assert.equal(failed.status, 'failed', 'An exhausted provider error must not be reported as a completed child.');
  assert.match(failed.error.message, /Synthetic provider failure/);
  const failedReplay = await fleet.eventStore.load();
  assert.equal(failedReplay.snapshot.agents[failing.agentRunId].status, 'failed');
  failRequest = false;
  await fleet.retry(failing.agentRunId);
  const retried = await fleet.wait(failing.agentRunId);
  assert.equal(retried.status, 'completed', retried.error?.message);
  assert.equal(retried.attempt, 2);
  assert.equal(retried.error, null);
  console.log('PASS provider failures remain failures and can be retried successfully');
  failRequest = true;
  await assert.rejects(fleet.send(failing.agentRunId, 'Fail this follow-up.'), /Synthetic provider failure/);
  assert.equal(fleet.status(failing.agentRunId).status, 'failed', 'Follow-up failures must update the durable fleet state.');
  failRequest = false;
  await fleet.resume(failing.agentRunId, 'Recover the failed follow-up.');
  const recovered = await fleet.wait(failing.agentRunId);
  assert.equal(recovered.status, 'completed', recovered.error?.message);
  assert.equal(recovered.error, null);
  const completedReplay = await fleet.eventStore.load();
  assert.equal(completedReplay.snapshot.agents[failing.agentRunId].status, 'completed');
  console.log('PASS failed follow-ups update durable status and resume successfully');
  const limitedEvents = [];
  const unsubscribe = fleet.subscribeSessionEvents(entry => limitedEvents.push(entry));
  const limited = await fleet.spawn({ prompt: 'Bounded tool work.', model: 'inherit', tools: ['read'], readScope: ['.'], maxTurns: 1, background: true });
  const stopped = await fleet.wait(limited.agentRunId);
  unsubscribe();
  assert.equal(stopped.status, 'cancelled', 'Hitting the child turn limit is a bounded stop, not a provider failure.');
  assert.equal(stopped.error.code, 'CHILD_MAX_TURNS');
  const budgetEvents = limitedEvents.filter(entry => entry.agentRunId === limited.agentRunId).map(entry => entry.event);
  assert.ok(budgetEvents.some(event => event.type === 'zyra_agent_interruption' && event.interruption.reason === 'turn-limit'));
  assert.ok(budgetEvents.some(event => event.type === 'agent_end' && event.outcome === 'interrupted' && event.interruption.reason === 'turn-limit'));
  const stoppedReplay = await fleet.eventStore.load();
  assert.equal(stoppedReplay.snapshot.agents[limited.agentRunId].status, 'cancelled');
  console.log('PASS real child turn limits retain stop reason through session, fleet completion, and durable replay');
} finally {
  host?.dispose();
  await fleet?.dispose();
  await rm(directory, { recursive: true, force: true });
}
