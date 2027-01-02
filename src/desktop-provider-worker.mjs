import { readRoleModels, saveRoleModel } from "./agents/role-model-preferences.mjs";
import { readDelegationPreferences, saveDelegationPreferences, delegationSettingsSnapshot } from "./agents/delegation-preferences.mjs";
import {
  connectClaudeCodeProvider, disconnectClaudeCodeProvider, connectLocalAgentProvider,
  connectHarnessProvider, connectModelProvider, disconnectHarnessProvider, disconnectModelProvider, listModelProviders,
} from "./provider-connections.mjs";
import { isLocalAgent, localAgentDefinitions } from "./local-agents/launch.mjs";
import { detectClaudeCode } from "./claude-code/auth.mjs";
import { CLAUDE_CODE_ID } from "./claude-code/sdk.mjs";
import { HARNESS_PROVIDER_ID, detectHarness } from "./opencode-harness.mjs";
import { parentPort } from "node:worker_threads";
import { getChatGptAccounts, updateChatGptAccounts } from './chatgpt-pool-service.mjs';
import {
  configureZyraOpenAIApiKey,
  getZyraAuthStatus,
  loginZyraAuth,
  removeZyraAuth,
  verifyZyraOpenAIApiAuth,
} from "./desktop-openai-auth.mjs";
import { waitForAutomaticBrowserCallback } from "./oauth-login-callbacks.mjs";
import {
  buildChatGptAccountStatus,
  fetchCodexResetCredits,
  resolveChatGptAccountAuth,
} from "./chatgpt-account.mjs";

if (!parentPort) throw new Error("Desktop provider worker requires a parent port.");
const activeLogins = new Map();
let claudeCodeMutation = false;
const localAgentMutations = new Set();

// Only connection metadata crosses the worker boundary, never CLI output or launch options.
function localAgentStatus(provider, entry) {
  const { model, verified, accountVerified, verifiedAt } = entry;
  if (entry.provider !== provider || typeof verified !== "boolean" || typeof model !== "string"
      || !model.startsWith(`${provider}/`) || !model.slice(provider.length + 1).trim() || model.length > 256) {
    throw new Error("Invalid local agent model information.");
  }
  return { provider, label: localAgentDefinitions[provider].label, model, verified,
    ...(typeof accountVerified === "boolean" ? { accountVerified: verified && accountVerified } : {}),
    ...(typeof verifiedAt === "string" ? { verifiedAt } : {}) };
}

async function localAgentAction(message, signal) {
  const { provider } = message;
  if (!isLocalAgent(provider) || Object.keys(message).length !== 3) throw new Error("Choose a supported local agent.");
  if (localAgentMutations.has(provider)) throw new Error("A connection action is already in progress for this agent.");
  localAgentMutations.add(provider);
  const { label } = localAgentDefinitions[provider];
  const disconnect = message.operation === "disconnectModelProvider";
  try {
    if (disconnect) {
      await disconnectModelProvider(provider);
      return { provider };
    }
    const connection = await connectLocalAgentProvider(provider, { signal });
    if (connection?.verified !== true) throw new Error();
    return localAgentStatus(provider, connection);
  } catch {
    signal?.throwIfAborted();
    throw new Error(disconnect ? `Could not disconnect ${label}.` : `Could not list ${label} models. Check that the CLI is installed and signed in, then try again.`);
  } finally {
    localAgentMutations.delete(provider);
  }
}

// The worker also accepts disconnects from other main-process callers.
async function claudeCodeAction(message, signal) {
  if (claudeCodeMutation) throw new Error("A Claude Code connection action is already in progress.");
  claudeCodeMutation = true;
  try {
    if (message.operation === "disconnectModelProvider") {
      await disconnectClaudeCodeProvider();
      return { provider: CLAUDE_CODE_ID };
    }
    const input = message.input;
    if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 2
        || !Object.hasOwn(input, "riskAcknowledged") || input.riskAcknowledged !== true
        || !Object.hasOwn(input, "signIn") || typeof input.signIn !== "boolean") {
      throw new Error("Confirm the Claude Code subscription risks and choose whether to sign in.");
    }
    const connection = await connectClaudeCodeProvider({ riskAcknowledged: true, signIn: input.signIn }, { signal });
    const { provider, label, model, verified, verifiedAt } = connection;
    if (provider !== CLAUDE_CODE_ID || typeof label !== "string" || typeof model !== "string"
        || !model.startsWith(`${CLAUDE_CODE_ID}/`) || verified !== true) {
      throw new Error("Claude Code did not confirm a verified connection.");
    }
    return { provider, label, model, verified, ...(typeof verifiedAt === "string" ? { verifiedAt } : {}) };
  } finally {
    claudeCodeMutation = false;
  }
}

function messageFor(error) {
  return error instanceof Error && error.message.trim()
    ? error.message
    : "Provider connection action failed.";
}

