import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';

const MAX_LINE = 16 * 1024 * 1024;
const SETUP_TIMEOUT = 30_000;
const TURN_IDLE_TIMEOUT = 30 * 60_000;
const cancelled = { outcome: { outcome: 'cancelled' } };

// Only locally authored messages cross the provider boundary. Never attach the
// peer's error.data, stderr, launch arguments, or an exception as a cause.
export class AcpError extends Error {}
export function aborted() {
  return Object.assign(new AcpError('The agent request was cancelled.'), { name: 'AbortError' });
}

export function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requestError(method, error, login) {
  if (error?.code === -32000 || method === 'authenticate') return new AcpError(login);
  if (error?.code === -32002) return new AcpError('The ACP session is no longer available.');
  if (error?.code === -32003) return new AcpError('The agent reported a usage limit.');
  return new AcpError(`The agent rejected ACP ${method}.`);
}

// One session per process, with sequential client requests. Reverse requests
// have an independent ID space and must not block the stdout reader.
export function openAcp({ launch, cwd, signal }, { args, login, notification, permission, cancelMeta, drain }) {
  if (signal?.aborted) throw aborted();
  if (!record(launch?.env) || !Array.isArray(launch.args) || !launch.args.every(v => typeof v === 'string') ||
      typeof launch.command !== 'string' || !isAbsolute(launch.command) || typeof cwd !== 'string' || !isAbsolute(cwd)) {
    throw new AcpError('An absolute ACP executable, directory and isolated launch environment are required.');
  }
  let child;
  try {
    child = spawn(launch.command, [...launch.args, ...args], {
      cwd, env: launch.env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell: false,
    });
  } catch { throw new AcpError('Could not start the ACP agent.'); }

  let pending, failure, timer, quiet, deadline, closed = false, nextId = 1;
  const approvals = new Set();
  const exited = new Promise(resolve => child.once('close', resolve));
  const protocolError = () => new AcpError('The agent sent an invalid ACP response.');
  const disconnected = () => fail(new AcpError('The ACP agent disconnected unexpectedly.'));

  function send(message) {
    if (closed) return;
    try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); }
    catch { disconnected(); }
  }

  function answer(id, result) {
    if (approvals.delete(id)) send({ id, result });
  }

  function settle() {
    clearTimeout(timer);
    clearTimeout(quiet);
    clearTimeout(deadline);
    quiet = deadline = undefined;
    const request = pending;
    pending = undefined;
    for (const id of approvals) answer(id, cancelled);
    if (failure) request?.reject(failure);
    else request?.resolve(request.result);
  }

  function fail(error) {
    if (closed || failure) return;
    failure = error instanceof AcpError ? error : new AcpError('Could not process the ACP response.');
    if (pending?.method === 'session/prompt' && !pending.replied) {
      send({ method: 'session/cancel', params: { sessionId: pending.sessionId, _meta: cancelMeta } });
    }
    settle();
  }

  // Grok can end the RPC just before its last chunks. Wait for two quiet
  // 150ms intervals (bounded); prefer the RPC over the correlated extension.
  function collect(result, replied) {
    if (replied || !pending.result) pending.result = result;
    pending.replied ||= replied;
    if (!drain || pending.method !== 'session/prompt') return settle();
    deadline ??= setTimeout(settle, 2_000);
    clearTimeout(quiet);
    quiet = setTimeout(settle, 300);
  }

  function receive(message) {
    if (!record(message) || message.jsonrpc !== '2.0') throw protocolError();
    const { id, method, params, result, error } = message;
    if (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id)) throw protocolError();
    if (method !== undefined) {
      if (typeof method !== 'string' || result !== undefined || error !== undefined) throw protocolError();
      const active = pending?.method === 'session/prompt';
      if (id === undefined) {
        const completion = notification(method, params, active);
        if (!failure && active && params?.sessionId === pending.sessionId) {
          timer.refresh();
          if (completion) collect(completion, false);
          else quiet?.refresh();
        }
        return;
      }
      if (method !== 'session/request_permission') {
        send({ id, error: { code: -32601, message: 'Method not supported' } });
        return;
      }
      if (approvals.has(id)) throw protocolError();
      if (!active || pending.result || params?.sessionId !== pending.sessionId || params._meta?.isReplay ||
          (pending.promptId && params._meta?.promptId && params._meta.promptId !== pending.promptId)) {
        return send({ id, result: cancelled });
      }
      approvals.add(id);
      permission(params).then(value => answer(id, value), () => answer(id, cancelled));
      return;
    }
    if (!pending || id !== pending.id || pending.replied || (result === undefined) === (error === undefined)) {
      throw protocolError();
    }
    if (error !== undefined) {
      pending.replied = true;
      throw requestError(pending.method, error, login);
    }
    if (!record(result)) throw protocolError();
    // Apply a snapshot in wire order, before any subsequent notifications
    // coalesced into this same stdout chunk (before the caller resumes).
    pending.accept?.(result);
    collect(result, true);
  }

  let fragment = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    if (failure || closed) return;
    try {
      const lines = chunk.split('\n');
      lines[0] = fragment + lines[0];
      fragment = lines.pop();
      if (fragment.length > MAX_LINE) throw protocolError();
      for (const line of lines) {
        if (failure || closed) break;
        if (line.length > MAX_LINE) throw protocolError();
        if (line.trim()) receive(JSON.parse(line));
      }
    } catch (error) { fail(error instanceof AcpError ? error : protocolError()); }
  });
  child.once('error', () => fail(new AcpError('Could not start the ACP agent.')));
  child.stdin.on('error', disconnected);
  child.stdout.on('error', disconnected);
  child.stdout.once('end', () => {
    if (closed) return;
    if (pending?.result && !fragment.trim()) settle();
    else disconnected();
  });
  const abort = () => fail(aborted());
  signal?.addEventListener('abort', abort, { once: true });

  async function request(method, params, accept) {
    if (failure) throw failure;
    if (closed || pending) throw new AcpError('Invalid ACP request sequence.');
    const id = nextId++;
    const result = await new Promise((resolve, reject) => {
      pending = { id, method, sessionId: params.sessionId, promptId: params._meta?.promptId, resolve, reject, accept };
      timer = setTimeout(() => fail(new AcpError(`ACP ${method} timed out.`)),
        method === 'session/prompt' ? TURN_IDLE_TIMEOUT : SETUP_TIMEOUT);
      send({ id, method, params });
    });
    // A fatal notification (e.g. sign-out) in the same read must invalidate
    // even the final setup reply, when there will be no next request.
    if (failure) throw failure;
    return result;
  }

  async function close() {
    closed = true;
    signal?.removeEventListener('abort', abort);
    // Flush cancellation and deny outstanding requests before forced teardown.
    child.stdin.end();
    const kill = setTimeout(() => {
      child.kill('SIGKILL');
      child.stdout.destroy();
      child.stdin.destroy();
    }, 500);
    await exited;
    clearTimeout(kill);
  }
  return { request, close };
}
