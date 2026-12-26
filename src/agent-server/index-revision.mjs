import { createHash } from 'node:crypto';
import { readSync } from 'node:fs';

const windowBytes = 16 * 1024;
const composerHints = new WeakMap();

function fingerprint(bytes) {
  return createHash('sha256').update(bytes).digest('base64');
}

export function rememberComposerPosition(offsets, position, recoveredBytes) {
  const hint = { position };
  if (recoveredBytes) {
    // The reverse reader may stop at a large tool. Reuse just the bytes it
    // actually saw rather than opening the whole transcript again on append.
    hint.length = Math.min(recoveredBytes.length, 2 * windowBytes);
    hint.expected = fingerprint(recoveredBytes.subarray(0, hint.length));
  }
  composerHints.set(offsets, hint);
}

export function inheritComposerPosition(previous, next) {
  const hint = composerHints.get(previous);
  if (hint) composerHints.set(next, { ...hint });
}

export function composerPosition(offsets) {
  return composerHints.get(offsets)?.position;
}

// For a setting in the interior also check its bytes and adjacent records.
// This position and its fingerprint live only as long as the scanned offsets.
function interiorHint(record) {
  const hint = composerHints.get(record.entryOffsets);
  if (!hint || record.scanOffset <= 2 * windowBytes) return null;
  const [offset, length] = hint.position;
  return offset + length > windowBytes && offset < record.scanOffset - windowBytes ? hint : null;
}

function settingWindow(fd, hint) {
  const data = Buffer.allocUnsafe(hint.length);
  if (readSync(fd, data, 0, hint.length, hint.position[0]) !== hint.length) return null;
  return fingerprint(data);
}

// Keep the transcript identity in the private v3 checkpoint. Wall time cannot
// establish identity after restore or when a metadata-only edit updates the cache.
export function indexRevision(fd, record, { dev, ino, ctimeMs }, prefix, suffix) {
  const hint = interiorHint(record);
  if (hint && !hint.expected) {
    hint.length = Math.min(2 * windowBytes, record.scanOffset - hint.position[0]);
    hint.expected = settingWindow(fd, hint);
  }
  // The verified head remains unchanged. Extend the old tail with bytes
  // already read by the scanner instead of fetching both windows twice.
  const bytes = prefix && suffix ? extendBoundary(prefix, suffix) : readBoundary(fd, record);
  return { dev, ino, ctimeMs, boundary: bytes?.at(-1) === 10 ? fingerprint(bytes) : null };
}

function extendBoundary(prefix, suffix) {
  if (prefix.length + suffix.length <= 2 * windowBytes) return Buffer.concat([prefix, suffix]);
  const head = prefix.length >= windowBytes ? prefix.subarray(0, windowBytes) : Buffer.concat([prefix, suffix], windowBytes);
  if (suffix.length >= windowBytes) return Buffer.concat([head, suffix.subarray(-windowBytes)]);
  return Buffer.concat([head, prefix.subarray(suffix.length - windowBytes), suffix]);
}

function sameFile(record, stats) {
  const revision = record.fileRevision;
  return revision?.dev === stats.dev && revision.ino === stats.ino;
}

export function unchangedFile(record, stats) {
  return record?.fileSize === stats.size && record.fileMtimeMs === stats.mtimeMs
    && sameFile(record, stats) && record.fileRevision.ctimeMs === stats.ctimeMs;
}

// Old v3 checkpoints may still serve sidebar metadata. Defer upgrading their
// offsets until the chat opens, never use them to authorize a direct read.
export function catalogUnchanged(record, stats) {
  if (record?.fileRevision) return unchangedFile(record, stats);
  return record?.fileSize === stats.size && record.fileMtimeMs === stats.mtimeMs
    && stats.ctimeMs < Date.parse(record.indexedAt);
}

export function verifiedAppendBoundary(fd, record, stats) {
  if (!sameFile(record, stats) || !record.fileRevision.boundary) return null;
  const prefix = readBoundary(fd, record);
  if (!prefix || record.fileRevision.boundary !== fingerprint(prefix)) return null;
  const hint = interiorHint(record);
  if (hint && (!hint.expected || hint.expected !== settingWindow(fd, hint))) return null;
  return prefix;
}

// Verify the completed prefix on small transcripts. Larger logs use two bounded
// windows so a new message never rereads an entire large tool output. Changes
// outside those windows cannot be ruled out for an external in-place edit.
function readBoundary(fd, record) {
  const size = record.scanOffset;
  const headerSize = record.entryOffsets[0]?.[0] ?? size;
  if (!Number.isSafeInteger(size) || size <= 0 || !Number.isSafeInteger(headerSize)
    || headerSize <= 0 || headerSize > Math.min(windowBytes, size)) return null;
  const bytes = Buffer.allocUnsafe(Math.min(size, 2 * windowBytes));
  if (bytes.length === size) return readSync(fd, bytes, 0, size, 0) === size ? bytes : null;
  if (readSync(fd, bytes, 0, windowBytes, 0) !== windowBytes) return null;
  return readSync(fd, bytes, windowBytes, windowBytes, size - windowBytes) === windowBytes ? bytes : null;
}
