import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateBridgeEnvironment, fixtureModel } from './fixtures/agent-server-bridge-env.mjs';

const dir = mkdtempSync(path.join(os.tmpdir(), 'zyra-terminal-model-parity-'));
const isolation = isolateBridgeEnvironment(dir);
const canonical = 'chat:terminal-model-parity';
const known = { id: fixtureModel, label: 'Host fixture', supportedEfforts: ['low', 'high'], inputModes: ['text'], contextWindow: 32768 };
const added = { id: 'openai-codex/gpt-6.2-sol', label: 'New host model', supportedEfforts: ['low', 'max'], inputModes: ['text', 'image'], contextWindow: 500000 };
let server, desktop, mobile, tui;
const chat = { canonicalChatId: canonical, project: dir, cwd: dir, title: 'Synthetic terminal parity' };
const catalog = { registerProject: () => dir, find: async () => chat, resolveAlias: value => value || '', recordAttachment() {}, updateChat: async () => chat, list: async () => [chat], snapshot: () => ({ projects: [{ path: dir }] }) };
class Worker extends EventEmitter {
  config = { model: fixtureModel, thinking: 'high', codexServiceTier: 'default', runtimeMode: 'approval-required', profile: 'default', webSearch: false, webFetch: false };
  models = [known]; calls = []; alive = true; failRefresh = false; malformed = false;
  isAlive() { return this.alive; }
  async request(type, payload) {
    this.calls.push({ type, payload });
    if (type === 'connect') return { threadId: canonical, cwd: dir, config: { ...this.config }, modelInfo: known, availableModels: [...this.models], messages: [] };
    if (type === 'warmup') {
      await new Promise(resolve => setTimeout(resolve, 15));
      if (this.failRefresh) throw new Error('Synthetic catalog outage');
      return { models: this.malformed ? null : [...this.models] };
    }
    if (type === 'configure') {
      Object.assign(this.config, payload);
      this.emit('event', { type: 'session_config', ...this.config, modelInfo: this.models.find(model => model.id === this.config.model) });
      return { config: { ...this.config } };
    }
    return { ok: true };
  }
  dispose() { this.alive = false; }
  sendControlResponse() {}
}
const worker = new Worker();
async function until(predicate) {
  for (let i = 0; i < 150; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.ok(predicate(), 'Canonical parity event did not propagate');
}
try {
  const { ZyraAgentServer } = await import('../src/agent-server/server.mjs');
  const { ZyraAgentServerClient } = await import('../src/agent-server/client.mjs');
  const { createZyraTuiClientRuntime } = await import('../src/agent-server/tui-runtime.mjs');
  const { setModel, setCodexMode, describeRuntime, getZyraThinkingLevel } = await import('../src/zyra-sdk.mjs');
  const { handleSlash } = await import('../src/slash-command-handlers.mjs');
  server = new ZyraAgentServer({ stateDirectory: dir, root: process.cwd(), catalog, createWorker: () => worker });
  await server.start();
  desktop = new ZyraAgentServerClient({ stateDirectory: dir, autoStart: false, clientId: 'parity:desktop', surface: 'desktop' });
  mobile = new ZyraAgentServerClient({ stateDirectory: dir, autoStart: false, clientId: 'parity:mobile', surface: 'mobile' });
  await mobile.attach({ project: dir, session: canonical });
  const firstView = (await desktop.request('catalog.list', {})).chats[0];
  assert.deepEqual(firstView.config, { model: fixtureModel, thinking: 'high', runtimeMode: 'approval-required', codexServiceTier: 'default' }, 'Desktop receives only the live composer fields before attaching');
  await desktop.request('session.join', { session: canonical, lastSequence: 0 });
  process.env.ZYRA_TERMINAL_HOST = 'preview';
  tui = await createZyraTuiClientRuntime({ project: dir, session: canonical, agentServer: { stateDirectory: dir, autoStart: true, verifyRuntimeRevision: true } });
  assert.equal(tui.agentServer.client.autoStart, false, 'Explicit host must not start or replace a server');
  assert.equal(tui.agentServer.client.verifyRuntimeRevision, false, 'A different source checkout must not trigger replacement');
  delete process.env.ZYRA_TERMINAL_HOST;
  assert.equal(describeRuntime(tui).host.stateDirectory, dir);
  assert.equal(describeRuntime(tui).host.connection, 'connected');
  assert.deepEqual(tui.session.modelRegistry.getAvailable().map(model => model.name), ['Host fixture'], 'TUI must use the host catalog, not a separately discovered local list');
  const desktopEvents = [], mobileEvents = [];
  desktop.on('session-event', message => desktopEvents.push(message.event));
  mobile.on('session-event', message => mobileEvents.push(message.event));
  worker.models = [known, added];
  const output = [];
  const ui = { info: message => output.push(message), block: lines => {
    assert.ok(lines.every(line => !line.includes('\n')), 'Terminal blocks receive separate render lines');
    output.push(lines.join('\n'));
  } };
  const countRefresh = () => worker.calls.filter(call => call.type === 'warmup').length;
  let before = countRefresh();
  const { createSlashSuggestions } = await import('../src/slash-suggestions.mjs');
  let refreshed = false;
  const suggest = createSlashSuggestions(tui, () => { refreshed = true; });
  suggest('/help');
  assert.equal(countRefresh(), before);
  assert(!suggest('/models ').some(item => item.value === added.id));
  suggest('/models g');
  await until(() => refreshed);
  assert(suggest('/models ').some(item => item.value === added.id));
  assert.equal(countRefresh(), before + 1, 'Opening and filtering the picker refreshes once');
  assert.equal(worker.calls.findLast(call => call.type === 'warmup').payload.skipAvailability, true);
  before = countRefresh();
  await handleSlash(tui, ui, '/models refresh');
  assert.equal(countRefresh(), before + 1, 'Manual refresh must request the remote catalog');
  assert.equal(worker.calls.findLast(call => call.type === 'warmup').payload.forceRefresh, true);
  assert.equal(worker.calls.findLast(call => call.type === 'warmup').payload.skipAvailability, true, 'Discovery does not make billable per-model probes');
  assert.ok(tui.session.modelRegistry.find('openai-codex', 'gpt-6.2-sol'));
  await handleSlash(tui, ui, '/models');
  assert.ok(output.some(text => text.includes(added.id)), 'The bare command must show a real host model list');
  assert.ok(!output.some(text => text.includes('Pinging OpenAI')));
  await handleSlash(tui, ui, '/models ping');
  assert.equal(worker.calls.findLast(call => call.type === 'warmup').payload.skipAvailability, false, 'Explicit ping retains host-side availability checks');
  await setModel(tui, added.id);
  await until(() => desktopEvents.some(event => event.model === added.id) && mobileEvents.some(event => event.model === added.id));
  assert.equal(tui.session.model.contextWindow, 500000);
  assert.equal(worker.config.model, added.id);

  // A host-first selection appears before the client has refreshed its picker.
  worker.models = [known, added, { ...added, id: 'openai-codex/newly-discovered' }];
  before = countRefresh();
  await setModel(tui, 'openai-codex/newly-discovered');
  assert.equal(countRefresh(), before + 1);
  assert.equal(worker.calls.findLast(call => call.type === 'warmup').payload.forceRefresh, true);
  assert.equal(worker.config.model, 'openai-codex/newly-discovered');
  await assert.rejects(setModel(tui, 'openai-codex/not-present'), error => /connected host/i.test(error.message) && !/not authenticated/.test(error.message));

  before = countRefresh();
  await Promise.all([tui.agentServer.refreshModels(), tui.agentServer.refreshModels()]);
  assert.equal(countRefresh(), before + 1, 'Concurrent host refreshes are coalesced');
  const oldIds = tui.session.modelRegistry.getAvailable().map(model => model.id);
  worker.failRefresh = true;
  await assert.rejects(handleSlash(tui, ui, '/models refresh'), /catalog|refresh/i);
  assert.deepEqual(tui.session.modelRegistry.getAvailable().map(model => model.id), oldIds, 'Failed refresh preserves last authoritative list');
  worker.failRefresh = false; worker.malformed = true;
  await assert.rejects(tui.agentServer.refreshModels(), /catalog|response/i);
  assert.deepEqual(tui.session.modelRegistry.getAvailable().map(model => model.id), oldIds);
  worker.malformed = false; worker.models = [];
  await tui.agentServer.refreshModels();
  assert.deepEqual(tui.session.modelRegistry.getAvailable(), [], 'Authoritative empty list removes all entries');
  assert.equal(tui.session.model.contextWindow, 0, 'Removed selected model does not borrow stale capabilities');
  assert.equal(getZyraThinkingLevel(tui), worker.config.thinking, 'Unknown metadata must not erase host-reported effort');
  worker.models = [known, added];
  await tui.agentServer.refreshModels();
  await setModel(tui, added.id);

  setCodexMode(tui, 'fast');
  await until(() => worker.config.codexServiceTier === 'priority');
  const catalogConfig = (await desktop.request('catalog.get', { session: canonical })).chat.config;
  assert.equal(catalogConfig.codexServiceTier, 'priority', 'a speed-only update reaches the next catalog read');
  assert.equal(catalogConfig.runtimeMode, worker.config.runtimeMode);
  await until(() => mobileEvents.some(event => event.codexServiceTier === 'priority'));
  assert.ok(desktopEvents.some(event => event.codexServiceTier === 'priority'));
  await desktop.request('session.request', { sessionKey: canonical, type: 'configure', payload: { codexServiceTier: 'flex' } });
  await until(() => tui.codexServiceTier === 'flex');
  assert.equal(tui.codexServiceTierState.value, 'flex');
  const incoming = worker.calls.filter(call => call.type === 'configure').length;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(worker.calls.filter(call => call.type === 'configure').length, incoming, 'Incoming tier changes must not echo');
  const { createZyraUi } = await import('../src/zyra-ui.mjs');
  const { stripAnsi } = await import('../src/tui/render-utils.mjs');
  for (const columns of [40, 80, 120]) {
    const renderedUi = createZyraUi({ output: { columns, rows: 40, isTTY: false, write() {} } });
    renderedUi._debugBeginInteractiveForTests();
    await handleSlash(tui, renderedUi, '/models');
    await handleSlash(tui, renderedUi, '/session');
    const rows = renderedUi._debugRenderLinesForTests(columns).map(stripAnsi);
    assert.ok(rows.some(row => row.includes(added.id)), 'Real terminal renderer displays the host catalog');
    for (const label of ['Host state', 'Host channel', 'Namespace', 'Host connection', 'Host revision']) assert.ok(rows.some(row => row.includes(label)));
    assert.ok(rows.every(row => row.length <= columns), `Model list and diagnostics fit ${columns} columns`);
  }
  isolation.assertOffline();
  console.log('Terminal host models: discovery/list/select/removal/errors/concurrency and three-client model/tier propagation passed (isolated IPC; no provider calls).');
} finally {
  tui?.session.dispose(); mobile?.close(); desktop?.close(); await server?.stop();
  isolation.restore(); rmSync(dir, { recursive: true, force: true });
}
