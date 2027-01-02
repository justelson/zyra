// Exercise the actual Agent SDK and unmodified packaged Claude Code binary.
// The only upstream is a loopback Messages fixture in an empty home. The
// subscription assertion is simulated explicitly, never via a real sign-in.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { Agent } from '../src/runtime/agent/src/agent.js';
import { bundledClaudeExecutable, claudeEnvironment, claudeSearchPaths } from '../src/claude-code/cli-paths.mjs';
import { createClaudeStream } from '../src/claude-code/turn.mjs';
import { discoverClaudeModels } from '../src/claude-code/sdk.mjs';

const cwd = await mkdtemp(path.join(tmpdir(), 'zyra-claude-sdk-'));
const requests = [];
const api = createServer(async (req, res) => {
  let raw = '';
  for await (const part of req) raw += part;
  if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
    res.writeHead(404).end(); return;
  }
  const body = JSON.parse(raw);
  requests.push(body);
  const first = requests.length === 1;
  const toolStep = requests.length <= 2;
  const usage = { input_tokens: 21, output_tokens: 9, cache_read_input_tokens: 3, cache_creation_input_tokens: 2 };
  const message = { id: `msg_${requests.length}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
  res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': message.id });
  const event = (type, payload) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`);
  event('message_start', { message });
  event('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
  for (const text of first ? ['Checking ', 'now.'] : toolStep ? ['Retrying.'] : ['Fixture ', 'complete.']) event('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
  event('content_block_stop', { index: 0 });
  if (toolStep) {
    event('content_block_start', { index: 1, content_block: { type: 'tool_use', id: first ? 'toolu_fixture' : 'toolu_allowed', name: 'mcp__zyra__inspect_item', input: {} } });
    event('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ item: first ? 'sample' : 'allowed' }) } });
    event('content_block_stop', { index: 1 });
  }
  event('message_delta', { delta: { stop_reason: toolStep ? 'tool_use' : 'end_turn', stop_sequence: null }, usage });
  event('message_stop', {});
  res.end();
});
const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 45_000);
const turns = new Map();
try {
  api.listen(0, '127.0.0.1'); await once(api, 'listening');
  const executable = await bundledClaudeExecutable();
  assert.ok(executable, 'Install the optional native Claude Agent SDK binary for this platform.');
  const env = { ...claudeEnvironment((await claudeSearchPaths(process.env.PATH)).directories, cwd),
    HOME: cwd, USERPROFILE: cwd, APPDATA: cwd, LOCALAPPDATA: cwd, XDG_CONFIG_HOME: cwd,
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.address().port}`, ANTHROPIC_API_KEY: randomUUID(),
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', DISABLE_TELEMETRY: '1' };
  // Verify the CLI contract without initiating authentication or using any
  // account. The synthetic key is only for the loopback SDK transport below.
  const help = await promisify(execFile)(executable, ['--setting-sources', '', 'auth', 'login', '--help'], { env, cwd, timeout: 10000, windowsHide: true });
  assert.ok(help.stdout.includes('--claudeai'), 'The pinned official CLI must support Claude.ai sign-in.');
  const runtime = { executable, env };
  const signal = controller.signal;
  await assert.rejects(discoverClaudeModels(runtime, { signal }), /could not confirm/);
  assert.equal(requests.length, 0, 'A real non-subscription session must be rejected before inference.');
  const sdk = { query(args) {
    const session = query(args);
    const account = session.accountInfo.bind(session);
    session.accountInfo = async () => { await account(); return { apiProvider: 'firstParty', subscriptionType: 'pro', tokenSource: 'oauth' }; };
    return session;
  } };
  const models = await discoverClaudeModels(runtime, { sdk, signal });
  const model = models.find(row => row.id === 'sonnet');
  assert.ok(model);
  assert.equal(requests.length, 0, 'SDK discovery did not send a prompt.');
  const stream = createClaudeStream({ turns, sdk, requireSubscription: async () => runtime, resolveCwd: () => cwd, checkConnection() {} });
  const context = { systemPrompt: 'Local test.', messages: [{ role: 'user', content: 'Check sample item.' }],
    tools: [{ name: 'inspect_item', description: 'Inspect an item', parameters: { type: 'object', properties: { item: { type: 'string' } }, required: ['item'] } }] };
  const events = [], approvals = [];
  let executions = 0;
  const agent = new Agent({ initialState: { model: { ...model, provider: 'claude-code' }, systemPrompt: context.systemPrompt,
    tools: [{ ...context.tools[0], execute: async (_, input) => {
      executions++;
      assert.equal(input.item, 'allowed');
      return { content: [{ type: 'text', text: 'Approved fixture result' }], details: {} };
    } }] },
    streamFn: stream, beforeToolCall: async ({ toolCall }) => {
      approvals.push({ name: toolCall.name, requestCount: requests.length });
      return toolCall.arguments.item === 'allowed' ? undefined : { block: true, reason: 'User denied action' };
    } });
  signal.addEventListener('abort', () => agent.abort(), { once: true });
  agent.subscribe(event => events.push(event));
  await agent.prompt(context.messages[0].content);
  const [first, retry, second] = agent.state.messages.filter(message => message.role === 'assistant');
  assert.equal(first.errorMessage, undefined);
  assert.deepEqual(approvals, [1, 2].map(requestCount => ({ name: 'inspect_item', requestCount })));
  assert.equal(executions, 1);
  assert.equal(retry.stopReason, 'toolUse');
  assert.equal(agent.state.messages.filter(m => m.role === 'toolResult' && m.isError).length, 1);
  assert.equal(events.filter(e => e.assistantMessageEvent?.type === 'text_delta').map(e => e.assistantMessageEvent.delta).join(''), 'Checking now.Retrying.Fixture complete.');
  // The SDK reserves a non-callable placeholder when deferred loading is active.
  const active = requests[0]?.tools?.filter(tool => tool.name !== 'DeferredToolPlaceholder');
  assert.deepEqual(active.map(tool => tool.name), ['mcp__zyra__inspect_item']);
  assert.equal(first.stopReason, 'toolUse');
  assert.equal(first.content[0].text, 'Checking now.');
  const call = first.content.at(-1);
  assert.equal(call.name, 'inspect_item');
  assert.deepEqual(call.arguments, { item: 'sample' });
  assert.equal(second.errorMessage, undefined);
  assert.equal(second.stopReason, 'stop');
  assert.equal(second.content[0].text, 'Fixture complete.');
  assert.ok(second.usage.output > 0);
  assert.equal(turns.size, 0);
  assert.equal(requests.length, 3);
  const approved = requests[2].messages.flatMap(m => m.content).find(p => p.tool_use_id === 'toolu_allowed');
  assert.ok(approved && !approved.is_error);
  assert.match(JSON.stringify(approved.content), /Approved fixture result/);
  const response = requests[1].messages.flatMap(m => m.content).find(p => p.type === 'tool_result');
  assert.equal(response.tool_use_id, 'toolu_fixture');
  assert.equal(response.is_error, true);
  assert.match(JSON.stringify(response.content), /User denied action/);
  console.log('Agent SDK + official Claude Code: offline model discovery, billing rejection, streaming, MCP denial and approval, usage and settlement passed.');
} finally {
  clearTimeout(timer);
  controller.abort();
  for (const turn of turns.values()) turn.close();
  api.closeAllConnections(); api.close();
  await rm(cwd, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
