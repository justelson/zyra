import path from 'node:path';
import { claudeStateDirectory } from '../claude-code/cli-paths.mjs';
import { readChatGptRouting } from '../chatgpt-routing-policy.mjs';

// Same freshness horizon as Desktop's provider-reported account usage.
const MAX_AGE_MS = 5 * 60_000;

function timestamp(value) {
  if (typeof value === 'number') return new Date(value).getTime();
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) return Date.parse(value);
  return NaN;
}

function windowLifetime(window, observedAt, now) {
  if (window.resetPassed === true) return 0;
  const observed = timestamp(window.observedAt ?? observedAt);
  if (!Number.isFinite(observed) || observed > now || now - observed >= MAX_AGE_MS) return 0;
  const reset = window.resetAt ?? window.resetsAt;
  const expires = reset == null ? observed + MAX_AGE_MS : Math.min(timestamp(reset), observed + MAX_AGE_MS);
  return expires > now ? expires - now : 0;
}

function chatGptDelay(usage, minimum, now) {
  if (!usage || (usage.freshness && usage.freshness !== 'recent') || usage.usageError) return 0;
  // Pool snapshots and Desktop's account-scoped provider window projection.
  // Never use checkedAt, credit balances, token counts or auxiliary limits.
  const windows = usage.windows ?? usage;
  let delay = 0;
  for (const window of [windows.primary, windows.secondary]) {
    if (!window || (window.source && window.source !== 'provider-reported')) continue;
    const remaining = window.remainingPercent ?? (Number.isFinite(window.usedPercent) ? 100 - window.usedPercent : undefined);
    if (Number.isFinite(remaining) && remaining >= 0 && remaining < minimum) {
      delay = Math.max(delay, windowLifetime(window, usage.updatedAt ?? usage.observedAt, now));
    }
  }
  return delay;
}

function claudeDelay(entry, modelId, minimum, now) {
  if (!entry?.config?.models?.some(model => model.id === modelId) || !Array.isArray(entry.claudeLimits)) return 0;
  const connected = timestamp(entry.verifiedAt);
  const family = modelId.match(/(?:^|-)(sonnet|opus|haiku|fable)(?:-|\[|$)/i)?.[1].toLowerCase();
  let delay = 0;
  for (const limit of entry.claudeLimits) {
    if (!['allowed', 'allowed_warning', 'rejected'].includes(limit?.status)) continue;
    if (!['plan', 'five_hour', 'seven_day'].includes(limit.window)
      && !(family && limit.window === `seven_day_${family}`)
      && !(limit.overage === true && ['overage', 'seven_day_overage_included'].includes(limit.window))) continue;
    // Warnings and rejections alone don't say what percentage is left.
    if (!Number.isFinite(limit.utilization) || limit.utilization > 1 || limit.utilization <= (100 - minimum) / 100) continue;
    if (timestamp(limit.observedAt) < connected) continue;
    delay = Math.max(delay, windowLifetime(limit, limit.observedAt, now));
  }
  return delay;
}

async function readClaudeConnection() {
  const { readProviderConnections } = await import('../provider-connections.mjs');
  const { hasClaudeConsent } = await import('../claude-code/provider.mjs');
  const file = path.join(claudeStateDirectory(), 'claude-code-connection.json');
  const entry = readProviderConnections(file)['claude-code'];
  return hasClaudeConsent(entry) ? entry : undefined;
}

async function readOnlyPool() {
  const { ChatGptAccountPool } = await import('../chatgpt-account-pool.mjs');
  const { ZyraCredentialStore, resolveZyraAuthPath } = await import('../zyra-auth-store.mjs');
  return new ChatGptAccountPool(new ZyraCredentialStore({ authPath: resolveZyraAuthPath() }));
}

async function chatGptUsages(pool, modelId, sessionId, signal, readRouting) {
  // A memory worker starts a new session. Peek uses acquire's real selector
  // without advancing its cursor, taking a lease or refreshing credentials.
  try {
    const candidate = await pool.peekAvailableCredential(modelId, sessionId, signal);
    if (candidate) return [candidate.pool?.usage];
  } catch (error) {
    if (error.code !== 'ZYRA_CHATGPT_POOL_UNAVAILABLE') throw error;
  }
  // Exhausted accounts are normally excluded by the selector. If there's
  // no preview, only pause when *every* allowed account reports low quota.
  const [accounts, policy] = await Promise.all([pool.list(), readRouting(pool.store.authPath)]);
  return accounts.filter(account => account.enabled && account.state !== 'needs-sign-in'
    && (policy.accountMode === 'all' || policy.accountIds.includes(account.id))).map(account => account.usage);
}

/** Cache only. A zero delay means no reliable reason to defer this exact route. */
export async function memoryQuotaDelay({ model, minimum, sessionId, signal }, sources = {}) {
  if (!(minimum > 0 && minimum <= 100) || typeof model !== 'string') return 0;
  const [provider, ...parts] = model.split('/');
  const id = parts.join('/');
  if (!id) return 0;
  const now = sources.now ?? Date.now;
  try {
    if (provider === 'claude-code') {
      const entry = await (sources.readClaudeConnection ?? readClaudeConnection)();
      return claudeDelay(entry, id, minimum, now());
    }
    if (provider === 'openai-codex') {
      const pool = sources.chatGptPool ?? await readOnlyPool();
      const usages = await chatGptUsages(pool, id, sessionId, signal, sources.readRouting ?? readChatGptRouting);
      const at = now();
      return usages.length ? Math.min(...usages.map(usage => chatGptDelay(usage, minimum, at))) : 0;
    }
  } catch {
    // A missing or unreadable observation isn't a model failure or a ban.
    signal?.throwIfAborted();
  }
  return 0;
}
