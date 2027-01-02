import { randomUUID } from 'node:crypto';
import { withProviderStoreLock, writeProviderJson } from '../provider-transactions.mjs';
import { connectClaudeCode, requireClaudeCodeSubscription } from './auth.mjs';
import { CLAUDE_CODE_API, CLAUDE_CODE_ID as id, CLAUDE_CODE_LABEL as label, discoverClaudeModels } from './sdk.mjs';
import { createClaudeStream } from './turn.mjs';

// This revision is written only by an explicit, acknowledged connection.
// Rotating the connection ID invalidates stale chats and in-flight usage writes.
const noticeVersion = 1;
export const hasClaudeConsent = entry => entry?.noticeVersion === noticeVersion && typeof entry.connectionId === 'string' && entry.connectionId.length > 0;
const unavailable = () => Object.assign(new Error('Claude subscription disconnected or changed. Reconnect or select a model in Providers.'), { code: 'ZYRA_CLAUDE_DISCONNECTED' });

export function claudeProviderStore(file, read, hooks = {}) {
  const load = () => read(file);
  async function update(action, signal) {
    return withProviderStoreLock(file, async () => {
      signal?.throwIfAborted();
      const saved = load();
      if (action(saved, saved[id]) !== false) await writeProviderJson(file, saved);
    });
  }
  function restore(registry, entry) {
    if (!hasClaudeConsent(entry)) {
      if (registry.getAll?.().some(model => model.provider === id)) registry.unregisterProvider(id);
      return;
    }
    const { connectionId } = entry;
    function checkConnection(model) {
      const current = load()[id];
      if (!hasClaudeConsent(current) || current.connectionId !== connectionId || !current.config.models.some(m => m.id === model.id)) throw unavailable();
    }
    async function onLimit(limit) {
      await update((_, current) => {
        if (current?.connectionId !== connectionId) return false;
        const limits = current.claudeLimits ?? [];
        if (limits.some(item => item.window === limit.window && item.observedAt > limit.observedAt)) return false;
        current.claudeLimits = [limit, ...limits.filter(item => item.window !== limit.window)].slice(0, 12);
      }).catch(() => {}); // A failed telemetry write must not retry a paid turn.
    }
    registry.registerProvider(id, {
      name: label, api: CLAUDE_CODE_API, authHeader: false,
      // The extension registry needs an in-memory marker. It never reaches the SDK.
      apiKey: 'local-claude-code',
      models: entry.config.models.map(model => ({ ...model, api: CLAUDE_CODE_API, baseUrl: 'claude-code://local' })),
      streamSimple: createClaudeStream({ ...hooks, connectionId, checkConnection, onLimit }),
    });
  }
  return {
    restore,
    async connect(input, options) {
      const { signal } = options;
      const before = load()[id]?.connectionId;
      const runtime = await connectClaudeCode(input, { ...hooks.auth, signal });
      const models = await discoverClaudeModels(runtime, { signal, sdk: hooks.sdk });
      const pick = models.find(model => model.id === 'sonnet') ?? models[0];
      const entry = { label, model: `${id}/${pick.id}`, verifiedAt: new Date().toISOString(), noticeVersion,
        connectionId: randomUUID(), config: { name: label, api: CLAUDE_CODE_API, authHeader: false, models } };
      await update((saved, current) => {
        if (current?.connectionId !== before) throw unavailable();
        saved[id] = entry;
      }, signal);
      if (options.runtime?.modelRegistry) restore(options.runtime.modelRegistry, entry);
      return { provider: id, label, model: entry.model, verified: true, verifiedAt: entry.verifiedAt };
    },
    async disconnect(options) {
      await update((saved, current) => {
        if (!current) throw unavailable();
        delete saved[id];
      });
      options.runtime?.modelRegistry?.unregisterProvider(id);
      return { provider: id };
    },
    async refresh(entry, signal) {
      if (!hasClaudeConsent(entry)) return [];
      try {
        const runtime = await requireClaudeCodeSubscription({ ...hooks.auth, signal });
        const models = await discoverClaudeModels(runtime, { signal, sdk: hooks.sdk });
        await update((_, current) => {
          if (current?.connectionId !== entry.connectionId) return false;
          current.config.models = models;
          // Only the connection's suggested model may change here, never a
          // saved chat or the user's explicit default.
          if (!models.some(model => current.model === `${id}/${model.id}`)) {
            current.model = `${id}/${(models.find(model => model.id === 'sonnet') ?? models[0]).id}`;
          }
        }, signal);
        return models;
      } catch {
        signal.throwIfAborted();
        // Do not infer that a transient discovery failure means logout.
        // The actual send still requires fresh subscription verification.
        return entry.config.models;
      }
    },
  };
}
