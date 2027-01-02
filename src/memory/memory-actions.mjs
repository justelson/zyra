import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { atomicText, memoryBoundary, settingsPath, withMemoryLock, writeBoundary } from './memory-privacy.mjs';
import { createMemoryResetState, readMemoryStateFile, writeMemoryStateFile } from './zyra-memory-state.mjs';
import { redactSecrets } from './zyra-memory-prompts.mjs';

// Explicit user notes are not model output. Keep them out of the worker's
// baseline/diff, and replace the current value instead of replaying old notes.
const notesFile = root => path.join(settingsPath(root), 'memory-notes.json');
const MAX_NOTES = 80;
function validNote(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 500
    && !/[\x00-\x1f\x7f]/.test(value) && redactSecrets(value) === value;
}

export function listSavedNotes(root) {
  const file = notesFile(root);
  if (memoryBoundary(root).blocked) throw new Error('Memory deletion is incomplete.');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile() || stat.size > 256000) throw new Error('Unexpected memory notes file.');
  const notes = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(notes) || notes.length > MAX_NOTES || notes.some(note => !validNote(note?.text)
    || !/^[a-f0-9-]{36}$/.test(note.id) || !/^[a-f0-9-]{36}$/.test(note.revision))) throw new Error('Invalid saved notes.');
  return notes.map(({ id, revision, text }) => ({ id, revision, text }));
}

export async function changeSavedNote(root, change) {
  const file = notesFile(root);
  if (!change || typeof change !== 'object' || Array.isArray(change)) throw new Error('Invalid memory action.');
  const { action, id, revision, text } = change;
  const keys = { remember: 'action,text', update: 'action,id,revision,text', forget: 'action,id,revision' };
  if (!Object.hasOwn(keys, action) || typeof action !== 'string' || Object.keys(change).sort().join(',') !== keys[action]
    || (action !== 'forget' && !validNote(text))) throw new Error('Invalid memory action.');
  return withMemoryLock(root, () => {
    const notes = listSavedNotes(root);
    const index = notes.findIndex(note => note.id === id && note.revision === revision);
    if (action !== 'remember' && index < 0) throw new Error('This memory has changed. Refresh first.');
    if (action === 'remember' && notes.length >= MAX_NOTES) throw new Error('Remove a saved memory before adding another.');
    if (action === 'forget') notes.splice(index, 1);
    else {
      const value = { id: id ?? randomUUID(), revision: randomUUID(), text: text.trim() };
      if (index >= 0) notes.splice(index, 1);
      notes.unshift(value);
    }
    atomicText(file, JSON.stringify(notes, null, 2));
    return notes;
  });
}

// Only the fixed, dedicated generated memory tree is disposable. Do not
// follow links, accept renderer paths, or remove conversations or preferences.
export async function clearSavedMemory(root) {
  const settings = settingsPath(root);
  const workspace = path.join(settings, 'memory');
  return withMemoryLock(root, () => {
    settingsPath(root);
    const state = path.join(workspace, 'state.json');
    const files = lstatSync(workspace, { throwIfNoEntry: false }) ? readdirSync(workspace) : [];
    if (files.includes('.git') && !files.some(file => ['state.json', 'memory_summary.md', 'raw_memories.md'].includes(file))) {
      throw new Error('Unrecognized memory workspace.');
    }
    const entry = lstatSync(state, { throwIfNoEntry: false });
    if (entry && !entry.isFile()) throw new Error('Invalid memory state.');
    const previous = entry ? readMemoryStateFile(state) : {};
    const next = createMemoryResetState(previous);
    const after = Date.now();
    writeBoundary(root, { blocked: true, after });
    rmSync(notesFile(root), { force: true });
    // Includes the private baseline history, stale projections and temporary
    // state recovery files, which otherwise restore deleted evidence.
    rmSync(workspace, { recursive: true, force: true, maxRetries: 4 });
    mkdirSync(workspace, { mode: 0o700 });
    writeMemoryStateFile(state, next);
    writeBoundary(root, { blocked: false, after });
  });
}
