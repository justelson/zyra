import { open, stat } from 'node:fs/promises';
import { normalizeReasoningChoice } from '../reasoning-choices.mjs';
import { normalizeZyraPermissionMode } from '../permission-mode.mjs';
import { normalizeCodexServiceTierPreference } from '../codex-service-tier-preference.mjs';
import { normalizeChatModel } from './chat-model.mjs';
import { rememberIndexRevision, unchangedFile } from './index-revision.mjs';

const marker = Buffer.from('zyra.chat-config.v1');
const pageSize = 512 * 1024;
const recent = new Map();
const maxRecord = 16 * 1024;

const knownOffsets = new WeakMap();
const inFlight = new Map();

// Do not add settings, prompts or even a new field to the persisted index.
// A full or incremental scan already parses these lines. Retain only the
// latest position in memory, tied to this exact immutable offset revision.
export function noteComposerEntry(offsets, offset, length) {
  knownOffsets.set(offsets, [offset, length]);
}

export function inheritComposerEntry(previous, next) {
  const known = knownOffsets.get(previous);
  if (known) knownOffsets.set(next, known);
}

function revisionOf(stats) {
  return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs].join(':');
}

function normalizeConfiguration(entry) {
  const data = entry?.data;
  const model = normalizeChatModel(data?.model);
  const thinking = normalizeReasoningChoice(data?.thinking);
  const runtimeMode = normalizeZyraPermissionMode(data?.runtimeMode);
  const codexServiceTier = normalizeCodexServiceTierPreference(data?.codexServiceTier);
  if (!model || !thinking || !runtimeMode || !codexServiceTier) return null;
  return { model, thinking, runtimeMode, codexServiceTier };
}

function matchesIndex(index, path, stats) {
  return index?.sessionPath === path && index.scanOffset === stats.size
    && Array.isArray(index.entryOffsets) && unchangedFile(index, stats);
}

// After restart the v3 index still knows the byte ranges of tool outputs.
// Walk newest first, charging the scan budget only for bytes actually read.
// A stale or incomplete index falls back to the bounded contiguous scan.
function* searchableRanges(index, size) {
  let end = size;
  const deferred = index?.deferredToolResults;
  if (Array.isArray(deferred)) {
    for (let i = deferred.length - 1; i >= 0; --i) {
      const item = deferred[i];
      if (!(item?.bodyBytes > maxRecord) || item.envelope?.message?.role !== 'toolResult') continue;
      const row = index.entryOffsets[item.entryIndex];
      if (!row || !Number.isSafeInteger(row[0]) || !Number.isSafeInteger(row[1])
        || row[1] !== item.bodyBytes || row[0] < 0 || row[0] + row[1] > end) break;
      yield [row[0] + row[1], end];
      end = row[0];
    }
  }
  yield [0, end];
}

async function readLatest(file, size, index, found) {
  const known = knownOffsets.get(index?.entryOffsets);
  if (known) {
    const [offset, length] = known;
    if (length > maxRecord) return null;
    const record = Buffer.allocUnsafe(length);
    if ((await file.read(record, 0, length, offset)).bytesRead !== length) return null;
    const entry = JSON.parse(record.toString('utf8'));
    return entry?.type === 'custom' && entry.customType === 'zyra.chat-config.v1' ? normalizeConfiguration(entry) : null;
  }
  let remaining = 64 * 1024 * 1024;
  for (const [lower, upper] of searchableRanges(index, size)) {
    if (remaining <= 0) break;
    const floor = Math.max(lower, upper - remaining);
    remaining -= upper - floor;
    let newer = Buffer.alloc(0);
    for (let end = upper; end > floor;) {
      const start = Math.max(floor, end - pageSize);
      const page = Buffer.allocUnsafe(end - start + newer.length);
      const { bytesRead } = await file.read(page, 0, end - start, start);
      if (bytesRead !== end - start) return null;
      newer.copy(page, bytesRead);
      for (let at = page.lastIndexOf(marker); at >= 0; at = at ? page.lastIndexOf(marker, at - 1) : -1) {
        // A conversation about the marker can put it inside a large tool body.
        if (at > 64 && !/"customType"\s*:\s*"$/.test(page.toString('utf8', at - 64, at))) continue;
        const from = at ? page.lastIndexOf(10, at - 1) + 1 : 0;
        // At equality the preceding LF is the last byte of this page.
        // We deferred that exact record until we could see its delimiter.
        if (from > bytesRead) continue;
        if (start > 0 && from === 0) {
          // A valid small split record will be complete in the next page.
          if (at >= maxRecord) return null;
          break;
        }
        const newline = page.indexOf(10, at);
        if (newline < 0 && start + page.length < upper) return null;
        const to = newline < 0 ? page.length : newline;
        if (to - from > maxRecord) return null;
        const entry = JSON.parse(page.toString('utf8', from, to));
        if (entry?.type !== 'custom' || entry.customType !== 'zyra.chat-config.v1') continue;
        found.position = [start + from, to - from];
        return normalizeConfiguration(entry);
      }
      // Include the newline for a maximum-size record at the boundary.
      newer = page.subarray(0, maxRecord + 1);
      end = start;
    }
  }
  return null;
}

async function readRevision(path, revision, index) {
  const file = await open(path, 'r');
  try {
    const before = await file.stat();
    if (!before.isFile() || revisionOf(before) !== revision) return null;
    const validIndex = matchesIndex(index, path, before) ? index : null;
    const found = {};
    const config = await readLatest(file, before.size, validIndex, found);
    if (revisionOf(await stat(path)) !== revision) return null;
    if (config) {
      // A post-restart search can recover the same hint a live scan would
      // have recorded. Publish it only after the file revision is rechecked.
      if (validIndex && found.position) {
        rememberIndexRevision(validIndex.entryOffsets, before);
        knownOffsets.set(validIndex.entryOffsets, found.position);
      }
      if (recent.size >= 128) recent.delete(recent.keys().next().value);
      recent.set(path, { revision, config });
    }
    return config;
  } finally {
    await file.close();
  }
}

// Match the bridge's last custom entry. A concurrent read may only join a
// request for the same revision. Never return an older setting on malformed data.
export async function readSavedComposerConfiguration(path, index) {
  if (!path) return null;
  const stats = await stat(path);
  if (!stats.isFile()) return null;
  const revision = revisionOf(stats);
  const cached = recent.get(path);
  if (cached?.revision === revision) return { ...cached.config };
  let pending = inFlight.get(path);
  if (pending?.revision !== revision || pending.indexed !== index?.entryOffsets) {
    pending = { revision, indexed: index?.entryOffsets, read: readRevision(path, revision, index) };
    inFlight.set(path, pending);
  }
  try {
    const config = await pending.read;
    return config && { ...config };
  } finally {
    if (inFlight.get(path) === pending) inFlight.delete(path);
  }
}
