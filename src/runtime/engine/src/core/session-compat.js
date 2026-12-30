// Generated from the maintained TypeScript in ../source by scripts/build-owned-runtime.mjs.
import { isUtf8 } from "node:buffer";
import { constants, openSync, readSync } from "node:fs";
function openSessionForAppend(file, create = false) {
  if (create) return openSync(file, "ax+", 384);
  const compat = process.platform === "win32" && process.versions.bun?.startsWith("1.3.") ? 1024 : 0;
  return openSync(file, constants.O_RDWR | constants.O_APPEND | compat);
}
function normalizeLegacySession(header, entries) {
  const version = header.version ?? 1;
  if (version >= 3) return false;
  if (version < 2) {
    const ids = /* @__PURE__ */ new Set();
    for (const row of entries) if (row.id) ids.add(row.id);
    let parentId = null;
    for (const [index, row] of entries.entries()) {
      if (!row.id) {
        const base = `legacy_${index + 1}`;
        let id = base;
        for (let suffix = 1; ids.has(id); suffix++) id = `${base}_${suffix}`;
        row.id = id;
        ids.add(id);
      }
      if (row.parentId === void 0) row.parentId = parentId;
      parentId = row.id;
    }
  }
  for (const row of entries) {
    if (version < 2 && row.type === "compaction" && typeof row.firstKeptEntryIndex === "number") {
      const kept = entries[row.firstKeptEntryIndex - 1];
      if (kept) row.firstKeptEntryId ??= kept.id;
      delete row.firstKeptEntryIndex;
    }
    if (row.type === "message") {
      const message = row.message;
      if (message?.role === "hookMessage") message.role = "custom";
    }
  }
  header.version = 3;
  return true;
}
const CHUNK_BYTES = 64 * 1024;
class InvalidSessionHeaderError extends Error {
  constructor() {
    super("Session file header is invalid.");
  }
}
function decodeRecord(bytes, first) {
  if (!isUtf8(bytes)) return null;
  let line = bytes.toString("utf8");
  if (first && line.startsWith("\uFEFF")) line = line.slice(1);
  if (!line.trim()) return void 0;
  try {
    const row = JSON.parse(line);
    return row && typeof row === "object" && !Array.isArray(row) ? row : null;
  } catch {
    return null;
  }
}
function readChunk(fd, start, size) {
  const chunk = Buffer.allocUnsafe(size);
  let filled = 0;
  while (filled < size) {
    const count = readSync(fd, chunk, filled, size - filled, start + filled);
    if (!count) throw new Error("Session file changed while reading.");
    filled += count;
  }
  return chunk;
}
function readSessionRecords(fd, size) {
  const records = [];
  let damaged = false;
  let incompleteTail = false;
  const parts = [];
  function consume(bytes, tail) {
    const row = decodeRecord(bytes, records.length === 0);
    if (row === void 0) return;
    if (records.length === 0 && (row?.type !== "session" || typeof row.id !== "string" || !row.id)) {
      throw new InvalidSessionHeaderError();
    }
    if (!row || records.length && row.type === "session") {
      damaged = true;
      incompleteTail = tail;
      return;
    }
    records.push(row);
  }
  for (let at = 0; at < size; at += CHUNK_BYTES) {
    const chunk = readChunk(fd, at, Math.min(CHUNK_BYTES, size - at));
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start);
      if (end < 0) {
        parts.push(chunk.subarray(start));
        break;
      }
      const line = chunk.subarray(start, end);
      if (parts.length) {
        parts.push(line);
        consume(Buffer.concat(parts), false);
        parts.length = 0;
      } else {
        consume(line, false);
      }
      start = end + 1;
    }
  }
  if (parts.length) consume(parts.length === 1 ? parts[0] : Buffer.concat(parts), true);
  return { records, incompleteTail, damaged, needsNewline: parts.length > 0 };
}
function sessionAppendPrefix(fd, size) {
  if (!size || readChunk(fd, size - 1, 1)[0] === 10) return "";
  const parts = [];
  let end = size;
  while (end > 0) {
    const start = Math.max(0, end - CHUNK_BYTES);
    const chunk = readChunk(fd, start, end - start);
    const newline = chunk.lastIndexOf(10);
    parts.push(chunk.subarray(newline + 1));
    if (newline >= 0) break;
    end = start;
  }
  const line = parts.length === 1 ? parts[0] : Buffer.concat(parts.reverse());
  if (decodeRecord(line, line.length === size) === null) {
    throw new Error("Session file has an incomplete final record. Finish writing it before appending.");
  }
  return "\n";
}
export {
  InvalidSessionHeaderError,
  normalizeLegacySession,
  openSessionForAppend,
  readSessionRecords,
  sessionAppendPrefix
};
