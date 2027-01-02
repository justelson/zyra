import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connectClaudeCodeProvider, connectModelProvider, disconnectModelProvider, listModelProviders, readProviderConnections, refreshSavedProviderModels, registerSavedProviders } from '../src/provider-connections.mjs';
import { createZyraRuntime } from '../src/zyra-runtime.mjs';
import { createClaudeStream } from '../src/claude-code/turn.mjs';
import { limitSnapshot } from '../src/claude-code/output.mjs';
import { claudePrompt } from '../src/claude-code/context.mjs';

const root = await realpath(await mkdtemp(path.join(tmpdir(), 'zyra-claude-provider-')));
const file = path.join(root, 'providers.json');
const config = { providerConfigPath: file, authPath: path.join(root, 'auth.json'), modelsPath: path.join(root, 'models.json'),
  loadOpenAICatalog: false, loadDirectApiCatalog: false, refreshAccountUsage: false, env: {} };
const consent = { riskAcknowledged: true, signIn: true };
let commands = [], prompts = [], closed = 0, apiRequests = 0;
const profilePaths = new Set();
const originalEnv = process.env;
let status = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'max', email: 'private@example.invalid' };
const cli = { executable: process.execPath, spawn(exe, args, options) {
  assert.equal(options.shell, false);
  assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
  commands.push(args);
  profilePaths.add(options.env.CLAUDE_CONFIG_DIR);
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  queueMicrotask(() => {
    child.stdout.end(args.includes('--version') ? '2.1.358 (Claude Code)' : JSON.stringify(status));
    child.emit('close', 0);
  });
  return child;
} };
const rows = [{ value: 'default' }, { value: 'opus', displayName: 'Opus' }, { value: 'sonnet', displayName: 'Sonnet', supportedEffortLevels: ['low','high'] }];
let account = { apiProvider: 'firstParty', tokenSource: 'oauth', subscriptionType: 'max' };
let limitError = false;
const sdk = { query({ prompt, options }) {
  assert.equal(options.persistSession, false);
  assert.deepEqual(options.settingSources, []);
  assert.deepEqual(options.tools, []);
  assert.equal(options.env.ANTHROPIC_API_KEY, undefined);
  return {
    accountInfo: async () => account, supportedModels: async () => rows, close: () => { closed++; },
    async *[Symbol.asyncIterator]() {
      const message = await prompt[Symbol.asyncIterator]().next();
      prompts.push(message.value.message);
      yield { type: 'rate_limit_event', rate_limit_info: { status: limitError ? 'rejected' : 'allowed_warning', utilization: 0.86, rateLimitType: 'five_hour', resetsAt: 2_000_000_000 } };
      if (limitError) {
        yield { type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: 'private internal error' }] } };
        yield { type: 'result', subtype: 'error_during_execution', is_error: true };
        return;
      }
      yield { type: 'stream_event', event: { type: 'message_start', message: { id: 'first' } } };
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Summary' } } };
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } } };
      yield { type: 'assistant', message: { id: 'first', content: [{ type: 'text', text: 'Hello' }] } };
      yield { type: 'result', subtype: 'success', result: 'Hello', usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 4, cache_creation_input_tokens: 2 } };
    },
  };
} };
const auth = { dataRoot: root, cli };
const claudeCode = { sdk, auth, resolveCwd: () => root, requireSubscription: async ({ signal }) => {
  const { requireClaudeCodeSubscription } = await import('../src/claude-code/auth.mjs');
  return requireClaudeCodeSubscription({ ...auth, signal });
} };
const options = { file, authPath: config.authPath, claudeCode };
const user = { role: 'user', content: 'hello' };
try {
  process.env = {
    SystemRoot: originalEnv.SystemRoot ?? originalEnv.SYSTEMROOT, HOME: root, USERPROFILE: root,
    TEMP: root, TMP: root, ZYRA_DATA_ROOT: root,
  };
  await assert.rejects(connectClaudeCodeProvider({ signIn: true }, options), /acknowledge/i);
  assert.deepEqual(commands, []);
  const connection = await connectClaudeCodeProvider(consent, options);
  assert.ok(commands[0].includes('--claudeai'));
  assert.equal(connection.model, 'claude-code/sonnet');
  assert.equal(prompts.length, 0);
  const text = await readFile(file, 'utf8');
  assert.doesNotMatch(text, /private@example|apiKey|local-claude-code|oauth|\.exe|CLAUDE_CONFIG_DIR/);
  const outdated = JSON.parse(text);
  outdated['claude-code'].noticeVersion = 0;
  const previousChecks = commands.length;
  await writeFile(file, JSON.stringify(outdated));
  assert.equal((await listModelProviders(options))[0].verified, false, 'an old notice never counts as consent');
  assert.equal(commands.length, previousChecks, 'no CLI access on behalf of a stale consent');
  await writeFile(file, text);
  assert.equal((await listModelProviders(options))[0].verified, true);
  const fetch = async () => { apiRequests++; return Response.json({ data: [{ id: 'claude-sonnet-api' }] }); };
  await connectModelProvider({ provider: 'anthropic', apiKey: 'test-only' }, { ...options, fetch });
  assert.equal(apiRequests, 2);
  const runtime = await createZyraRuntime(config);
  const { modelRegistry: registry, modelRuntime, authStorage } = runtime;
  assert.equal(authStorage.get('claude-code'), undefined);
  assert.ok(registry.getAvailable().some(m => m.provider === 'anthropic'));
  assert.ok(registry.getAvailable().some(m => m.provider === 'claude-code'), 'cold startup restored saved subscription');
  registerSavedProviders(registry, file, { claudeCode, authStorage, fetch });
  const model = registry.find('claude-code', 'sonnet');
  assert.equal(model.name, 'Claude Sonnet');
  assert.deepEqual(model.zyraSupportedEfforts, ['low', 'high']);
  const send = async () => modelRuntime.streamSimple(model, { messages: [user] }, {}).result();
  const first = await send();
  assert.equal(first.stopReason, 'stop', first.errorMessage);
  assert.equal(first.content.map(block => block.text || block.thinking).join(' '), 'Summary Hello');
  assert.equal(first.usage.totalTokens, 21);
  assert.equal(first.provider, 'claude-code');
  assert.equal(prompts.length, 1);
  const limits = (await listModelProviders(options)).find(c => c.provider === 'claude-code').claudeLimits;
  assert.equal(limits[0].resetsAt, 2_000_000_000_000);
  assert.equal(limits[0].utilization, 0.86);
  assert.equal(limitSnapshot({ status: 'allowed' }).utilization, undefined);
  assert.equal(limitSnapshot({ status: 'allowed', isUsingOverage: true }).overage, true);
  assert.equal(limitSnapshot({ status: 'not_a_status' }), undefined);
  const replay = claudePrompt({ messages: [user, first, { role: 'user', content: [{ type: 'text', text: 'follow-up' }, { type: 'image', data: 'AA==', mimeType: 'image/png' }] }] });
  assert.match(JSON.stringify(replay), /Hello/);
  assert.doesNotMatch(JSON.stringify(replay), /Summary/);
  assert.equal(replay.content.at(-1).source.media_type, 'image/png');
  const withContext = claudePrompt({ messages: [user, first, { role: 'user', content: 'Actual follow-up' },
    { role: 'user', content: 'Active route/model: test' }, { role: 'user', content: 'Extra context' }] });
  assert.deepEqual(withContext.content.slice(-4).map(block => block.text),
    ['Current user message:', 'Actual follow-up', 'Active route/model: test', 'Extra context']);
  limitError = true;
  const limited = await send();
  assert.match(limited.errorMessage, /limit reached/);
  assert.doesNotMatch(JSON.stringify(limited), /private internal/);
  assert.equal(limited.errorRetryable, false);
  account.apiKeySource = 'ANTHROPIC_API_KEY';
  assert.match((await send()).errorMessage, /subscription billing/);
  delete account.apiKeySource;
  status.loggedIn = false;
  assert.equal((await listModelProviders(options)).find(c => c.provider === 'claude-code').verified, false);
  assert.equal((await send()).stopReason, 'error');
  assert.equal(prompts.length, 2);
  assert.equal(apiRequests, 2, 'no API fallback');
  status.loggedIn = true;
  rows.push({ value: 'haiku', displayName: 'Haiku' });
  await refreshSavedProviderModels({ ...options, fetch });
  assert.ok(readProviderConnections(file)['claude-code'].config.models.some(m => m.id === 'haiku'));
  assert.equal(apiRequests, 3, 'only the separate API connection used HTTP discovery');
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const stream = createClaudeStream({ checkConnection() {}, requireSubscription: async () => ({ env: {} }),
    sdk: { query({ options }) { return { accountInfo: async () => account, close() { closed++; }, async *[Symbol.asyncIterator]() {
      started.resolve(); await new Promise(resolve => options.abortController.signal.addEventListener('abort', resolve));
    } }; } } });
  const stopping = stream(model, { messages: [user] }, { signal: controller.signal });
  await started.promise;
  controller.abort();
  assert.equal((await stopping.result()).stopReason, 'aborted');
  await disconnectModelProvider('claude-code', options);
  assert.match((await send()).errorMessage, /disconnected/);
  registerSavedProviders(registry, file, { authStorage, fetch });
  assert.ok(!registry.getAvailable().some(m => m.provider === 'claude-code'));
  assert.ok(registry.getAvailable().some(m => m.provider === 'anthropic'));
  assert.equal((await listModelProviders(options))[0].provider, 'anthropic');
  assert.equal(commands.filter(args => args.includes('login')).length, 1);
  assert.ok(closed >= 5);
  // Same data home, separate Desktop channels. Check the real, non-injected
  // provider paths in addition to the mixed-store regression above.
  const preview = path.join(root, 'preview'), stable = path.join(root, 'stable');
  process.env.ZYRA_STATE_DIR = preview;
  const scoped = { claudeCode: { sdk, auth: { cli } } };
  profilePaths.clear();
  await connectClaudeCodeProvider({ ...consent, signIn: false }, scoped);
  assert.ok(!readProviderConnections()['claude-code'], 'no Claude metadata in shared providers.json');
  assert.equal((await listModelProviders(scoped))[0].provider, 'claude-code');
  process.env.ZYRA_STATE_DIR = stable;
  assert.deepEqual(await listModelProviders(scoped), [], 'a second installation cannot inherit the connection');
  await connectClaudeCodeProvider({ ...consent, signIn: false }, scoped);
  await disconnectModelProvider('claude-code', scoped);
  assert.deepEqual(await listModelProviders(scoped), []);
  process.env.ZYRA_STATE_DIR = preview;
  assert.equal((await listModelProviders(scoped))[0].verified, true);
  registerSavedProviders(registry, undefined, scoped);
  assert.ok(registry.find('claude-code', 'sonnet'), 'native cold registry reads the scoped connection');
  assert.deepEqual([...profilePaths], [preview, stable].map(dir => path.join(dir, 'claude-code')));
  console.log('Claude subscription: consent, cold registry, SDK events, history, abort, limits, stale sessions, namespace and billing isolation passed.');
} finally {
  process.env = originalEnv;
  await rm(root, { recursive: true, force: true, maxRetries: 6 });
}
