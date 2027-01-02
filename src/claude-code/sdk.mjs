// Claude Code owns authentication, model selection and inference. Never pass a
// Zyra credential or prompt to a discovery request, or to an API-key session.
import { isSubscriptionPlan } from './plans.mjs';

export const CLAUDE_CODE_ID = 'claude-code';
export const CLAUDE_CODE_LABEL = 'Claude subscription';
export const CLAUDE_CODE_API = 'zyra-claude-code';
const efforts = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export function claudeModels(rows) {
  const models = new Map();
  for (const row of rows ?? []) {
    const id = row.value;
    if (typeof id !== 'string' || !/^(?:sonnet|opus|haiku|fable|claude-[a-z0-9.-]+)(?:\[1m\])?$/i.test(id)) continue;
    const label = String(row.displayName || id).trim();
    const supported = (row.supportedEffortLevels ?? []).filter(level => efforts.has(level));
    models.set(id, {
      id, name: /^claude\b/i.test(label) ? label : `Claude ${label}`,
      api: CLAUDE_CODE_API, baseUrl: 'claude-code://local', toolUse: true, input: ['text', 'image'],
      reasoning: supported.length > 0, zyraSupportedEfforts: supported,
      // Conservative planning budget; the SDK does not report account context size.
      contextWindow: id.endsWith('[1m]') ? 1_000_000 : 200_000, maxTokens: 16_384,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
  }
  if (!models.size) throw new Error('Claude Code returned no selectable models. Check your plan and update Claude Code.');
  return [...models.values()];
}

export function sdkOptions(runtime, controller, cwd) {
  return {
    pathToClaudeCodeExecutable: runtime.executable, env: runtime.env, cwd,
    abortController: controller, persistSession: false, settingSources: [],
    tools: [], skills: [], strictMcpConfig: true, permissionMode: 'dontAsk',
  };
}

// An async input keeps stdin open during control requests. Only release the
// user's message after checking the account selected by the running binary.
export function createInput() {
  const ready = Promise.withResolvers();
  const closed = Promise.withResolvers();
  return {
    async *[Symbol.asyncIterator]() {
      const message = await ready.promise;
      if (message) yield { type: 'user', message, parent_tool_use_id: null };
      await closed.promise;
    },
    submit: message => ready.resolve(message),
    close() { ready.resolve(null); closed.resolve(); },
  };
}

export async function checkSdkAccount(query) {
  const account = await query.accountInfo();
  if (account.apiProvider !== 'firstParty' || (account.apiKeySource && account.apiKeySource !== 'none')
    || (account.tokenSource && !['oauth', 'claude.ai'].includes(account.tokenSource))
    || !isSubscriptionPlan(account.subscriptionType)) {
    throw new Error('Claude Code did not confirm subscription billing. Reconnect in Providers. No API key was used.');
  }
}

export async function discoverClaudeModels(runtime, { signal, sdk, cwd } = {}) {
  const { query } = sdk ?? await import('@anthropic-ai/claude-agent-sdk');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const prompt = createInput();
  let session;
  try {
    signal?.throwIfAborted();
    session = query({ prompt, options: sdkOptions(runtime, controller, cwd ?? runtime.env.CLAUDE_CONFIG_DIR) });
    await checkSdkAccount(session);
    const rows = await session.supportedModels();
    signal?.throwIfAborted();
    return claudeModels(rows);
  } catch {
    signal?.throwIfAborted();
    throw new Error('Claude Code could not confirm your subscription and model list. Check your sign-in and Claude Code version.');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
    prompt.close();
    session?.close();
  }
}
