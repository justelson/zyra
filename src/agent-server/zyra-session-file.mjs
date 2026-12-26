import { normalizeLegacySession, readSessionRecords } from "../runtime/engine/src/core/session-compat.js";
import { randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, openSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

export class ZyraSessionFileManager {
  constructor(sessionFile, sessionDirectory, header, entries, hasHeaderOnDisk, revision, incompleteTail = false) {
    this.sessionFile = path.resolve(sessionFile);
    this.sessionDirectory = path.resolve(sessionDirectory);
    this.header = header;
    this.entries = entries;
    this.hasHeaderOnDisk = hasHeaderOnDisk;
    this.revision = revision;
    this.incompleteTail = incompleteTail;
    this.leafId = entries.at(-1)?.id ?? null;
    this.flushed = true;
  }

  static open(sessionFileValue, sessionDirectoryValue, options = {}) {
    const sessionFile = path.resolve(String(sessionFileValue || ""));
    const sessionDirectory = path.resolve(String(sessionDirectoryValue || ""));
    if (!sessionFile || !sessionDirectory || !existsSync(sessionFile)) throw new Error("Zyra session file was not found.");
    assertSessionFileWithinDirectory(sessionFile, sessionDirectory);
    const { header, entries, revision, incompleteTail } = readSnapshot(sessionFile);
    if (!header) {
      const id = String(options.sessionId || "").trim();
      const cwd = String(options.cwd || "").trim();
      if (!id || !cwd) throw new Error("An empty Zyra session file needs its session ID and working folder.");
      return new ZyraSessionFileManager(sessionFile, sessionDirectory, {
        type: "session",
        version: 3,
        id,
        timestamp: new Date().toISOString(),
        cwd: path.resolve(cwd),
      }, [], false, revision);
    }
    return new ZyraSessionFileManager(sessionFile, sessionDirectory, header, entries, true, revision, incompleteTail);
  }

  static create(sessionFileValue, sessionDirectoryValue, header) {
    const sessionFile = resolveSessionFileWithinDirectory(sessionFileValue, sessionDirectoryValue);
    if (existsSync(sessionFile)) throw new Error("Zyra session file already exists.");
    if (!header || header.type !== "session" || typeof header.id !== "string" || !header.id) {
      throw new Error("Zyra session file header is invalid.");
    }
    return new ZyraSessionFileManager(sessionFile, sessionDirectoryValue, header, [], false, null);
  }

  getHeader() {
    return this.header;
  }

  getEntries() {
    this.refreshFromDisk();
    return [...this.entries];
  }

  getSessionFile() {
    return this.sessionFile;
  }

  getSessionDir() {
    return this.sessionDirectory;
  }

  getSessionId() {
    return this.header.id;
  }

  getCwd() {
    return this.header.cwd;
  }

  isPersisted() {
    return true;
  }

  appendMessage(message) {
    this.refreshFromDisk();
    const entry = {
      type: "message",
      id: `zyra_${randomUUID()}`,
      parentId: this.leafId,
      timestamp: new Date().toISOString(),
      message,
    };
    return this.appendEntry(entry);
  }

  appendEntry(entry) {
    this.refreshFromDisk();
    if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || !entry.id) {
      throw new TypeError("A Zyra session entry with an ID is required.");
    }
    if (this.entries.some((existing) => existing.id === entry.id)) {
      throw new Error(`Zyra session entry ${entry.id} already exists.`);
    }
    const sessionFile = resolveSessionFileWithinDirectory(this.sessionFile, this.sessionDirectory);
    const rows = this.hasHeaderOnDisk ? [entry] : [this.header, entry];
    this.revision = appendRecords(sessionFile, this.revision, this.incompleteTail, rows);
    this.hasHeaderOnDisk = true;
    this.entries.push(entry);
    this.leafId = entry.id;
    this.flushed = true;
    return entry.id;
  }

  refreshFromDisk() {
    const sessionFile = resolveSessionFileWithinDirectory(this.sessionFile, this.sessionDirectory);
    if (!existsSync(sessionFile)) {
      if (this.hasHeaderOnDisk) throw new Error("Zyra session file was removed while open.");
      this.revision = null;
      return false;
    }
    const revision = getFileRevision(sessionFile);
    if (revision === this.revision) return false;
    const parsed = readSnapshot(sessionFile);
    if (!parsed.header) {
      if (this.hasHeaderOnDisk) throw new Error("Zyra session file was cleared while open.");
      this.revision = parsed.revision;
      return false;
    }
    if (parsed.header.id !== this.header.id) throw new Error("Zyra session file identity changed while open.");
    this.header = parsed.header;
    this.entries = parsed.entries;
    this.leafId = this.entries.at(-1)?.id ?? null;
    this.hasHeaderOnDisk = true;
    this.revision = parsed.revision;
    this.incompleteTail = parsed.incompleteTail;
    return true;
  }
}

