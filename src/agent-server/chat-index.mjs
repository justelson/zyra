import { stripSidebarBrowserContext } from "../browser-context.mjs";
import { EventEmitter } from 'node:events';
import { noteComposerEntry, inheritComposerEntry } from './composer-configuration.mjs';
import { catalogUnchanged, indexRevision, unchangedFile, verifiedAppendBoundary } from './index-revision.mjs';
import { beginTurnIndex, noteTurnAnchor, precedingTurn } from './history-turn-anchor.mjs';
import { ChatIndexCheckpoint } from './chat-index-checkpoint.mjs';
import { ChatModelBackfill } from './chat-model-backfill.mjs';
import { applyEntryModel, isVoiceTranscriptModel, newModelPresentation } from './chat-model.mjs';
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { getProjectSessionsDir } from "../project-paths.mjs";
import { getAgentServerPaths } from "./paths.mjs";
import {
  findRecordByEntryIndex,
  HISTORY_TOOL_RESULT_BODY_POLICY,
  HISTORY_ON_DEMAND_BODY_POLICY,
  indexedMobileHistoryStart,
  inspectToolResultEntry,
  isDeferrableHistoryRecord,
  projectIndexedHistoryEntries,
  readIndexedHistoryRecord,
  searchIndexedToolResults,
  trackQuestionCalls,
  validateHistoryBodyRef
} from "./history-bodies.mjs";

const INDEX_VERSION = 3;
const READ_BUFFER_SIZE = 1024 * 1024;
const MAX_TITLE_SOURCE_CHARS = 2_000;
export class CanonicalChatIndex extends EventEmitter {
  constructor(options = {}) {
    super();
    this.paths = getAgentServerPaths(options);
    this.file = path.join(this.paths.stateDirectory, "chat-index-v3.json");
    this.record = readIndex(this.file);
    this.checkpoint = new ChatIndexCheckpoint(this.file, () => this.record, error => this.emit('checkpointError', error));
    this.projectScans = new Map();
    const modelChanges = new Map();
    this.modelBackfill = new ChatModelBackfill({
      get: id => this.record.chats[id],
      commit: (id, presentation) => {
        const previous = this.record.chats[id];
        if (!previous) return;
        const updated = { ...previous, ...presentation };
        this.record.chats[id] = updated;
        modelChanges.set(id, { previous, updated });
      },
      flush: () => {
        if (!modelChanges.size) return;
        try {
          this.persist();
          this.emit('modelsChanged', { model: true });
        } catch {
          // Metadata is a cache. A failed write must not clobber a newer history scan.
          for (const [id, { previous, updated }] of modelChanges) if (this.record.chats[id] === updated) this.record.chats[id] = previous;
        } finally { modelChanges.clear(); }
      }
    });
  }

  queueModelPresentations(ids) { this.modelBackfill.enqueue(ids); }
  async closeModelBackfill() {
    this.modelBackfill.close();
    await this.modelBackfill.idle();
    await this.checkpoint.flush();
  }

  async listProjects(projects = []) {
    const roots = new Map();
    for (const value of projects) {
      const project = normalizePath(value);
      if (project) roots.set(pathKey(project), { project, chats: [] });
    }
    if (!roots.size) return [];
    for (const chat of Object.values(this.record.chats)) {
      roots.get(pathKey(chat.storageProject))?.chats.push(chat);
    }
    const pending = [];
    for (const [key, { project, chats }] of roots) {
      let scan = this.projectScans.get(key);
      if (!scan) {
        scan = this.scanProject(project, chats).finally(() => this.projectScans.delete(key));
        this.projectScans.set(key, scan);
      }
      pending.push(scan);
    }
    await Promise.all(pending);
    return Object.values(this.record.chats)
      .filter(chat => roots.has(pathKey(chat.storageProject)))
      .map(cloneChat);
  }

  refreshProject(project) {
    return this.listProjects([project]);
  }

