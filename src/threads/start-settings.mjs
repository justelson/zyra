import path from 'node:path';
import { normalizeZyraPermissionMode, ZYRA_PERMISSION_MODES } from '../permission-mode.mjs';

const chatPermission = mode => mode === 'edits-only' ? 'writer' : mode;
export const threadRuntimeMode = value => value === 'writer' ? 'edits-only' : normalizeZyraPermissionMode(value);

function sideChatOptions(connected, defaults) {
  const config = { ...connected, ...connected.config };
  const mode = threadRuntimeMode(config.runtimeMode) || 'approval-required';
  // Auto and Edits grant different capabilities. Neither implies the other.
  const choices = ZYRA_PERMISSION_MODES.filter(choice => choice === mode || mode === 'full-access' || choice === 'approval-required');
  const saved = threadRuntimeMode(defaults.runtimeMode);
  return {
    permissionModes: choices.map(chatPermission),
    defaults: {
      model: defaults.model || config.model || 'inherit',
      effort: defaults.thinking || config.thinking || 'medium',
      permissionMode: chatPermission(choices.includes(saved) ? saved : mode),
    },
    inheritedScopes: null,
    scopeRule: 'New chats use the project and normal chat tools. Writer means Edits only. Supervised requires approval for changes. Read-only is available only to supporting workers. Never substitute a higher mode.',
  };
}

function resolveSideChat(input, sender, connected, defaults) {
  const options = sideChatOptions(connected, defaults);
  const config = { ...connected, ...connected.config };
  const permissionMode = chatPermission(input.permissionMode ?? options.defaults.permissionMode);
  if (permissionMode === 'read-only') {
    throw new Error('The read-only mode is unavailable for independent chats. No chat was started. Use a read-only supporting worker for inspection, or ask the user before choosing Supervised.');
  }
  if (!options.permissionModes.includes(permissionMode)) throw new Error(`Thread permission mode ${permissionMode} is unavailable. Allowed: ${options.permissionModes.join(', ')}.`);
  for (const scope of [input.readScope, input.writeScope]) {
    if (scope != null && (!Array.isArray(scope) || scope.some(dir => !dir || path.relative(sender.project, path.resolve(sender.project, dir))))) {
      throw new Error('A side chat uses the project scope. Use a supporting agent for a narrower file scope.');
    }
  }
  const model = input.model === 'inherit' ? config.model : input.model || options.defaults.model;
  const sameModel = model === config.model;
  const useDefaults = model === options.defaults.model && input.model !== 'inherit';
  return {
    permissionMode, runtimeMode: threadRuntimeMode(permissionMode), model,
    thinking: input.effort ?? (useDefaults ? defaults.thinking : null) ?? (sameModel ? config.thinking : undefined),
    profile: defaults.profile || config.profile,
    webSearch: defaults.webSearch ?? config.webSearch,
    webFetch: defaults.webFetch ?? config.webFetch,
    codexServiceTier: (useDefaults ? defaults.codexServiceTier : null) ?? (sameModel ? config.codexServiceTier : undefined) ?? 'default',
  };
}

const permissionRank = { 'read-only': 0, writer: 1, 'full-access': 2 };

export function threadStartOptions(sender, connected = {}, defaults = {}) {
  if (!sender.agent && !sender.ephemeral) return sideChatOptions(connected, defaults);
  const inherited = sender.agent;
  const ceiling = inherited?.permissionMode || connected.agentPermissionMode
    || ({ 'full-access': 'full-access', 'edits-only': 'writer' }[connected.runtimeMode]) || 'read-only';
  return {
    permissionModes: Object.keys(permissionRank).filter(mode => permissionRank[mode] <= permissionRank[ceiling]),
    defaults: { model: inherited?.selectedModel || 'inherit', effort: inherited?.effort || connected.thinking || connected.config?.thinking || 'medium', permissionMode: inherited?.permissionMode || 'read-only' },
    inheritedScopes: inherited ? { readScope: inherited.readScope || [], writeScope: inherited.writeScope || [] } : null,
    scopeRule: inherited ? 'Descendants retain the parent file scopes and can choose the same or a narrower permission mode.' : 'Writing requires an explicit writeScope within this project. Permission mode cannot exceed this chat authority.',
  };
}

export function resolveThreadStartSettings(input, sender, connected, defaults = {}) {
  if (!sender.agent && !sender.ephemeral) return resolveSideChat(input, sender, connected, defaults);
  const options = threadStartOptions(sender, connected);
  const permissionMode = input.permissionMode || options.defaults.permissionMode;
  if (!options.permissionModes.includes(permissionMode)) throw new Error(`Thread permission mode ${permissionMode} is unavailable. Allowed: ${options.permissionModes.join(', ')}.`);
  const inherited = sender.agent;
  if (!inherited && permissionMode !== 'read-only' && !input.writeScope?.length) throw new Error('Choose an explicit writeScope before starting a writing thread.');
  return {
    model: input.model || options.defaults.model,
    ...(input.effort != null ? { effort: input.effort } : inherited?.effort && (!input.model || input.model === inherited.selectedModel) ? { effort: inherited.effort } : {}),
    permissionMode,
    ...(inherited ? { parentAgentRunId: inherited.agentRunId, tools: (inherited.grantedTools || inherited.tools || []).filter(tool => !['browser_control', 'computer_control'].includes(tool)), readScope: inherited.readScope, writeScope: inherited.writeScope }
      : { tools: input.tools || (permissionMode === 'read-only' ? ['read', 'grep', 'find', 'ls'] : ['read', 'grep', 'find', 'ls', 'edit', 'write']), readScope: input.readScope, writeScope: input.writeScope }),
  };
}
