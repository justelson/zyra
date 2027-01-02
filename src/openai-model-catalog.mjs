import { refreshModelPricing } from './model-pricing/refresh.mjs';
import { getModelPricing, runtimeModelCost } from './model-pricing/index.mjs';
import { createHash } from 'node:crypto';
import { codexModePolicy } from './persistent-mode.mjs';
import { reasoningChoiceForNativeId, nativeReasoningValue } from './reasoning-choices.mjs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolveZyraAuthPath } from './zyra-auth-store.mjs';
import { writeProviderJson, withProviderStoreLock } from './provider-transactions.mjs';

const PROVIDERS = ['openai', 'openai-codex'];
const EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const TTL_MS = 15 * 60_000;
const REFRESH_TIMEOUT_MS = 25_000;
// Known-compatible floor for first use without the public release feed.
export const BUNDLED_CLIENT_VERSION = '0.177.4';
const CODEX_RELEASE = 'https://registry.npmjs.org/@openai%2fcodex/latest';
import { mediaModes } from './media-capabilities.mjs';
const manifestUrl = version => `https://chatgpt.com/backend-api/codex/models?client_version=${version}`;

function newerStableVersion(value, fallback) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(value)) return fallback;
  const current = fallback.split('.').map(Number);
  const difference = value.split('.').map((part, i) => Number(part) - current[i]).find(Boolean);
  return difference > 0 ? value : fallback;
}

