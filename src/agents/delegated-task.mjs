import { redactSecretText } from '../secret-redaction.mjs';

const readers = ['read', 'grep', 'find', 'ls'];
const editors = [...readers, 'edit', 'write'];
const general = new Set(['default', 'worker', 'explorer']);

export function taskLabel(input, fallback) {
  const title = [input.label, input.name, input.taskName, input.task_name, input.displayName, fallback, input.task, input.goal, input.prompt]
    .find(value => typeof value === 'string' && value.trim());
  const clean = redactSecretText(title || 'Agent').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return [...clean].slice(0, 120).join('') || 'Agent';
}

// Keep presentation metadata independent of tool authority. Only the trusted
// host can supply parent mediation, never a request field or persisted grant.
export function resolveDelegation(request, definition, parent) {
  const type = request.type ?? request.agentType ?? 'default';
  if (!general.has(type)) throw new Error('Choose default, worker or explorer. Use agent for a custom definition.');
  const explorer = type === 'explorer';
  const role = request.role ?? definition.role ?? (explorer ? 'researcher' : type === 'worker' ? 'implementer' : 'specialist');
  const rootTask = !request.parentAgentRunId && !request.workflowRunId && !request.agent && !request.definitionName && request.conversationKind !== 'thread';
  const inherited = rootTask && parent.mediated && (request.inheritedPolicy === true || (
    request.permissionMode == null && request.writeScope == null && request.tools == null && !request.retryOfAttemptId
  ));
  const canWrite = parent.editor !== false && parent.mode !== 'read-only' && !explorer && definition.permissionMode !== 'read-only';
  const preferred = request.permissionMode ?? definition.permissionMode;
  if (!canWrite && preferred && preferred !== 'read-only') throw new Error('Writer access is unavailable under this parent or agent policy.');
  let permissionMode = canWrite ? (preferred ?? (inherited || request.writeScope?.length ? 'writer' : 'read-only')) : 'read-only';
  if (permissionMode === 'full-access' && parent.mediated && parent.mode !== 'full-access') permissionMode = 'writer';
  const writer = permissionMode !== 'read-only';
  const writeScope = writer ? request.writeScope ?? definition.writeScope ?? (inherited ? ['.'] : []) : [];
  const readScope = request.readScope ?? definition.readScope ?? ['.'];
  const shell = !!(inherited && writer && !request.controlLease && !parent.restricted && request.isolation !== 'worktree'
    && readScope.length === 1 && readScope[0] === '.' && writeScope.length === 1 && writeScope[0] === '.');
  const tools = request.tools ?? definition.tools ?? (writer ? [...editors, ...(shell ? ['bash'] : [])] : readers);
  return {
    ...request, type, role, permissionMode, writeScope, readScope, tools, inheritedPolicy:inherited, shell,
    goal: request.goal ?? request.task ?? request.prompt,
    label: taskLabel(request, definition.name ?? request.role),
    maxTurns: request.maxTurns ?? definition.maxTurns ?? (writer ? 80 : 40),
  };
}

export function assertDelegationReady(capability, request) {
  if (capability.permissionMode !== 'read-only') {
    if (!capability.writeScope.length) throw new Error('Writer agents require an explicit writeScope.');
    if (!capability.tools.some(name => name === 'write' || name === 'edit')) {
      throw new Error('Writer needs an edit or write tool. Omit the tool list for inherited tools, or choose an explorer.');
    }
  }
  if (request.tools.includes('bash') && !capability.tools.includes('bash') && !request.retryOfAttemptId) {
    throw new Error('Shell unavailable for restricted agents. Run checks in the parent chat or use a task with inherited access.');
  }
}

export function childOutcome(text, structured) {
  const state = String(structured?.status ?? structured?.outcome ?? '').toLowerCase();
  if (state === 'blocked' || /^\s*(?:\*\*)?blocked\b\s*(?:\*\*)?\s*[:.—-]/i.test(text)) return 'blocked';
  if (state === 'partial' || /^\s*(?:\*\*)?partial(?:ly completed)?\s*[:.—-]/i.test(text)) return 'partial';
  return 'completed';
}
