// Each incremental scan creates a new entryOffsets array. Its identity lets
// both readers validate live hints without persisting platform-specific data.
const revisions = new WeakMap();

export function rememberIndexRevision(offsets, { dev, ino, ctimeMs }) {
  revisions.set(offsets, { dev, ino, ctimeMs });
}

export function sameIndexFile(offsets, stats) {
  const previous = revisions.get(offsets);
  return !previous || (previous.dev === stats.dev && previous.ino === stats.ino);
}

export function unchangedFile(current, stats) {
  if (!current || current.fileSize !== stats.size || current.fileMtimeMs !== stats.mtimeMs) return false;
  const previous = revisions.get(current.entryOffsets);
  // A restored v3 index has no live identity. Prefer a fresh scan when the
  // file may have changed since the last checkpoint.
  return previous
    ? previous.dev === stats.dev && previous.ino === stats.ino && previous.ctimeMs === stats.ctimeMs
    : stats.ctimeMs < Date.parse(current.indexedAt);
}
