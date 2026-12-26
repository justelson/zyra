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

  // This peer commits both pieces together. No returned snapshot may combine
  // one generation's selection metadata with another generation's session.
  function commitGeneration(sequence) {
    blocker.exec(`
      BEGIN IMMEDIATE;
      UPDATE assistant_meta SET value = '${sequence}' WHERE key = 'snapshotSequence';
      INSERT INTO assistant_sessions (id, title, mode, project_path, archived, created_at, updated_at)
        VALUES ('project', 'Version ${sequence}', 'work', '/fixture', 0, 'a', 'a')
        ON CONFLICT (id) DO UPDATE SET title = excluded.title, project_path = excluded.project_path;
      COMMIT;
    `);
  }
  const query = db.exec.bind(db);
  const run = db.run.bind(db);
  const generation = ({ snapshot }) => [snapshot.snapshotSequence, snapshot.sessions[0]?.title];
  let beforeCleanup, duringRead;
  try {
    db.run = (sql, ...params) => {
      if (sql === 'BEGIN IMMEDIATE') {
        db.run = run;
        commitGeneration(43);
      }
      return run(sql, ...params);
    };
    beforeCleanup = generation(await loadAssistantPersistenceRecord(db));
    db.exec = (sql, ...params) => {
      const rows = query(sql, ...params);
      if (/FROM assistant_meta\b/.test(sql)) {
        db.exec = query;
        commitGeneration(44);
      }
      return rows;
    };
    duringRead = generation(await loadAssistantPersistenceRecord(db));
  } finally {
    db.run = run;
    db.exec = query;
  }
  assert.deepEqual([beforeCleanup, duringRead], [[43, 'Version 43'], [43, 'Version 43']]);
  assert.deepEqual(generation(readAssistantPersistenceRecord(db)), [44, 'Version 44']);

  let cleanups = 0;
  let metaReads = 0;
  try {
    db.run = (sql, ...params) => {
      if (sql === 'BEGIN IMMEDIATE') cleanups++;
      return run(sql, ...params);
    };
    db.exec = (sql, ...params) => {
      if (/FROM assistant_meta\b/.test(sql) && ++metaReads === 1) throw new Error('database is locked');
      return query(sql, ...params);
    };
    assert.deepEqual(generation(await loadAssistantPersistenceRecord(db)), [44, 'Version 44']);
    assert.equal(metaReads, 2, 'the first read still retries contention');
    assert.equal(cleanups, 1, 'a read retry must not replay a committed cleanup');
  } finally {
    db.run = run;
    db.exec = query;
  }

  // An empty projectless session looks invalid. Another writer can restore
  // its project while startup is still reading. Never delete that newer row.
  blocker.exec("UPDATE assistant_sessions SET project_path = NULL WHERE id = 'project'");
  let attemptedRepairs = 0;
  let staleCode;
  let rollbacks = 0;
  cleanups = 0;
  try {
    db.run = (sql, ...params) => {
      if (sql === 'BEGIN IMMEDIATE') cleanups++;
      if (sql === 'ROLLBACK') rollbacks++;
      if (/DELETE FROM assistant_sessions WHERE id =/.test(sql) && ++attemptedRepairs === 1) {
        commitGeneration(45);
        try {
          return run(sql, ...params);
        } catch (error) {
          staleCode = error.errcode;
          throw error;
        }
      }
      return run(sql, ...params);
    };
    const repaired = await loadAssistantPersistenceRecord(db);
    assert.equal(staleCode, 517, 'the WAL peer forced SQLITE_BUSY_SNAPSHOT');
    assert.equal(rollbacks, 1);
    assert.equal(attemptedRepairs, 1);
    assert.equal(cleanups, 1, 're-read the snapshot without repeating committed cleanup');
    assert.deepEqual(generation(repaired), [45, 'Version 45']);
    assert.equal(repaired.snapshot.sessions[0].projectPath, '/fixture');
  } finally {
    db.run = run;
  }
  assert.deepEqual(generation(readAssistantPersistenceRecord(db)), [45, 'Version 45']);

  // A native constraint can have exactly the text matched by the generic
  // contention retry helper. The result code must take precedence.
  blocker.exec("UPDATE assistant_sessions SET project_path = NULL WHERE id = 'project'");
  db.run(`CREATE TEMP TRIGGER refuse_repair BEFORE DELETE ON assistant_sessions
    BEGIN SELECT RAISE(ABORT, 'database is locked'); END`);
  let rejectedRepairs = 0;
  try {
    db.run = (sql, ...params) => {
      if (/DELETE FROM assistant_sessions WHERE id =/.test(sql)) assert.equal(++rejectedRepairs, 1);
      return run(sql, ...params);
    };
    await assert.rejects(loadAssistantPersistenceRecord(db), { errcode: 1811, message: 'database is locked' });
    assert.equal(rejectedRepairs, 1);
  } finally {
    db.run = run;
    db.run('DROP TRIGGER refuse_repair');
    commitGeneration(46);
  }

  // Ambiguous outcomes never enter the retry loop, even when the injected
  // fault carries a genuine contention code. The real peer observes commits.
  for (const fault of ['rollback', 'cleanup-committed', 'snapshot-committed']) {
    const busy = Object.assign(new Error('database is locked'), { errcode: 5 });
    const failedRollback = Object.assign(new Error('database is locked'), { errcode: 5 });
    let starts = 0;
    let commits = 0;
    try {
      db.run = (sql, ...params) => {
        if (sql.startsWith('BEGIN')) assert.ok(++starts <= (fault === 'cleanup-committed' ? 1 : 2));
        if (sql === 'ROLLBACK' && fault === 'rollback') throw failedRollback;
        const result = run(sql, ...params);
        if (sql === 'COMMIT' && ++commits === (fault === 'cleanup-committed' ? 1 : 2)) throw busy;
        return result;
      };
      db.exec = (sql, ...params) => {
        if (fault === 'rollback' && /FROM assistant_meta\b/.test(sql)) throw busy;
        return query(sql, ...params);
      };
      await assert.rejects(loadAssistantPersistenceRecord(db), error =>
        error instanceof AggregateError && error.errors[0] === busy &&
        (fault !== 'rollback' || error.errors[1] === failedRollback));
      assert.equal(commits, fault === 'snapshot-committed' ? 2 : 1);
    } finally {
      db.run = run;
      db.exec = query;
      if (fault === 'rollback') run('ROLLBACK');
    }
  }

  // A late message-only error is not evidence of a stale SQLite snapshot.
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
