import { randomBytes } from 'node:crypto';
import { requestV2 } from './harness-v2-client.mjs';
import { currentV2Messages } from './harness-v2-turn.mjs';
import { subscribeHarnessEvents } from './harness-events.mjs';
import { harnessImageFiles, harnessToolContext, harnessToolResults } from './harness-tool-context.mjs';
import { HarnessToolOutput } from './harness-tool-output.mjs';

const emptyUsage = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } });

/** Native tools pause here. Zyra executes their ordinary tool calls exactly once. */
export class HarnessToolConversation {
  constructor({ pollMs = 250, idleMs = 5 * 60_000, timeoutMs = 11 * 60_000 } = {}) {
    Object.assign(this, { pollMs, idleMs, timeoutMs });
    this.record = null;
    this.busy = false;
    this.disposed = false;
  }

  async rpc(record, method, input = {}, signal, timeoutMs = 10_000) {
    const response = await requestV2(record.client, `/rpc/zyra.tools/${method}`, { method: 'POST', signal, timeoutMs,
      body: { input: { sessionID: record.id, token: record.token, ...input } } });
    return response?.output;
  }

  async bind(record, input, signal) {
    // Only the first bind is safe to repeat. Never replay a result or an active turn.
    if (record.permissionKey !== undefined || record.active || input.results) return this.rpc(record, 'bind', input, signal);
    const deadline = performance.now() + Math.min(this.timeoutMs, 10_000);
    for (let delay = 75; ; delay = Math.min(delay * 2, 600)) {
      signal?.throwIfAborted();
      if (this.record !== record || this.disposed) throw new Error('OpenCode tool conversation closed during binding.');
      try {
        return await this.rpc(record, 'bind', input, signal, Math.max(1, Math.ceil(deadline - performance.now())));
      } catch (error) {
        if (error.code !== 'ZYRA_TOOLS_UNAVAILABLE') throw error;
        if (performance.now() + delay >= deadline) {
          throw Object.assign(new Error('OpenCode could not load Zyra tools. Your prompt was not sent. Try again.'),
            { code: 'ZYRA_TOOL_STARTUP_TIMEOUT', retryable: false });
        }
        await this.delay(signal, delay);
      }
    }
  }

