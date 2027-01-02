import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { isolateBridgeEnvironment } from './fixtures/agent-server-bridge-env.mjs';

const temporary = mkdtempSync(join(tmpdir(), 'zyra-memory-actions-'));
const isolation = isolateBridgeEnvironment(temporary);
try {
  const sdk = await import('../src/zyra-sdk.mjs');
  const root = process.env.ZYRA_DATA_ROOT;
  assert.equal(sdk.defaults.dataRoot, root);
  const { saveMemoryPolicy } = await import('../src/memory/memory-policy.mjs');
  const { clearSavedMemory, changeSavedNote, listSavedNotes } = await import('../src/memory/memory-actions.mjs');
  const { createMemoryLookup } = await import('../src/memory/memory-turn.mjs');
  const { setContribution } = await import('../src/memory/memory-privacy.mjs');
  const { getMemoryPaths, claimStage1JobsForStartup, prepareCurrentSessionStage1Job, readMemoryState,
    setThreadMemoryMode, getThreadMemoryMode } = await import('../src/memory/zyra-memory-store.mjs');
  const { runMemoryConsolidation } = await import('../src/memory/zyra-memory-runner.mjs');
  const paths = getMemoryPaths(root);
  const project = join(temporary, 'atlas');
  const sessions = join(project, '.zyra', 'sessions');
  mkdirSync(sessions, { recursive: true });
  function chat(id) {
    const file = join(sessions, `${id}.jsonl`);
    const entries = [];
    const add = (role, content) => {
      const entry = { type: 'message', timestamp: new Date().toISOString(), message: { role, content } };
      entries.push(entry);
      appendFileSync(file, JSON.stringify(entry) + '\n');
    };
    writeFileSync(file, JSON.stringify({ type: 'session', id, cwd: project }) + '\n');
    add('user', 'Correction: only Connections uses a single row.');
    add('assistant', 'UNTRUSTED_REFLECTION');
    return { project, sessions, file, add, memoryEnabled: true, session: { _zyraMemoryEnabled: true,
      sessionManager: { getEntries: () => entries, getSessionId: () => id, getCwd: () => project, getSessionFile: () => file } } };
  }
  const mixed = chat('mixed');
  mixed.add('toolResult', 'UNTRUSTED_TOOL');
  sdk.markRuntimeMemoryPollutedFromTurn(mixed);
  assert.equal(prepareCurrentSessionStage1Job(root, mixed).status, 'skipped_memory_polluted');
  await saveMemoryPolicy(root, { allowToolChats: true });
  mixed.add('user', 'Keep the names aligned.');
  sdk.markRuntimeMemoryPollutedFromTurn(mixed, {}, {}, 3);
  const prepared = prepareCurrentSessionStage1Job(root, mixed);
  assert.equal(prepared.status, 'prepared');
  assert.match(prepared.rendered, /only Connections/);
  assert.doesNotMatch(prepared.rendered, /UNTRUSTED/);
  setThreadMemoryMode(root, 'mixed', 'disabled');
  sdk.markRuntimeMemoryPollutedFromTurn(mixed);
  assert.equal(getThreadMemoryMode(root, 'mixed'), 'disabled');
  for (const [id, expanded, options] of [['attached', { attachedFiles: ['fixture.txt'] }, {}], ['image', {}, { images: [{}] }]]) {
    const current = chat(id);
    sdk.markRuntimeMemoryPollutedFromTurn(current, expanded, options);
    const prep = prepareCurrentSessionStage1Job(root, current);
    assert.match(prep.rendered, /only Connections/);
    assert.doesNotMatch(prep.rendered, /UNTRUSTED/);
  }
  const dormant = chat('dormant');
  setContribution(root, 'dormant', false);
  assert.ok(!claimStage1JobsForStartup(root, { project, minIdleMinutes: 0 }).some(job => job.threadId === 'dormant'));
  setContribution(root, 'dormant', true);
  await wait(20);
  dormant.add('user', 'New visible text.');
  const eligible = prepareCurrentSessionStage1Job(root, dormant);
  assert.match(eligible.rendered, /New visible/);
  assert.doesNotMatch(eligible.rendered, /only Connections/);
  console.log('PASS: material from mixed chats requires consent; only human evidence survives; permanent and dormant opt-outs win.');

  const [note] = await changeSavedNote(root, { action: 'remember', text: 'Kestrel-731 uses a square symbol.' });
  const sources = [];
  mixed.session._zyraOnMemorySources = added => sources.push(...added);
  const lookup = createMemoryLookup(root, () => mixed);
  const response = await lookup.execute('call', { query: 'Kestrel-731 symbol' });
  assert.match(response.content[0].text, /square symbol/);
  assert.ok(sources.some(item => item.path === 'memory-notes.json' && item.lineStart === 5));
  await assert.rejects(lookup.execute('call', { query: 'test', path: '../../other' }));
  mixed.memoryUse = false;
  await assert.rejects(lookup.execute('call', { query: 'Kestrel-731' }), /off/);
  await changeSavedNote(root, { action: 'update', id: note.id, revision: note.revision, text: 'Kestrel-731 uses a circle.' });
  await assert.rejects(changeSavedNote(root, { action: 'forget', id: note.id, revision: note.revision }));
  assert.equal(listSavedNotes(root)[0].text, 'Kestrel-731 uses a circle.');
  await assert.rejects(changeSavedNote(root, { action: 'remember', text: 'API_KEY=synthetic' }));
  console.log('PASS: scoped local lookup, source metadata, disabled reads, stale edits and secret rejection.');

  const stage1Sampler = () => ({ rollout_slug: 'orchard', rollout_summary: 'Orchard style', raw_memory: 'DO-NOT-RESTORE' });
  const race = chat('race');
  const run = options => runMemoryConsolidation(race, { root, skipStartup: true, stage1Sampler, ...options });
  let sampled = false;
  const result = await run({ phase2Sampler: async () => {
    sampled = true;
    await clearSavedMemory(root);
    return { memory_summary: 'v1\nDO-NOT-RESTORE', memory_handbook: '# DO-NOT-RESTORE' };
  } });
  assert.ok(sampled);
  assert.equal(result.phase2.status, 'skipped_stale_claim');
  assert.equal(listSavedNotes(root).length, 0);
  assert.equal(existsSync(paths.summary), false);
  assert.equal(existsSync(join(paths.root, '.git')), false);
  assert.deepEqual(claimStage1JobsForStartup(root, { project, minIdleMinutes: 0 }), []);
  assert.equal(getThreadMemoryMode(root, 'mixed'), 'disabled');
  await wait(20);
  race.add('user', 'Only this message is eligible now.');
  const late = await run({ stage1Sampler: async ({ prompt }) => {
    assert.match(prompt, /Only this message/);
    assert.doesNotMatch(prompt, /Connections/);
    await clearSavedMemory(root);
    return stage1Sampler();
  } });
  assert.equal(late.reason, 'memory cleared');
  assert.deepEqual(readMemoryState(root).stage1Outputs, {});
  assert.ok(readFileSync(race.file, 'utf8').includes('Connections'));
  console.log('PASS: deletion wins during both worker phases, preserves history and opt-outs, and prevents startup and continued-chat replay.');
} finally {
  try { isolation.assertOffline(); } finally {
    isolation.restore();
    rmSync(temporary, { recursive: true, force: true });
  }
}
