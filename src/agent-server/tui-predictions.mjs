import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readComposerDefault, watchComposerDefaults } from './composer-defaults.mjs';
import { parseSuggestions } from '../prompt-predictions.mjs';

function normalize(record) {
  if (!record?.turnId || !Array.isArray(record.suggestions)) return null;
  const suggestions = parseSuggestions('[[zyra-next]]' + JSON.stringify(record.suggestions))
    .filter(text => !/^[!@]|[\u0080-\u009f]/u.test(text));
  if (!suggestions.length) return null;
  const index = Number.isInteger(record.index) && suggestions[record.index] ? record.index : 0;
  return { turnId: record.turnId, suggestions, index, dismissed: record.dismissed === true };
}

export function createTuiPredictions(root, chatId, onChanged) {
  const dir = root && join(root, 'terminal-previews-v1');
  const file = dir && join(dir, createHash('sha256').update(chatId).digest('hex'));
  let current = null, enabled = false, stop;
  function refresh() {
    const next = !!root && readComposerDefault(root, 'assistantPromptPredictionEnabled') === true;
    if (next === enabled) return;
    enabled = next;
    current = null;
    if (enabled) {
      try { current = normalize(JSON.parse(readFileSync(file, 'utf8'))); } catch { /* First use. */ }
    }
  }
  function save(record) {
    current = record;
    const tmp = join(dir, randomUUID());
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(tmp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, file);
    } catch { /* A read-only profile can still preview this turn. */ }
    finally { try { rmSync(tmp, { force: true }); } catch {} }
  }
  refresh();
  if (root) {
    try { stop = watchComposerDefaults(root, () => { const before = enabled; refresh(); if (before !== enabled) onChanged?.(); }); } catch { /* Re-check on submission. */ }
  }
  return {
    enabled() { refresh(); return enabled; },
    receive(turnId, result) {
      refresh();
      if (enabled) save(normalize({ turnId, suggestions: result?.predictionTurn?.suggestions }));
    },
    preview(turnId) {
      if (!enabled || !current || current.turnId !== turnId) return null;
      const record = current;
      return { ...record, select(index, dismissed = false) {
        if (record === current && record.suggestions[index]) save({ ...record, index, dismissed });
      } };
    },
    dispose() { stop?.(); enabled = false; current = null; },
  };
}