  async scanProject(project, chats) {
    const sessionDir = getProjectSessionsDir(project);
    if (!existsSync(sessionDir)) return;
    const files = readdirSync(sessionDir)
      .filter((name) => name.toLowerCase().endsWith(".jsonl"))
      .map((name) => path.resolve(sessionDir, name));
    const present = new Set(files.map(pathKey));
    const byPath = new Map();
    let changed = false;

    for (const chat of chats) {
      const key = pathKey(chat.sessionPath);
      if (!present.has(key) && chat.agentThread === true && existsSync(chat.sessionPath)) {
        files.push(chat.sessionPath);
        present.add(key);
      }
      if (present.has(key)) byPath.set(key, chat);
      else {
        delete this.record.chats[chat.canonicalChatId];
        changed = true;
      }
    }

    for (const file of files) {
      const stats = statSync(file);
      const current = byPath.get(pathKey(file));
      if (catalogUnchanged(current, stats)) continue;
      const next = scanSessionFile(file, project, current);
      // A different file earlier in this scan may already have reclaimed the ID.
      if (current?.canonicalChatId && current.canonicalChatId !== next.canonicalChatId
        && this.record.chats[current.canonicalChatId] === current) {
        delete this.record.chats[current.canonicalChatId];
        changed = true;
      }
      if (!next.canonicalChatId) continue;
      this.record.chats[next.canonicalChatId] = next;
      if (current?.agentThread) next.agentThread = true;
      changed = true;
    }

    if (changed) this.checkpointScan();
  }

  get(canonicalChatId) {
    const chat = this.record.chats[String(canonicalChatId || "").trim()];
    return chat ? cloneChat(chat) : null;
  }

  registerAgentThread(file, project) {
    const root = path.resolve(project, '.zyra', 'agent-runs');
    const relative = path.relative(root, path.resolve(file));
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Agent transcript must stay inside its project agent-runs directory.');
    const record = scanSessionFile(file, project, this.findByPath(file));
    if (!record?.canonicalChatId) throw new Error('Agent transcript is not durable yet.');
    record.agentThread = true;
    this.record.chats[record.canonicalChatId] = record;
    this.persist();
    return cloneChat(record);
  }

  findByPath(sessionPath) {
    const chat = findBySessionPath(this.record.chats, sessionPath);
    return chat ? cloneChat(chat) : null;
  }

  update(canonicalChatId, patch = {}) {
    const id = String(canonicalChatId || "").trim();
    const chat = this.record.chats[id];
    if (!chat) return null;
    const title = patch.title === undefined ? chat.title : normalizeTitle(patch.title, chat.firstMessage);
    const project = patch.project === undefined ? chat.project : normalizePath(patch.project) || chat.storageProject;
    const cwd = patch.cwd === undefined ? chat.cwd : normalizePath(patch.cwd) || chat.cwd;
    if (title === chat.title && project === chat.project && cwd === chat.cwd) return cloneChat(chat);
    const updated = { ...chat, title, project, cwd };
    this.record.chats[id] = updated;
    this.checkpointScan();
    return cloneChat(updated);
  }

  history(canonicalChatId, options = {}) {
    const chat = this.refreshChat(canonicalChatId, options.toolResultBodies === HISTORY_ON_DEMAND_BODY_POLICY);
    if (!chat) return null;
    const offsets = Array.isArray(chat.entryOffsets) ? chat.entryOffsets : [];
    const limit = Math.max(1, Math.min(2_000, Number(options.limit) || 500));
    const requestedEnd = options.before == null || options.before === ""
      ? offsets.length
      : Math.max(0, Math.min(offsets.length, Number(options.before) || 0));
    let start = Math.max(0, requestedEnd - limit);
    if ([HISTORY_TOOL_RESULT_BODY_POLICY, HISTORY_ON_DEMAND_BODY_POLICY].includes(options.toolResultBodies)) {
      while (start > 0 && includesSortedNumber(chat.toolResultEntryIndexes || [], start)) start -= 1;
    }
    if (start > 0 && options.toolResultBodies === "lazy-mobile-v1" && (options.before == null || options.before === "")) {
      start = indexedMobileHistoryStart(chat, start, requestedEnd);
    }
    const selected = offsets.slice(start, requestedEnd).map((offset, localIndex) => ({
      entryIndex: start + localIndex,
      offset
    }));
    const entries = projectIndexedHistoryEntries({
      file: chat.sessionPath,
      selected,
      toolResultEntryIndexes: chat.toolResultEntryIndexes,
      deferredToolResults: chat.deferredToolResults,
      options
    });
    return {
      chat: cloneChat(chat),
      entries,
      pageInfo: {
        ...(options.includeTurnAnchor === true && start > 0 ? { leadingTurn: precedingTurn(chat, start, entries[0]) } : {}),
        startCursor: String(start),
        endCursor: String(requestedEnd),
        oldestCursor: start > 0 ? String(start) : null,
        hasOlder: start > 0,
        totalEntries: offsets.length
      }
    };
  }

