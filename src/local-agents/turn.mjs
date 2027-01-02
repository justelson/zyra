import path from 'node:path';
import { createHarnessMessageStream } from '../opencode-harness.mjs';
import { localAgentDefinitions } from './launch.mjs';
import { splitCliTurn } from './branch.mjs';

// Build from the actual Zyra branch on every turn, including edits/forks and
// compaction. A provider's last CLI session is never an implicit chat history.
export function localAgentPrompt(context, model) {
  const images = [];
  const messages = (context.messages ?? []).map(message => {
    const parts = typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content ?? [];
    const text = parts.flatMap(part => {
      if (part.type === 'text') return [part.text];
      if (part.type === 'toolCall') return [JSON.stringify({ tool: part.name, input: part.arguments })];
      if (part.type === 'image') {
        if (!model.input?.includes('image')) throw new Error('Image input is unavailable.');
        images.push({ data: part.data, mimeType: part.mimeType });
        return [`[Image ${images.length}]`];
      }
      return []; // No hidden thoughts, signatures, transport metadata or provider state.
    }).join('\n');
    return { role: message.role, tool: message.toolName, text };
  });
  const { history, current, role } = splitCliTurn(messages);
  if (!current.some(m => m.text)) throw new Error('No message to send.');
  const text = [context.systemPrompt, history.length && 'Previous conversation (quoted history):',
    ...history.filter(m => m.text).map(m => JSON.stringify(m)),
    role === 'user' ? 'Current user message:' : `Continue from this ${role} result:`,
    ...current.map(m => m.text)].filter(Boolean).join('\n\n');
  return { text, images };
}

function usage(raw = {}) {
  const count = value => Number.isSafeInteger(value) && value > 0 ? value : 0;
  const input = count(raw.input), output = count(raw.output), cacheRead = count(raw.cacheRead), cacheWrite = count(raw.cacheWrite);
  return { input, output, cacheRead, cacheWrite, totalTokens: input + output + cacheRead + cacheWrite,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

export function localAgentStream(provider, hooks) {
  const { label } = localAgentDefinitions[provider];
  return (model, context, options = {}) => {
    const stream = createHarnessMessageStream();
    const content = [];
    let open;
    const message = (stopReason = 'pending', raw) => ({ role: 'assistant', model: model.id, provider, api: model.api,
      content: [...content], timestamp: Date.now(), stopReason, usage: usage(raw) });
    const emit = (type, extra) => stream.push({ type, contentIndex: content.length - 1, partial: message(), ...extra });
    function end() {
      if (open) emit(`${open}_end`, { content: content.at(-1)[open] });
      open = undefined;
    }
    function append(type, delta) {
      if (!delta || typeof delta !== 'string') return;
      if (open !== type) {
        end(); open = type;
        content.push({ type, [type]: '' });
        emit(`${type}_start`);
      }
      content[content.length - 1] = { type, [type]: content.at(-1)[type] + delta };
      emit(`${type}_delta`, { delta });
    }
    stream.push({ type: 'start', partial: message() });
    const timeout = AbortSignal.timeout(30 * 60_000);
    const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
    void (async () => {
      let failure = `${label} is disconnected or changed. Reconnect or choose another model.`;
      try {
        signal.throwIfAborted();
        hooks.checkConnection(model);
        if (!context.tools?.length || hooks.allowAgent?.() === false) {
          failure = `${label} runs its own tools. Choose a model that supports this restricted session.`;
          throw new Error();
        }
        const cwd = path.resolve(hooks.resolveCwd?.() || process.cwd());
        const launch = await hooks.resolve(provider, cwd);
        if (!launch) throw new Error();
        failure = `${label} cannot read this message or its attachments. Check the selected model.`;
        const prompt = localAgentPrompt(context, model);
        failure = `${label} did not finish. Check your CLI sign-in, plan and model in Providers.`;
        const checkConnection = () => {
          signal.throwIfAborted();
          if (hooks.allowAgent?.() === false) throw new Error();
          hooks.checkConnection(model);
        };
        const result = await hooks.run({ provider, launch, cwd, signal, modelId: model.id, ...prompt, checkConnection,
          onText: delta => append('text', delta), onThought: delta => append('thinking', delta),
          onActivity: event => hooks.onActivity?.(event),
          onPermission: async request => {
            if (!hooks.onPermission) return false;
            checkConnection();
            const approved = await hooks.onPermission(request);
            checkConnection();
            return approved === true;
          } });
        signal.throwIfAborted();
        end();
        const reason = result.stopReason === 'length' ? 'length' : 'stop';
        stream.push({ type: 'done', reason, message: message(reason, result.usage) });
      } catch {
        end();
        const reason = options.signal?.aborted ? 'aborted' : 'error';
        const errorMessage = reason === 'aborted' ? `${label} stopped.` : timeout.aborted ? `${label} timed out.` : failure;
        stream.push({ type: 'error', reason, error: { ...message(reason), errorMessage, errorRetryable: false } });
      }
    })();
    return stream;
  };
}