  async step({ client, modelId, variant, context, signal, onProgress, onDelta, onMetric }) {
    if (this.busy || this.disposed) throw new Error('OpenCode tool conversation is unavailable.');
    this.busy = true; clearTimeout(this.timer);
    const started = performance.now();
    let events, wake, dirty = false, finished = false, firstText = false;
    const metric = (phase, extra = {}) => { try { onMetric?.({ phase, elapsedMs: Math.round(performance.now() - started), ...extra }); } catch {} };
    const identity = JSON.stringify([client.baseUrl, client.password, client.cwd, modelId, variant]);
    try {
      signal?.throwIfAborted();
      if (this.record?.identity !== identity) await this.clear();
      const binding = harnessToolContext(context);
      if (!this.record) {
        const slash = modelId.indexOf('/');
        if (slash < 1 || slash === modelId.length - 1) throw new Error('OpenCode requires a provider/model address.');
        const model = { providerID: modelId.slice(0, slash), id: modelId.slice(slash + 1), ...(variant ? { variant } : {}) };
        const created = await requestV2(client, '/session', { method: 'POST', signal,
          body: { title: 'Zyra conversation', agent: 'zyra-managed', model, location: { directory: client.cwd } } });
        if (!created?.data?.id) throw new Error('OpenCode did not create the tool conversation.');
        this.record = { id: created.data.id, client, identity, token: randomBytes(32).toString('hex'), pending: [], offsets: new Map(), usageByMessage: new Map(), images: new Set(), active: false };
        if (this.disposed) throw new Error('OpenCode tool conversation closed during creation.');
        metric('native-session', { reused: false, replayedMessages: 0 });
      } else metric('native-session', { reused: true, replayedMessages: 0 });
      const record = this.record;
      const output = new HarnessToolOutput(record.offsets, parts => {
        if (!firstText && parts.some(part => part.type === 'text' && part.text)) { firstText = true; metric('first-text'); }
        onProgress?.(parts);
      }, onDelta && ((type, delta) => {
        if (!firstText && type === 'text' && delta) { firstText = true; metric('first-text'); }
        onDelta(type, delta);
      }));
      const base = `/session/${encodeURIComponent(record.id)}`;
      const permissionKey = binding.tools.map(tool => tool.name).sort().join('\0');
      const images = harnessImageFiles(context, record.images);
      const userCount = context.messages.filter(message => message.role === 'user').length;
      const steering = userCount > record.userCount || images.files.length > 0;
      const results = record.pending.length ? harnessToolResults(context, record.pending) : null;
      // A single bind can release results only when no intervening permission
      // or steering write is required. Never retry a possibly delivered batch.
      const resume = results && record.bindResults && permissionKey === record.permissionKey && !steering;
      let delivered = record.active;
      if (!record.active) record.inputId = `msg_${randomBytes(16).toString('hex')}`;
      events = subscribeHarnessEvents(client, { fetchImpl: client.fetch ?? fetch, signal, onDisconnect: connected => {
        output.disconnected();
        if (connected && !finished) { dirty = true; wake?.(); }
      }, onEvent: event => {
        if (event.data?.sessionID !== record.id || finished || this.record !== record) return;
        if (event.type === 'session.inbox.delivered' && event.data.inboxID === record.inputId) delivered = true;
        if ((delivered && output.delta(event)) || ['rpc.zyra.tools.ready', 'session.tool.started', 'session.step.ended', 'session.step.failed'].includes(event.type)) {
          dirty = true; wake?.();
        }
      } });
      // Subscribe before bind: an inline resume can generate events before
      // the RPC returns. Always bind the exact current schemas and history.
      record.binding = this.bind(record, resume ? { ...binding, results } : binding, signal);
      const bound = await record.binding;
      record.binding = undefined;
      if (this.record !== record) throw new Error('OpenCode tool conversation closed during binding.');
      if (bound?.bound !== true) throw new Error('OpenCode did not acknowledge the Zyra tool binding.');
      record.bindResults = bound.bindResults === true;
      if (permissionKey !== record.permissionKey) {
        await requestV2(client, base, { method: 'PATCH', signal, body: { permissions: [
          { action: '*', resource: '*', effect: 'deny' },
          ...binding.tools.map(tool => ({ action: tool.name, resource: '*', effect: 'allow' })),
        ] } });
        record.permissionKey = permissionKey;
      }
      if (results) {
        if (steering) {
          // Steering joins the existing native execution before its next model
          // step; the request hook retains the exact canonical user message.
          const id = `msg_${randomBytes(16).toString('hex')}`;
          const admitted = await requestV2(client, `${base}/prompt`, { method: 'POST', signal,
            body: { id, text: 'Apply the latest Zyra steering.', delivery: 'steer', files: images.files } });
          if (admitted?.data?.id !== id) throw new Error('OpenCode did not acknowledge the steering input.');
        }
        const deliveredResults = resume ? bound : await this.rpc(record, 'results', { results }, signal);
        if (deliveredResults?.delivered !== true) throw new Error('OpenCode did not acknowledge the Zyra tool results.');
        record.pending = [];
      } else if (!record.active) {
        record.admittedAt = Date.now();
        record.boundaryId = null; record.usageByMessage.clear(); record.offsets.clear();
        // The request hook supplies structured canonical messages, including the
        // unchanged user prompt. This text is only native inbox attribution.
        const admitted = await requestV2(client, `${base}/prompt`, { method: 'POST', signal,
          body: { id: record.inputId, text: 'Continue the current Zyra request.', files: images.files } });
        if (admitted?.data?.id !== record.inputId) throw new Error('OpenCode did not acknowledge the requested input.');
        record.active = true;
      }
      record.userCount = userCount;
      record.images = images.keys;
      let failures = 0;
      for (;;) {
        signal?.throwIfAborted();
        if (performance.now() - started > this.timeoutMs) throw new Error('OpenCode model response exceeded its time limit. The completed Zyra tools were retained.');
        // Consume all prior wakes with this read. Only events arriving during
        // the read require another immediate observation.
        dirty = false;
        let snapshot, mailbox, status;
        try {
          // These reads are observational and safe to retry. Never resubmit a prompt.
          [snapshot, mailbox, status] = await Promise.all([
            currentV2Messages(client, record.id, record.inputId, { signal, fetchImpl: client.fetch ?? fetch, timeoutMs: 10_000, includeBoundaryId: record.boundaryId }),
            this.rpc(record, 'poll', {}, signal),
            requestV2(client, base, { signal, timeoutMs: 10_000 }),
          ]);
          failures = 0;
        } catch (error) {
          if (signal?.aborted || ++failures >= 3) throw error;
          await this.delay(signal); continue;
        }
        signal?.throwIfAborted();
        if (this.record !== record) throw new Error('OpenCode tool conversation is closed.');
        const assistants = snapshot.found ? snapshot.messages.filter(message => message.type === 'assistant') : [];
        const session = status?.data;
        const idleAt = typeof session?.time?.idle === 'number' ? session.time.idle : Date.parse(session?.time?.idle ?? '');
        if (['failed', 'interrupted'].includes(session?.outcome) && idleAt >= record.admittedAt) {
          throw new Error(assistants.find(message => message.error)?.error?.message || `The native OpenCode request ${session.outcome}. Check the provider connection.`);
        }
        const content = output.snapshot(assistants);
        for (const message of assistants) record.usageByMessage.set(message.id, message.tokens ?? {});
        if (!Array.isArray(mailbox?.calls)) throw new Error('OpenCode returned an invalid Zyra tool mailbox.');
        const calls = mailbox.calls;
        const last = assistants.at(-1);
        if (calls.length || last?.time?.completed && (last.error || ['stop', 'length'].includes(last.finish))) {
          output.commit();
          if (calls.length) {
            for (const call of calls) {
              if (!binding.tools.some(tool => tool.name === call.name)) throw new Error('OpenCode requested a tool outside this chat.');
              content.push({ type: 'toolCall', id: call.id, name: call.name, arguments: call.arguments });
            }
            record.pending = calls;
            record.boundaryId = last?.id;
            metric('tool-boundary', { toolCount: calls.length });
            return { content, stopReason: 'toolUse', usage: emptyUsage() };
          }
          const error = assistants.find(message => message.error)?.error;
          if (error) throw new Error(error.message || 'OpenCode generation failed.');
          record.active = false;
          const usage = emptyUsage();
          for (const tokens of record.usageByMessage.values()) {
            usage.input += tokens.input ?? 0; usage.output += tokens.output ?? 0;
            usage.cacheRead += tokens.cache?.read ?? 0; usage.cacheWrite += tokens.cache?.write ?? 0;
          }
          usage.totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
          this.timer = setTimeout(() => { void this.clear(); }, this.idleMs); this.timer.unref?.();
          return { content, stopReason: assistants.at(-1)?.finish === 'length' ? 'length' : 'stop', usage };
        }
        if (dirty) continue;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(done, events.connected ? Math.max(1000, this.pollMs) : this.pollMs);
          const aborted = () => { cleanup(); reject(signal.reason); };
          function cleanup() { clearTimeout(timer); signal?.removeEventListener('abort', aborted); wake = null; }
          function done() { cleanup(); resolve(); }
          wake = done;
          signal?.addEventListener('abort', aborted, { once: true });
          if (signal?.aborted) aborted();
        });
      }
    } catch (error) {
      await this.clear();
      if (signal?.aborted) throw error;
      if (error?.code === 'ZYRA_TOOL_STARTUP_TIMEOUT') throw error;
      // Do not classify a failed observation as a fresh, retryable user turn.
      throw Object.assign(new Error(`OpenCode response interrupted; completed tools were kept. ${error?.message ?? error}`), { retryable: false });
    } finally { finished = true; events?.close(); wake?.(); this.busy = false; metric('finished'); }
  }

  async delay(signal, duration = this.pollMs) {
    await new Promise((resolve, reject) => {
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(); };
      const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(signal.reason); };
      const timer = setTimeout(done, duration);
      signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    });
  }

  async clear() {
    clearTimeout(this.timer);
    const record = this.record; this.record = null;
    if (!record) return;
    const base = `/session/${encodeURIComponent(record.id)}`;
    // Disposal during bind must not race a late plugin registration. The
    // binding RPC has its own timeout and never waits for a model response.
    if (record.binding) await record.binding.catch(() => {});
    const signal = AbortSignal.timeout(2000);
    // Revoke native permissions before removing proxy definitions. Even if an
    // interrupt fails, unbinding must never reveal an allowed native file tool.
    const [revoked, interrupted] = await Promise.allSettled([
      requestV2(record.client, base, { method: 'PATCH', signal, body: { permissions: [{ action: '*', resource: '*', effect: 'deny' }] } }),
      record.active ? requestV2(record.client, `${base}/interrupt`, { method: 'POST', signal }) : Promise.resolve(),
    ]);
    await Promise.allSettled([
      ...(revoked.status === 'fulfilled' || interrupted.status === 'fulfilled' ? [this.rpc(record, 'unbind', {}, signal)] : []),
      requestV2(record.client, base, { method: 'DELETE', signal }),
    ]);
  }

  dispose() { this.disposed = true; return this.clear(); }
}