  refreshChat(canonicalChatId, requireQuestionIdentity = false) {
    const id = String(canonicalChatId || "").trim();
    const current = this.record.chats[id];
    if (!current) return null;
    let stats;
    try { stats = statSync(current.sessionPath); }
    catch (error) {
      if (error.code !== "ENOENT") throw error;
      delete this.record.chats[id];
      this.checkpointScan();
      return null;
    }
    if (unchangedFile(current, stats)
      && (!requireQuestionIdentity || hasQuestionIdentity(current))) return current;
    // A runtime can append without a catalog list between successive history reads.
    // Reuse the incremental scanner for this file only, including rewrite detection.
    // IDs can move in a swap or longer cycle. Follow only the displaced paths
    // and stage every affected record before publishing any of the new mappings.
    const displaced = new Set();
    const replacements = new Map();
    let previous = current;
    while (previous && !displaced.has(previous.canonicalChatId)) {
      displaced.add(previous.canonicalChatId);
      let next;
      try {
        next = scanSessionFile(previous.sessionPath, previous.storageProject, previous);
      } catch (error) {
        if (error.code === "ENOENT") break;
        throw error;
      }
      if (!next.canonicalChatId) break;
      if (previous.agentThread) next.agentThread = true;
      replacements.set(next.canonicalChatId, next);
      previous = this.record.chats[next.canonicalChatId];
    }
    for (const affected of displaced) delete this.record.chats[affected];
    for (const [key, updated] of replacements) this.record.chats[key] = updated;
    this.checkpointScan();
    return replacements.get(id) || null;
  }

  async searchToolResults(canonicalChatId, query, limit) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const chat = this.refreshChat(canonicalChatId);
      if (!chat) return null;
      const matches = await searchIndexedToolResults(
        chat.sessionPath, chat.deferredToolResults || [], chat.entryOffsets || [],
        query, limit, stats => unchangedFile(chat, stats)
      );
      if (matches !== null) return matches;
    }
    return null;
  }

  entryBody(canonicalChatId, ref = {}) {
    const chat = this.refreshChat(canonicalChatId);
    if (!chat) return null;
    const entryIndex = Number(ref.entryIndex);
    if (!Number.isSafeInteger(entryIndex) || entryIndex < 0) throw new Error("Historical tool output reference is invalid.");
    const record = findRecordByEntryIndex(chat.deferredToolResults || [], entryIndex);
    validateHistoryBodyRef(record, ref);
    const offset = chat.entryOffsets?.[entryIndex];
    const hydrated = readIndexedHistoryRecord(chat.sessionPath, offset);
    if (
      !hydrated
      || String(hydrated.entry?.id || "") !== record.entryId
      || hydrated.entrySha256 !== record.entrySha256
    ) throw new Error("Historical tool output reference is stale.");
    return { entry: hydrated.entry };
  }

  snapshot() {
    return structuredClone(this.record);
  }

  checkpointScan() {
    // Keep tiny indexes cheap and immediately readable for one-shot clients.
    let entries = 0;
    for (const chat of Object.values(this.record.chats)) {
      entries += chat.entryOffsets?.length || 0;
      if (entries > 8192) {
        this.record.updatedAt = new Date().toISOString();
        this.checkpoint.schedule();
        return;
      }
    }
    try {
      this.persist();
    } catch (error) {
      // This file caches transcript offsets. Keep the refreshed index usable even
      // if the disk is full, and let the checkpoint writer retry the latest state.
      this.checkpoint.schedule();
      this.emit('checkpointError', error);
    }
  }

  persist() {
    this.record.updatedAt = new Date().toISOString();
    writeJsonAtomic(this.file, this.record);
    this.checkpoint.supersede();
  }
}

function copyForAppend(current) {
  // Completed offsets and deferred body descriptors are immutable. Only the
  // arrays grow. Keep mutable presentation and path evidence isolated.
  const { entryOffsets, toolResultEntryIndexes, deferredToolResults, modelLineage, ...metadata } = current;
  // The lineage is a flat map of entry IDs to numeric model slots. Clone the
  // map without recursively serializing thousands of immutable numbers.
  const copiedLineage = modelLineage ? Object.create(null) : modelLineage;
  if (modelLineage) {
    for (const id of Object.keys(modelLineage)) copiedLineage[id] = modelLineage[id];
  }
  return {
    ...structuredClone(metadata),
    modelLineage: copiedLineage,
    entryOffsets: entryOffsets.slice(),
    toolResultEntryIndexes: toolResultEntryIndexes.slice(),
    deferredToolResults: deferredToolResults.slice()
  };
}

