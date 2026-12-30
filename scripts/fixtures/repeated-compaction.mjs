import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { SessionManager } from '../../src/runtime/engine/source/core/session-manager.ts';
import { estimateTokens } from '../../src/runtime/engine/source/core/compaction/compaction.ts';
import { installZyraNextTurnCheckpoint } from '../../src/zyra-next-turn-checkpoint.mjs';

const goal = 'Finish the inventory in order.';
const evidence = id => ({ type: 'toolCall', id, name: 'evidence', arguments: {} });
const result = text => ({ content: [{ type: 'text', text }], details: {} });
const checkpoints = manager => manager.getBranch().filter(entry => entry.type === 'compaction');
const policy = (thresholdTokens, usableContextWindow = 7168) => ({ thresholdTokens, contextWindow: 8192, usableContextWindow });

function track(session) {
  const events = [];
  installZyraNextTurnCheckpoint(session, { hasAutoPollJobs: () => false });
  session.subscribe(event => {
    if (['compaction_start', 'compaction_end', 'agent_end'].includes(event.type)) events.push(event);
  });
  session.setAutoCompactionEnabled(true);
  return events;
}

async function cycles(fixture, background) {
  const ran = [], generated = [];
  const test = await fixture({
    persist: true, keepRecentTokens: 96,
    execute: async id => { ran.push(id); return result(`${id}: ${'T'.repeat(1800)}`); },
    summarize: ({ modelCalls }) => {
      generated.push(modelCalls);
      return `Completed through batch ${modelCalls}. Continue the work.`;
    },
    infer: async ({ answer, streamAnswer, modelCalls }) => {
      // Each fresh usage sample belongs to a later millisecond than the committed checkpoint.
      await delay(3);
      if (modelCalls === 5) return streamAnswer(answer('Inventory complete.'));
      const message = answer([evidence(`item-${modelCalls}`)], 'toolUse');
      const totalTokens = modelCalls % 2 ? 1750 : 2450;
      message.usage = { ...message.usage, totalTokens, input: totalTokens - 5 };
      return streamAnswer(message);
    },
  });
  const { session, manager, observedContexts } = test;
  const events = track(session);
  session.setBackgroundCompactionEnabled(background);
  session.getContextCompactionPolicy = () => policy(2400);
  await session.prompt(goal);
  const entries = checkpoints(manager);
  const label = `background=${background}, summary batches=${generated.join(',')}`;
  assert.equal(entries.length, 2, `One prompt should commit two automatic checkpoints: ${label}`);
  assert.deepEqual([...new Set(generated)], background ? [1, 3] : [2, 4], label);
  assert.notEqual(entries[0].firstKeptEntryId, entries[1].firstKeptEntryId);
  assert.deepEqual(ran, ['item-1', 'item-2', 'item-3', 'item-4']);
  assert.deepEqual(events.map(e => e.type), ['compaction_start', 'compaction_end', 'compaction_start', 'compaction_end', 'agent_end']);
  assert.ok(events.filter(e => e.type === 'compaction_end').every(e => e.result && !e.aborted && !e.willRetry));
  assert.equal(manager.getBranch().filter(e => e.type === 'message' && e.message.role === 'user' && JSON.stringify(e.message).includes(goal)).length, 1);
  assert.equal(observedContexts.length, 5);
  for (const [index, entry] of entries.entries()) {
    const messages = observedContexts[(index + 1) * 2].messages;
    assert.equal(messages.filter(m => JSON.stringify(m.content).includes('compacted into the following summary')).length, 1);
    assert.ok(JSON.stringify(messages).includes(goal), 'preserve the task objective');
    assert.ok(messages.some(m => JSON.stringify(m.content).includes(`Completed through batch ${background ? 2 * index + 1 : 2 * index + 2}`)));
    const calls = messages.filter(m => m.role === 'assistant').flatMap(m => m.content.filter(p => p.type === 'toolCall').map(p => p.id));
    const results = messages.filter(m => m.role === 'toolResult').map(m => m.toolCallId);
    assert.deepEqual(results, calls, 'do not split tool calls from their results');
    assert.equal(results.at(-1), `item-${2 * index + 2}`);
    assert.ok(entry.summary.length > 0);
  }
  const reopened = SessionManager.open(manager.getSessionFile()).buildSessionContext().messages;
  assert.equal(reopened.filter(m => m.role === 'compactionSummary').length, 1);
  assert.equal(reopened.find(m => m.role === 'compactionSummary').summary, entries[1].summary);
  assert.equal(reopened.at(-1).content[0].text, 'Inventory complete.');
  console.log(`Repeated compaction: 2 checkpoints, 4 tool calls, 1 answer, latest checkpoint reopened (${label})`);
}

