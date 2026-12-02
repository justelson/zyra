import assert from 'node:assert/strict';
import { createTuiModelCatalog, resolveTuiModel } from '../src/agent-server/tui-model-catalog.mjs';
import { normalizeCodexServiceTierPreference } from '../src/codex-service-tier-preference.mjs';
import { renderStatusBox } from '../src/terminal-blocks.mjs';
import { stripAnsi, renderLinesWithinWidth } from '../src/tui/render-utils.mjs';

const local = { getAvailable() { throw new Error('Local catalog must not be consulted'); }, authStorage: {}, bound() { return this; } };
const catalog = createTuiModelCatalog(local); // Legacy attach with no metadata.
assert.deepEqual(catalog.registry.getAvailable(), []);
assert.equal(catalog.registry.authStorage, local.authStorage);
assert.equal(catalog.registry.bound(), local);
assert.equal(resolveTuiModel(catalog.registry, 'fixture/model').contextWindow, 0);
const info = { id: 'fixture/nested/model', label: 'Host model', contextWindow: 20000, supportedEfforts: ['low', 'high'], inputModes: ['text'] };
catalog.replace([info]);
assert.equal(catalog.registry.find('fixture', 'nested/model').name, 'Host model');
assert.equal(catalog.registry.hasConfiguredAuth({ provider: 'fixture', id: 'nested/model' }), true);
assert.equal(catalog.registry.hasConfiguredAuth({ provider: 'local', id: 'only' }), false);
assert.deepEqual(catalog.registry.zyraOpenAIModelCatalog.get('fixture')[0].supportedEfforts, ['low', 'high']);
catalog.registry.refresh();
catalog.registry.registerProvider('local', {});
assert.equal(catalog.registry.getAvailable().length, 1, 'Local provider mutations cannot alter host authority');
assert.deepEqual(catalog.registry.getAll(), catalog.registry.getAvailable());
assert.equal(resolveTuiModel(catalog.registry, info.id).contextWindow, 20000);
assert.equal(resolveTuiModel(catalog.registry, 'fixture/new', { ...info, id: 'fixture/new' }).contextWindow, 20000);
assert.equal(resolveTuiModel(catalog.registry, 'fixture/unknown', info).contextWindow, 0);
for (const bad of [null, {}, [info, null], [info, { id: 'bare' }], [{ id: 'fixture/' }]]) {
  assert.throws(() => catalog.replace(bad), /catalog/i);
  assert.equal(catalog.registry.getAvailable().length, 1, 'Invalid responses cannot partially erase a valid catalog');
}
const result = catalog.registry.getAvailable(); result.length = 0;
assert.equal(catalog.registry.getAvailable().length, 1);
catalog.replace([]);
assert.deepEqual(catalog.registry.getAvailable(), []);
for (const [input, expected] of [['normal', 'default'], ['fast', 'priority'], ['cheap', 'flex'], ['auto', 'auto'], ['ultrafast', 'ultrafast'], ['invalid', undefined]]) assert.equal(normalizeCodexServiceTierPreference(input), expected);
for (const width of [40, 80, 120]) {
  // Status boxes retain their existing 64-column minimum; the real component
  // host applies renderLinesWithinWidth before handing rows to the terminal.
  const rendered = renderLinesWithinWidth(renderStatusBox({ model: 'fixture/model', host: {
    stateDirectory: '/fixture/Zyra Preview/assistant/agent-server', channel: 'desktop',
    namespaceId: 'synthetic-namespace', connection: 'connected', runtimeRevision: 'a'.repeat(64),
  } }, undefined, width), width).map(stripAnsi);
  assert.ok(rendered.every(line => line.length <= width), `Host diagnostics fit ${width} columns`);
  for (const label of ['Host state', 'Host channel', 'Namespace', 'Host connection', 'Host revision']) assert.ok(rendered.some(line => line.includes(label)));
}
console.log('Host catalog leaf checks: legacy metadata, replacement, invalid/empty responses, bound auth facade, tier aliases and 40/80/120-column diagnostics passed.');
