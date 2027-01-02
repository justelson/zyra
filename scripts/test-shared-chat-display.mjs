// Two real Desktop-channel servers with separate state and one project transcript.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import lockfile from 'proper-lockfile';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { ZyraAgentServer } from '../src/agent-server/server.mjs';
import { ZyraAgentServerClient } from '../src/agent-server/client.mjs';
import { CanonicalChatCatalog } from '../src/agent-server/catalog.mjs';

const home = mkdtempSync(join(tmpdir(), 'zyra-chat-display-'));
const project = join(home, 'project');
const id = 'fixture-shared-title';
const state = profile => join(home, profile, 'assistant', 'agent-server');
const options = profile => ({ root: home, stateDirectory: state(profile), channel: 'desktop' });
const time = new Date().toISOString();
const line = entry => JSON.stringify(entry) + '\n';
const entry = (role, content) => line({ type: 'message', id: content, timestamp: time, message: { role, content } });
function transcript(folder, name = 'sample', sessionId = id) {
  const dir = join(folder, '.zyra', 'sessions');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.jsonl`);
  writeFileSync(file, line({ type: 'session', id: sessionId, cwd: folder, timestamp: time })
    + entry('user', 'How do we make our chart readable?') + entry('assistant', 'Use column labels.')
    + line({ type: 'session_info', name: 'Original chart' }));
  return file;
}
const file = transcript(project);
const original = readFileSync(file);
const running = new Set();
async function start(profile, folder = project) {
  const changes = [];
  class Worker extends EventEmitter {
    isAlive() { return true; }
    async request(type) { return type === 'connect' ? { threadId: id, sessionName: 'Original chart', cwd: folder } : {}; }
    dispose() {}
  }
  const server = new ZyraAgentServer({ ...options(profile), endpoint: 0, createWorker: () => new Worker() });
  await server.start();
  const client = new ZyraAgentServerClient({ ...options(profile), clientId: `display-${running.size}`, surface: 'desktop', autoStart: false });
  const host = { server, client, changes,
    async close() { client.close(); await server.stop(); running.delete(host); },
    list: async () => (await client.request('catalog.list', { project: folder, includeArchived: true })).chats,
    get: async () => (await client.request('catalog.get', { session: id })).chat,
    set: async patch => (await client.request('catalog.update', { session: id, ...patch })).chat,
  };
  running.add(host);
  await client.connect();
  client.on('catalog-changed', ({ change }) => changes.push(change));
  assert.equal((await host.list()).length, 1);
  return host;
}
async function changed(host) {
  const until = Date.now() + 3500;
  while (Date.now() < until && !host.changes.some(change => change.metadata && change.canonicalChatId === id)) await delay(20);
  assert.ok(host.changes.some(change => change.metadata && change.canonicalChatId === id), 'live peer must receive the ordinary catalog invalidation');
}
const extract = chat => [chat.title, chat.titleSource, chat.settled, chat.settlementManual, chat.archived, chat.workContext?.shortName];

// Pre-upgrade installs have only the catalog's general update time for a
// rename or unarchive, but already have separate settlement and work times.
async function legacyProfiles() {
  const folder = join(home, 'legacy');
  const sessionId = 'legacy-chart';
  transcript(folder, 'chart', sessionId);
  const old = '2025-06-02T00:00:00Z', recent = '2025-08-02T00:00:00Z';
  const load = (name, metadata) => {
    mkdirSync(state(name), { recursive: true });
    writeFileSync(join(state(name), 'chat-catalog-v1.json'), JSON.stringify({ version: 1, metadata: { [sessionId]: metadata } }));
    return new CanonicalChatCatalog(options(name));
  };
  const dev = load('Zyra-dev-legacy', { title: 'Earlier name', titleSource: 'manual', updatedAt: old,
    archived: true, archivedAt: old, settlement: { state: 'settled', changedAt: recent, messageCount: 2 },
    workContext: { kind: 'design', shortName: 'Proportions', updatedAt: recent }, lastSeenCompletedTurnId: 'private' });
  const prod = load('Zyra-dev-recent', { title: 'Revised name', titleSource: 'manual', updatedAt: recent,
    archived: false, settlement: { state: 'active', changedAt: old, messageCount: 2 } });
  const list = async catalog => (await catalog.list({ project: folder, includeArchived: true }))[0];
  try {
    await list(dev);
    const expected = ['Revised name', 'manual', true, true, false, 'Proportions'];
    assert.deepEqual(extract(await list(prod)), expected);
    assert.deepEqual(extract(await list(dev)), expected);
    assert.equal((await list(prod)).lastSeenCompletedTurnId, null);
    await dev.updateChat(sessionId, { cwd: home });
    assert.deepEqual(extract(await list(dev)), expected, 'a local folder edit must not resurrect a stale legacy name or archive choice');
    assert.deepEqual(extract(await list(prod)), expected);
    assert.equal((await list(prod)).cwd, folder, 'a host-local working directory remains local');
  } finally {
    await dev.index.closeModelBackfill();
    await prod.index.closeModelBackfill();
  }
}
async function nonblockingDisplayWrite() {
  const catalog = new CanonicalChatCatalog(options('Zyra-dev-queue'));
  const store = catalog.sharedDisplay;
  const project = store.project(join(home, 'large-display'));
  store.ensureDirectory();
  const release = await lockfile.lock(project.file, { realpath: false });
  let released = false, yielded = false;
  const unlock = delay(75).then(async () => { released = true; await release(); });
  try {
    await store.write(project, rows => {
      assert.ok(released, 'the contended writer yields to the timer that releases its lock');
      for (let i = 0; i < 1000; i++) {
        rows[i] = { toJSON() {
          if (i === 0) setImmediate(() => { yielded = true; });
          if (i === 999) assert.ok(yielded, 'large writes must allow another event between serialization chunks');
          return { title: `Chart ${i} ${'x'.repeat(200)}`, titleSource: 'manual' };
        } };
      }
    });
    const saved = JSON.parse(readFileSync(project.file, 'utf8'));
    assert.equal(Object.keys(saved).length, 1000);
    assert.match(saved[999].title, /^Chart 999 /);
  } finally {
    await unlock;
    await catalog.index.closeModelBackfill();
  }
}

async function preexistingCollision() {
  const roots = ['left', 'right'].map(name => join(home, 'copies', name));
  const sessionId = 'copied-legacy-id';
  for (const folder of roots) transcript(folder, 'copy', sessionId);
  const profile = 'Zyra-dev-copied';
  mkdirSync(state(profile), { recursive: true });
  writeFileSync(join(state(profile), 'chat-catalog-v1.json'), JSON.stringify({ version: 1,
    projects: roots.map(path => ({ path })), metadata: { [sessionId]: {
      title: 'Unattributed legacy title', titleSource: 'manual', archived: true, updatedAt: time,
      settlement: { state: 'settled', changedAt: time, messageCount: 2 }
    } } }));
  for (const project of [undefined, roots[0]]) {
    const catalog = new CanonicalChatCatalog(options(profile));
    try {
      const list = async opt => (await catalog.list({ ...opt, includeArchived: true }))[0];
      const expected = ['Original chart', null, false, false, false, undefined];
      assert.deepEqual(extract(await list({ project })), expected, 'never guess the owner of an unbound legacy ID');
      assert.deepEqual(extract(await list({ allProjects: true })), expected);
      await assert.rejects(catalog.updateChat(sessionId, { title: 'Guess' }), /identity changed/);
      for (const [i, folder] of roots.entries()) {
        const peer = new CanonicalChatCatalog(options(`Zyra-dev-copy-${i}`));
        try { assert.deepEqual(extract((await peer.list({ project: folder, includeArchived: true }))[0]), expected); }
        finally { await peer.index.closeModelBackfill(); }
      }
    } finally { await catalog.index.closeModelBackfill(); }
  }
}

async function firstScanBatch() {
  const folder = join(home, 'batch');
  const ids = ['alpha', 'bravo', 'charlie'];
  for (const sessionId of ids) transcript(folder, sessionId, sessionId);
  const reader = new CanonicalChatCatalog(options('Zyra-dev-reader'));
  const writer = new CanonicalChatCatalog(options('Zyra-dev-writer'));
  const batches = [];
  const stop = reader.sharedDisplay.watch((changed, discover) => batches.push([changed.sort(), discover]));
  try {
    await reader.list({ project: folder });
    writer.registerProject(folder);
    for (const key of ids) writer.record.metadata[key] = { title: `Review ${key}`, titleSource: 'manual', updatedAt: time };
    writer.persist();
    await writer.list({ project: folder });
    const deadline = Date.now() + 3500;
    while (!batches.length && Date.now() < deadline) await delay(20);
    await delay(150);
    assert.deepEqual(batches, [[ids, false]], 'one peer import must invalidate the catalog only once');
    assert.deepEqual((await reader.list({ project: folder })).map(row => row.title).sort(), ids.map(key => `Review ${key}`));
  } finally {
    stop();
    await reader.index.closeModelBackfill();
    await writer.index.closeModelBackfill();
  }
}
try {
  await preexistingCollision();
  await nonblockingDisplayWrite();
  await legacyProfiles();
  await firstScanBatch();
  let dev = await start('Zyra Preview');
  const prod = await start('Zyra');
  assert.notEqual(dev.server.paths.namespaceId, prod.server.paths.namespaceId);
  const expected = ['Improve chart', 'manual', true, true, true, 'Chart labels'];
  await dev.set({ title: expected[0], settled: true, archived: true });
  await dev.server.catalog.setWorkContext(id, { kind: 'design', shortName: expected[5], folderPath: null });
  assert.deepEqual(extract(await prod.get()), expected, 'same saved chat must carry its display state across installations');
  await changed(prod);
  await delay(150);
  assert.equal(dev.changes.filter(change => change.metadata && change.canonicalChatId === id).length, 1,
    'the local catalog update must not echo back through the directory watcher');
  assert.deepEqual(extract((await prod.list())[0]), expected);
  assert.deepEqual(extract((await prod.client.request('catalog.history', { session: id })).history.chat), expected);
  assert.equal((await prod.client.request('catalog.list', { project })).chats.length, 0, 'archive filter uses the shared choice');
  assert.equal((await prod.client.request('catalog.list', { project, query: 'improve', includeArchived: true })).chats.length, 1);
  await assert.rejects(prod.set({ title: 'Late refresh', titleSource: 'refresh' }), /manually named/);
  await assert.rejects(prod.set({ title: 'Lost edit', expectedTitle: 'Original chart' }), /title changed/);
  assert.equal(await prod.server.catalog.updateChat(id, { title: 'Stale model', titleSource: 'model', expectedTitle: 'Original chart', initialTitleOnly: true }), null);
  assert.equal((await prod.set({ settled: false, settlementIfAbsent: true })).settled, true);
  const attached = await prod.client.attach({ project, session: id, localThreadId: 'private-alias' });
  assert.equal(attached.connected.sessionName, expected[0], 'a session_info title must not displace a shared rename');
  assert.equal(dev.server.sessions.has(id), false, 'workers are not shared');
  assert.equal(dev.server.catalog.resolveAlias('private-alias'), 'private-alias');
  prod.server.catalog.markCompletionSeen(id, 'private-receipt', time);
  assert.equal((await dev.get()).lastSeenCompletedTurnId, null);
  const events = [];
  prod.client.on('session-event', packet => { if (packet.event.type === 'session_metadata') events.push(packet.event); });
  await dev.set({ title: 'Confirmed chart' });
  const deadline = Date.now() + 2500;
  while (!events.some(event => event.title === 'Confirmed chart') && Date.now() < deadline) await delay(20);
  assert.equal(events.filter(event => event.title === 'Confirmed chart').length, 1, 'the already attached chat receives a single peer rename');
  dev.changes.length = 0;
  await prod.set({ archived: false, settled: false, title: 'Weekly report', expectedTitle: 'Confirmed chart' });
  await changed(dev);
  const next = ['Weekly report', 'manual', false, true, false, 'Chart labels'];
  assert.deepEqual(extract(await dev.get()), next);
  await dev.close();
  dev = await start('Zyra Preview');
  assert.deepEqual(extract(await dev.get()), next, 'old local fields must not return at restart');
  await Promise.all([dev.set({ settled: true }), prod.set({ title: 'October report' })]);
  for (const host of [dev, prod]) assert.deepEqual(extract(await host.get()), ['October report', 'manual', true, true, false, 'Chart labels']);
  assert.deepEqual(readFileSync(file), original, 'metadata must never be written into the conversation');
  const session = prod.server.sessions.get(id);
  session.activeRequestContext = { turnId: 'shared-new-work' };
  const persist = prod.server.catalog.persist;
  const errors = [];
  prod.server.on('catalog-write-error', error => errors.push(error.message));
  prod.server.catalog.persist = () => { throw new Error('Synthetic local catalog write failure'); };
  try { session.worker.emit('event', { type: 'agent_start' }); }
  finally { prod.server.catalog.persist = persist; }
  assert.deepEqual(errors, ['Synthetic local catalog write failure']);
  assert.equal(session.latestTurn.state, 'running', 'a settlement write error must not interrupt the turn');
  const reviveDeadline = Date.now() + 3500;
  while ((await dev.get()).settled && Date.now() < reviveDeadline) await delay(20);
  assert.equal((await dev.get()).settled, false, 'new work clears the shared settlement');
  session.worker.emit('event', { type: 'agent_end', messages: [] });
  await dev.set({ settled: true });
  appendFileSync(file, entry('user', 'And the next column?'));
  for (const host of [prod, dev]) {
    const updated = await host.get();
    assert.equal(updated.messageCount, 3, 'direct get must invalidate stale chat counts');
    assert.equal(updated.settled, false, 'appended messages revive a settled chat');
    assert.equal(updated.settlementManual, false);
  }
  await prod.set({ settled: true });
  await prod.close();
  const cold = await start('Zyra-dev');
  assert.deepEqual(extract(await cold.get()), ['October report', 'manual', true, true, false, 'Chart labels']);
  assert.equal((await cold.get()).lastSeenCompletedTurnId, null);
  const other = join(home, 'other-project');
  transcript(other);
  const unrelated = await start('Zyra-dev-other', other);
  assert.deepEqual(extract(await unrelated.get()), ['Original chart', null, false, false, false, undefined], 'a matching ID is not sufficient');
  for (const opt of [{ ...options('Zyra'), channel: 'other', stateDirectory: state('Zyra-dev-debug') }, options('unrelated')]) {
    const catalog = new CanonicalChatCatalog(opt);
    assert.equal((await catalog.list({ project }))[0].title, 'Original chart', 'arbitrary host roots remain independent');
  }
  const conflict = new CanonicalChatCatalog(options('Zyra-dev-collision'));
  await conflict.list({ project });
  await conflict.updateChat(id, { title: 'Private to this transcript' });
  const copied = (await conflict.list({ project: other }))[0];
  assert.equal(copied.title, 'Original chart', 'one host indexing two files with the same id must not publish a title into both');
  assert.equal((await unrelated.get()).title, 'Original chart', 'colliding metadata never reaches the unrelated peer');
  await conflict.index.closeModelBackfill();
  await dev.set({ title: 'October report' });
  await dev.set({ deleted: true });
  assert.equal((await cold.get()).title, 'October report', 'a local delete cannot delete or rename a peer chat');
  console.log('Shared Desktop chat display: two live hosts, cold Dev, legacy conflicts, contended and failed writes, batched notices, stale titles, work, archive, activity, ownership and unrelated projects passed.');
} finally {
  for (const host of running) await host.close();
  rmSync(home, { recursive: true, force: true });
}
