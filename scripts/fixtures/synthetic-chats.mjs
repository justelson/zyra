import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export async function openSyntheticChats(directory, exits) {
  if (!process.env.ZYRA_BRIDGE_TEST_NETWORK_LOG) throw new Error('Isolate the bridge environment first.');
  let server, desktop, observer;
  const log = join(directory, 'transport.jsonl');
  const events = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  const hook = new URL('./first-text-transport.mjs', import.meta.url);
  process.env.ZYRA_TEST_FIRST_TEXT_LOG = log;
  process.env.NODE_OPTIONS += ' --import ' + JSON.stringify(hook.href);
  // Exercise the online branch only behind both fixture network guards.
  process.env.ZYRA_OFFLINE = '0';
  process.env.ZYRA_MEMORY_BACKGROUND = '0';
  const stateDirectory = process.env.ZYRA_STATE_DIR;
  const project = join(directory, 'project');
  mkdirSync(project, { recursive: true });
  const key = 'fixture.' + Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture-account' } })).toString('base64url') + '.fixture';
  const authPath = join(stateDirectory, 'credentials', 'auth.json');
  writeFileSync(authPath, JSON.stringify({ 'openai-codex': {
    type: 'oauth', access: key, refresh: 'fixture-refresh', expires: Date.now() + 3600_000, accountId: 'fixture-account',
  } }));
  const catalog = join(stateDirectory, 'model-catalog');
  mkdirSync(catalog, { recursive: true });
  const { BUNDLED_CLIENT_VERSION } = await import('../../src/openai-model-catalog.mjs');
  const catalogPath = join(catalog, 'openai-codex.json');
  writeFileSync(catalogPath, JSON.stringify({
    version: 1, fingerprint: createHash('sha256').update(key).digest('hex'), clientVersion: BUNDLED_CLIENT_VERSION, updatedAt: Date.now(),
    models: ['fixture-default', 'fixture-sol'].map(id => ({ id, label: id, contextWindow: 400000, maxTokens: 32000,
      inputModes: ['text'], supportedEfforts: ['low', 'high'], serviceTiers: id === 'fixture-sol' ? ['fast', 'ultrafast'] : ['fast'] })),
  }));
  const { ZyraAgentServer } = await import('../../src/agent-server/server.mjs');
  const { ZyraAgentServerClient } = await import('../../src/agent-server/client.mjs');
  const { AgentBridgeWorker } = await import('../../src/agent-server/bridge-worker.mjs');
  const common = { root: resolve(import.meta.dirname, '../..'), stateDirectory, channel: 'first-text-' + process.pid };
  server = new ZyraAgentServer({ ...common, desktopAuthorityToken: 'fixture-proof', createWorker(options) {
    const worker = new AgentBridgeWorker(options);
    const dispose = worker.dispose.bind(worker);
    worker.dispose = (...args) => {
      if (worker.child) exits.push(once(worker.child, 'close'));
      return dispose(...args);
    };
    return worker;
  } });
  await server.start();
  const open = (clientId, extra) => new ZyraAgentServerClient({ ...common, autoStart: false, clientId, surface: 'desktop', ...extra });
  desktop = open('desktop:verified', { authorities: ['desktop-control'], authorityProof: 'fixture-proof' });
  observer = open('desktop:unverified');
  await desktop.connect();
  await observer.connect();
  return { server, desktop, observer, authPath, catalogPath, project, events, stateDirectory, common };
}
