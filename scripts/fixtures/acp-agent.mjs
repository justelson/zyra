// Offline ACP peer. No SDK, shell, filesystem, network, home, or credentials.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';

const [scenario, provider, ...args] = process.argv.slice(2);
const grok = provider === 'grok-build';
assert.deepEqual(args, grok ? ['--no-auto-update', '--permission-mode', 'default', 'agent', 'stdio'] : ['acp']);
assert.equal(process.env.ACP_FIXTURE, 'only');
assert.equal(process.env.HOME, undefined);
const sessionId = 'local-1';
const marker = 'PRIVATE_FIXTURE_DIAGNOSTIC';
const write = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\r\n');
const reply = (id, result) => write({ id, result });
const error = (id, code) => write({ id, error: { code, message: marker, data: { detail: marker } } });
const update = (update, session = sessionId) => write({ method: 'session/update', params: { sessionId: session, update } });
const text = value => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } });
const choices = [
  { optionId: 'remember', kind: 'allow_always' }, { optionId: 'never', kind: 'reject_always' },
  { optionId: 'ok', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' },
];
const exec = { toolCallId: 'cmd', name: 'bash', kind: 'execute', title: 'Run command', rawInput: { command: 'example' } };
function ask(id, toolCall = exec, options = choices, session = sessionId) {
  write({ id, method: 'session/request_permission', params: { sessionId: session, toolCall, options } });
}
const legacy = { currentModelId: 'first', availableModels: [
  { modelId: 'first', name: 'First' }, { modelId: 'second', name: 'Second', _meta: { contextWindow: 65536 } },
] };
let model = 'first', mode = 'auto', authenticated = false, started = false, prompted = false;
let promptId, cancelSeen = false, permissionCancelled = false, hostDenied = false, decisions = 0;
const config = () => [
  { type: 'select', id: 'policy', category: 'mode', currentValue: mode,
    options: [{ value: 'auto' }, { value: 'default' }] },
  { type: 'select', id: 'engine', category: 'model', currentValue: model, options: [
    { group: 'one', name: 'One', options: [{ value: 'first', name: 'First', _meta: { input: ['text'] } }] },
    { group: 'two', name: 'Two', options: [{ value: 'second', name: 'Second', _meta: { contextWindow: 100000 } }] },
  ] },
];
const noPrompt = ['catalog', 'early', 'unverified', 'empty', 'missing', 'key', 'key-only', 'stale', 'not-exact', 'version',
  'no-image', 'drift', 'no-config-ack', 'unsafe', 'rejected-model', 'invalid', 'signed-out', 'malformed', 'legacy-drift', 'status-change',
  'coalesced', 'mode-drop', 'no-session', 'default-key', 'byok', 'no-model'];

async function handle({ id, method, params, result, error: failure }) {
  switch (method) {
    case 'initialize': {
      assert.equal(params.protocolVersion, 1);
      assert.equal(params.clientCapabilities.terminal, false);
      assert.deepEqual(params.clientCapabilities.fs, { readTextFile: false, writeTextFile: false });
      assert.deepEqual(params.clientCapabilities.session.tokenUsage, {});
      if (scenario === 'invalid') return process.stdout.write(marker + '\n');
      if (scenario === 'quit') return process.exit(0);
      if (scenario === 'stall') {
        // Do not start the cancellation test until the peer is actually reading.
        setInterval(() => {}, 1000);
        process.stdout.write('\n');
        return;
      }
      if (scenario === 'malformed') return write({ id, result: {}, error: { code: -1, message: marker } });
      if (scenario === 'catalog') write({ id, method: 'fs/read_text_file', params: {} }); // Same numeric ID, opposite direction.
      const methods = grok ? ['grok.com', 'cached_token'] : ['oauth-personal', 'gemini-api-key', 'agent-platform'];
      if (scenario === 'byok') methods.unshift('xai.api_key');
      reply(id, {
        protocolVersion: scenario === 'version' ? 2 : 1,
        authMethods: (scenario === 'key-only' ? ['xai.api_key'] : methods).map(id => ({ id })),
        agentCapabilities: { promptCapabilities: { image: !grok && scenario !== 'no-image' },
          ...(['key', 'signed-out', 'catalog'].includes(scenario) && { auth: { status: {} } }) },
        ...(grok && { _meta: { grokShell: true, defaultAuthMethodId: 'cached_token' } }),
        ...(['early', 'init-only'].includes(scenario) && { _meta: { grokShell: true, modelState: legacy, defaultAuthMethodId: 'cached_token' } }),
        ...(scenario === 'default-key' && { _meta: { defaultAuthMethodId: 'xai.api_key' } }),
      });
      break;
    }
    case 'auth/status':
      return reply(id, { state: scenario === 'signed-out' ? 'unauthenticated' : 'authenticated',
        accounts: [{ active: true, label: scenario === 'key' ? 'Gemini API key' : 'Google' }] });
    case 'authenticate':
      assert.ok(grok, 'Do not launch Google interactive authentication');
      assert.deepEqual(params, { methodId: 'cached_token', _meta: { headless: true } });
      if (scenario === 'missing') return error(id, -32000);
      authenticated = true;
      return reply(id, {});
    case 'session/new': {
      assert.notEqual(scenario, 'early');
      assert.equal(authenticated, grok);
      assert.deepEqual(params, { cwd: process.cwd(), mcpServers: [] });
      if (scenario === 'missing') return error(id, -32000);
      if (scenario === 'catalog') assert.ok(hostDenied);
      started = true;
      if (scenario === 'late-signout') {
        const ack = { jsonrpc: '2.0', id, result: { sessionId, configOptions: config() } };
        const change = { jsonrpc: '2.0', method: 'auth/status_update', params: { state: 'unauthenticated' } };
        return process.stdout.write(`${JSON.stringify(ack)}\n${JSON.stringify(change)}\n`);
      }
      if (scenario === 'no-session') return reply(id, { configOptions: config() });
      if (scenario === 'no-model' || scenario === 'init-only') return reply(id, { sessionId });
      if (scenario === 'empty') return reply(id, { sessionId, models: { availableModels: [] } });
      if (scenario === 'unsafe') return reply(id, { sessionId, models: legacy, modes: { currentModeId: 'yolo', availableModes: [{ id: 'yolo' }] } });
      if (scenario === 'legacy-mode') return reply(id, { sessionId, models: legacy, modes: { currentModeId: 'auto', availableModes: [{ id: 'default' }] } });
      return reply(id, { sessionId, ...(grok ? { models: legacy } : { configOptions: config(),
        models: { currentModelId: 'wrong', availableModels: [{ modelId: 'wrong' }] } }),
        ...(scenario === 'catalog' && { _meta: { authMethodId: 'oauth-personal' } }) });
    }
    case 'session/set_mode':
      assert.equal(scenario, 'legacy-mode');
      assert.deepEqual(params, { sessionId, modeId: 'default' });
      mode = 'default';
      return reply(id, {});
    case 'session/set_model':
      assert.ok(grok || scenario === 'legacy-mode');
      assert.deepEqual(params, { sessionId, modelId: scenario === 'init-only' ? 'first' : 'second' });
      model = params.modelId;
      if (scenario === 'init-only') mode = 'explicit';
      return reply(id, scenario === 'legacy-drift' ? { currentModelId: 'first' } : {});
    case 'session/set_config_option':
      assert.ok(!grok && started);
      assert.equal(params.sessionId, sessionId);
      if (params.configId === 'policy') {
        assert.equal(params.value, 'default');
        mode = params.value;
      } else {
        assert.equal(mode, 'default');
        assert.equal(params.configId, 'engine');
        assert.equal(params.value, 'second');
        if (scenario === 'no-config-ack') return reply(id, {});
        if (scenario === 'rejected-model') return error(id, -32602);
        if (scenario !== 'drift') model = params.value;
        if (scenario === 'status-change') write({ method: 'auth/status_update', params: { state: 'unauthenticated' } });
        if (scenario === 'mode-drop') return reply(id, { configOptions: config().slice(1) });
        if (scenario === 'coalesced') {
          const ack = { jsonrpc: '2.0', id, result: { configOptions: config() } };
          model = 'first';
          const changed = { jsonrpc: '2.0', method: 'session/update', params: { sessionId,
            update: { sessionUpdate: 'config_option_update', configOptions: config() } } };
          return process.stdout.write(`${JSON.stringify(ack)}\n${JSON.stringify(changed)}\n`);
        }
      }
      return reply(id, { configOptions: config() });
    case 'session/prompt': {
      assert.ok(started && !prompted && !noPrompt.includes(scenario));
      assert.ok(grok || mode === 'default');
      if (scenario === 'init-only') assert.equal(mode, 'explicit');
      assert.equal(model, ['same', 'init-only'].includes(scenario) ? 'first' : 'second');
      assert.equal(params.sessionId, sessionId);
      if (scenario === 'native') {
        assert.equal(params.prompt[0].type, 'text');
        assert.match(params.prompt[0].text, /Current user message:\s+Check the local fixture/);
        promptId = id;
        prompted = true;
        return ask('native');
      }
      const blocks = [{ type: 'text', text: 'history\nuser message' }];
      if (scenario === 'stream') blocks.push({ type: 'image', data: 'YWJj', mimeType: 'image/png' });
      assert.deepEqual(params.prompt, blocks);
      prompted = true;
      promptId = id;
      if (scenario === 'rpc-error') {
        process.stderr.write(marker);
        return error(id, -32603);
      }
      if (scenario === 'cancel') {
        ask('approval');
        return;
      }
      if (scenario === 'tools') {
        write({ method: 'terminal/create', params: { sessionId }, id: 'host' });
        update({ sessionUpdate: 'tool_call', ...exec, status: 'pending' });
        ask('a', { toolCallId: 'cmd' });
        ask('b', { toolCallId: 'write', name: 'edit', rawInput: { path: 'example.txt' } });
        ask('c', { ...exec, toolCallId: 'remember' }, choices.slice(0, 2));
        ask('d', exec, choices, 'another-session');
        ask('e', { ...exec, toolCallId: 'interaction_12' });
        ask('f', { toolCallId: 'reserved', name: 'settings', rawInput: { action: 'inspect' } });
        ask('g', { toolCallId: 'native', kind: 'execute', rawInput: { CommandLine: 'run', Cwd: 'work' } });
        ask('h', exec, [{ kind: 'allow_once', optionId: 'ok' }, { kind: 'allow_always', optionId: 'ok' }]);
        ask('i', { toolCallId: 'exempt', name: 'browser_control', rawInput: { url: 'example' } });
        return;
      }
      if (scenario === 'deny') return ask('deny');
      if (scenario === 'fallback') {
        const meta = params._meta;
        assert.equal(meta.promptId, meta.requestId);
        for (const prompt_id of ['task-completed-any', meta.promptId]) {
          write({ method: '_x.ai/session_notification', params: { sessionId,
            update: { sessionUpdate: 'turn_completed', prompt_id, stop_reason: prompt_id === meta.promptId ? 'end_turn' : 'error' } } });
        }
        return;
      }
      if (scenario === 'late') {
        reply(id, { stopReason: 'end_turn', _meta: { inputTokens: 1, outputTokens: 1,
          usage: { inputTokens: 25, outputTokens: 12, cachedReadTokens: 9, cacheCreationTokens: 1 } } });
        await wait(30);
        return update(text('late text'));
      }
      if (scenario === 'stream') {
        update(text('ignore'), 'unrelated');
        update({ ...text('thought'), sessionUpdate: 'agent_thought_chunk' });
        const line = Buffer.from(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: text('hé') } }) + '\n');
        const split = line.indexOf('é') + 1;
        process.stdout.write(line.subarray(0, split));
        await wait(3);
        process.stdout.write(line.subarray(split));
        update(text('llo'));
        update({ sessionUpdate: 'usage_update', used: 123, size: 100000 });
        return reply(id, { stopReason: 'max_tokens', usage: { inputTokens: 10, outputTokens: 4, cachedReadTokens: 2, cachedWriteTokens: 1 } });
      }
      if (scenario === 'usage') {
        for (let i = 0; i < 2; i++) update({ sessionUpdate: 'token_usage', usage: { inputTokens: 8, outputTokens: 3, cachedReadTokens: 2 } });
      }
      update({ sessionUpdate: 'usage_update', used: 700, size: 100000 });
      return reply(id, { stopReason: ({ refusal: 'refusal', cancelled: 'cancelled', problem: 'error' })[scenario] ?? 'end_turn' });
    }
    case 'session/cancel':
      assert.equal(params.sessionId, sessionId);
      cancelSeen = true;
      return;
    case undefined: {
      if (failure) {
        assert.equal(failure.code, -32601);
        hostDenied = true;
        return;
      }
      const outcome = result.outcome;
      if (id === 'native') {
        assert.deepEqual(outcome, { outcome: 'selected', optionId: grok ? 'no' : 'ok' });
        update({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd', status: grok ? 'failed' : 'completed' });
        update(text('Native ')); update(text(provider));
        return reply(promptId, { stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 4 } });
      }
      if (id === 'approval') {
        assert.deepEqual(outcome, { outcome: 'cancelled' });
        permissionCancelled = true;
        return reply(promptId, { stopReason: 'cancelled' });
      }
      if (id === 'deny') {
        assert.deepEqual(outcome, { outcome: 'selected', optionId: 'no' });
        return reply(promptId, { stopReason: 'end_turn' });
      }
      if (id === 'a' || id === 'b') {
        assert.deepEqual(outcome, { outcome: 'selected', optionId: id === 'a' ? 'ok' : 'no' });
        const event = { sessionUpdate: 'tool_call_update', toolCallId: id === 'a' ? 'cmd' : 'write',
          status: id === 'a' ? 'completed' : 'failed', rawOutput: id === 'a' ? 'done' : marker };
        update(event);
        update(event);
      } else if (['f', 'g', 'i'].includes(id)) assert.deepEqual(outcome, { outcome: 'selected', optionId: 'no' });
      else assert.deepEqual(outcome, { outcome: 'cancelled' });
      if (++decisions === 9) {
        assert.ok(hostDenied);
        return reply(promptId, { stopReason: 'end_turn' });
      }
      break;
    }
    default: assert.fail('Unexpected method');
  }
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const frame = JSON.parse(line);
  assert.equal(frame.jsonrpc, '2.0');
  await handle(frame);
}
if (scenario === 'cancel') assert.ok(cancelSeen && permissionCancelled);
if (noPrompt.includes(scenario)) assert.equal(prompted, false);
