import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { withProviderStoreLock, writeProviderJson } from '../provider-transactions.mjs';
import { localAgentDefinitions, isLocalAgent, resolveLocalAgent } from './launch.mjs';
import { localAgentStream } from './turn.mjs';

async function discover(opts) {
  if (opts.provider === 'muse') return (await import('./muse.mjs')).discoverMuse(opts);
  return (await import('./acp.mjs')).discoverAcp(opts);
}
async function run(opts) {
  if (opts.provider === 'muse') return (await import('./muse.mjs')).runMuseTurn(opts);
  return (await import('./acp.mjs')).runAcpTurn(opts);
}

// Persist only catalog metadata. In particular, never serialize the CLI response,
// auth methods, credentials, a launcher, or agent-supplied transport URLs.
function catalog(provider, rows) {
  const models = new Map();
  for (const row of rows ?? []) {
    const id = row?.id;
    if (typeof id !== 'string' || !id.trim() || id.trim() !== id || id.length > 220 || /[\x00-\x1f\x7f]/.test(id)) continue;
    const contextWindow = Number.isSafeInteger(row.contextWindow) && row.contextWindow >= 4096 ? Math.min(row.contextWindow, 10_000_000) : 128_000;
    models.set(id, { id, name: String(row.name || id).replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 160),
      api: `zyra-local-${provider}`, baseUrl: `${provider}://local`, toolUse: true, reasoning: false,
      input: row.input?.includes('image') ? ['text', 'image'] : ['text'], contextWindow, maxTokens: Math.min(16384, contextWindow),
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } });
    if (models.size === 500) break;
  }
  if (!models.size) throw new Error('The agent did not report any usable models.');
  return [...models.values()];
}

export function localAgentStore(file, read, options = {}) {
  const hooks = options.localAgents ?? {};
  const resolve = hooks.resolve ?? resolveLocalAgent;
  const load = () => read(file);
  const unavailable = () => new Error('The selected agent changed. Reconnect or select a model in chat.');
  const valid = entry => entry?.version === 1 && typeof entry.connectionId === 'string' && !!entry.connectionId;
  async function put(provider, expected, entry, signal) {
    await withProviderStoreLock(file, async () => {
      signal?.throwIfAborted();
      const saved = load();
      if (saved[provider]?.connectionId !== expected) throw unavailable();
      if (entry) saved[provider] = entry;
      else delete saved[provider];
      await writeProviderJson(file, saved);
    });
  }
  async function probe(provider, signal) {
    signal?.throwIfAborted();
    const { label, command } = localAgentDefinitions[provider];
    const launch = await resolve(provider);
    if (!launch) throw new Error(`${label} was not found. Install the ${command} CLI and check your PATH.`);
    // Discovery must not load an arbitrary open project's agent configuration.
    const cwd = path.join(path.dirname(file), 'agent-discovery', provider);
    await mkdir(cwd, { recursive: true, mode: 0o700 });
    const timeout = AbortSignal.timeout(40_000);
    try {
      const result = await (hooks.discover ?? discover)({ provider, launch, cwd, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      const models = catalog(provider, result.models);
      const selected = models.find(m => m.id === result.currentModelId) ?? models[0];
      return { version: 1, label, verifiedAt: new Date().toISOString(), accountVerified: result.accountVerified === true,
        model: `${provider}/${selected.id}`, config: { models } };
    } catch {
      signal?.throwIfAborted();
      throw new Error(`${label} could not list models. Check the CLI version and sign in with your account, then try again.`);
    }
  }
  function status(provider, entry, verified) {
    return { provider, label: localAgentDefinitions[provider].label, model: entry.model, verified,
      accountVerified: verified && entry.accountVerified === true, verifiedAt: entry.verifiedAt };
  }
  function restore(registry, provider, entry) {
    if (!valid(entry)) {
      if (registry.getAll?.().some(m => m.provider === provider)) registry.unregisterProvider(provider);
      return;
    }
    const models = catalog(provider, entry.config.models);
    registry.registerProvider(provider, {
      name: localAgentDefinitions[provider].label, api: `zyra-local-${provider}`, authHeader: false,
      apiKey: 'local-agent', models, // Registry availability marker; never sent to a provider.
      streamSimple: localAgentStream(provider, {
        resolve, run: hooks.run ?? run, resolveCwd: options.harness?.resolveCwd,
        allowAgent: options.harness?.allowLocalAgent,
        onPermission: options.harness?.onPermission, onActivity: options.harness?.onActivity,
        checkConnection(model) {
          const current = load()[provider];
          if (model.provider !== provider || !valid(current) || current.connectionId !== entry.connectionId
            || !current.config.models.some(m => m.id === model.id)) throw unavailable();
        },
      }),
    });
  }
  return {
    restore,
    async describe(provider, entry) {
      return status(provider, entry, valid(entry) && !!await resolve(provider));
    },
    async connect(provider) {
      if (!isLocalAgent(provider)) throw new Error('Choose a supported local agent.');
      const expected = load()[provider]?.connectionId;
      const entry = { ...await probe(provider, options.signal), connectionId: randomUUID() };
      await put(provider, expected, entry, options.signal);
      if (options.runtime?.modelRegistry) restore(options.runtime.modelRegistry, provider, entry);
      return status(provider, entry, true);
    },
    async disconnect(provider) {
      const current = load()[provider];
      if (!current) throw unavailable();
      await put(provider, current.connectionId, null);
      options.runtime?.modelRegistry?.unregisterProvider(provider);
      return { provider };
    },
    async refresh(provider, entry, signal) {
      if (!valid(entry)) return [];
      try {
        const next = { ...await probe(provider, signal), connectionId: entry.connectionId };
        await put(provider, entry.connectionId, next, signal);
        return next.config.models;
      } catch {
        signal.throwIfAborted();
        const current = load()[provider];
        return current?.connectionId === entry.connectionId ? current.config.models : [];
      }
    },
  };
}
