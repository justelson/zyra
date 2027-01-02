import { cancelled, MuseError, protocolError, record } from './muse-stdio.mjs';

const count = value => Number.isSafeInteger(value) && value >= 0;

// MSP counts cached tokens inside Meta's input. Pi adds its three buckets.
// Prefer the server's counted-once prompt total where per-call events exist.
function usage(raw, prompt = raw?.inputTokens) {
  const read = raw?.cacheReadTokens ?? raw?.cachedTokens;
  const write = raw?.cacheWriteTokens;
  if (![prompt, raw?.outputTokens, read ?? 0, write ?? 0].every(count)) return;
  const input = prompt - (read ?? 0) - (write ?? 0);
  if (input < 0) return;
  return { input, output: raw.outputTokens, ...(read != null && { cacheRead: read }), ...(write != null && { cacheWrite: write }) };
}

function turnResult(event, calls, rawInput) {
  if (event.terminal === 'cancelled') throw cancelled();
  if (event.error?.kind === 'authRequired') throw new MuseError('Sign in to Muse Code with muse login.');
  if (event.error?.quota) throw new MuseError('Muse Code usage limit reached.');
  if (event.terminal !== 'completed' || event.error) throw new MuseError('Muse Code did not complete the turn.');
  // A turn aggregate is never another leg. Use counted-once call totals
  // only when they cover the same work, or the final frame omits usage.
  const complete = calls && rawInput === event.usage?.inputTokens && calls.output === event.usage?.outputTokens;
  const tokens = !event.usage || complete ? calls : usage(event.usage);
  const stopReason = event.finishReason;
  return { ...(tokens && { usage: tokens }), ...(['length', 'stop'].includes(stopReason) && { stopReason }) };
}

function toolDetail(item) {
  let args;
  try { args = JSON.parse(item.args); } catch { /* MSP preserves even malformed tool JSON. */ }
  return { toolCallId: item.callId || item.itemId, toolName: item.tool || 'tool', args: record(args) ? args : {} };
}

// MSP starts/updates/completions carry complete, revisioned snapshots. Deltas
// are ephemeral appends to one field and do not advance the item's revision.
export function museEvents(opts) {
  const items = new Map();
  const tools = new Map();
  let calls, rawInput = 0, incomplete = false;

  function end(id, failed, visibleOutput) {
    const tool = tools.get(id);
    tools.delete(id);
    const output = failed ? 'Muse Code tool did not complete.' : (typeof visibleOutput === 'string' ? visibleOutput : '');
    opts.onActivity?.({ type: 'tool_execution_end', ...tool, output, isError: failed,
      result: { content: output }, endedAt: Date.now() });
  }

  function append(state, field, value, snapshot) {
    if (typeof value !== 'string' || !value) return;
    const thought = state.kind === 'reasoning';
    const summary = thought && /^summary\.\d+$/.test(field);
    if (field !== 'text' && !summary) return;
    // Providers may supply both a summary and a committed reasoning text.
    if (state.summary !== undefined && state.summary !== summary) return;
    state.summary = summary;
    const prior = state.fields.get(field) ?? '';
    if (snapshot && !value.startsWith(prior)) throw protocolError();
    const delta = snapshot ? value.slice(prior.length) : value;
    if (!delta) return;
    const separator = summary && !prior && state.fields.size ? '\n' : '';
    state.fields.set(field, prior + delta);
    (thought ? opts.onThought : opts.onText)?.(separator + delta);
  }

  function receive(method, p, turnId) {
    if (method === 'session/tokenUsage' && p.turnId === turnId) {
      const leg = usage(p.usage, p.promptTokens);
      if (!leg || !count(p.usage?.inputTokens)) { incomplete = true; return; }
      rawInput += p.usage.inputTokens;
      calls ??= {};
      for (const [key, n] of Object.entries(leg)) calls[key] = (calls[key] ?? 0) + n;
      return;
    }
    if (method === 'item/delta') {
      const state = items.get(p.itemId);
      if (state && !state.done && state.kind !== 'toolCall') append(state, p.field ?? 'text', p.delta, false);
      return;
    }
    if (!['item/started', 'item/updated', 'item/completed'].includes(method)) return;
    const item = p.item;
    if (!record(item)) throw protocolError();
    if (item.turnId !== turnId || !['agentMessage', 'reasoning', 'toolCall'].includes(item.kind)) return;
    const { itemId, kind, revision } = item;
    if (typeof itemId !== 'string' || !itemId || !count(revision) || !revision) throw protocolError();
    const state = items.get(itemId) ?? { kind, revision: 0, fields: new Map() };
    if (state.kind !== kind) throw protocolError();
    if (state.done || state.revision >= revision) return;
    state.revision = revision;
    state.done = method === 'item/completed' || item.status !== 'inProgress';
    items.set(itemId, state);
    if (kind === 'toolCall') {
      if (!tools.has(itemId)) {
        const tool = toolDetail(item);
        tools.set(itemId, tool);
        opts.onActivity?.({ type: 'tool_execution_start', ...tool, startedAt: Date.now() });
      }
      if (state.done) end(itemId, item.status !== 'completed', item.visibleOutput);
      return;
    }
    if (state.done && item.status !== 'completed') return;
    if (kind === 'reasoning' && Array.isArray(item.summary)) {
      item.summary.forEach((text, n) => append(state, `summary.${n}`, text, true));
    }
    append(state, 'text', item.text, true);
    if (state.done) state.fields.clear();
  }
  return {
    receive,
    result: event => turnResult(event, incomplete ? undefined : calls, rawInput),
    close() {
      for (const id of tools.keys()) {
        try { end(id, true); } catch { /* Never replace the original transport failure with a callback error. */ }
      }
    },
  };
}