async function discoverSubscription({ fetchImpl = fetch, signal }, headers, savedVersion) {
  const fallback = newerStableVersion(savedVersion, BUNDLED_CLIENT_VERSION);
  let candidate = fallback;
  let releaseStatus = 'unavailable';
  try {
    // Metadata only. Never send OpenAI headers, install a package or follow a redirect.
    const timeout = AbortSignal.timeout(2500);
    const release = await fetchImpl(CODEX_RELEASE, {
      redirect: 'error', credentials: 'omit', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (release.ok) {
      const info = await release.json();
      if (info?.name === '@openai/codex') {
        candidate = newerStableVersion(info.version, fallback);
        if (candidate === info.version) releaseStatus = 'current';
      }
    }
  } catch { signal?.throwIfAborted(); }

  async function load(clientVersion) {
    signal?.throwIfAborted();
    const body = await getJson(fetchImpl, manifestUrl(clientVersion), headers, signal);
    try { return { clientVersion, releaseStatus, models: normalizeOpenAIManifest(body, 'openai-codex') }; }
    catch (error) {
      if (error instanceof TypeError) throw new InvalidManifestError('OpenAI returned an invalid model manifest.');
      throw error;
    }
  }
  if (candidate !== fallback) {
    try { return await load(candidate); }
    catch (error) {
      signal?.throwIfAborted();
      // Retry only an incompatible version or schema, never auth, rate limits or outages.
      if (![400, 422, 426].includes(error?.status) && !(error instanceof SyntaxError)
        && !(error instanceof InvalidManifestError)) throw error;
      releaseStatus = 'incompatible';
    }
  }
  return load(fallback);
}

class InvalidManifestError extends Error {}
const digest = value => createHash('sha256').update(value).digest('hex');

function tokenIdentity(token) {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    return { account: claims['https://api.openai.com/auth']?.chatgpt_account_id, subject: claims.sub };
  } catch { return {}; }
}

async function identityFor(authStorage, provider, signal) {
  if (!authStorage?.hasAuth?.(provider)) return null;
  // Cache reads do not refresh an OAuth token. Its stable account identity
  // survives token rotation while isolating login/account replacements.
  const stored = authStorage.get?.(provider);
  const key = provider === 'openai-codex' && stored?.access
    ? stored.access : await authStorage.getApiKey(provider, { signal });
  if (!key) throw new Error(`${provider} credentials are unavailable.`);
  const identity = provider === 'openai-codex' ? tokenIdentity(key) : {};
  return { fingerprint: digest(identity.account && identity.subject ? `${identity.account}:${identity.subject}` : key) };
}

const COMPAT_FIELDS = ['supportsAdditionalTools', 'supportsToolSearch', 'supportsOpenAIGrammarTools', 'supportsStrictMode', 'supportsExplicitPromptCacheMode'];
const manifestCompat = model => Object.fromEntries(COMPAT_FIELDS.flatMap(key => {
  const snake = key.replace(/[A-Z]/g, char => `_${char.toLowerCase()}`);
  const value = model.compat?.[key] ?? model[snake];
  return typeof value === 'boolean' ? [[key, value]] : [];
}));

/** Transport support is independent of account availability and pricing. Only
 * preserve the same model's flags or documented protocol-family support. */
export function resolveOpenAITransportCompat(provider, model, existing) {
  const documentedAdditionalTools = /^gpt-(?:5\.6-(?:luna|sol|terra)|6(?:\.\d+)?-(?:astra|sol|luna))(?:-\d{4}-\d{2}-\d{2})?$/.test(model.id);
  const compat = { ...(existing?.compat ?? {}),
    ...(documentedAdditionalTools ? { supportsAdditionalTools: true, ...(provider === 'openai' ? { supportsExplicitPromptCacheMode: true } : {}) } : {}),
    ...manifestCompat(model) };
  return Object.keys(compat).length ? compat : undefined;
}

function advertisedServiceTiers(model) {
  const entries = Array.isArray(model.service_tiers) ? model.service_tiers : model.additional_speed_tiers;
  if (!Array.isArray(entries)) return [];
  const ids = entries.map(entry => typeof entry === 'string' ? entry : entry?.id);
  return [...new Set(ids.map(id => id === 'priority' ? 'fast' : id).filter(id => id === 'fast' || id === 'ultrafast'))];
}

const hasRetired = (date, now) => typeof date === 'string' && Number.isFinite(Date.parse(date)) && Date.parse(date) <= now;

export function normalizeOpenAIManifest(body, provider, now = Date.now()) {
  if (!Array.isArray(body?.models)) throw new InvalidManifestError('OpenAI returned an invalid model manifest.');
  const seen = new Set();
  return body.models.flatMap(model => {
    if (typeof model?.slug !== 'string' || !model.slug.trim() || seen.has(model.slug)) throw new InvalidManifestError('OpenAI returned an invalid model manifest.');
    seen.add(model.slug);
    if (['hide', 'none'].includes(model.visibility) || model.show_in_picker === false
      || hasRetired(model.upgrade?.retirement_at, now) || hasRetired(model.shutdown_date, now)
      || (provider === 'openai' && model.supported_in_api === false)) return [];
    const efforts = [...new Set((model.supported_reasoning_levels ?? []).map(level => reasoningChoiceForNativeId(level.effort)).filter(Boolean))];
    const tokens = value => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
    return [{ id: model.slug, provider, label: model.display_name || model.slug,
      metadataSource: 'openai-models-manifest',
      reasoningStatus: 'known',
      compat: manifestCompat(model),
      auto_compact_token_limit: tokens(model.auto_compact_token_limit),
      context_window: tokens(model.context_window),
      max_context_window: tokens(model.max_context_window),
      effective_context_window_percent: tokens(model.effective_context_window_percent),
      description: typeof model.description === 'string' ? model.description : provider,
      supportedEfforts: provider === 'openai-codex' && !codexModePolicy(model, efforts).persistentBudget
        ? efforts.filter(effort => effort !== 'variant:persistent') : efforts,
      ...(provider === 'openai-codex' ? codexModePolicy(model, efforts) : {}),
      ...(provider === 'openai-codex' ? { serviceTiers: advertisedServiceTiers(model) } : {}),
      inputModes: mediaModes(model.input_modalities, ['text','image']),
      outputModes: mediaModes(model.output_modalities),
      videoRead: model.supported_tools?.includes?.('video_read') === true,
      contextWindow: Number(model.context_window) > 0 ? Number(model.context_window) : null,
      maxTokens: Number(model.max_output_tokens) > 0 ? Number(model.max_output_tokens) : 4096,
    }];
  });
}

async function getJson(fetchImpl, url, headers, signal) {
  const requestTimeout = AbortSignal.timeout(15_000);
  const response = await fetchImpl(url, { method: 'GET', headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, requestTimeout]) : requestTimeout });
  if (!response.ok) throw Object.assign(new Error(`OpenAI model list failed (HTTP ${response.status}).`), { status: response.status });
  return response.json();
}

