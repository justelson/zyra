import path from 'node:path';
import { createHash } from 'node:crypto';
import { newChatDefaults } from './composer-defaults.mjs';
import { resolveThreadStartSettings, threadRuntimeMode } from '../threads/start-settings.mjs';

const label = mode => ({
  'approval-required': 'Supervised', 'auto-review': 'Auto review',
  'edits-only': 'Edits only', 'full-access': 'Full access',
})[mode];
const currentMode = session => session.connectedResult?.config?.runtimeMode || session.connectedResult?.runtimeMode;
const inProject = (chat, project) => chat?.project && !path.relative(chat.project, project);
const client = () => ({ clientId: 'side-chat', surface: 'agent', attachedSessionIds: new Set() });

export function isIndependentChat(chat) {
  // Older transcripts below agent-runs are still owned by a scoped fleet.
  return chat?.agentConversationKind === 'thread' && !!chat.agentCreatedBy && !chat.agentThread && !chat.agentRunId;
}

function assertSource(source, epoch, turn, mode) {
  source.server.assertWorkAdmission();
  if (source.disposed || source.revocationPromise || source.userInputContinuationEpoch !== epoch
    || source.activeRequestContext?.turnId !== turn || currentMode(source) !== mode) {
    throw new Error('The originating chat changed or stopped. Check the target chat before retrying.');
  }
}

function connectOptions(source, sender) {
  return {
    ...source.chatEnvironment, project: sender.project, cwd: source.connectedResult.cwd || sender.project,
    purpose: 'side-chat', memoryEnabled: source.memoryCanRead === true, memoryContribute: false,
  };
}

function describe(session) {
  const config = session?.connectedResult?.config || session?.connectedResult || {};
  return { model: config.model, effort: config.thinking, permissionMode: config.runtimeMode === 'edits-only' ? 'writer' : config.runtimeMode,
    runtimeMode: config.runtimeMode, codexServiceTier: config.codexServiceTier };
}

export function chatPermissionLimit(chat, connected) {
  if (chat?.agentThread || chat?.agentRunId || connected?.agentRunId) return 'worker';
  const tools = connected?.activeToolNames;
  if (!Array.isArray(tools)) return;
  const shell = tools.includes('bash');
  const files = tools.includes('edit') && tools.includes('write');
  if (!shell && !files) return 'shell-and-files';
  if (!shell) return 'shell';
  if (!files) return 'files';
}

function checkCapabilities(connected, requested, mode) {
  const available = connected.activeToolNames;
  const required = [...new Set([...(requested || []), ...(mode === 'full-access' ? ['bash', 'edit', 'write'] : [])])];
  if (!required.length) return;
  const missing = required.filter(tool => !available?.includes(tool));
  if (missing.length) throw new Error('This project or model does not provide ' + missing.join(', ') + '. Check the tool policy in the target chat or choose a model with those tools.');
}

// This is a normal root session with creation metadata. Its lifetime, prompt
// queue, approvals, model and cancellation are all owned by that session.
export async function startSideChat(server, source, sender, input, operationId, fingerprint) {
  const epoch = source.userInputContinuationEpoch;
  const turn = source.activeRequestContext?.turnId;
  const mode = currentMode(source);
  const key = 'side-' + operationId;
  const configurationKey = key + '-' + createHash('sha256').update(fingerprint).digest('hex');
  const existing = server.catalog.resolveAlias(key);
  if (existing !== key) {
    const chat = await server.catalog.find(existing, { project: sender.project });
    if (!isIndependentChat(chat) || chat.agentCreatedBy !== source.sessionKey || !inProject(chat, sender.project)
      || server.catalog.resolveAlias(configurationKey) !== existing) {
      throw new Error('The creation receipt is unavailable or was used with different settings. Check the chat list.');
    }
    const active = server.sessions.get(existing);
    const saved = !active && await server.savedComposerConfiguration(chat);
    return { threadId: existing, status: server.sessionPresence(existing)?.state || 'detached',
      configuration: describe(active || { connectedResult: saved }), duplicate: true };
  }

  const settings = resolveThreadStartSettings(input, sender, source.connectedResult, newChatDefaults(server.paths.stateDirectory));
  if (settings.model === 'inherit' || !settings.model) throw new Error('Choose a connected model before starting another chat.');
  const model = source.connectedResult.availableModels?.find(entry => entry.id === settings.model)
    || (source.connectedResult.modelInfo?.id === settings.model ? source.connectedResult.modelInfo : null);
  if (!model && settings.model !== source.connectedResult.model) throw new Error('No authenticated compatible model found. Refresh the model list and choose again.');
  if (input.effort && input.effort !== 'default' && model?.supportedEfforts?.length && !model.supportedEfforts.includes(input.effort)) {
    throw new Error('Thinking effort ' + input.effort + ' is unavailable for this model.');
  }
  // A different model can expose a different tool set. The target's own
  // connected tools are authoritative before the brief leaves this process.
  if (settings.model === (source.connectedResult.config?.model || source.connectedResult.model)) {
    checkCapabilities(source.connectedResult, input.tools, settings.runtimeMode);
  }
  const title = String(input.label || 'Side chat').trim().slice(0, 120) || 'Side chat';
  const actor = client();
  const attached = await server.attachSession(actor, {
    ...connectOptions(source, sender), ...settings, localThreadId: key, persistNewSession: true,
  });
  const id = attached.sessionKey;
  const target = server.requireSession(id);
  try {
    await server.catalog.updateChat(id, { project: sender.project, cwd: target.connectedResult.cwd,
      title, agentCreatedBy: source.sessionKey, agentConversationKind: 'thread' });
    server.catalog.recordAttachment({ canonicalChatId: id, aliases: [configurationKey] });
    target.connectedResult.sessionName = title;
    assertSource(source, epoch, turn, mode);
    if (currentMode(target) !== settings.runtimeMode || target.connectedResult.model !== settings.model) {
      throw new Error('The new chat could not confirm the requested model and permission mode. Review its controls before sending.');
    }
    checkCapabilities(target.connectedResult, input.tools, settings.runtimeMode);
    const { agent, ephemeral, ...identity } = sender;
    const receipt = server.threads.mailbox.enqueue({ ...identity, origin: 'delegation', taskLabel: title }, { ...input, threadId: id });
    server.broadcastCatalogChanged({ canonicalChatId: id, agentThread: true });
    await server.threads.pump();
    return { threadId: id, messageId: receipt.messageId, status: receipt.status, configuration: describe(target) };
  } finally {
    target.detach(actor);
  }
}

