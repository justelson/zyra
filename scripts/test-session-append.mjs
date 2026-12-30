import assert from 'node:assert/strict';
import { appendFileSync, closeSync, existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZyraSessionFileManager } from '../src/agent-server/zyra-session-file.mjs';
import { openSessionForAppend } from '../src/runtime/engine/src/core/session-compat.js';
import { SessionManager } from '../src/runtime/engine/src/core/session-manager.js';

// Run under the same Bun as the packaged terminal, as well as Node. Checking
// only in-memory entries misses a file that was opened without append mode.
const directory = mkdtempSync(join(tmpdir(), 'zyra-append-'));
try {
  const file = join(directory, 'session.jsonl');
  const header = { type: 'session', version: 3, id: 'local', cwd: directory, timestamp: new Date().toISOString() };
  const server = ZyraSessionFileManager.create(file, directory, header);
  server.appendMessage({ role: 'user', content: 'first' });
  const original = readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(original.split('\n')[0]), header);
  assert.throws(() => openSessionForAppend(file, true), { code: 'EEXIST' });
  const engine = SessionManager.open(file, directory);
  engine.appendCustomEntry('second', { label: '✓' });
  server.appendMessage({ role: 'user', content: 'third' });
  const persisted = readFileSync(file, 'utf8');
  assert.ok(persisted.startsWith(original));
  const rows = persisted.trimEnd().split('\n').map(line => JSON.parse(line));
  assert.equal(rows.length, 4);
  assert.equal(rows[2].data.label, '✓');
  assert.equal(rows[3].parentId, rows[2].id);
  assert.throws(() => engine.appendCustomEntry('stale', {}), /reload/i);
  assert.equal(readFileSync(file, 'utf8'), persisted);

  const fd = openSessionForAppend(file);
  try {
    appendFileSync(file, 'peer\n');
    writeFileSync(fd, 'local\n');
  } finally { closeSync(fd); }
  assert.equal(readFileSync(file, 'utf8'), persisted + 'peer\nlocal\n');
  unlinkSync(file);
  assert.throws(() => openSessionForAppend(file), { code: 'ENOENT' });
  assert.equal(existsSync(file), false);
  console.log('PASS session append preserves prior bytes, exclusive creation, peer appends, stale and removed sessions.');
} finally {
  rmSync(directory, { recursive: true, force: true });
}