async function discoverModels(provider, options, savedVersion) {
  const { authStorage, signal, fetchImpl = fetch } = options;
  const key = await authStorage.getApiKey(provider, { signal });
  if (!key) throw new Error(`${provider} credentials are unavailable.`);
  const account = provider === 'openai-codex' ? tokenIdentity(key).account : null;
  const headers = { Authorization: `Bearer ${key}`, originator: 'zyra_desktop', ...(account ? { 'ChatGPT-Account-Id': account } : {}) };
  if (provider === 'openai-codex') return discoverSubscription(options, headers, savedVersion);

  // /v1/models is authoritative for API account availability. The manifest
  // supplies richer capabilities when supported; releases need no local entry.
  const body = await getJson(fetchImpl, 'https://api.openai.com/v1/models', headers, signal);
  if (!Array.isArray(body?.data) || body.data.some(m => typeof m?.id !== 'string' || !m.id.trim())) throw new Error('OpenAI returned an invalid model list.');
  let metadata = new Map();
  let excluded = new Set();
  try {
    const manifest = await getJson(fetchImpl, manifestUrl(BUNDLED_CLIENT_VERSION), headers, signal);
    metadata = new Map(normalizeOpenAIManifest(manifest, provider).map(m => [m.id, m]));
    excluded = new Set(manifest.models.filter(m => !metadata.has(m.slug)).map(m => m.slug));
  } catch (error) { if (signal?.aborted) throw error; /* API keys may not support the richer manifest. */ }
  const models = body.data.filter(model => !excluded.has(model.id) && !hasRetired(model.shutdown_date, Date.now()) && (
    metadata.has(model.id) || (/^(?:gpt-|chatgpt-|o\d|ft:(?:gpt-|o\d))/.test(model.id)
      && !/(?:embedding|realtime|audio|transcrib|tts|image)/i.test(model.id))
  )).map(model => metadata.get(model.id) ?? {
    id: model.id, provider, label: model.id, description: 'OpenAI', supportedEfforts: [], inputModes: ['text'], contextWindow: null, maxTokens: 4096,
    metadataSource: 'openai-models-api', reasoningStatus: 'unknown', context_window: null, max_context_window: null,
    auto_compact_token_limit: null, effective_context_window_percent: null,
  });
  return { models };
}

function catalogRoot(authPath) {
  const directory = dirname(authPath);
  return join(directory.endsWith('credentials') ? dirname(directory) : directory, 'model-catalog');
}

async function readAccountCache(file, identity) {
  try {
    const cached = JSON.parse(await readFile(file, 'utf8'));
    if (cached?.version === 1 && cached.fingerprint === identity.fingerprint && Array.isArray(cached.models)
      && cached.models.every(model => typeof model?.id === 'string' && Array.isArray(model.supportedEfforts) && Array.isArray(model.inputModes))) return cached;
  } catch { /* Missing/corrupt cache is rediscovered. */ }
  return null;
}

function hasCurrentCapabilities(cached) {
  return cached.clientVersion === newerStableVersion(cached.clientVersion, BUNDLED_CLIENT_VERSION)
    && cached.models.every(model => Array.isArray(model.serviceTiers)
      && (!model.supportedEfforts?.includes('variant:persistent') || model.persistentBudget));
}

const promptRefreshes = new Set();

// Use a positive, account-matched capability during one additional
// cache interval while discovery catches up. Older or unrecognized metadata
// must use normal discovery. Never infer support from a model name.
export async function readRecentCodexModel(options, modelId, requiredTier) {
  if (options.forceRefresh) return;
  const identity = await identityFor(options.authStorage, 'openai-codex', options.signal);
  if (!identity) return;
  const directory = options.catalogDirectory ?? catalogRoot(options.authPath ?? resolveZyraAuthPath(options));
  const file = join(directory, 'openai-codex.json');
  const cached = await readAccountCache(file, identity);
  if (!cached || !hasCurrentCapabilities(cached) || !Number.isSafeInteger(cached.updatedAt)) return;
  const age = Date.now() - cached.updatedAt;
  if (age < 0 || age >= 2 * TTL_MS) return;
  const model = cached.models.find(candidate => candidate.id === modelId);
  if (!model || (requiredTier && !model.serviceTiers.includes(requiredTier))) return;
  if (age >= TTL_MS && !options.cacheOnly && !offlineCatalog(options)) {
    const key = file + '\0' + identity.fingerprint;
    if (!promptRefreshes.has(key)) {
      promptRefreshes.add(key);
      void syncOpenAIModelCatalog({ ...options, codexCapabilitiesOnly: true, allowStale: true, refreshFrom: cached.updatedAt })
        .catch(() => { /* The next Send rechecks the last successful catalog. */ })
        .finally(() => promptRefreshes.delete(key));
    }
  }
  return model;
}

