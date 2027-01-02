import { AcpError, aborted, record } from './acp-stdio.mjs';

const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const count = value => Number.isSafeInteger(value) && value >= 0;

// Pi has disjoint input/cache buckets. ACP token_usage and Grok's whole-
// prompt _meta.usage include cache hits and writes in inputTokens.
function tokens(usage) {
  if (!record(usage) || usage.usageIsIncomplete) return;
  const { inputTokens, outputTokens, cachedReadTokens: read } = usage;
  const write = usage.cachedWriteTokens ?? usage.cacheCreationTokens;
  if (![inputTokens, outputTokens, read ?? 0, write ?? 0].every(count)) return;
  const input = inputTokens - (read ?? 0) - (write ?? 0);
  if (input < 0) return;
  return { input, output: outputTokens, ...(read != null && { cacheRead: read }), ...(write != null && { cacheWrite: write }) };
}

function toolDetail(call, previous) {
  const input = call.rawInput ?? previous?.args;
  const args = record(input) ? { ...input } : input != null ? { input } : {};
  // Expose native agy spellings to the host's command and path checks.
  const aliases = {
    command: args.CommandLine ?? args.command_line ?? args.commandLine,
    cwd: args.Cwd ?? args.WorkingDirectory ?? args.working_dir ?? args.workingDir,
    path: args.TargetFile ?? args.target_file ?? args.file_path ?? args.AbsolutePath,
  };
  for (const [key, value] of Object.entries(aliases)) if (nonempty(value) && args[key] == null) args[key] = value;
  if (!Object.keys(args).length) {
    if (nonempty(call.title)) args.title = call.title;
    if (Array.isArray(call.locations)) args.locations = call.locations;
    if (Array.isArray(call.content)) args.content = call.content;
  }
  // Never let a peer inherit a host exemption such as read, settings or
  // browser_control. The gate recognizes control names at . _ - boundaries.
  const name = [call.name, call._meta?.toolName, call.kind].find(nonempty);
  let toolName = previous?.toolName ?? 'acp:tool';
  if (name) toolName = /^(bash|execute|edit|write|delete|move)$/.test(name) ? name : `acp:${name.replace(/[^a-z0-9]+/gi, ':')}`;
  if (nonempty(args.command) && (toolName === 'execute' || toolName === 'acp:tool')) toolName = 'bash';
  return { toolCallId: call.toolCallId, toolName, args };
}

function toolOutput(call) {
  if (Array.isArray(call.content)) {
    const text = call.content.filter(c => c?.type === 'content' && c.content?.type === 'text')
      .map(c => c.content.text).filter(nonempty).join('\n');
    if (text) return text;
  }
  const raw = call.rawOutput;
  return [raw, raw?.output, raw?.stdout, raw?.combinedOutput, raw?.combined_output].find(nonempty) ?? '';
}

export function turnEvents(opts) {
  const tools = new Map();
  const finished = new Set();
  let cumulative, calls, incomplete = false;

  function end(tool, output, isError) {
    finished.add(tool.toolCallId);
    tools.delete(tool.toolCallId);
    opts.onActivity?.({ type: 'tool_execution_end', ...tool, output, result: { content: output }, isError, endedAt: Date.now() });
  }

  function toolEvent(call) {
    const id = call.toolCallId;
    if (!nonempty(id) || finished.has(id)) return;
    const previous = tools.get(id);
    const tool = toolDetail(call, previous);
    tools.set(id, tool);
    if (!previous) opts.onActivity?.({ type: 'tool_execution_start', ...tool, startedAt: Date.now() });
    if (call.status === 'completed') end(tool, toolOutput(call), false);
    if (['failed', 'cancelled'].includes(call.status)) end(tool, 'Agent tool did not complete.', true);
    return tool;
  }

  function update(event) {
    switch (event?.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const sink = event.sessionUpdate === 'agent_message_chunk' ? opts.onText : opts.onThought;
        if (event.content?.type === 'text' && typeof event.content.text === 'string') sink?.(event.content.text);
        break;
      }
      case 'tool_call':
      case 'tool_call_update': toolEvent(event); break;
      case 'usage_update':
        // `used` and `size` measure context occupancy, never turn tokens.
        if (event.cumulativeUsage != null || event.usage != null) cumulative = tokens(event.cumulativeUsage ?? event.usage);
        break;
      case 'token_usage': {
        const call = tokens(event.usage);
        if (!call) { incomplete = true; break; }
        calls ??= {};
        for (const [key, n] of Object.entries(call)) calls[key] = (calls[key] ?? 0) + n;
        break;
      }
    }
  }

  async function permission({ toolCall, options }) {
    const cancel = { outcome: { outcome: 'cancelled' } };
    const id = toolCall?.toolCallId;
    if (!nonempty(id) || finished.has(id) || !Array.isArray(options) || opts.signal?.aborted) return cancel;
    // agy also uses the permission channel for multiple-choice questions.
    if (opts.provider === 'antigravity' && id.startsWith('interaction_')) return cancel;
    if (options.some(o => !nonempty(o?.optionId)) || new Set(options.map(o => o.optionId)).size !== options.length) return cancel;
    const allow = options.filter(o => o.kind === 'allow_once');
    const deny = options.find(o => o.kind === 'reject_once');
    const tool = toolEvent(toolCall);
    if (!tool || finished.has(id)) return cancel;
    let approved = false;
    if (allow.length === 1 && Object.keys(tool.args).length && !opts.signal?.aborted) {
      try {
        approved = await opts.onPermission?.({ toolName: tool.toolName, input: tool.args, toolCallId: id }) === true;
      } catch { /* Missing, failed and non-boolean decisions all deny. */ }
    }
    if (opts.signal?.aborted || finished.has(id)) return cancel;
    const choice = approved ? allow[0] : deny;
    return choice ? { outcome: { outcome: 'selected', optionId: choice.optionId } } : cancel;
  }

  function result(response) {
    let stopReason;
    switch (response.stopReason) {
      case 'end_turn': stopReason = 'stop'; break;
      case 'max_tokens':
      case 'max_turn_requests': stopReason = 'length'; break;
      case 'cancelled': throw aborted();
      case 'refusal': throw new AcpError('The agent refused this request.');
      case 'rate_limit': throw new AcpError('The agent reported a usage limit.');
      default: throw new AcpError('The agent did not complete the ACP turn.');
    }
    const usage = tokens(response.usage) ?? tokens(response._meta?.usage) ?? cumulative ?? (incomplete ? undefined : calls);
    return { stopReason, ...(usage && { usage }) };
  }

  function finish() {
    for (const tool of tools.values()) end(tool, 'Agent tool did not complete.', true);
  }
  return { update, permission, result, finish };
}
