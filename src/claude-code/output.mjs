import { CLAUDE_CODE_API, CLAUDE_CODE_ID } from './sdk.mjs';

const count = n => Number.isFinite(n) && n > 0 ? n : 0;
function usageOf(usage = {}) {
  const input = count(usage.input_tokens), output = count(usage.output_tokens);
  const cacheRead = count(usage.cache_read_input_tokens), cacheWrite = count(usage.cache_creation_input_tokens);
  return { input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

export function limitSnapshot(info, observedAt = Date.now()) {
  if (!info || !['allowed', 'allowed_warning', 'rejected'].includes(info.status)) return;
  const window = /^(five_hour|seven_day(?:_[a-z_]+)?|overage)$/.test(info.rateLimitType) ? info.rateLimitType : 'plan';
  return { window, status: info.status, observedAt,
    overage: info.isUsingOverage === true || info.overageInUse === true,
    ...(Number.isFinite(info.utilization) ? { utilization: Math.max(0, Math.min(info.utilization, 1)) } : {}),
    ...(count(info.resetsAt) ? { resetsAt: info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt } : {}),
  };
}

export function failureMessage(error, limit) {
  if (limit?.status === 'rejected' || error === 'rate_limit') {
    const reset = limit?.resetsAt ? ` Resets ${new Date(limit.resetsAt).toLocaleString()}.` : '';
    return `Claude subscription limit reached.${reset} No API fallback was used.`;
  }
  if (error === 'authentication_failed' || error === 'billing_error') return 'Claude Code could not use this subscription. Reconnect in Providers or check billing with Anthropic.';
  if (error === 'invalid_request' || error === 'model_not_found') return 'Claude Code rejected this request. Check the selected model and its availability on your plan.';
  return 'Claude Code did not complete this request. Check your subscription and connection, then try again.';
}

// One Pi response per tool boundary. SDK result usage is cumulative across
// the entire query: account for it exactly once, at the terminal response.
export class ClaudeOutput {
  constructor(stream, model) {
    this.stream = stream;
    this.model = model;
    this.content = [];
    this.streamed = new Set();
    stream.push({ type: 'start', partial: this.message('pending') });
  }
  message(stopReason, usage, extra = {}) {
    return { role: 'assistant', api: CLAUDE_CODE_API, provider: CLAUDE_CODE_ID, model: this.model.id,
      content: [...this.content], stopReason, usage: usageOf(usage), timestamp: Date.now(), ...extra };
  }
  emit(type, fields = {}) {
    this.stream.push({ type, contentIndex: this.content.length - 1, ...fields, partial: this.message('pending') });
  }
  append(kind, delta) {
    if (!delta) return;
    if (this.open !== kind) {
      this.endBlock();
      this.open = kind;
      this.content.push({ type: kind, [kind]: '' });
      this.emit(`${kind}_start`);
    }
    const previous = this.content.at(-1);
    this.content[this.content.length - 1] = { type: kind, [kind]: previous[kind] + delta };
    this.emit(`${kind}_delta`, { delta });
  }
  endBlock() {
    if (!this.open) return;
    this.emit(`${this.open}_end`, { content: this.content.at(-1)[this.open] });
    this.open = undefined;
  }
  observe(item) {
    if (item.parent_tool_use_id) return;
    if (item.type === 'stream_event') {
      const event = item.event;
      if (event.type === 'message_start') this.id = event.message.id;
      if (event.type === 'content_block_stop') this.endBlock();
      const block = event.delta ?? event.content_block;
      if (block?.text || block?.thinking) {
        this.streamed.add(this.id);
        this.append(block.text ? 'text' : 'thinking', block.text ?? block.thinking);
      }
    } else if (item.type === 'assistant' && !item.error && !this.streamed.has(item.message.id)) {
      for (const block of item.message.content) {
        if (block.type === 'text' || block.type === 'thinking') this.append(block.type, block[block.type]);
        this.endBlock();
      }
    }
  }
  tool(call) {
    this.endBlock();
    this.content.push(call);
    this.emit('toolcall_start');
    this.emit('toolcall_end', { toolCall: call });
    this.stream.push({ type: 'done', reason: 'toolUse', message: this.message('toolUse') });
  }
  finish(result) {
    if (!this.content.some(block => block.type === 'text')) this.append('text', result.result);
    this.endBlock();
    const reason = result.stop_reason === 'max_tokens' ? 'length' : 'stop';
    this.stream.push({ type: 'done', reason, message: this.message(reason, result.usage) });
  }
  fail(errorMessage, stopped, usage) {
    this.endBlock();
    const reason = stopped ? 'aborted' : 'error';
    this.stream.push({ type: 'error', reason, error: this.message(reason, usage, { errorMessage, errorRetryable: false }) });
  }
}