function scanSessionFile(file, storageProject, current) {
  const fd = openSync(file, "r");
  try {
    return scanSessionDescriptor(fd, file, storageProject, current, fstatSync(fd));
  } finally {
    closeSync(fd);
  }
}

function scanSessionDescriptor(fd, file, storageProject, current, stats) {
  const prefix = current
    && hasQuestionIdentity(current)
    && current.fileSize < stats.size
    && Number.isSafeInteger(current.scanOffset)
    && current.scanOffset <= current.fileSize
    && Array.isArray(current.entryOffsets)
    && Array.isArray(current.toolResultEntryIndexes)
    && Array.isArray(current.deferredToolResults)
    && verifiedAppendBoundary(fd, current, stats);
  const canAppend = Boolean(prefix);
  const record = canAppend
    ? copyForAppend(current)
    : {
        version: INDEX_VERSION,
        ...newModelPresentation(),
        canonicalChatId: "",
        sessionPath: path.resolve(file),
        storageProject: normalizePath(storageProject),
        project: normalizePath(storageProject),
        cwd: normalizePath(storageProject),
        title: "New chat",
        firstMessage: "",
        titleCandidates: [],
        createdAt: new Date(stats.birthtimeMs || stats.ctimeMs).toISOString(),
        modifiedAt: new Date(stats.mtimeMs).toISOString(),
        messageCount: 0,
        displayMessageCount: 0,
        toolCallCount: 0,
        errorCount: 0,
        imageCount: 0,
        pathEvidence: {},
        entryCount: 0,
        entryOffsets: [],
        toolResultEntryIndexes: [],
        deferredToolResults: [],
        scanOffset: 0
      };
  beginTurnIndex(record.entryOffsets, canAppend ? current.entryOffsets : null);
  if (canAppend) inheritComposerEntry(current.entryOffsets, record.entryOffsets);
  const start = canAppend ? record.scanOffset : 0;
  const questionCallIds = new Set(canAppend ? record.questionCallIds : []);
  const decoder = new StringDecoder("utf8");
  let buffer;
  let parts = [];
  let pendingLength = 0;
  let absoluteOffset = start;
  let position = start;
  let suffix;

  while (position < stats.size) {
    // Fill short reads in place so one large record keeps at most one slice
    // per page, even when the filesystem returns only a few bytes at a time.
    const requested = Math.min(READ_BUFFER_SIZE, stats.size - position);
    buffer ??= Buffer.allocUnsafe(requested);
    let filled = 0;
    while (filled < requested) {
      const count = readSync(fd, buffer, filled, requested - filled, position + filled);
      if (!count) break;
      if (canAppend && position === start && count === stats.size - start) suffix = buffer.subarray(0, count);
      filled += count;
    }
    if (!filled) break;
    position += filled;
    const bytes = buffer.subarray(0, filled);
    let lineStart = 0;
    while (true) {
      const newline = bytes.indexOf(10, lineStart);
      if (newline < 0) break;
      let lineBuffer = bytes.subarray(lineStart, newline);
      if (pendingLength) {
        parts.push(lineBuffer);
        lineBuffer = Buffer.concat(parts, pendingLength + lineBuffer.length);
        parts = [];
        pendingLength = 0;
      }
      consumeLine(record, decoder.write(lineBuffer), absoluteOffset, lineBuffer.length, questionCallIds);
      absoluteOffset += lineBuffer.length + 1;
      lineStart = newline + 1;
    }
    if (filled < requested) break;
    if (lineStart < filled) {
      const part = bytes.subarray(lineStart);
      pendingLength += part.length;
      // A small remainder should not pin an entire page. Reuse it on the
      // next read, or transfer ownership for a mostly unfinished page.
      if (part.length < buffer.length / 2 && position < stats.size) parts.push(Buffer.from(part));
      else {
        parts.push(part);
        buffer = undefined;
      }
    }
  }
  if (pendingLength && position >= stats.size) {
    const tail = decoder.end(parts.length === 1 ? parts[0] : Buffer.concat(parts, pendingLength));
    if (consumeLine(record, tail, absoluteOffset, pendingLength, questionCallIds)) absoluteOffset += pendingLength;
  }

  record.sessionPath = path.resolve(file);
  record.storageProject = normalizePath(storageProject);
  record.project ||= record.storageProject;
  record.cwd ||= record.project;
  record.title = normalizeTitle(record.title, record.firstMessage);
  record.fileSize = stats.size;
  record.fileMtimeMs = stats.mtimeMs;
  record.scanOffset = absoluteOffset;
  record.fileRevision = indexRevision(fd, record, stats, prefix, suffix?.subarray(0, absoluteOffset - start));
  record.questionCallIds = [...questionCallIds];
  record.questionIdentityScanOffset = absoluteOffset;
  record.entryCount = record.entryOffsets.length;
  record.indexedAt = new Date().toISOString();
  return record;
}

