import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isolateBridgeEnvironment } from './fixtures/agent-server-bridge-env.mjs';

const temporary = mkdtempSync(path.join(os.tmpdir(), 'zyra-slash-suggestions-'));
const isolation = isolateBridgeEnvironment(temporary);
process.env.ZYRA_ROOT = temporary;
try {
  const { getSlashSuggestions, applySlashSuggestion } = await import('../src/slash-suggestions.mjs');
  const { ACCESS_MODES } = await import('../src/slash-commands.mjs');
  const models = [
    { provider: 'openai-codex', id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol' },
    { provider: 'openai-codex', id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra' },
  ];
  const runtime = { project: temporary, session: { model: models[0], modelRegistry: { getAvailable: () => models } } };
  models[0].zyraModelInfo = { serviceTiers: ["fast", "ultrafast"] };
  runtime.codexServiceTier = "priority";
  const menu = getSlashSuggestions(runtime, "/").map(item => item.value);
  assert.ok(menu.includes("/login") && menu.includes("/logout") && menu.includes("/speed") && menu.includes("/usage") && !menu.includes("/mode"));
  assert.ok(getSlashSuggestions(runtime, "/diag").some(item => item.value === "/settings diagnostics"));
  const { parseSlashInput, listSlashCommands } = await import('../src/slash-commands.mjs');
  assert.deepEqual(menu, listSlashCommands().map(c => "/" + c.name));
  assert.deepEqual(getSlashSuggestions(runtime, "/chat ").map(x => x.value), ["switch", "info", "copy", "older", "settle", "reopen"]);
  assert.equal(parseSlashInput("/settings diagnostics json").command.name, "diagnostics");
  assert.equal(parseSlashInput("/settings diagnostics json").arg, "json");
  assert.equal(parseSlashInput("/chat settle").arg, "settle");
  assert.equal(parseSlashInput("/open files a b").arg, "a b");
  assert.equal(parseSlashInput("/agents run abc task").command.name, "agent");
  assert.equal(parseSlashInput("/usage limits").command.name, "usage");
  assert.equal(parseSlashInput("/mode fast").command.name, "speed");
  assert.equal(applySlashSuggestion("/settings statusline ",getSlashSuggestions(runtime,"/settings statusline minimal")[0]), "/settings statusline minimal");
  const themes = getSlashSuggestions(runtime, "/themes ");
  assert.ok(themes.length >= 70 && themes.every(item => item.previewTheme && item.preview));
  assert.ok(themes.some(item => item.value === "rose-pine-dawn"));
  const { EditorComponent } = await import('../src/tui/components/editor.mjs');
  const { stripAnsi } = await import('../src/tui/render-utils.mjs');
  const editor = new EditorComponent({ project: temporary, suggestions: text => getSlashSuggestions(runtime, text) });
  editor.setText('/themes rose');
  for (const width of [32, 40, 80]) {
    const rows = editor.render(width).map(stripAnsi);
    assert.ok(rows.filter(row => row.includes('rose-pine')).every(row => row.length <= width), 'theme swatches must fit the terminal');
  }
  editor.dispose();
  for (const cmd of ["/speed ", "/mode "]) {
    const speeds = getSlashSuggestions(runtime, cmd);
    assert.deepEqual(speeds.map(item => item.value), ["normal", "fast", "ultrafast"]);
    assert.ok(speeds[1].selected);
    assert.equal(applySlashSuggestion(cmd, speeds[2]), cmd + "ultrafast");
  }
  runtime.session.model = models[1];
  assert.ok(!getSlashSuggestions(runtime, "/speed ").some(item => item.value === "ultrafast"));
  runtime.session.model = models[0];
  const routes = ["example", "example-fast", "example-ultra-fast"].map(id => ({ provider: "opencode-harness", id }));
  const oc = { session: { model: routes[2], modelRegistry: { getAvailable: () => routes } } };
  assert.deepEqual(getSlashSuggestions(oc, "/speed ").map(item => item.value), ["normal", "fast", "ultrafast"]);
  assert.equal(getSlashSuggestions(oc, "/speed ")[2].selected, true);
  const suggestions = getSlashSuggestions(runtime, '/models ');
  assert.ok(suggestions.length >= 2);
  for (const item of suggestions) {
    const selected = applySlashSuggestion('/models ', item);
    assert.equal(typeof selected, 'string', 'applying a picker selection always returns editor text');
    assert.equal(selected, item.kind === 'custom-model' ? '/models ' : `/models ${item.value}`);
  }
  for (const command of ['/access ', '/permissions ']) {
    const options = getSlashSuggestions(runtime, command);
    assert.deepEqual(options.map(item => item.value), [...ACCESS_MODES]);
    for (const item of options) assert.equal(applySlashSuggestion(command, item), command + item.value);
    const filtered = getSlashSuggestions(runtime, command + 'sup');
    assert.deepEqual(filtered.map(item => item.value), ['supervised']);
  }
  for (const [text, item, expected] of [
    ['/thinking ', { kind: 'argument', value: 'medium' }, '/thinking medium'],
    ['/profile ', { kind: 'argument', value: 'builder' }, '/profile builder'],
    ['/mode ', { kind: 'argument', value: 'fast' }, '/mode fast'],
    ['/themes ', { kind: 'theme', value: 'vivid' }, '/themes vivid'],
    ['/theme ', { kind: 'theme', value: 'vivid' }, '/theme vivid'],
    ['/skill', { kind: 'skill', value: '/skill:review' }, '/skill:review '],
    ['/model', { kind: 'command', value: '/models', submitOnEnter: false }, '/models '],
    ['/quit', { kind: 'command', value: '/quit', submitOnEnter: true }, '/quit'],
    ['/agent ', { kind: 'agent-definition', value: 'reviewer' }, '/agent reviewer '],
    ['/workflow ', { kind: 'workflow-definition', value: 'check' }, '/workflow check '],
    ['Ask @agent-re', { kind: 'agent-mention', value: '@agent-reviewer' }, 'Ask @agent-reviewer'],
  ]) assert.equal(applySlashSuggestion(text, item), expected);
  assert.equal(applySlashSuggestion('/models ', null), '/models ');
  isolation.assertOffline();
  console.log('Slash picker selection: fresh model list, permission aliases, themes, Skills and commands: ok');
} finally {
  isolation.restore();
  rmSync(temporary, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
