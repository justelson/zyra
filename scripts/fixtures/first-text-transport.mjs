// Loaded only by the isolated bridge fixture, after its network guard.
import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { appendFileSync } from 'node:fs';

const log = process.env.ZYRA_TEST_FIRST_TEXT_LOG;
if (!process.env.ZYRA_BRIDGE_TEST_NETWORK_LOG || !log) throw Error('First-text fixture requires network isolation.');
const record = data => appendFileSync(log, JSON.stringify({ at: performance.timeOrigin + performance.now(), ...data }) + '\n');
const blocked = globalThis.fetch;
globalThis.fetch = async (url, options) => /\/wham\/(usage|rate-limit-reset-credits)(\?|$)/.test(String(url?.url ?? url))
  ? Response.json({}) : blocked(url, options);

const replay = process.env.ZYRA_TEST_PERMISSION_REPLAY === '1';
const originalPrompt = 'local-fixture-check-approved Repeat these exact words';
const changedPrompt = originalPrompt + ' using the other echo';
if (replay) {
  // Observe the child independently of the decision and tool result. Windows
  // hands commands to its supervisor via stdin, so the echo is absent from argv.
  channel('child_process').subscribe(({ process: child }) => {
    child.once('spawn', () => {
      if (/supervisor-[a-f0-9]+\.exe$/i.test(child.spawnfile)
        || child.spawnargs.some(arg => arg.startsWith('echo ZYRA_LOCAL_SHELL_OK'))) {
        record({ kind: 'shell-start' });
      }
    });
  });
}

let sequence = 0;
globalThis.WebSocket = class FixtureSocket extends EventTarget {
  readyState = 0;

  constructor(url, { headers }) {
    super();
    assert.equal(url, 'wss://chatgpt.com/backend-api/codex/responses');
    record({ kind: 'handshake', route: headers['x-codex-routing-hint'] });
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    });
  }

  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }

  send(raw) {
    assert.equal(this.readyState, 1);
    const payload = JSON.parse(raw);
    record({ kind: 'send', model: payload.model, tier: payload.service_tier, bytes: Buffer.byteLength(raw),
      effort: payload.reasoning?.effort, continuation: !!payload.previous_response_id,
      persistent: payload.instructions?.includes('Persistent mode. Deadline ') === true });
    const id = ++sequence;
    // Only this isolated fixture can request the two fixed local checks.
    const input = payload.input ?? [];
    const tail = input.slice(input.findLastIndex(row => row.type === 'function_call_output') + 1);
    const check = process.env.ZYRA_TEST_SIDE_CHAT === '1'
      && JSON.stringify(tail.filter(row => row.role === 'user')).match(/local-fixture-check-(manual|side|limited|approved)/);
    if (process.env.ZYRA_TEST_SIDE_CHAT) record({ kind: 'inputs', id,
      repeats: tail.filter(row => row.role === 'user' && JSON.stringify(row.content).includes('Repeat these exact words')).length });
    // Record only fixed fixture labels and IDs. The transport can include
    // synthetic context after a prompt and after the continuation's outputs.
    let changed = false;
    if (replay) {
      const intent = row => {
        if (row.role !== 'user' || row.content?.length !== 1 || row.content[0].type !== 'input_text') return;
        const text = row.content[0].text;
        if (text === originalPrompt) return 'original';
        if (text === changedPrompt) return 'changed';
      };
      const prompts = tail.map(intent).filter(Boolean);
      changed = prompts.includes('changed');
      const latest = input.slice(input.findLastIndex(intent) + 1);
      const outputs = latest.filter(row => row.type === 'function_call_output').map(row => ({
        id: /^call_\d+_\d+$/.test(row.call_id) ? row.call_id : null,
        denied: /declined|denied/i.test(row.output),
        echo: /^Command completed\b[^\r\n]*\r?\nCommand: echo ZYRA_LOCAL_SHELL_OK\r?\n\r?\nZYRA_LOCAL_SHELL_OK$/.test(row.output),
      }));
      record({ kind: 'permission-wire', id, prompts, outputs });
    }
    const item = { type: 'message', role: 'assistant', id: 'msg_' + id, status: 'completed',
      content: [{ type: 'output_text', text: 'Hello', annotations: [] }] };
    const response = { id: 'resp_' + id, status: 'completed', output: [item],
      usage: { input_tokens: 100, output_tokens: 2, total_tokens: 102, input_tokens_details: { cached_tokens: 0 } } };
    setImmediate(() => {
      const emit = event => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
      emit({ type: 'response.created', response: { id: response.id, status: 'in_progress' } });
      if (check) {
        const output = [
          ['edit', { path: 'fixture-' + check[1] + '.txt', edits: [{ oldText: 'before', newText: 'after' }] }],
          ['bash', { command: changed ? 'echo ZYRA_LOCAL_SHELL_OK second' : 'echo ZYRA_LOCAL_SHELL_OK' }],
        ].map(([name, args], index) => ({ type: 'function_call', id: 'fc_' + id + '_' + index,
          call_id: 'call_' + id + '_' + index, name, arguments: JSON.stringify(args), status: 'completed' }));
        for (const [output_index, call] of output.entries()) {
          emit({ type: 'response.output_item.added', output_index, item: { ...call, arguments: '', status: 'in_progress' } });
          emit({ type: 'response.output_item.done', output_index, item: call });
        }
        emit({ type: 'response.completed', response: { ...response, output } });
        return;
      }
      emit({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } });
      emit({ type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
      emit({ type: 'response.output_text.delta', item_id: item.id, output_index: 0, content_index: 0, delta: 'Hello' });
      emit({ type: 'response.output_text.done', item_id: item.id, output_index: 0, content_index: 0, text: 'Hello' });
      emit({ type: 'response.output_item.done', output_index: 0, item });
      emit({ type: 'response.completed', response });
    });
  }
};
