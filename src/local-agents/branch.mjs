// The engine appends runtime facts, skill context and other custom entries
// AFTER the user's prompt. convertToLlm projects them all as role: 'user'.
// Keep that whole suffix together instead of quoting the user's actual request
// as old history and turning a context entry into the sole new instruction.
export function splitCliTurn(messages = []) {
  const last = messages.at(-1);
  const start = last?.role === 'user'
    ? messages.findLastIndex(message => message.role !== 'user') + 1
    : Math.max(0, messages.length - 1);
  return { history: messages.slice(0, start), current: messages.slice(start), role: last?.role };
}
