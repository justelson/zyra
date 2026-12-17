import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { transformSync } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
async function load(file) {
  const source = readFileSync(new URL('../src/main/assistant/' + file + '.ts', import.meta.url), 'utf8');
  const { code } = transformSync(source, { loader: 'ts', format: 'esm', target: 'node22' });
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}
const { openNativeAssistantDatabase } = await load('native-sqlite-adapter');
const { withSqliteContentionRetry } = await load('sqlite-contention');
const dir = mkdtempSync(join(tmpdir(), 'zyra-busy-'));
const file = join(dir, 'events.sqlite');
const delay = monitorEventLoopDelay({ resolution: 10 });
const db = await openNativeAssistantDatabase(file);
const blocker = new DatabaseSync(file);
let release;
try {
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