// A fresh tool result can cross the final budget before provider usage crosses the threshold.
async function dispatchPressure(fixture, mode) {
  const executed = [], sent = [], transforms = [];
  const room = 1800;
  const test = await fixture({
    keepRecentTokens: 96,
    execute: async id => {
      executed.push(id);
      return result(id + 'X'.repeat(id === 'first' ? 2800 : mode === 'irreducible' ? 9000 : 5100));
    },
    summarize: ({ modelCalls, session }) => {
      if (modelCalls === 2) {
        if (mode === 'failed') return '   ';
        if (mode === 'cancelled') session.agent.abort();
        if (mode === 'no-progress') return 'Long narrative. '.repeat(500);
      }
      return 'Keep the inventory in order.';
    },
    infer: async ({ session, answer, streamAnswer, modelCalls }) => {
      sent.push(session.messages.reduce((n, message) => n + estimateTokens(message), 0));
      await delay(3);
      if (modelCalls > 2) return streamAnswer(answer('Budget recovered.'));
      const message = answer([evidence(modelCalls === 1 ? 'first' : 'jump')], 'toolUse');
      const totalTokens = modelCalls === 1 ? 1650 : 1100;
      message.usage = { ...message.usage, totalTokens, input: totalTokens - 5 };
      return streamAnswer(message);
    },
  });
  const { session, manager } = test;
  const events = track(session);
  const tools = session.agent.state.tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
  const overhead = Math.ceil((session.systemPrompt.length + JSON.stringify(tools).length) / 4);
  session.getContextCompactionPolicy = () => policy(1600, overhead + room);
  session.extensionRunner.emitContext = async messages => {
    if (!messages.some(m => m.toolCallId === 'jump')) return messages;
    transforms.push(messages.reduce((sum, m) => sum + estimateTokens(m), 0));
    if (mode !== 'extension') return messages;
    return [...messages, { role: 'custom', customType: 'hidden', content: 'E'.repeat(10000), display: false, timestamp: Date.now() }];
  };
  let failure;
  try { await session.prompt(goal); } catch (error) { failure = error; }
  assert.deepEqual(executed, ['first', 'jump'], mode);
  assert.ok(transforms[0] > room, `must cross the budget: ${mode}, estimates ${transforms}`);
  assert.ok(sent.every(n => n <= room), `no oversized request: ${mode}`);
  assert.equal(events.filter(e => e.type === 'compaction_start').length, 2, `${mode}: only one recovery after the first checkpoint`);
  const ends = events.filter(e => e.type === 'compaction_end');
  assert.equal(ends.length, 2);
  assert.ok(ends[0].result);
  assert.equal(events.filter(e => e.type === 'agent_end').length, 1);
  if (mode === 'recover' || mode === 'extension') {
    assert.equal(transforms.length, 2, 'extensions rerun once on the replacement context');
    assert.ok(transforms[1] <= room);
    assert.equal(checkpoints(manager).length, 2);
  }
  const final = session.messages.findLast(m => m.role === 'assistant');
  if (mode === 'recover') {
    assert.equal(sent.length, 3);
    assert.equal(final.content[0].text, 'Budget recovered.');
  } else {
    assert.equal(sent.length, 2, `${mode}: stop before dispatch`);
    if (mode === 'cancelled') assert.equal(ends[1].aborted, true);
    else assert.match(failure?.message || final.errorMessage || '', /safe input budget/, mode);
    if (mode !== 'extension') {
      assert.equal(checkpoints(manager).length, 1, `${mode}: an unusable candidate must not replace the prior checkpoint`);
      assert.ok(session.messages.some(m => m.toolCallId === 'first'), 'retain the prior checkpoint tail');
    }
    const history = manager.getBranch().filter(e => e.type === 'message');
    assert.deepEqual(history.filter(e => e.message.role === 'toolResult').map(e => e.message.toolCallId), executed);
    assert.ok(session.messages.some(m => m.toolCallId === 'jump'), 'retain the most recent result');
  }
}

