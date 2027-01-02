import { randomUUID } from 'node:crypto';
import { turnEvents } from './acp-events.mjs';
import { agentPolicy, createSession } from './acp-session.mjs';
import { AcpError, aborted, openAcp } from './acp-stdio.mjs';

// Some Grok releases deliver completion through the extension before (or
// instead of) replying to session/prompt. Never settle on a background wake.
function grokCompletion(method, params, promptId) {
  let event;
  if (['x.ai/session/prompt_complete', '_x.ai/session/prompt_complete'].includes(method)) event = params;
  if (['x.ai/session_notification', '_x.ai/session_notification', '_x.ai/session/update'].includes(method) &&
      params.update?.sessionUpdate === 'turn_completed') event = params.update;
  if (!event || (event.promptId ?? event.prompt_id) !== promptId) return;
  const stopReason = event.stopReason ?? event.stop_reason;
  if (stopReason) return { stopReason, usage: event.usage };
}

function promptBlocks({ text, modelId, images = [] }) {
  if (typeof modelId !== 'string' || !modelId.trim()) throw new AcpError('Select an ACP model before sending a prompt.');
  if (typeof text !== 'string' || !Array.isArray(images)) throw new AcpError('Invalid ACP prompt.');
  return [{ type: 'text', text }, ...images.map(image => {
    if (typeof image?.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data) ||
        typeof image.mimeType !== 'string' || !/^image\/[a-z0-9.+-]+$/i.test(image.mimeType)) {
      throw new AcpError('Invalid ACP image attachment.');
    }
    return { type: 'image', data: image.data, mimeType: image.mimeType };
  })];
}

async function withAgent(opts, prompt) {
  const policy = agentPolicy(opts);
  const session = createSession(policy);
  const events = turnEvents(opts);
  const promptId = policy.grok && prompt ? randomUUID() : undefined;
  let sessionId;
  function notification(method, params, active) {
    session.update(method, params);
    if (!active || params?.sessionId !== sessionId || params._meta?.isReplay) return;
    if (promptId && params._meta?.promptId && params._meta.promptId !== promptId) return;
    if (method === 'session/update') events.update(params.update);
    else if (promptId) return grokCompletion(method, params, promptId);
  }
  const rpc = openAcp(opts, { ...policy, notification, permission: events.permission });
  try {
    sessionId = await session.start(rpc.request, opts.cwd, !prompt);
    if (!prompt) return session.catalog();
    await session.select(rpc.request, opts.modelId, prompt.length > 1);
    if (opts.signal?.aborted) throw aborted();
    try { opts.checkConnection(); }
    catch { throw new AcpError('The agent connection changed. Reconnect before sending.'); }
    const response = await rpc.request('session/prompt', {
      sessionId, prompt, ...(promptId && { _meta: { promptId, requestId: promptId } }),
    });
    return events.result(response);
  } finally {
    await rpc.close();
    events.finish();
  }
}

async function execute(opts, turn) {
  try { return await withAgent(opts, turn ? promptBlocks(opts) : undefined); }
  catch (error) {
    if (opts.signal?.aborted) throw aborted();
    if (error instanceof AcpError) throw error;
    throw new AcpError('Could not complete the ACP request.');
  }
}

export async function discoverAcp(opts) {
  return execute(opts, false);
}

export async function runAcpTurn(opts) {
  return execute(opts, true);
}