function hasQuestionIdentity(record) {
  return Array.isArray(record.questionCallIds) && record.questionIdentityScanOffset === record.scanOffset;
}

function consumeLine(record, line, offset, byteLength, questionCallIds) {
  const trimmed = String(line || "").trim();
  if (!trimmed) return true;
  let entry;
  try { entry = JSON.parse(trimmed); }
  catch { return false; }

  applyEntryModel(record, entry);
  collectPathEvidence(record, entry);
  if (entry.type === "session") {
    if (entry.id) record.canonicalChatId = String(entry.id);
    if (entry.cwd) record.cwd = normalizePath(entry.cwd);
    if (entry.timestamp) record.createdAt = toIso(entry.timestamp, record.createdAt);
    return true;
  }

  const entryIndex = record.entryOffsets.length;
  trackQuestionCalls(entry, questionCallIds);
  record.entryOffsets.push([offset, byteLength]);
  noteTurnAnchor(record.entryOffsets, entry, entryIndex);
  if (entry.type === 'custom' && entry.customType === 'zyra.chat-config.v1') {
    noteComposerEntry(record.entryOffsets, offset, byteLength);
  }
  const toolResult = inspectToolResultEntry(entry, entryIndex, byteLength, {
    canonicalChatId: record.canonicalChatId,
    resolvedToolName: questionCallIds.has(entry.message?.toolCallId || entry.message?.tool_call_id) ? "request_user_input" : undefined,
    rawLine: line
  });
  if (toolResult) {
    record.toolResultEntryIndexes.push(entryIndex);
    if (isDeferrableHistoryRecord(toolResult)) record.deferredToolResults.push(toolResult);
  }
  if (entry.type === "session_info") {
    record.title = normalizeTitle(entry.name, record.firstMessage);
  }
  if (entry.type !== "message") return true;
  record.messageCount += 1;
  const message = entry.message && typeof entry.message === "object" ? entry.message : {};
  if (["user", "assistant", "system"].includes(message.role)) record.displayMessageCount = (record.displayMessageCount || 0) + 1;
  const content = Array.isArray(message.content) ? message.content : [];
  record.toolCallCount = (record.toolCallCount || 0) + content.filter((part) => part?.type === "toolCall" && !['set_chat_title', 'set_work_context'].includes(part.name)).length;
  record.imageCount = (record.imageCount || 0) + content.filter((part) => part?.type === "image").length;
  if (message.isError === true || message.stopReason === "error" || message.errorMessage) record.errorCount = (record.errorCount || 0) + 1;
  const timestamp = typeof message.timestamp === "number" ? message.timestamp : entry.timestamp;
  record.modifiedAt = toIso(timestamp, record.modifiedAt);
  if (message.role === "user") {
    const userText = stripSidebarBrowserContext(extractText(message.content)).slice(0, MAX_TITLE_SOURCE_CHARS);
    if (!record.firstMessage) {
      record.firstMessage = userText;
      if (!record.title || record.title === "New chat") record.title = normalizeTitle("", record.firstMessage);
    }
    record.titleCandidates ||= [];
    if (isUsefulTitleCandidate(userText) && record.titleCandidates.length < 12 && !record.titleCandidates.includes(userText)) {
      record.titleCandidates.push(userText);
    }
  }
  return true;
}

function collectPathEvidence(record, entry) {
  record.pathEvidence ||= {};
  if (entry?.cwd) addPathEvidence(record, entry.cwd, 3);
  if (entry?.type !== "message") return;
  const content = Array.isArray(entry.message?.content) ? entry.message.content : [];
  for (const part of content) {
    if (part?.type !== "toolCall") continue;
    collectPathValues(record, part.arguments, "", 0);
  }
}

