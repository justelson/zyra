import { ZYRA_PERMISSION_MODES } from '../../permission-mode.mjs';

const CONFIG = 'zyra.chat-config.v1';
const policies = new WeakMap();
// A grant is scoped to this writer and choice, including after reattachment.
let nextRevision = 0;
const managedTools = new Set(['read', 'grep', 'find', 'ls', 'context', 'app', 'edit', 'write', 'bash']);

export function assignedChatMode(run) {
  if (run.permissionMode === 'full-access') return 'full-access';
  if (run.permissionMode === 'writer') return 'edits-only';
  return 'approval-required';
}

export function savedWorkerMode(entry, agentRunId) {
  if (entry?.type !== 'custom' || entry.customType !== CONFIG || entry.data?.agentRunId !== agentRunId) return undefined;
  const mode = entry.data.runtimeMode;
  return ZYRA_PERMISSION_MODES.includes(mode) ? mode : null;
}

// One live state per transcript writer. Agent assignments and inherited
// policy are immutable here. Changing the chat can only add a prompt or a
// denial to what the original tool, scope, lease and parent allow.
export function workerChatPolicy(manager, agentRunId) {
  if (!manager || !agentRunId) return null;
  let state = policies.get(manager);
  if (!state) {
    const saved = manager.getEntries().findLast(entry => savedWorkerMode(entry, agentRunId) !== undefined);
    state = { agentRunId, mode: savedWorkerMode(saved, agentRunId) ?? null, revision: ++nextRevision };
    policies.set(manager, state);
  }
  if (state.agentRunId !== agentRunId) throw new Error('The worker conversation changed. Reopen this chat.');
  return state;
}

export function setWorkerChatMode(run, manager, runtimeMode) {
  if (!ZYRA_PERMISSION_MODES.includes(runtimeMode)) throw new Error('Choose a supported permission mode.');
  if (!manager || manager.getSessionId() !== run.providerSessionId) throw new Error('Reopen this chat before changing permissions.');
  const state = workerChatPolicy(manager, run.agentRunId);
  const config = { model: run.selectedModel, thinking: run.effort, profile: 'default', runtimeMode,
    codexServiceTier: 'default', webSearch: false, webFetch: false };
  if (state.mode !== runtimeMode) {
    manager.appendCustomEntry(CONFIG, { ...config, agentRunId: run.agentRunId, savedAt: new Date().toISOString() });
    state.mode = runtimeMode;
    state.revision = ++nextRevision;
  }
  return { config };
}

// A pending grant is tied to the choice that was active at the time.
export function assertWorkerPermissionUnchanged(policy, revision) {
  if (policy?.revision !== revision) throw new Error('Chat permissions changed. Retry with the current mode.');
}

export function withWorkerPermissions(tools, policy, authorize) {
  if (!policy) return tools;
  return tools.map(tool => ({
    ...tool,
    async execute(id, input, signal, ...rest) {
      const { mode, revision } = policy;
      if (!authorize && (mode === 'approval-required' || mode === 'auto-review' || (mode === 'edits-only' && tool.name === 'bash'))
        && ['edit', 'write', 'bash'].includes(tool.name)) throw new Error('This worker needs an approval surface.');
      // Scoped file and shell tools already authorize the resolved target.
      // Control tools use their lease in addition to any local review.
      if (mode && mode !== 'full-access' && !managedTools.has(tool.name) && tool.name !== 'thread') {
        if (!authorize) throw new Error('Worker control needs an approval surface.');
        await authorize(tool.name, input, id, signal);
        assertWorkerPermissionUnchanged(policy, revision);
      }
      return tool.execute(id, input, signal, ...rest);
    },
  }));
}
