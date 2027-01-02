import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { replaceFileWithRetry } from '../file-replacement.mjs';
import { withProviderStoreLock } from '../provider-transactions.mjs';

// Keep cutoffs outside the generated workspace. Deletion, rebuilding an index,
// or another chat's startup scan must never re-import the earlier transcript.
export function settingsPath(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('An absolute Zyra data root is required.');
  const settings = path.join(root, '.zyra');
  for (const dir of [settings, path.join(settings, 'memory')]) {
    const entry = lstatSync(dir, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error('Unsafe memory directory.');
  }
  return settings;
}

function readFence(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (Number.isSafeInteger(value.after) && value.after >= 0 && typeof value.blocked === 'boolean') return value;
  } catch (error) {
    if (error.code === 'ENOENT') return { after: 0, blocked: false };
  }
  return { after: Number.MAX_SAFE_INTEGER, blocked: true };
}

export function atomicText(file, text) {
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
    replaceFileWithRetry(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

const fenceFile = root => path.join(path.resolve(root), '.zyra', 'memory-boundary.json');
export const memoryBoundary = root => readFence(fenceFile(root));
export const withMemoryLock = (root, work) => withProviderStoreLock(fenceFile(root), work);
export function writeBoundary(root, value) { atomicText(fenceFile(root), JSON.stringify(value)); }

function chatFence(root, id) {
  const key = String(id).trim().replace(/[^a-zA-Z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 120);
  return path.join(path.resolve(root), '.zyra', 'memory-privacy', createHash('sha256').update(key).digest('hex') + '.json');
}

export function setContribution(root, id, enabled) {
  if (!id) return;
  const file = chatFence(root, id);
  const current = readFence(file);
  if (current.blocked === !enabled) return;
  const folder = path.dirname(file);
  settingsPath(root);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder).isDirectory()) throw new Error('Unsafe memory privacy directory.');
  atomicText(file, JSON.stringify({ blocked: !enabled, after: Date.now() }));
}

export function contributionFence(root, id) {
  const global = memoryBoundary(root);
  const chat = readFence(chatFence(root, id));
  return { blocked: global.blocked || chat.blocked, after: Math.max(global.after, chat.after) };
}

export function eligibleEntries(root, id, entries) {
  const { blocked, after } = contributionFence(root, id);
  if (blocked) return [];
  if (!after) return entries;
  return entries.filter(entry => {
    const timestamp = entry?.timestamp ?? entry?.message?.timestamp;
    return (typeof timestamp === 'number' ? timestamp : Date.parse(timestamp)) > after;
  });
}