async function execute(message, signal) {
  switch (message.operation) {
    case 'getChatGptAccounts': {
      const pool = await getChatGptAccounts(message.options);
      if (pool.accounts.length) {
        try {
          const { readSubscriptionCatalogStatus } = await import('./openai-model-catalog.mjs');
          const { createZyraCredentialAuthReader } = await import('./zyra-auth-store.mjs');
          pool.catalog = await readSubscriptionCatalogStatus(await createZyraCredentialAuthReader());
        } catch { /* Optional local diagnostics must not block account management. */ }
      }
      return pool;
    }
    case 'updateChatGptAccounts': return updateChatGptAccounts(message.input);
    case "readDelegationPreferences": return delegationSettingsSnapshot(readDelegationPreferences());
    case "saveDelegationPreferences": return delegationSettingsSnapshot(await saveDelegationPreferences(message.input));
    case "readRoleModels": return readRoleModels();
    case "saveRoleModel": return saveRoleModel(message.input);
    case "disconnectModelProvider":
      if (isLocalAgent(message.provider)) return localAgentAction(message);
      if (message.provider === CLAUDE_CODE_ID) return claudeCodeAction(message);
      return message.provider === HARNESS_PROVIDER_ID ? disconnectHarnessProvider() : disconnectModelProvider(message.provider);
    case "connectLocalAgent": return localAgentAction(message, signal);
    case "connectClaudeCode": return claudeCodeAction(message, signal);
    case "detectClaudeCode": {
      const { installed, version, signedIn, plan } = await detectClaudeCode();
      if (typeof installed !== "boolean" || typeof signedIn !== "boolean") throw new Error("Invalid Claude Code status.");
      return { installed, signedIn, ...(typeof version === "string" ? { version } : {}), ...(typeof plan === "string" ? { plan } : {}) };
    }
    case "connectModelProvider": return connectModelProvider(message.input);
    case "connectHarness": return connectHarnessProvider(message.input ?? {});
    case "detectHarness": return { detected: await detectHarness() };
    case "listModelProviders": return (await listModelProviders()).map(entry =>
      isLocalAgent(entry.provider) ? localAgentStatus(entry.provider, entry) : entry);
    case "warm":
      await Promise.all([
        getZyraAuthStatus("openai-codex"),
        getZyraAuthStatus("openai"),
      ]);
      return null;
    case "buildChatGptAccountStatus":
      return buildChatGptAccountStatus(message.provider, message.options);
    case "resolveChatGptAccountAuth":
      return resolveChatGptAccountAuth();
    case "fetchCodexResetCredits":
      return fetchCodexResetCredits(message.options);
    case "getZyraAuthStatus":
      return getZyraAuthStatus(message.provider);
    case "loginZyraAuth":
      return loginZyraAuth(message.provider, {
        signInMethod: message.signInMethod,
        accountId: message.accountId,
        signal,
        onAuth: (info) => parentPort.postMessage({ type: "auth", id: message.id, info }),
        onDeviceCode: (info) => parentPort.postMessage({ type: "deviceCode", id: message.id, info }),
        onProgress: (progress) => parentPort.postMessage({ type: "progress", id: message.id, progress }),
        onSelect: async (prompt) => {
          const choices = Array.isArray(prompt?.options) ? prompt.options : [];
          const preferred = message.signInMethod === "device-code"
            ? choices.find((choice) => /device/i.test(`${choice?.id || ""} ${choice?.label || ""}`))
            : choices.find((choice) => /browser/i.test(`${choice?.id || ""} ${choice?.label || ""}`));
          if (!preferred?.id) throw new Error(message.signInMethod === "device-code" ? "Device-code sign-in is unavailable in this provider runtime." : "Browser sign-in is unavailable in this provider runtime.");
          return preferred.id;
        },
        onPrompt: waitForAutomaticBrowserCallback,
      });
    case "configureZyraOpenAIApiKey":
      return configureZyraOpenAIApiKey(message.apiKey);
    case "verifyZyraOpenAIApiAuth":
      return verifyZyraOpenAIApiAuth();
    case "removeZyraAuth":
      return removeZyraAuth(message.method);
    default:
      throw new Error("Unsupported Desktop provider operation.");
  }
}

parentPort.on("message", async (message) => {
  if (!message || typeof message !== "object") return;
  if (message.operation === "cancelRequest") {
    const login = activeLogins.get(message.targetId);
    if (login) {
      const oauth = login.operation === "loginZyraAuth";
      const error = new Error(oauth ? "ChatGPT sign-in was cancelled." : login.operation === "connectClaudeCode"
        ? "Claude Code authentication was cancelled." : "Local agent connection was cancelled.");
      if (!oauth) error.name = "AbortError";
      error.code = oauth ? "ZYRA_OAUTH_CANCELLED" : "ABORT_ERR";
      login.controller.abort(error);
    }
    return;
  }
  if (!Number.isSafeInteger(message.id) || activeLogins.has(message.id)) return;
  const cli = message.operation === "connectClaudeCode" || message.operation === "connectLocalAgent";
  const controller = cli || message.operation === "loginZyraAuth" ? new AbortController() : null;
  if (controller) activeLogins.set(message.id, { controller, operation: message.operation });
  try {
    const result = await execute(message, controller?.signal);
    if (cli) controller.signal.throwIfAborted();
    parentPort.postMessage({ type: "result", id: message.id, result });
  } catch (error) {
    const failure = cli && controller.signal.aborted ? controller.signal.reason : error;
    parentPort.postMessage({ type: "error", id: message.id, error: messageFor(failure), code: failure?.code });
  } finally {
    if (controller) activeLogins.delete(message.id);
  }
});
