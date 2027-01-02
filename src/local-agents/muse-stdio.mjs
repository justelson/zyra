import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join } from 'node:path';

// MSP v1: https://meta-models.github.io/muse-code-sdk/1.5/guides/msp-wire/
const MAX_FRAME = 10 * 1024 * 1024;
const windows = process.platform === 'win32';
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export class MuseError extends Error {}
export const protocolError = () => new MuseError('Invalid Muse Session Protocol response.');
export const cancelled = () => Object.assign(new MuseError('Muse Code stopped.'), { name: 'AbortError' });

// Commands, unlike RPC ids, require monotonically minted UUIDv7 handles.
function commandIds() {
  let last = 0n;
  return () => {
    const now = BigInt(Date.now()) << 12n;
    last = now > last ? now : last + 1n;
    const ms = (last >> 12n).toString(16).padStart(12, '0');
    const sequence = (0x7000n | (last & 0xfffn)).toString(16);
    return `${ms.slice(0, 8)}-${ms.slice(8)}-${sequence}${randomUUID().slice(18)}`;
  };
}

// Count bytes before decoding; UTF-8 characters can straddle pipe reads.
function reader(receive) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let fragments = [], size = 0;
  return chunk => {
    let start = 0;
    while (start < chunk.length) {
      const lf = chunk.indexOf(10, start);
      const bytes = chunk.subarray(start, lf === -1 ? chunk.length : lf);
      size += bytes.length;
      if (size > MAX_FRAME) throw protocolError();
      if (lf === -1) { fragments.push(bytes); return; }
      const line = decoder.decode(fragments.length ? Buffer.concat([...fragments, bytes], size) : bytes);
      fragments = [];
      size = 0;
      if (line.trim()) receive(JSON.parse(line), line.length);
      start = lf + 1;
    }
  };
}

function environment(source) {
  // Only the parent's isolated environment. Never inherit a key, provider
  // override, fail-open switch or raw transport trace (also case-insensitive).
  const env = Object.fromEntries(Object.entries(source).filter(([k]) => !/^(META|MUSE)_/i.test(k)));
  return { ...env, MUSE_NO_AUTO_UPDATE: '1', MUSE_SHELL_DROP_META_API_KEY: '1' };
}

async function shutdown(child, closed, env) {
  // EOF is the normal MSP shutdown. Bound it even if a tool inherits stdout
  // or the host has stopped reading a large pending write.
  child.stdin.end();
  const force = setTimeout(() => {
    if (!child.pid) return;
    if (!windows) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already exited */ }
    } else if (child.exitCode === null && child.signalCode === null && isAbsolute(env.SystemRoot ?? '')) {
      const killer = spawn(join(env.SystemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, stdio: 'ignore', env, timeout: 1000 });
      killer.on('error', () => child.kill('SIGKILL'));
    } else child.kill('SIGKILL');
    child.stdin.destroy();
    child.stdout.destroy();
  }, 700);
  const backstop = setTimeout(() => child.kill('SIGKILL'), 1800);
  try { await closed; } finally { clearTimeout(force); clearTimeout(backstop); }
}