// A separate discovery worker can replace the catalog while a chat stays open.
// Read only the current account's local metadata. Replacing the selected entry
// must not register providers, fetch prices, or restart the running session.
export async function refreshSelectedCodexCapabilities(registry, modelId) {
  const options = registry.zyraOpenAIModelCatalogOptions;
  const entries = registry.zyraOpenAIModelCatalog?.get('openai-codex');
  if (!options || !entries) return;
  const latest = await readRecentCodexModel({ ...options, authStorage: registry.authStorage, cacheOnly: true }, modelId);
  if (!latest) return;
  const index = entries.findIndex(entry => entry.id === modelId);
  const { pricing, pricingSource, pricingFetchedAt } = entries[index] ?? {};
  const next = { ...latest, pricing, pricingSource, pricingFetchedAt };
  if (index === -1) entries.push(next);
  else entries[index] = next;
}

// Only sanitized, account-matched metadata crosses the Desktop worker boundary.
export async function readSubscriptionCatalogStatus(authStorage, directory = catalogRoot(resolveZyraAuthPath())) {
  const identity = await identityFor(authStorage, 'openai-codex');
  if (!identity) return undefined;
  const cached = await readAccountCache(join(directory, 'openai-codex.json'), identity);
  if (!cached || cached.clientVersion !== newerStableVersion(cached.clientVersion, BUNDLED_CLIENT_VERSION)
    || !Number.isSafeInteger(cached.updatedAt) || cached.updatedAt <= 0 || cached.updatedAt > Date.now()) return undefined;
  const { clientVersion, updatedAt, releaseStatus } = cached;
  return { clientVersion, updatedAt, releaseStatus: ['current', 'incompatible'].includes(releaseStatus) ? releaseStatus : 'unavailable' };
}

function offlineCatalog(options) {
  return /^(?:1|true|yes)$/i.test(String((options.env ?? process.env).ZYRA_OFFLINE ?? ''));
}

/** Zyra owns discovery/cache. Provider results replace lists, never merge built-ins. */
export async function syncOpenAIModelCatalog(options = {}) {
  if (options.cacheOnly || offlineCatalog(options)) return readOrRefreshCatalog(options);
  const controller = new AbortController();
  const requestedTimeout = Number(options.refreshTimeoutMs);
  const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0 ? Math.min(requestedTimeout, REFRESH_TIMEOUT_MS) : REFRESH_TIMEOUT_MS;
  const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new DOMException('OpenAI model catalog refresh timed out.', 'TimeoutError')), timeoutMs);
  let rejectAbort;
  const aborted = new Promise((_, reject) => { rejectAbort = () => reject(signal.reason); });
  signal.addEventListener('abort', rejectAbort, { once: true });
  try {
    signal.throwIfAborted();
    return await Promise.race([readOrRefreshCatalog({ ...options, signal }), aborted]);
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (controller.signal.aborted && options.allowStale) return readOrRefreshCatalog({ ...options, cacheOnly: true, signal: options.signal }, error);
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', rejectAbort);
  }
}

