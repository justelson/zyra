import { MuseError, protocolError, record } from './muse-stdio.mjs';

const named = value => typeof value === 'string' && !!value.trim();
const unsupported = () => new MuseError('Muse Code requested an unsupported permission.');

function permission(request) {
  const { toolName, toolCallId, rawArgs, subject, currentRequirementId, subagentOrigin } = request;
  if (!named(toolName) || !named(toolCallId) || !named(request.itemId) || !record(subject) ||
      subagentOrigin !== undefined || request.cuaCardFacts !== undefined || request.judgeEscalated) return;
  let input;
  try { input = JSON.parse(rawArgs); } catch { return; }
  if (!record(input)) return;
  // The host's normalized subject is authoritative, not a model-supplied
  // description. Don't authorize one shell stage using another stage's grant.
  switch (subject.kind) {
    case 'shell':
      if (!named(subject.command) || !/^(bash|shell|exec_command|powershell)$/i.test(toolName)) return;
      input.command = subject.command;
      if (subject.stages?.length) input.stage = currentRequirementId.sourceIndex + 1;
      break;
    case 'fileAccess':
      if (!named(subject.path) || !['read', 'write'].includes(subject.access) ||
          (subject.toolName !== undefined && subject.toolName !== toolName)) return;
      input.path = subject.path;
      input.access = subject.access;
      // Don't let a foreign name collide with a privileged Zyra tool.
      return { toolName: /^(read_file|write_file|edit_file|apply_patch)$/.test(toolName)
        ? toolName : `muse_file_${subject.access}`, input, toolCallId };
    case 'network':
      if (!named(subject.host)) return;
      // A shell command alone doesn't show the destination being granted.
      return { toolName: 'muse_network', input: { host: subject.host, port: subject.port,
        protocol: subject.protocol, tool: toolName }, toolCallId };
    case 'tool':
      if (subject.toolName !== toolName || !Object.keys(input).length) return;
      return { toolName: `muse_${toolName}`, input, toolCallId };
    default: return;
  }
  return { toolName, input, toolCallId };
}

// approval/request and approval/requested are two presentations of ONE
// requirement. approval/updated may advance a pipeline before decide's ack.
export function museApprovals(host, opts, sessionId, turnId) {
  const approvals = new Map();
  const questions = new Set();

  async function decide(request) {
    const { approvalId, currentRequirementId: requirementId, availableChoices } = request;
    if (!Array.isArray(availableChoices) || !availableChoices.every(c => named(c?.choiceId)) ||
        new Set(availableChoices.map(c => c.choiceId)).size !== availableChoices.length) throw unsupported();
    const once = decision => availableChoices.find(c => c.scope === 'once' && c.decision === decision);
    const allows = availableChoices.filter(c => c.scope === 'once' && c.decision === 'approved');
    const allow = allows.length === 1 && allows[0];
    const deny = once('denied') ?? once('abort');
    const prompt = allow && permission(request);
    let approved = false;
    if (prompt && typeof opts.onPermission === 'function') {
      try { approved = (await opts.onPermission(prompt)) === true; } catch { /* deny */ }
    }
    if (!host.active || !host.interrupt || approvals.get(approvalId) !== request) return;
    const choice = approved ? allow : deny;
    if (!choice) throw unsupported();
    if (approved) opts.checkConnection();
    const ack = await host.command('approval/decide', { sessionId, approvalId, requirementId, choiceId: choice.choiceId });
    if (ack.approvalId !== approvalId) throw protocolError();
  }

  return (method, p) => {
    if (method === 'userInput/request' || method === 'userInput/requested') {
      if (p.turnId !== turnId || !named(p.userInputId)) throw unsupported();
      if (!questions.has(p.userInputId)) {
        questions.add(p.userInputId);
        host.command('userInput/cancel', { sessionId, userInputId: p.userInputId }).catch(host.fail);
      }
      return;
    }
    const { approvalId, currentRequirementId: requirement } = p;
    if (!named(approvalId)) throw unsupported();
    if (method === 'approval/resolved') {
      approvals.set(approvalId, null);
      return;
    }
    if (!['approval/request', 'approval/requested', 'approval/updated'].includes(method) ||
        requirement?.approvalId !== approvalId || !Number.isSafeInteger(requirement.sourceIndex) ||
        requirement.sourceIndex < 0) throw unsupported();
    const previous = approvals.get(approvalId);
    if (method === 'approval/updated' && p.change?.kind !== 'stageResolved') throw unsupported();
    if (previous === null || (previous && previous.currentRequirementId.sourceIndex >= requirement.sourceIndex)) return;
    const request = method === 'approval/updated' ? { ...previous, ...p } : p;
    if (request.turnId !== turnId && !request.subagentOrigin) throw unsupported();
    approvals.set(approvalId, request);
    decide(request).catch(host.fail);
  };
}
