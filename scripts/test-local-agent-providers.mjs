import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { connectLocalAgentProvider, disconnectModelProvider, listModelProviders, refreshSavedProviderModels, registerSavedProviders } from '../src/provider-connections.mjs';
import { createZyraRuntime } from '../src/zyra-runtime.mjs';
import { agentEnvironment } from '../src/local-agents/launch.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'zyra-local-agents-'));
const file = path.join(root, 'providers.json');
const authPath = path.join(root, 'auth.json');
const original = process.env;
process.env = { ...original, ZYRA_DATA_ROOT: root, ZYRA_STATE_DIR: path.join(root, 'test') };
const ids = ['grok-build', 'antigravity', 'muse'];
let sends = 0, more = false, installed = true;
const localAgents = {
  resolve: async () => installed ? { command: process.execPath, args: [], env: {} } : null,
  discover: async () => ({ models: [{ id: 'vendor/one', name: 'One', token: 'discard-me', input: ['text','image'] },
    ...(more ? [{ id: 'second', name: 'Two' }] : [])], currentModelId: 'vendor/one' }),
  run: async opts => {
    opts.checkConnection();
    assert.equal(opts.modelId, 'vendor/one');
    assert.ok(opts.text.includes('Previous message') && opts.text.includes('Follow up') && !opts.text.includes('private reasoning'));
    assert.deepEqual(opts.images, [{ data: 'AAAA', mimeType: 'image/png' }]);
    assert.equal(await opts.onPermission({ toolName: 'shell', input: {}, toolCallId: 't1' }), false);
    opts.onThought('Checking'); opts.onText('Hello'); opts.onText(' there');
    sends++;
    return { usage: { input: 6, output: 3, cacheRead: 4 } };
  }
};
const options = { file, authPath, localAgents };
try {
  assert.deepEqual(agentEnvironment(['/bin'], { XAI_API_KEY: 'x', META_API_KEY: 'x', GEMINI_API_KEY: 'x', NODE_OPTIONS: 'x', GOOGLE_CLOUD_PROJECT: 'x', CURSOR_API_KEY: 'x', PATH: '.' }), { PATH: '/bin' });
  for (const input of ['grok', '__proto__', 'constructor', 'muse --flag', { provider: 'muse', command: 'other' }]) {
    await assert.rejects(async () => connectLocalAgentProvider(input, options));
  }
  for (const id of ids) {
    const connection = await connectLocalAgentProvider(id, options);
    assert.equal(connection.model, `${id}/vendor/one`);
    assert.equal(connection.verified, true);
    assert.equal(connection.accountVerified, false);
  }
  assert.ok(!(await readFile(file,'utf8')).includes('discard-me'));
  assert.equal((await listModelProviders(options)).length, 3);
  const { modelRegistry: registry, modelRuntime, authStorage } = await createZyraRuntime({ providerConfigPath: file, authPath, modelsPath: path.join(root,'models.json'), agentDir: root, cwd: root });
  for (const provider of ids) {
    assert.equal(authStorage.get(provider), undefined);
    assert.ok(registry.getAvailable().some(m => m.provider === provider));
  }
  registerSavedProviders(registry, file, options);
  const messages = [{ role: 'user', content: 'Previous message' }, { role: 'assistant', content: [{type:'thinking',thinking:'private reasoning'},{type:'text',text:'Answer'}] }, {role:'user',content:[{type:'text',text:'Follow up'},{type:'image',mimeType:'image/png',data:'AAAA'}]}];
  const tools = [{ name: 'read', description: 'Read', parameters: { type: 'object' } }];
  for (const provider of ids) {
    const model = registry.find(provider,'vendor/one');
    const restricted = await modelRuntime.streamSimple(model, { messages, tools: [] }, {}).result();
    assert.match(restricted.errorMessage, /restricted session/);
    const response = modelRuntime.streamSimple(model, { messages, tools }, {});
    const events = [];
    for await (const event of response) events.push(event.type);
    const result = await response.result();
    assert.equal(result.stopReason, 'stop', result.errorMessage);
    assert.equal(result.content.at(-1).text, 'Hello there');
    assert.deepEqual(events, ['start','thinking_start','thinking_delta','thinking_end','text_start','text_delta','text_delta','text_end','done']);
    assert.equal(result.usage.totalTokens, 13);
  }
  more = true;
  await refreshSavedProviderModels(options);
  registerSavedProviders(registry, file, options);
  assert.ok(registry.find('antigravity','second'));
  const model = registry.find('grok-build','vendor/one');
  const old = () => modelRuntime.streamSimple(model, { messages, tools }, {}).result();
  await connectLocalAgentProvider('grok-build', options);
  assert.equal((await old()).stopReason, 'error');
  await disconnectModelProvider('grok-build', options);
  assert.equal((await old()).stopReason, 'error');
  assert.equal(sends, 3);
  registerSavedProviders(registry, file, options);
  assert.ok(!registry.find('grok-build','vendor/one'));
  installed = false;
  assert.ok((await listModelProviders(options)).every(c => !c.verified));
  await assert.rejects(connectLocalAgentProvider('muse', options));
  assert.equal((await listModelProviders(options)).length, 2);
  installed = true;
  process.env.ZYRA_STATE_DIR = path.join(root,'preview');
  const scoped = { localAgents, authPath };
  await connectLocalAgentProvider('muse',scoped);
  process.env.ZYRA_STATE_DIR = path.join(root,'stable');
  assert.ok(!(await listModelProviders(scoped)).some(c => c.provider === 'muse'));
  process.env.ZYRA_STATE_DIR = path.join(root,'preview');
  assert.ok((await listModelProviders(scoped)).some(c => c.provider === 'muse'));
  console.log('PASS: local agent registry, exact billing routes, refresh, native streaming, isolation and stale generation rejection');
} finally {
  process.env = original;
  await rm(root, { recursive: true, force: true });
}