// Only the originating conversation can ask, and only an explicit, single
// human decision can change the other chat. A peer message conveys no grant.
export async function configureSideChat(server, source, sender, input) {
  if (sender.agent || sender.ephemeral || !input.dedupeKey) throw new Error('Only the originating chat can request a permission change.');
  if (input.permissionMode === 'read-only') {
    throw new Error('Read-only is for supporting workers. The chat was left unchanged. Ask the user before choosing Supervised for approval on changes.');
  }
  const id = server.catalog.resolveAlias(input.threadId);
  const mode = threadRuntimeMode(input.permissionMode);
  const sourceMode = currentMode(source);
  const epoch = source.userInputContinuationEpoch;
  const turn = source.activeRequestContext?.turnId;
  if (!mode || !label(mode) || !id || id === source.sessionKey) throw new Error('Choose another chat and a supported permission mode.');
  const readTarget = async () => {
    const chat = await server.catalog.find(id, { project: sender.project });
    if (!isIndependentChat(chat) || chat.agentCreatedBy !== source.sessionKey || chat.canonicalChatId !== id || !inProject(chat, sender.project)) {
      throw new Error('Choose an independent chat started here in this project. Change other chats from their own permission controls.');
    }
    return chat;
  };
  const chat = await readTarget();
  const actor = client();
  let target = server.sessions.get(id);
  if (!target) {
    if (path.relative(chat.cwd || chat.project, source.connectedResult.cwd || sender.project)) {
      throw new Error('Working folders differ. Open the target chat to apply its own project policy.');
    }
    const saved = await server.savedComposerConfiguration(chat);
    if (!saved) throw new Error('Open the target chat to verify its current permission mode.');
    const attached = await server.attachSession(actor, { ...connectOptions(source, sender), ...saved, session: id });
    target = server.requireSession(attached.sessionKey);
  }
  try {
    if (target.sessionKey !== id || target.parentOwner || target.disposed || target.revocationPromise) throw new Error('The target chat is unavailable.');
    const before = currentMode(target);
    if (!label(before)) throw new Error('The current chat mode is unknown. Review the target chat controls.');
    checkCapabilities(target.connectedResult, [], mode);
    if (before === mode) return { threadId: id, configuration: describe(target), changed: false };
    assertSource(source, epoch, turn, sourceMode);
    const decision = await source.worker.request('app.authorize', {
      toolCallId: input.dedupeKey, title: 'Change this chat to ' + label(mode) + '?',
      detail: [chat.title, chat.project, 'Chat ' + id, label(before) + ' → ' + label(mode),
        mode === 'full-access' ? 'Enables direct shell commands and file changes. This applies to the next tool call, including during ongoing work.' : 'Applies to the next tool call. Existing work keeps its current authorization.'].join('\n'),
    });
    if (decision.allowed !== true) throw new Error('Permission change declined. The chat was left unchanged.');
    const latest = await readTarget();
    assertSource(source, epoch, turn, sourceMode);
    if (latest.title !== chat.title || latest.cwd !== chat.cwd || server.sessions.get(id) !== target
      || target.disposed || target.revocationPromise || currentMode(target) !== before) {
      throw new Error('Target changed during confirmation. Check its current access before retrying.');
    }
    checkCapabilities(target.connectedResult, [], mode);
    const result = await target.request(actor, 'configure', { runtimeMode: mode, expectedRuntimeMode: before });
    if (result?.config?.runtimeMode !== mode || currentMode(target) !== mode) throw new Error('The target could not confirm the permission change. Check its controls.');
    return { threadId: id, configuration: describe(target), changed: true, applies: 'next tool call' };
  } finally {
    if (actor.attachedSessionIds.size) target.detach(actor);
  }
}