// Own the process before the first byte. RPC responses and host requests have
// independent id spaces. Neither approval dialogs nor turn completion block reads.
export async function withMuseHost({ launch, cwd, signal }, probe, work) {
  if (signal?.aborted) throw cancelled();
  if (!record(launch?.env) || !Array.isArray(launch.args) || !launch.args.every(x => typeof x === 'string') ||
      typeof launch.command !== 'string' || !isAbsolute(launch.command) || typeof cwd !== 'string' || !isAbsolute(cwd)) {
    throw new MuseError('Muse Code requires an isolated launch environment and absolute paths.');
  }
  const env = environment(launch.env);
  // A sandbox-network launch keeps human review on serve (Meta 1.4.6).
  // Ephemeral hosts reject session/start.permissionProfile; verify the actual
  // reviewer before submitting. Never opt into workspace trust or userShell.
  const args = [...launch.args, 'serve', '--provider', 'meta', '--no-session-log', '--sandbox-network', 'proxy-only'];
  if (probe) args.push('--disable-shell', '--disable-write');
  let child;
  try {
    child = spawn(launch.command, args, { cwd, env, detached: true, windowsHide: true,
      shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
  } catch { throw new MuseError('Could not launch Muse Code.'); }
  const closed = new Promise(resolve => child.once('close', resolve));
  const pending = new Map();
  const fatal = Promise.withResolvers();
  const mint = commandIds();
  let nextId = 1, stopped = false, failure, exitTimer;
  const safe = error => error instanceof MuseError ? error : new MuseError('Muse Code transport failed.');
  function fail(error) {
    if (stopped || failure) return;
    failure = safe(error);
    fatal.reject(failure);
  }
  function write(frame) {
    const line = JSON.stringify({ jsonrpc: '2.0', ...frame });
    if (Buffer.byteLength(line) > MAX_FRAME) throw new MuseError('Muse Code input exceeds the 10 MiB frame limit.');
    child.stdin.write(line + '\n');
  }
  function request(method, params) {
    if (failure || stopped) throw failure ?? cancelled();
    const id = nextId++;
    write({ id, method, params });
    if (method === 'turn/start') host.interrupt = { sessionId: params.sessionId };
    const { promise, resolve, reject } = Promise.withResolvers();
    const timer = setTimeout(() => fail(new MuseError(`Muse Code ${method} timed out.`)), 25_000);
    pending.set(id, { resolve, reject, method, timer, commandId: params?.commandId });
    return promise;
  }
  const host = {
    request, fail, notify: method => write({ method }),
    command: (method, params) => request(method, { ...params, commandId: mint() }),
    get active() { return !stopped && !failure; },
    onEvent: undefined, interrupt: undefined,
  };
  const read = reader((frame, length) => {
    if (!host.active) return;
    if (!record(frame) || frame.jsonrpc !== '2.0') throw protocolError();
    const { method, params, id, result, error } = frame;
    if (method !== undefined) {
      if (typeof method !== 'string' || result !== undefined || error !== undefined) throw protocolError();
      if (id !== undefined) {
        if (!Number.isSafeInteger(id) || id < 1) throw protocolError();
        if (!host.interrupt || !['approval/request', 'userInput/request'].includes(method)) {
          write({ id, error: { code: -32601, message: 'Unsupported request' } });
          throw new MuseError('Unsupported Muse Code request.');
        }
        // MSP presentation receipt only. A decision needs its own command.
        write({ id, result: {} });
      } else if (method === 'approval/request' || method === 'userInput/request') throw protocolError();
      if (method === 'account/changed') throw new MuseError('Muse Code account changed. Reconnect to continue.');
      host.onEvent?.(method, params, length);
      return;
    }
    const rpc = pending.get(id);
    if (!rpc || (result === undefined) === (error === undefined)) throw protocolError();
    if (error !== undefined) {
      if (rpc.method === 'turn/start') host.interrupt = undefined;
      if (rpc.method === 'account/read') throw new MuseError('Cannot verify Muse Code login. Update Muse Code and run muse login.');
      throw new MuseError(`Muse Code rejected ${rpc.method}.`);
    }
    if (!record(result) || (rpc.commandId && rpc.method !== 'session/start' &&
        (result.commandId !== rpc.commandId || result.status !== 'accepted'))) throw protocolError();
    // An abort or account change may be the very next frame in this pipe
    // read, before the command's promise continuation runs.
    if (rpc.method === 'turn/start') {
      if (result.disposition !== 'started' || typeof result.turnId !== 'string' || !result.turnId) throw protocolError();
      host.interrupt.turnId = result.turnId;
    }
    clearTimeout(rpc.timer);
    pending.delete(id);
    rpc.resolve(result);
  });
  const disconnected = () => fail(new MuseError('Muse Code disconnected unexpectedly.'));
  child.once('error', disconnected);
  // The leader may exit while a descendant is still holding stdout. Allow
  // the last queued frames to drain, but never wait on that pipe forever.
  child.once('exit', () => { if (host.active) exitTimer = setTimeout(disconnected, 250); });
  child.stdin.on('error', disconnected);
  child.stdout.on('error', disconnected).once('end', disconnected).on('data', chunk => {
    if (host.active) {
      try { read(chunk); } catch (error) { fail(error instanceof MuseError ? error : protocolError()); }
    }
  });
  const abort = () => fail(cancelled());
  signal?.addEventListener('abort', abort, { once: true });
  try {
    if (signal?.aborted) abort();
    return await Promise.race([fatal.promise, work(host)]);
  } catch (error) {
    throw safe(error);
  } finally {
    stopped = true;
    clearTimeout(exitTimer);
    signal?.removeEventListener('abort', abort);
    if (host.interrupt && child.stdin.writable) {
      try { write({ id: nextId++, method: 'turn/interrupt', params: { ...host.interrupt, commandId: mint() } }); }
      catch { /* EOF and process termination still apply */ }
    }
    for (const rpc of pending.values()) {
      clearTimeout(rpc.timer);
      rpc.reject(failure ?? cancelled());
    }
    pending.clear();
    await shutdown(child, closed, env);
  }
}
