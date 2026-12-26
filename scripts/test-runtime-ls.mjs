import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';

// Test the actual default backend without relying on wall-clock timings or local link privileges.
const cwd = process.cwd();
const native = { readdir: fs.readdir, stat: fs.stat };
const entries = ['z-last', 'B-folder', '.hidden', 'a-gone', 'c-file', 'd-linked', 'e-broken',
  ...Array.from({ length: 40 }, (_, i) => 'file-' + String(i).padStart(2, '0'))];
let inFlight = 0;
let peak = 0;
let calls = [];
let onStat;
const operations = {
  exists: async () => true,
  readdir: async () => entries.slice(),
  stat: async file => {
    if (file === cwd) return { isDirectory: () => true };
    const name = path.basename(file);
    calls.push(name);
    peak = Math.max(peak, ++inFlight);
    try {
      onStat?.();
      await setImmediate();
      if (name === 'a-gone' || name === 'e-broken') throw new Error('unavailable');
      return { isDirectory: () => name === 'B-folder' || name === 'd-linked' };
    } finally {
      inFlight--;
    }
  },
};
let createLsTool;
try {
  fs.readdir = async (...args) => args[0] === cwd ? operations.readdir() : native.readdir(...args);
  fs.stat = async (file, ...args) => typeof file === 'string' && (file === cwd || path.dirname(file) === cwd)
    ? operations.stat(file) : native.stat(file, ...args);
  syncBuiltinESMExports();
  ({ createLsTool } = await import('../src/runtime/engine/src/core/tools/ls.js'));
} finally {
  Object.assign(fs, native);
  syncBuiltinESMExports();
}

const local = createLsTool(cwd);
const controller = new AbortController();
const sorted = entries.slice().sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
const first = await local.execute('list', { limit: 4 }, controller.signal);
assert.equal(first.content[0].text, '.hidden\nB-folder/\nc-file\nd-linked/\n\n[4 entries limit reached. Use limit=8 for more]');
assert.equal(first.details.entryLimitReached, 4);
assert.deepEqual(calls, sorted.slice(0, 5), 'failed stats do not consume the limit or trigger speculative reads beyond it');
assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
calls = [];
const full = await local.execute('list', {});
assert.equal(full.details, undefined);
assert.deepEqual(calls, sorted);
assert.ok(peak > 1 && peak <= 16, 'local stat calls should overlap within a bounded window');

peak = 0;
const custom = createLsTool(cwd, { operations });
assert.deepEqual(await custom.execute('list', {}), full);
assert.equal(peak, 1, 'custom operations may require sequential access');
assert.equal((await custom.execute('list', { limit: 0 })).content[0].text, '(empty directory)');

calls = [];
onStat = () => controller.abort();
await assert.rejects(local.execute('stop', {}, controller.signal), /Operation aborted/);
await setImmediate();
await setImmediate();
assert.ok(calls.length <= 16, 'cancellation must stop further batches');
assert.equal(inFlight, 0);

const failed = createLsTool(cwd, { operations: { ...operations, readdir: async () => { throw new Error('denied'); } } });
const signal = new AbortController().signal;
await assert.rejects(failed.execute('list', {}, signal), /Cannot read directory: denied/);
assert.equal(getEventListeners(signal, 'abort').length, 0, 'failure must release the abort listener');
console.log('Directory listing checks passed.');
