import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CanonicalChatCatalog } from '../src/agent-server/catalog.mjs';

const directory = await mkdtemp(path.join(tmpdir(), 'zyra-catalog-locks-'));
const originalRename = fs.renameSync;
const originalRead = fs.readFileSync;
try {
  const catalog = new CanonicalChatCatalog({ stateDirectory: directory });
  catalog.registerProject(path.join(directory, 'first'));
  let attempts = 0;
  fs.renameSync = (...args) => {
    if (++attempts < 3) throw Object.assign(new Error('Fixture transient Windows file lock.'), { code: 'EPERM' });
    return originalRename(...args);
  };
  syncBuiltinESMExports();
  catalog.registerProject(path.join(directory, 'second'));
  assert.equal(attempts, 3, 'a short file lock retries the same atomic replacement');
  const saved = fs.readFileSync(catalog.paths.catalogFile, 'utf8');
  assert.equal(JSON.parse(saved).projects.length, 2, 'the complete catalog is persisted after the lock clears');

  for (const code of ['EPERM', 'ENOSPC']) {
    attempts = 0;
    const error = Object.assign(new Error('Fixture persistent write failure.'), { code });
    fs.renameSync = () => { attempts++; throw error; };
    syncBuiltinESMExports();
    assert.throws(() => catalog.registerProject(path.join(directory, code)), caught => caught === error);
    assert.equal(fs.readFileSync(catalog.paths.catalogFile, 'utf8'), saved, 'failed replacement preserves the last complete catalog');
    assert.deepEqual(fs.readdirSync(directory).filter(name => name.endsWith('.tmp')), [], 'failed replacement leaves no disposable catalog copy');
    assert.equal(attempts, code === 'EPERM' ? 6 : 1, 'retries remain bounded and permanent failures propagate immediately');
  }
  const reopened = () => new CanonicalChatCatalog({ stateDirectory: directory });
  const active = reopened();
  // Count attachment writes independently of periodic project timestamp updates.
  const attachment = { canonicalChatId: 'current', localThreadId: 'ui', surface: 'desktop' };
  let writes = 0;
  let reads = 0;
  fs.readFileSync = (file, ...args) => {
    if (file === active.paths.catalogFile) reads++;
    return originalRead(file, ...args);
  };
  const countWrite = (...args) => { writes++; return originalRename(...args); };
  fs.renameSync = countWrite;
  syncBuiltinESMExports();
  active.recordAttachment(attachment);
  assert.equal(writes, 1);
  for (let i = 0; i < 20; i++) active.recordAttachment(attachment);
  assert.equal(writes, 1, 'repeated attachment must not rewrite the catalog');
  assert.equal(reads, 0, 'unchanged attachments must not reparse the catalog');
  active.recordAttachment({ ...attachment, aliases: ['current'] });
  assert.equal(reopened().record.aliases.current, 'current', 'the first explicit self-alias is durable');
  active.recordAttachment({ ...attachment, surface: 'mobile' });
  assert.deepEqual(reopened().record.surfaces.current, ['desktop', 'mobile']);
  active.recordAttachment({ ...attachment, canonicalChatId: 'other' });
  assert.equal(reopened().resolveAlias('ui'), 'other');
  active.recordAttachment({ ...attachment, project: path.join(directory, 'third') });
  assert.equal(reopened().resolveAlias('ui'), 'current');
  const afterChange = writes;
  reopened().recordAttachment(attachment);
  assert.equal(writes, afterChange, 'a persisted mapping is reusable after restart');
  const peer = reopened();
  peer.recordAttachment({ ...attachment, canonicalChatId: 'peer', aliases: ['peer-only'], surface: 'tui' });
  active.recordAttachment(attachment);
  const restored = reopened();
  assert.equal(restored.resolveAlias('ui'), 'current', 'reattachment restores an alias another writer changed');
  assert.equal(restored.resolveAlias('peer-only'), 'peer', 'unrelated mappings from the other writer survive');
  assert.deepEqual(restored.record.surfaces.peer, ['tui']);
  assert.deepEqual(active.projectChatMetadata({ canonicalChatId: 'peer' }).aliases, ['peer-only']);
  // The server registers a project before it resolves a mobile creation alias.
  peer.recordAttachment({ canonicalChatId: 'phone', localThreadId: 'creation', surface: 'mobile' });
  const beforeProject = writes;
  fs.readFileSync = () => { throw Object.assign(new Error('Fixture unreadable catalog'), { code: 'EACCES' }); };
  syncBuiltinESMExports();
  const fourth = path.join(directory, 'fourth');
  assert.throws(() => active.registerProject(fourth), { code: 'EACCES' });
  assert.equal(writes, beforeProject, 'failed reload cannot replace a newer catalog');
  fs.readFileSync = originalRead;
  syncBuiltinESMExports();
  active.registerProject(fourth);
  assert.equal(active.resolveAlias('creation'), 'phone');
  assert.equal(reopened().resolveAlias('creation'), 'phone', 'project registration preserves a newer creation alias');
  assert.equal(reopened().resolveAlias('ui'), 'current', 'a stale peer does not overwrite unrelated aliases');
  const failed = { ...attachment, localThreadId: 'unconfirmed', surface: 'mobile' };
  const noSpace = () => { throw Object.assign(new Error('No space'), { code: 'ENOSPC' }); };
  fs.renameSync = noSpace;
  syncBuiltinESMExports();
  assert.throws(() => active.recordAttachment(failed), { code: 'ENOSPC' });
  assert.equal(Object.hasOwn(reopened().record.aliases, 'unconfirmed'), false);
  fs.renameSync = originalRename;
  syncBuiltinESMExports();
  active.recordAttachment(failed);
  assert.equal(reopened().resolveAlias('unconfirmed'), 'current', 'a failed persist must retry even if memory already contains the attachment');
  const pendingProject = path.join(directory, 'pending-project');
  fs.renameSync = noSpace;
  syncBuiltinESMExports();
  assert.throws(() => active.registerProject(pendingProject), { code: 'ENOSPC' });
  assert.throws(() => active.registerProject(pendingProject), { code: 'ENOSPC' }, 'a recent in-memory timestamp must not mask another failure');
  assert.equal(reopened().projectPaths().includes(pendingProject), false);
  const beforeRetry = writes;
  fs.renameSync = countWrite;
  syncBuiltinESMExports();
  active.registerProject(pendingProject);
  assert.ok(reopened().projectPaths().includes(pendingProject), 'retry immediately persists a failed registration');
  active.registerProject(pendingProject);
  assert.equal(writes - beforeRetry, 1, 'only durable registrations receive the timestamp cooldown');
  console.log('Chat catalog file locks: atomic retry, bounded failure and preserved prior bytes passed.');
} finally {
  fs.renameSync = originalRename;
  fs.readFileSync = originalRead;
  syncBuiltinESMExports();
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