export function ensureSessionManagerDurable(sessionManager) {
  const sessionFileValue = sessionManager?.getSessionFile?.();
  if (!sessionFileValue || sessionManager?.isPersisted?.() === false) return false;
  if (typeof sessionManager.getHeader !== "function"
    || typeof sessionManager.getEntries !== "function"
    || (typeof sessionManager.getSessionFileDirectory !== "function" && typeof sessionManager.getSessionDir !== "function")) {
    throw new Error("Zyra session manager does not expose durable session data.");
  }

  const header = sessionManager.getHeader();
  const entries = sessionManager.getEntries();
  if (!header || header.type !== "session" || typeof header.id !== "string"
    || header.id !== sessionManager.getSessionId?.() || !Array.isArray(entries)) {
    throw new Error("Zyra session manager returned invalid durable session data.");
  }

  const sessionDirectory = sessionManager.getSessionFileDirectory?.() ?? sessionManager.getSessionDir();
  const sessionFile = resolveSessionFileWithinDirectory(sessionFileValue, sessionDirectory);
  const existing = existsSync(sessionFile) ? readSnapshot(sessionFile) : null;
  if (existing?.header && JSON.stringify(existing.header) !== JSON.stringify(header)) {
    throw new Error("Zyra session file header changed while the session was open.");
  }

  const persistedEntries = existing?.entries ?? [];
  if (persistedEntries.length > entries.length
    || persistedEntries.some((entry, index) => JSON.stringify(entry) !== JSON.stringify(entries[index]))) {
    throw new Error("Zyra session file changed outside the active session manager.");
  }

  const records = existing?.header ? entries.slice(persistedEntries.length) : [header, ...entries];
  if (records.length === 0) return true;
  appendRecords(sessionFile, existing?.revision ?? null, existing?.incompleteTail, records);
  if (typeof sessionManager.setSessionFile === "function") sessionManager.setSessionFile(sessionFile);
  return true;
}

// Old rows are projected only in memory. Opening a chat never replaces a file
// that another writer might still be appending to.
function readSnapshot(file) {
  const fd = openSync(file, "r");
  try {
    const stats = fstatSync(fd, { bigint: true });
    const revision = fileRevision(stats);
    const { records, incompleteTail } = readSessionRecords(fd, Number(stats.size));
    const [header, ...entries] = records;
    if (header) normalizeLegacySession(header, entries);
    return { header, entries, revision, incompleteTail };
  } finally {
    closeSync(fd);
  }
}

function appendRecords(file, expected, incompleteTail, rows) {
  if (incompleteTail) throw new Error("Zyra session file has an incomplete final record. Finish writing it before appending.");
  // Never recreate a removed session or truncate a concurrently created one.
  const fd = openSync(file, expected === null ? "wx" : constants.O_RDWR | constants.O_APPEND, 0o600);
  try {
    const before = fstatSync(fd, { bigint: true });
    if (expected !== null && fileRevision(before) !== expected) {
      throw new Error("Zyra session file changed before appending. Reopen the chat and try again.");
    }
    // readSnapshot validated this revision's final row. A complete, unterminated
    // JSONL record only needs a separator, even if it spans many megabytes.
    let prefix = "";
    if (before.size) {
      const tail = Buffer.allocUnsafe(1);
      if (readSync(fd, tail, 0, 1, Number(before.size) - 1) !== 1) throw new Error("Zyra session file changed before appending.");
      if (tail[0] !== 10) prefix = "\n";
    }
    const payload = prefix + rows.map(row => JSON.stringify(row)).join("\n") + "\n";
    writeFileSync(fd, payload, "utf8");
    fsyncSync(fd);
    const after = fstatSync(fd, { bigint: true });
    // A concurrent append may have landed during fsync. Invalidate the in-memory
    // snapshot instead of marking unseen rows as already loaded.
    return after.size === before.size + BigInt(Buffer.byteLength(payload)) ? fileRevision(after) : null;
  } finally {
    closeSync(fd);
  }
}

function getFileRevision(file) {
  return fileRevision(statSync(file, { bigint: true }));
}

function fileRevision(stats) {
  if (!stats.isFile()) throw new Error("Zyra session path is not a file.");
  return `${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}:${stats.ctimeNs}`;
}

function assertSessionFileWithinDirectory(sessionFile, sessionDirectory) {
  const root = realpathSync.native(sessionDirectory);
  const file = realpathSync.native(sessionFile);
  assertPathWithinDirectory(root, file);
}

function resolveSessionFileWithinDirectory(sessionFileValue, sessionDirectoryValue) {
  const sessionDirectory = path.resolve(String(sessionDirectoryValue || ""));
  const sessionFile = path.resolve(String(sessionFileValue || ""));
  const root = realpathSync.native(sessionDirectory);
  if (existsSync(sessionFile)) {
    const file = realpathSync.native(sessionFile);
    assertPathWithinDirectory(root, file);
    return file;
  }
  const parent = realpathSync.native(path.dirname(sessionFile));
  const target = path.join(parent, path.basename(sessionFile));
  assertPathWithinDirectory(root, target);
  return target;
}

function assertPathWithinDirectory(root, file) {
  const relative = path.relative(root, file);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("Zyra session file must stay inside its project session folder.");
  }
}
