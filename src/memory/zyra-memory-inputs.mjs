import { readFileSync, statSync } from 'node:fs';

// A worker may keep many chats alive. Bound both text and metadata per active
// session. Never cache the ledger, mode decisions, usage updates or search hits.
const sessions = new WeakMap();
const MAX_FILES = 384;
const MAX_CHARS = 1024 * 1024;

export function clearMemoryInputs(session) {
  sessions.delete(session);
}

export function beginMemoryInputs(session) {
  const verified = new Map();
  if (!session || typeof session !== 'object') return { verified };
  const previous = sessions.get(session);
  const next = new Map();
  sessions.set(session, next);
  let chars = 0;

  function read(file) {
    // Enumerate the directory on every retrieval and check each live file.
    // Change time and identity also catch same-length edits and replacements.
    const info = statSync(file, { bigint: true });
    const stamp = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':');
    const cached = previous?.get(file);
    const text = cached?.stamp === stamp ? cached.text : readFileSync(file, 'utf8');
    if (info.isFile() && info.ino !== 0n && next.size < MAX_FILES && chars + text.length <= MAX_CHARS) {
      next.set(file, { stamp, text });
      chars += text.length;
    }
    return text;
  }

  return { verified, read };
}
