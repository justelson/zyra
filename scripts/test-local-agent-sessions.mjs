// Real Zyra session, permission gate, catalog and transports. Only the CLI executable
// is substituted, with a strict child-process peer. No accounts or remote I/O.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isolateBridgeEnvironment } from './fixtures/agent-server-bridge-env.mjs';

const root = await mkdtemp(join(tmpdir(), 'zyra-native-peers-'));
const isolation = isolateBridgeEnvironment(root);
const project = join(root, 'project');
const models = { 'grok-build': 'second', antigravity: 'second', muse: 'muse-spark-1.3' };
const launches = [];
const localAgents = {
  async resolve(provider, cwd) {
    const muse = provider === 'muse';
    const fixture = fileURLToPath(new URL(`./fixtures/${muse ? 'muse-serve' : 'acp-agent'}.mjs`, import.meta.url));
    const scenario = cwd ? 'native' : muse ? 'discover' : 'catalog';
    if (cwd) assert.equal(cwd, project);
    launches.push([provider, scenario]);
    return { command: process.execPath, args: [fixture, scenario, ...(muse ? [] : [provider])],
      env: { FIXTURE_ONLY: '1', ACP_FIXTURE: 'only', ...(process.platform === 'win32' && { SystemRoot: process.env.SystemRoot }) } };
  },
};
try {
  await mkdir(project, { recursive: true });
  const sdk = await import('../src/zyra-sdk.mjs');
  const { connectLocalAgentProvider, registerSavedProviders, disconnectModelProvider } = await import('../src/provider-connections.mjs');
  for (const provider of Object.keys(models)) {
    const connection = await connectLocalAgentProvider(provider, { localAgents });
    assert.equal(connection.accountVerified, true);
  }
  // A similarly named endpoint or an incomplete selector cannot claim a CLI route.
  const tui = { surface: 'tui-client', agentServer: { refreshModels: async () => {} }, session: {
    modelRegistry: { getAvailable: () => [{ provider: 'other', id: 'muse/second' }, { provider: 'muse', id: 'second-plus' }] },
    setModel: async () => assert.fail('Wrong model route'),
  } };
  await assert.rejects(sdk.setModel(tui, 'muse/second'), /not in the connected host catalog/);
  const catalog = await sdk.listAvailableModels({ skipAvailability: true });
  for (const [provider, id] of Object.entries(models)) {
    const model = `${provider}/${id}`;
    assert.ok(catalog.some(entry => entry.id === model), `picker: ${model}`);
    const activity = [], permissions = [], deltas = [];
    const runtime = await sdk.createZyraSession({ project, model, noSession: true, memoryEnabled: false, skipMemoryStartup: true,
      persistStartupPreferences: false, skipModelAvailability: true, surface: 'agent-server',
      permissionRequest: async request => { permissions.push(request); return provider === 'grok-build' ? 'decline' : 'acceptOnce'; },
      harnessToolActivity: event => activity.push(event), getPermissionMode: () => 'approval-required' });
    try {
      const { session } = runtime;
      assert.equal(`${session.model.provider}/${session.model.id}`, model);
      registerSavedProviders(session.modelRegistry, undefined, { localAgents, harness: runtime.harnessHooks });
      session.subscribe(event => {
        if (event.assistantMessageEvent?.type === 'text_delta') deltas.push(event.assistantMessageEvent.delta);
      });
      await sdk.runZyraPrompt(runtime, 'Check the local fixture');
      const last = session.messages.findLast(message => message.role === 'assistant');
      assert.equal(last?.stopReason, 'stop', last?.errorMessage);
      assert.equal(last.provider, provider);
      assert.equal(last.model, id);
      assert.equal(deltas.join(''), `Native ${provider}`);
      assert.ok(last.usage.totalTokens > 0);
      if (provider !== 'muse') {
        assert.deepEqual(permissions.map(p => p.command), ['example']);
        assert.deepEqual(activity.map(event => event.type), ['tool_execution_start', 'tool_execution_end']);
        assert.equal(activity[1].isError, provider === 'grok-build');
      }
      await assert.rejects(sdk.setModel(runtime, model.slice(0, -1), { skipAvailabilityCheck: true }), /not found/);
      await assert.rejects(sdk.setModel(runtime, `${provider}/${id.toUpperCase()}`), /not found/);
      assert.equal(`${session.model.provider}/${session.model.id}`, model);
      registerSavedProviders(session.modelRegistry, undefined, { localAgents, harness: runtime.harnessHooks });
      await disconnectModelProvider(provider);
      await session.prompt('Must not send');
      assert.equal(session.messages.findLast(message => message.role === 'assistant')?.stopReason, 'error');
      assert.equal(launches.filter(([id, scenario]) => id === provider && scenario === 'native').length, 1);
    } finally {
      // Fleet flushes its snapshot asynchronously; finish before removing the isolated project.
      await runtime.fleet?.dispose();
      await runtime.session.dispose();
    }
  }
  isolation.assertOffline();
  console.log('PASS: native Zyra sessions → exact model → ACP/MSP subprocess → permission gate, stream, usage and disconnected turn');
} finally {
  isolation.restore();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
}
