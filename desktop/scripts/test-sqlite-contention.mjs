import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { buildSync } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
async function load(file) {
  const entry = fileURLToPath(new URL('../src/main/assistant/' + file + '.ts', import.meta.url));
  const { outputFiles } = buildSync({
    entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'esm', target: 'node22'
  });
  return import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
}
const { openNativeAssistantDatabase } = await load('native-sqlite-adapter');
const { withSqliteContentionRetry } = await load('sqlite-contention');
const { initializeAssistantPersistenceSchema } = await load('persistence-utils');
const { loadAssistantPersistenceRecord, readAssistantPersistenceRecord } = await load('persistence-read');
const dir = mkdtempSync(join(tmpdir(), 'zyra-busy-'));
const file = join(dir, 'events.sqlite');
const delay = monitorEventLoopDelay({ resolution: 10 });
const db = await openNativeAssistantDatabase(file);
const blocker = new DatabaseSync(file);
let release;
try {
  initializeAssistantPersistenceSchema(db);
  blocker.exec(`
    PRAGMA foreign_keys = OFF;
    BEGIN IMMEDIATE;
    INSERT INTO assistant_meta (key, value) VALUES ('snapshotSequence', '42');
    INSERT INTO assistant_messages (id, thread_id, role, text, streaming, created_at, updated_at)
      VALUES ('orphan', 'missing-thread', 'user', 'test', 0, 'a', 'a');
  `);
  assert.throws(() => readAssistantPersistenceRecord(db), /database is locked/);
  release = setTimeout(() => blocker.exec('COMMIT'), 60);
  const startup = await loadAssistantPersistenceRecord(db);
  assert.equal(startup.snapshot.snapshotSequence, 42, 'restart the metadata reads after the writer commits');
  assert.deepEqual(db.exec('SELECT id FROM assistant_messages'), [], 'clean up the newly committed orphan');
  assert.deepEqual(startup, readAssistantPersistenceRecord(db));

  // Once cleanup has committed, later repairs must not cause it to run again.
  const query = db.exec.bind(db);
  let lateReads = 0;
  db.exec = (sql, ...params) => {
    if (/FROM assistant_sessions\s+ORDER BY/.test(sql) && ++lateReads === 1) throw new Error('database is locked');
    return query(sql, ...params);
  };
  try {
    await assert.rejects(loadAssistantPersistenceRecord(db), /database is locked/);
    assert.equal(lateReads, 1);
  } finally {
    db.exec = query;
  }
  console.log('Startup contention recovered current metadata and repaired the orphan without replaying later work');

  db.run('CREATE TABLE test_events(id INTEGER PRIMARY KEY)');
  blocker.exec('BEGIN IMMEDIATE');
  delay.enable();
  release = setTimeout(() => blocker.exec('ROLLBACK'), 10000);
  for (const i of [1, 2, 3]) await withSqliteContentionRetry(() => db.run('INSERT INTO test_events VALUES (?)', [i]));
  assert.deepEqual(db.exec('SELECT id FROM test_events ORDER BY rowid')[0].values, [[1],[2],[3]]);
  const p99 = delay.percentile(99) / 1e6;
  console.log('Ten-second writer lock, all three events in order, p99 heartbeat ms', p99);
  assert.ok(p99 < 100);
} finally {
  clearTimeout(release);
  delay.disable();
  blocker.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
