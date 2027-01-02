import { createHarnessMessageStream } from '../opencode-harness.mjs';
import { requireClaudeCodeSubscription } from './auth.mjs';
import { claudePrompt, createToolBridge, toolResponse } from './context.mjs';
import { ClaudeOutput, failureMessage, limitSnapshot } from './output.mjs';
import { checkSdkAccount, createInput, sdkOptions } from './sdk.mjs';

// A single Claude Code query owns all steps of one user turn. Its MCP calls
// rendezvous with Zyra's normal tool loop by exact call ID, never by model alone.
class ClaudeTurn {
  controller = new AbortController();
  prompt = createInput();
  events = [];
  calls = new Set();
  constructor(model, hooks) {
    this.model = model;
    this.hooks = hooks;
  }
  enqueue(event) {
    if (this.controller.signal.aborted) return;
    this.events.push(event);
    this.wake?.();
  }
  async request(call) {
    this.controller.signal.throwIfAborted();
    const reply = Promise.withResolvers();
    this.calls.add(reply);
    this.enqueue({ type: 'zyra_tool', call, reply });
    try { return await reply.promise; } finally { this.calls.delete(reply); }
  }
  close() {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    this.wake?.();
    this.prompt.close();
    this.session?.close();
    clearTimeout(this.idle);
    if (this.pending) this.hooks.turns.delete(this.pending.call.id);
    for (const reply of this.calls) reply.resolve({ isError: true, content: [{ type: 'text', text: 'Turn ended.' }] });
  }
  async start(context, options) {
    const { signal } = this.controller;
    const { hooks, model } = this;
    const cwd = hooks.resolveCwd?.() ?? process.cwd();
    const runtime = await (hooks.requireSubscription ?? requireClaudeCodeSubscription)({ signal, project: cwd });
    const { query } = hooks.sdk ?? await import('@anthropic-ai/claude-agent-sdk');
    const bridge = await createToolBridge(context.tools, call => this.request(call));
    const effort = options.zyraReasoningChoice ?? options.reasoning;
    signal.throwIfAborted();
    this.session = query({ prompt: this.prompt, options: {
      ...sdkOptions(runtime, this.controller, cwd), ...bridge,
      model: model.id, includePartialMessages: true,
      ...(model.zyraSupportedEfforts?.includes(effort) ? { effort } : {}),
      systemPrompt: { type: 'preset', preset: 'claude_code', append: [context.systemPrompt,
        'Use the Zyra tools exposed as mcp__zyra__<name>. Zyra manages tool approvals and chat history.'].filter(Boolean).join('\n\n') },
    } });
    const startup = setTimeout(() => this.close(), 30_000);
    try { await checkSdkAccount(this.session); } finally { clearTimeout(startup); }
    signal.throwIfAborted();
    hooks.checkConnection(model);
    this.prompt.submit(claudePrompt(context));
    this.promptSent = true;
    void this.read().catch(() => this.enqueue({ type: 'closed' }));
  }
  async read() {
    for await (const item of this.session) {
      if (this.controller.signal.aborted) return;
      this.enqueue(item);
      if (item.type === 'result') return;
    }
    this.enqueue({ type: 'closed' });
  }
  async step(context, options, output) {
    const { signal } = options;
    const abort = () => this.close();
    signal?.addEventListener('abort', abort, { once: true });
    let paused = false;
    try {
      signal?.throwIfAborted();
      this.hooks.checkConnection(this.model);
      if (this.pending) {
        clearTimeout(this.idle);
        this.pending.reply.resolve(toolResponse(context, this.pending.call));
        this.pending = null;
      } else await this.start(context, options);
      for (;;) {
        this.controller.signal.throwIfAborted();
        if (!this.events.length) { await new Promise(resolve => { this.wake = resolve; }); continue; }
        const item = this.events.shift();
        switch (item.type) {
          case 'zyra_tool':
            this.hooks.checkConnection(this.model);
            this.pending = item;
            this.hooks.turns.set(item.call.id, this);
            this.idle = setTimeout(abort, 30 * 60_000);
            this.idle.unref?.();
            output.tool(item.call);
            paused = true;
            return;
          case 'rate_limit_event': {
            const limit = limitSnapshot(item.rate_limit_info);
            if (limit) {
              this.limit = limit;
              await this.hooks.onLimit?.(limit);
            }
            break;
          }
          case 'result':
            if (item.is_error || item.subtype !== 'success' || this.error) output.fail(failureMessage(this.error, this.limit), false, item.usage);
            else output.finish(item);
            return;
          case 'closed': return output.fail(failureMessage(this.error, this.limit), signal?.aborted);
          default:
            if (item.type === 'assistant' && item.error) this.error = item.error;
            else output.observe(item);
        }
      }
    } catch (error) {
      // SDK errors may contain raw child-process output. Only show locally
      // authored messages, never stderr, authorization URLs or provider payloads.
      const message = error?.code === 'ZYRA_CLAUDE_DISCONNECTED' ? error.message
        : this.session && !this.promptSent ? 'Claude Code could not verify subscription billing. Reconnect in Providers.'
          : this.session ? failureMessage(this.error, this.limit) : 'Claude subscription unavailable. Check your sign-in in Providers.';
      output.fail(signal?.aborted ? 'Claude Code turn stopped.' : message, signal?.aborted);
    } finally {
      signal?.removeEventListener('abort', abort);
      if (!paused) this.close();
    }
  }
}

export function createClaudeStream(hooks) {
  const turns = hooks.turns ?? new Map();
  return (model, context, options = {}) => {
    const stream = createHarnessMessageStream();
    const output = new ClaudeOutput(stream, model);
    const last = context.messages?.findLast(message => message.role === 'toolResult');
    const existing = turns.get(last?.toolCallId);
    if (existing) {
      turns.delete(last.toolCallId);
      if (existing.model.id !== model.id || existing.hooks.connectionId !== hooks.connectionId) {
        existing.close();
        output.fail('The Claude connection changed during a tool call. Start a new turn.');
        return stream;
      }
    }
    const turn = existing ?? new ClaudeTurn(model, { ...hooks, turns });
    void turn.step(context, options, output);
    return stream;
  };
}
