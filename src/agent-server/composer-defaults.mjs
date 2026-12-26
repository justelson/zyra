import { mkdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// One atomic slot per preference: concurrent changes to different controls
// cannot overwrite each other. No credentials, active chats or project state.
const fields = {
  assistantProductProfile: value => ['concise', 'friendly', 'direct', 'thoughtful', 'playful'].includes(value),
  assistantDefaultWebSearch: value => typeof value === 'boolean',
  assistantDefaultWebFetch: value => typeof value === 'boolean',
  assistantBusyMessageMode: value => ['steer', 'queue'].includes(value),
  assistantReasoningSummary: value => ['auto', 'concise', 'detailed'].includes(value),
  assistantPromptPredictionEnabled: value => typeof value === "boolean",
  assistantDefaultModel: value => typeof value === 'string' && value.length <= 256,
  assistantDefaultEffort: value => typeof value === 'string' && value.length > 0 && value.length <= 1536,
  assistantDefaultRuntimeMode: value => ['approval-required', 'auto-review', 'edits-only', 'full-access'].includes(value),
  assistantDefaultFastMode: value => typeof value === 'boolean' || value === 'ultrafast',
};
const directory = root => join(root, 'composer-defaults-v1');
// Read the current atomic slot directly on hot paths such as terminal Send.
export function readComposerDefault(root, key) {
  if (typeof key !== 'string' || !Object.hasOwn(fields, key)) return undefined;
  try {
    const value = JSON.parse(readFileSync(join(directory(root), key), 'utf8'));
    if (fields[key](value)) return value;
  } catch { /* Absent or damaged preferences do not invalidate other fields. */ }
  return undefined;
}
export function readComposerDefaults(root) {
  const result = {};
  for (const key of Object.keys(fields)) {
    const value = readComposerDefault(root, key);
    if (value !== undefined) result[key] = value;
  }
  return result;
}
export function newChatDefaults(root) {
  const saved = readComposerDefaults(root);
  const speed = saved.assistantDefaultFastMode;
  return {
    ...(saved.assistantProductProfile ? { profile: saved.assistantProductProfile } : {}),
    ...(saved.assistantDefaultWebSearch !== undefined ? { webSearch: saved.assistantDefaultWebSearch } : {}),
    ...(saved.assistantDefaultWebFetch !== undefined ? { webFetch: saved.assistantDefaultWebFetch } : {}),
    ...(saved.assistantDefaultModel ? { model: saved.assistantDefaultModel } : {}),
    ...(saved.assistantDefaultEffort ? { thinking: saved.assistantDefaultEffort } : {}),
    ...(saved.assistantDefaultRuntimeMode ? { runtimeMode: saved.assistantDefaultRuntimeMode } : {}),
    ...(speed === undefined ? {} : { codexServiceTier: speed === 'ultrafast' ? speed : speed ? 'priority' : 'default' }),
  };
}
export function writeComposerDefaults(root, patch) {
  for (const [key, valid] of Object.entries(fields)) {
    if (!valid(patch[key])) continue;
    const folder = directory(root);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const temporary = join(folder, randomUUID());
    try {
      writeFileSync(temporary, JSON.stringify(patch[key]), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, join(folder, key));
    } finally { rmSync(temporary, { force: true }); }
  }
}
export function watchComposerDefaults(root, onChange) {
  mkdirSync(directory(root), { recursive: true, mode: 0o700 });
  // Windows can coalesce a whole atomic rename batch into a single event
  // named after the temporary file. Re-read the validated slots once per
  // burst, including when the watcher only reports the temporary name.
  let timer;
  const watcher = watch(directory(root), { persistent: false }, () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, 16);
    timer.unref?.();
  });
  watcher.on('error', () => watcher.close());
  return () => { clearTimeout(timer); watcher.close(); };
}