async function requestedThenAutomatic(fixture) {
  const test = await fixture({
    keepRecentTokens: 64, execute: async id => result(`${id} ${'Z'.repeat(800)}`),
    summarize: () => 'Work in order. Preserve the last request.',
    infer: async ({ modelCalls, answer, streamAnswer }) => {
      await delay(3);
      if (modelCalls > 2) return streamAnswer(answer('All work accounted for.'));
      const calls = [evidence(`ordered-${modelCalls}`)];
      if (modelCalls === 1) calls.unshift({ type: 'toolCall', name: 'context', id: 'request', arguments: { action: 'compact' } });
      const message = answer(calls, 'toolUse');
      message.usage = { ...message.usage, input: 1400, totalTokens: 1405 };
      return streamAnswer(message);
    },
  });
  const events = track(test.session);
  test.session.getContextCompactionPolicy = () => policy(1200);
  await test.session.prompt(goal);
  assert.deepEqual(events.filter(e => e.type === 'compaction_end').map(e => e.reason), ['manual', 'threshold']);
  assert.equal(test.counts().requestCalls, 1);
  assert.equal(test.counts().modelCalls, 3);
  assert.equal(test.session.inspectContext().compaction.status, 'completed');
}

async function queuedDuringWork(fixture) {
  const ran = [];
  const test = await fixture({
    keepRecentTokens: 72,
    execute: async id => { ran.push(id); return result(`${id} ${'a'.repeat(500)}`); },
    summarize: () => 'Continue from the latest correction.',
    infer: async ({ session, modelCalls, answer, streamAnswer }) => {
      await delay(3);
      if (modelCalls === 2) {
        const attached = [{ role: 'custom', customType: 'synthetic_hidden_context', content: 'Private queue attachment.', display: false }];
        await session.prompt('Apply the latest correction.', { streamingBehavior: 'steer', contextMessages: attached });
        await session.prompt('Report the finished inventory.', { streamingBehavior: 'followUp' });
      }
      if (modelCalls > 3) return streamAnswer(answer(modelCalls === 4 ? 'Corrected.' : 'Inventory reported.'));
      const message = answer([evidence(`queued-${modelCalls}`)], 'toolUse');
      message.usage = { ...message.usage, input: 1400, totalTokens: 1405 };
      return streamAnswer(message);
    },
  });
  const events = track(test.session);
  test.session.getContextCompactionPolicy = () => policy(1200);
  await test.session.prompt(goal);
  assert.equal(checkpoints(test.manager).length, 3);
  assert.equal(events.filter(e => e.type === 'agent_end').length, 1);
  assert.deepEqual(ran, ['queued-1', 'queued-2', 'queued-3']);
  const contexts = test.observedContexts.map(c => JSON.stringify(c.messages));
  assert.equal(contexts.length, 5);
  assert.match(contexts[2], /queued-2.*Apply the latest correction.*Private queue attachment/);
  assert.match(contexts[3], /Apply the latest correction/);
  assert.ok(contexts.slice(0, 4).every(text => !text.includes('Report the finished inventory.')));
  assert.match(contexts[4], /Corrected\..*Report the finished inventory\./);
  assert.equal(test.session.inspectContext().pendingPromptCount, 0);
}

export async function testRepeatedCompaction(fixture) {
  for (const background of [true, false]) await cycles(fixture, background);
  for (const mode of ['recover', 'irreducible', 'failed', 'cancelled', 'no-progress', 'extension']) await dispatchPressure(fixture, mode);
  await requestedThenAutomatic(fixture);
  await queuedDuringWork(fixture);
  console.log('Repeated compaction: dispatch jump, unchanged oversized tool output, failed/cancelled/expanded summaries, extension recheck and explicit then automatic: ok');
}