async function readOrRefreshCatalog(options, cacheFailure) {
  const authPath = options.authPath ?? resolveZyraAuthPath(options);
  const fileRoot = options.catalogDirectory ?? catalogRoot(authPath);
  const offline = offlineCatalog(options);
  // A prompt needs current account capabilities, not pricing or another provider's credentials.
  const capabilitiesOnly = options.codexCapabilitiesOnly === true;
  const pricingTask = capabilitiesOnly ? null : refreshModelPricing({ ...options, directory: fileRoot, fetchImpl: options.pricingFetchImpl ?? options.fetchImpl });
  const catalog = new Map();
  const errors = [];
  let missingCacheOnFailure = false;
  await Promise.all((capabilitiesOnly ? ['openai-codex'] : PROVIDERS).map(async provider => {
    const identity = await identityFor(options.authStorage, provider, options.signal);
    if (!identity) { catalog.set(provider, []); return; }
    const file = join(fileRoot, `${provider}.json`);
    const cached = await readAccountCache(file, identity);
    const valid = cached !== null;
    const currentCapabilities = valid && (provider !== 'openai-codex' || hasCurrentCapabilities(cached));
    if (cacheFailure && !valid) throw cacheFailure;
    if (options.cacheOnly || offline || (currentCapabilities && !options.forceRefresh && Date.now() - cached.updatedAt < TTL_MS)) {
      catalog.set(provider, valid ? cached.models : []);
      return;
    }
    try {
      const { models, clientVersion, releaseStatus } = await discoverModels(provider, options, valid ? cached.clientVersion : undefined);
      options.signal?.throwIfAborted();
      // Never publish results obtained during an account replacement.
      const currentIdentity = await identityFor(options.authStorage, provider, options.signal);
      if (currentIdentity?.fingerprint !== identity.fingerprint) throw new Error('OpenAI account changed during model discovery.');
      const published = await withProviderStoreLock(file, async () => {
        if (clientVersion) {
          const latest = await readAccountCache(file, identity);
          // An explicit refresh, deletion or account switch outranks this
          // background result, even when both use the same client version.
          if (options.refreshFrom !== undefined && latest?.updatedAt !== options.refreshFrom) return latest?.models ?? [];
          if (latest && newerStableVersion(latest.clientVersion, clientVersion) !== clientVersion) return latest.models;
        }
        options.signal?.throwIfAborted();
        await writeProviderJson(file, { version: 1, fingerprint: identity.fingerprint, updatedAt: Date.now(), clientVersion, releaseStatus, models });
        return models;
      });
      catalog.set(provider, published);
    } catch (error) {
      catalog.set(provider, valid ? cached.models : []);
      errors.push(error);
      if (!valid) missingCacheOnFailure = true;
    }
  }));
  const pricingSnapshot = await pricingTask;
  if (errors.length && (!options.allowStale || missingCacheOnFailure)) throw new Error(errors.map(error => error.message).join(' '));
  if (capabilitiesOnly) return catalog;
  for (const [provider, models] of catalog) catalog.set(provider, models.map(model => ({ ...model, pricing: getModelPricing(model.id, pricingSnapshot), pricingFetchedAt: pricingSnapshot.fetchedAt, pricingSource: pricingSnapshot.source })));
  return catalog;
}

/** Adapt Zyra metadata to the existing inference engine's transport contract. */
export async function applyOpenAIModelCatalog(registry, catalog) {
  registry.zyraOpenAIModelCatalog = catalog;
  for (const [provider, models] of catalog) {
    const existing = new Map((registry.getAll?.() ?? []).filter(model => model.provider === provider).map(model => [model.id, model]));
    registry.registerProvider(provider, { models: models.map(model => ({
      compat: resolveOpenAITransportCompat(provider, model, existing.get(model.id)),
      id: model.id, name: model.label, api: provider === 'openai' ? 'openai-responses' : 'openai-codex-responses',
      baseUrl: provider === 'openai' ? 'https://api.openai.com/v1' : 'https://chatgpt.com/backend-api',
      reasoning: model.supportedEfforts.length > 0,
      zyraSupportedEfforts: model.supportedEfforts,
      zyraModelInfo: model,
      thinkingLevelMap: Object.fromEntries(model.supportedEfforts.filter(effort => EFFORTS.has(effort) && (effort !== 'max' || !model.supportedEfforts.includes('xhigh'))).map(effort => [effort === 'max' ? 'xhigh' : effort === 'none' ? 'off' : effort, nativeReasoningValue(effort)])),
      // Unknown is retained, not fabricated as an 8k model. Extended capacity
      // requires a separate provider/runtime configuration, never a higher limit.
      input: model.inputModes, contextWindow: model.contextWindow, maxTokens: model.maxTokens,
      // The discovery API does not supply prices. Do not borrow a different model's price.
      cost: runtimeModelCost(model.id, model.pricing),
    })) });
  }
  await registry.refresh?.({ allowNetwork: false });
  // Preserve the provider's reasoning metadata even if the transport drops
  // extension fields while composing its model definitions.
  for (const model of registry.getAll?.() ?? []) {
    const metadata = catalog.get(model.provider)?.find(entry => entry.id === model.id);
    if (metadata) { model.zyraSupportedEfforts = metadata.supportedEfforts; model.zyraModelInfo = metadata; model.cost = runtimeModelCost(model.id, metadata.pricing); }
  }
}
