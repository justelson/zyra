import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CanonicalChatIndex } from '../src/agent-server/chat-index.mjs';
import { getProjectSessionsDir } from '../src/project-paths.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'zyra-incremental-'));
const project = path.join(root, 'project'), sessions = getProjectSessionsDir(project);
const options = { stateDirectory: path.join(root, 'state') };
const file = i => path.join(sessions, `${i}.jsonl`);
const hot = '../synthetic:hot';
const entry = JSON.stringify({ type: 'message', message: { role: 'assistant', content: 'fixture' } }) + '\n';
let index = new CanonicalChatIndex(options);
const manifest = () => JSON.parse(readFileSync(index.file, 'utf8'));
try {
  mkdirSync(sessions, { recursive: true });
  for (let i = 0; i < 10; i++) writeFileSync(file(i), JSON.stringify({ type: 'session', id: i ? `cold-${i}` : hot }) + '\n' + entry);
  await index.listProjects([project]);
  const before = manifest().parts;
  assert.equal(Object.keys(before).length, 10);
  await index.closeModelBackfill();
  index = new CanonicalChatIndex(options);
  appendFileSync(file(0), entry.repeat(8200));
  assert.equal(index.history(hot, { limit: 1 }).pageInfo.totalEntries, 8202 - 1);
  const saving = index.checkpoint.flush();
  index.update(hot, { title: 'Latest' });
  index.persist();
  await saving;
  const after = manifest().parts;
  for (const id of Object.keys(before)) assert.equal(before[id] === after[id], id !== hot);
  assert.equal(readdirSync(index.checkpoint.parts).length, 10);
  const reopened = new CanonicalChatIndex(options);
  assert.equal(reopened.get(hot).title, 'Latest');
  assert.equal(reopened.history(hot, { limit: 2 }).entries.length, 2);
  rmSync(file(9));
  await index.listProjects([project]);
  await index.closeModelBackfill();
  assert(!existsSync(path.join(index.checkpoint.parts, before['cold-9'])));
  assert.equal(new CanonicalChatIndex(options).get('cold-9'), null);
  writeFileSync(path.join(index.checkpoint.parts, after[hot]), '{');
  index = new CanonicalChatIndex(options);
  assert.equal(index.get(hot), null);
  assert(index.get('cold-1'));
  await index.listProjects([project]);
  assert.equal(index.get(hot).entryCount, 8201);
  console.log('PASS: 1 changed part, 9 reused after restart; overlapping flush, deletion and corrupt-part recovery');
} finally {
  try { await index.closeModelBackfill(); } finally { rmSync(root, { recursive: true, force: true }); }
}