function collectPathValues(record, value, key, depth) {
  if (depth > 6 || value == null) return;
  if (typeof value === "string") {
    const keyLooksLikePath = /(?:^|_)(?:path|file|cwd|directory|folder|root|repo|target|source)(?:$|_)/i.test(key);
    for (const candidate of absolutePathCandidates(value, keyLooksLikePath)) addPathEvidence(record, candidate, keyLooksLikePath ? 3 : 1);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 100)) collectPathValues(record, item, key, depth + 1);
    return;
  }
  if (typeof value !== "object") return;
  for (const [childKey, childValue] of Object.entries(value).slice(0, 100)) {
    collectPathValues(record, childValue, childKey, depth + 1);
  }
}

function absolutePathCandidates(value, wholeValuePreferred) {
  const source = String(value || "").trim();
  const candidates = [];
  if (wholeValuePreferred && path.isAbsolute(source)) candidates.push(source);
  const quoted = /["']([a-zA-Z]:[\\/][^"'\r\n]+)["']/g;
  for (const match of source.matchAll(quoted)) candidates.push(match[1]);
  const unquoted = /(?:^|\s)([a-zA-Z]:[\\/][^\s"'`|<>?*]+)/g;
  for (const match of source.matchAll(unquoted)) candidates.push(match[1]);
  return [...new Set(candidates.map((candidate) => candidate.replace(/[),;]+$/, "").trim()).filter(Boolean))];
}

function addPathEvidence(record, value, weight) {
  const raw = String(value || "").trim();
  if (!raw || !path.isAbsolute(raw)) return;
  const normalized = path.resolve(raw);
  if (/[\\/](?:node_modules|\.git|AppData|\.zyra)[\\/]/i.test(normalized)) return;
  const evidence = record.pathEvidence || (record.pathEvidence = {});
  const keys = Object.keys(evidence);
  if (!(normalized in evidence) && keys.length >= 128) return;
  evidence[normalized] = Math.min(10_000, (Number(evidence[normalized]) || 0) + Math.max(1, Number(weight) || 1));
}

function isUsefulTitleCandidate(value) {
  const text = String(value || "").trim();
  if (!text) return false;
  return !/^(?:\[zyra managed command update\]|the user sent the following while you were already working|go on\.?$|continue\.?$)/i.test(text);
}

function extractText(content) {
  if (typeof content === "string") return content.replace(/\s+/g, " ").trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text")
    .map((part) => String(part.text || ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeTitle(value, fallback) {
  const title = stripSidebarBrowserContext(value).replace(/\s+/g, " ").trim();
  if (title) return title.slice(0, 240);
  const first = stripSidebarBrowserContext(fallback).replace(/\s+/g, " ").trim();
  return first.slice(0, 240) || "New chat";
}

function cloneChat(chat) {
  const {
    entryOffsets,
    toolResultEntryIndexes,
    deferredToolResults,
    scanOffset,
    questionCallIds,
    questionIdentityScanOffset,
    fileSize,
    fileMtimeMs,
    fileRevision,
    indexedAt,
    firstMessage,
    titleCandidates,
    pathEvidence,
    modelPresentationVersion,
    modelNames,
    modelLineage,
    modelLeaf,
    ...publicChat
  } = chat;
  if (isVoiceTranscriptModel(publicChat.model)) publicChat.model = null;
  return structuredClone(publicChat);
}

function includesSortedNumber(values, target) {
  let low = 0;
  let high = values.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const candidate = values[middle];
    if (candidate === target) return true;
    if (candidate < target) low = middle + 1;
    else high = middle - 1;
  }
  return false;
}

function findBySessionPath(chats, sessionPath) {
  const key = pathKey(sessionPath);
  return Object.values(chats).find((chat) => pathKey(chat.sessionPath) === key) || null;
}

function normalizePath(value) {
  const raw = String(value || "").trim();
  return raw ? path.resolve(raw) : "";
}

function pathKey(value) {
  const normalized = normalizePath(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function toIso(value, fallback) {
  const date = typeof value === "number" ? new Date(value) : new Date(value || fallback || 0);
  return Number.isNaN(date.getTime()) ? new Date(0).toISOString() : date.toISOString();
}

function emptyIndex() {
  return { version: INDEX_VERSION, chats: {}, updatedAt: new Date().toISOString() };
}

function readIndex(file) {
  try {
    const value = JSON.parse(readFileSync(file, "utf8"));
    if (value?.version !== INDEX_VERSION || !value.chats || typeof value.chats !== "object") return emptyIndex();
    return { version: INDEX_VERSION, chats: value.chats, updatedAt: String(value.updatedAt || new Date().toISOString()) };
  } catch {
    return emptyIndex();
  }
}

function writeJsonAtomic(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify(value), { encoding: "utf8", mode: 0o600 });
  renameSync(temporary, file);
}
