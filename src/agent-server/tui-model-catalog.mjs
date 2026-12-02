// Host metadata is display/selection authority. Local credentials remain available
// for explicit auth operations, but must not filter or expand this catalog.
export function createTuiModelCatalog(localRegistry, initial = []) {
  let models = [];
  const replace = (items) => {
    if (!Array.isArray(items)) throw new Error('Invalid model catalog response from the connected host.');
    const next = items.map(modelFromInfo); // Validate everything before replacing.
    models = [...new Map(next.map(model => [`${model.provider}/${model.id}`, model])).values()];
    return [...models];
  };
  replace(initial);
  const overrides = {
    getAvailable: () => [...models],
    getAll: () => [...models],
    find: (provider, id) => models.find(model => model.provider === provider && model.id === id),
  };
  const registry = new Proxy(localRegistry, {
    get(target, key) {
      if (Object.hasOwn(overrides, key)) return overrides[key];
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { registry, replace };
}

export function modelFromInfo(info) {
  if (!info || typeof info !== 'object' || typeof info.id !== 'string') throw new Error('Invalid model catalog entry from the connected host.');
  const slash = info.id.indexOf('/');
  if (slash < 1 || slash === info.id.length - 1) throw new Error('Invalid model catalog identifier from the connected host.');
  const provider = info.id.slice(0, slash), id = info.id.slice(slash + 1);
  const supportedEfforts = Array.isArray(info.supportedEfforts) ? [...info.supportedEfforts] : [];
  return {
    provider, id, name: info.label || id,
    reasoning: supportedEfforts.some(effort => !['off', 'none'].includes(effort)),
    zyraSupportedEfforts: supportedEfforts,
    input: Array.isArray(info.inputModes) ? [...info.inputModes] : [],
    contextWindow: Number.isFinite(info.contextWindow) ? info.contextWindow : 0,
    maxTokens: Number.isFinite(info.maxTokens) ? info.maxTokens : 0,
    zyraModelInfo: { ...info },
  };
}

export function resolveTuiModel(registry, selector, info) {
  if (info?.id === selector) return modelFromInfo(info);
  const slash = String(selector).indexOf('/');
  const provider = String(selector).slice(0, slash), id = String(selector).slice(slash + 1);
  return registry.find(provider, id) || {
    provider, id, name: id, reasoning: false, contextWindow: 0,
    zyraSupportedEfforts: [], input: [],
  };
}

export function createTuiModelRefresher({ client, catalog, onUpdate }) {
  // Serialize differing operations too, so an older discovery cannot overwrite
  // the result of a newer explicit availability check.
  let pending;
  let pendingCheck;
  return function refresh({ checkAvailability = false } = {}) {
    if (pending) return pendingCheck === checkAvailability ? pending : pending.catch(() => {}).then(() => refresh({ checkAvailability }));
    pendingCheck = checkAvailability;
    pending = (async () => {
      const response = await client.request('runtime.models', { forceRefresh: true, skipAvailability: !checkAvailability }, { timeoutMs: 65_000 });
      const models = catalog.replace(response?.models);
      onUpdate?.();
      return models;
    })().catch(error => {
      throw new Error('Could not refresh the model catalog from the connected host. Check /session and retry /models refresh.', { cause: error });
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
