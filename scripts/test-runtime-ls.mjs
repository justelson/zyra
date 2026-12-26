import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';

// Test the actual default backend without relying on wall-clock timings or local link privileges.
const cwd = process.cwd();
const native = { readdir: fs.readdir, stat: fs.stat };
const workers = Number.parseInt(process.env.UV_THREADPOOL_SIZE ?? '4', 10) || 4;
const expectedPeak = workers >= 4 ? 3 : workers === 3 ? 2 : 1;
const entries = ['z-last', 'B-folder', '.hidden', 'a-gone', 'c-file', 'd-linked', 'e-broken',
  ...Array.from({ length: 40 }, (_, i) => 'file-' + String(i).padStart(2, '0'))];
let inFlight = 0;
let peak = 0;
let calls = [];
let onStat;
let stalled;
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
      if (stalled) await stalled;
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
assert.equal(peak, expectedPeak, 'keep one filesystem worker free when possible');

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
assert.equal(calls.length, 1, 'synchronous cancellation must stop further reads');
assert.equal(inFlight, 0);

// One stalled mount must not consume every filesystem worker, even with
// overlapping listings from independent tools. Native stats cannot be cancelled.
peak = 0;
calls = [];
let release;
stalled = new Promise(resolve => { release = resolve; });
const started = new Promise(resolve => {
  onStat = () => { if (inFlight === expectedPeak) resolve(); };
});
const controllers = Array.from({ length: 6 }, () => new AbortController());
const listings = controllers.map(({ signal }) =>
  assert.rejects(createLsTool(cwd).execute('stop', {}, signal), /Operation aborted/));
await started;
await setImmediate();
controllers.forEach(controller => controller.abort());
await Promise.all(listings);
for (const { signal } of controllers) assert.equal(getEventListeners(signal, 'abort').length, 0);
assert.equal(peak, expectedPeak, 'all local listings share a bounded pool');
const recovery = local.execute('list', {});
await setImmediate();
assert.equal(calls.length, expectedPeak, 'in-flight stats retain their slots after cancellation');
release();
stalled = undefined;
onStat = undefined;
assert.deepEqual(await recovery, full, 'a stalled listing must eventually return its slots');
assert.equal(inFlight, 0);
assert.deepEqual(calls.slice(expectedPeak), sorted, 'cancelled jobs must not resume after a slot opens');

const failed = createLsTool(cwd, { operations: { ...operations, readdir: async () => { throw new Error('denied'); } } });
const signal = new AbortController().signal;
await assert.rejects(failed.execute('list', {}, signal), /Cannot read directory: denied/);
assert.equal(getEventListeners(signal, 'abort').length, 0, 'failure must release the abort listener');
console.log('Directory listing checks passed.');
