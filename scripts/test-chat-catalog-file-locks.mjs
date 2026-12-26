import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CanonicalChatCatalog } from '../src/agent-server/catalog.mjs';

const directory = await mkdtemp(path.join(tmpdir(), 'zyra-catalog-locks-'));
const originalRename = fs.renameSync;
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
    assert.equal(attempts, code === 'EPERM' ? 6 : 1, 'retries remain bounded and permanent failures propagate immediately');
  }
  const reopened = () => new CanonicalChatCatalog({ stateDirectory: directory });
  const active = reopened();
  const attachment = { canonicalChatId: 'current', localThreadId: 'ui', project: path.join(directory, 'first'), surface: 'desktop' };
  let writes = 0;
  fs.renameSync = (...args) => { writes++; return originalRename(...args); };
  syncBuiltinESMExports();
  active.recordAttachment(attachment);
  assert.equal(writes, 1);
  for (let i = 0; i < 20; i++) active.recordAttachment(attachment);
  assert.equal(writes, 1, 'repeated attachment must not rewrite the catalog');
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
  const failed = { ...attachment, localThreadId: 'unconfirmed', surface: 'mobile' };
  fs.renameSync = () => { throw Object.assign(new Error('No space'), { code: 'ENOSPC' }); };
  syncBuiltinESMExports();
  assert.throws(() => active.recordAttachment(failed), { code: 'ENOSPC' });
  assert.equal(reopened().resolveAlias('unconfirmed'), 'unconfirmed');
  fs.renameSync = originalRename;
  syncBuiltinESMExports();
  active.recordAttachment(failed);
  assert.equal(reopened().resolveAlias('unconfirmed'), 'current', 'a failed persist must retry even if memory already contains the attachment');
  console.log('Chat catalog file locks: atomic retry, bounded failure and preserved prior bytes passed.');
} finally {
  fs.renameSync = originalRename;
  syncBuiltinESMExports();
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
