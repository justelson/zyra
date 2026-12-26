import { projectHistoryMedia } from './history-media.mjs';
import { mobileHistoryStart } from './mobile-history-window.mjs';
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { open as openFile } from "node:fs/promises";

export const HISTORY_TOOL_RESULT_BODY_POLICY = "lazy-v1";
export const HISTORY_ON_DEMAND_BODY_POLICY = "lazy-desktop-v2";
export const EAGER_HISTORY_TOOL_RESULTS = 15;
export const MAX_EAGER_HISTORY_TOOL_RESULT_BYTES = 8 * 1024 * 1024;

export function normalizeHistoryBodyOptions(options = {}) {
  return {
    deferToolResults: [HISTORY_TOOL_RESULT_BODY_POLICY, HISTORY_ON_DEMAND_BODY_POLICY, "lazy-mobile-v1"].includes(options.toolResultBodies),
    mobile: options.toolResultBodies === "lazy-mobile-v1",
    deferAll: [HISTORY_ON_DEMAND_BODY_POLICY, "lazy-mobile-v1"].includes(options.toolResultBodies)
  };
}

export function inspectToolResultEntry(entry, entryIndex, byteLength, identity = {}) {
  const message = entry?.type === "message" && entry.message && typeof entry.message === "object"
    ? entry.message
    : null;
  if (message?.role !== "toolResult") return null;
  const toolName = stringValue(identity.resolvedToolName) || stringValue(message.toolName) || "tool";
  const entryId = stringValue(entry.id);
  const toolCallId = stringValue(message.toolCallId) || stringValue(message.tool_call_id);
  const canonicalChatId = stringValue(identity.canonicalChatId);
  return {
    entryIndex,
    entryId,
    toolCallId,
    toolName,
    canonicalChatId,
    entrySha256: sha256(identity.rawLine ?? JSON.stringify(entry)),
    bodyBytes: Math.max(0, Number(byteLength) || 0),
    contentTypes: contentTypes(message.content),
    imageCount: imageCount(message.content),
    envelope: createEnvelope(entry, message)
  };
}

export async function searchIndexedToolResults(file, records, offsets, query, limit = 100, isCurrent) {
  const needle = String(query || "").trim().toLowerCase();
  if (!needle || !existsSync(file)) return [];
  const matchLimit = Math.max(1, Math.min(200, Number(limit) || 100));
  const matches = [];
  const handle = await openFile(file, "r");
  try {
    if (isCurrent && !isCurrent(await handle.stat())) return null;
    for (let index = records.length - 1; index >= 0 && matches.length < matchLimit; index -= 1) {
      const record = records[index];
      if (record.imageCount > 0 && record.bodyBytes > 1024 * 1024) continue;
      const pair = offsets[record.entryIndex];
      const offset = Number(pair?.[0]);
      const length = Number(pair?.[1]);
      if (!validRange(offset, length)) continue;
      const buffer = Buffer.allocUnsafe(length);
      let filled = 0;
      while (filled < length) {
        const { bytesRead } = await handle.read(buffer, filled, length - filled, offset + filled);
        if (!bytesRead) break;
        filled += bytesRead;
      }
      if (filled !== length) continue;
      const line = buffer.toString("utf8");
      let entry;
      try { entry = JSON.parse(line); }
      catch { continue; }
      if (!toolResultMatches(entry, needle)) continue;
      // Never attribute a match from a replacement file to a previous entry.
      if ((record.entryId && record.entryId !== entry?.id)
        || (record.entrySha256 && record.entrySha256 !== sha256(line))) return null;
      matches.push({
        entryIndex: record.entryIndex,
        entryId: record.entryId,
        toolCallId: record.toolCallId,
        toolName: record.toolName
      });
    }
    if (isCurrent && !isCurrent(await handle.stat())) return null;
  } finally {
    await handle.close();
  }
  return matches;
}

function validRange(start, length) {
  return Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(length) && length > 0 && Number.isSafeInteger(start + length);
}

function readRange(fd, buffer, start) {
  let filled = 0;
  while (filled < buffer.length) {
    const count = readSync(fd, buffer, filled, buffer.length - filled, start + filled);
    if (!count) break;
    filled += count;
  }
  return filled;
}

function readIndexedLine(fd, start, length) {
  const buffer = Buffer.allocUnsafe(length);
  if (readRange(fd, buffer, start) !== length) return null;
  const rawLine = buffer.toString("utf8");
  try {
    return { entry: JSON.parse(rawLine), rawLine };
  } catch {
    return null;
  }
}

export function readIndexedHistoryRecord(file, offset) {
  const start = Number(offset?.[0]);
  const length = Number(offset?.[1]);
  if (!validRange(start, length) || !existsSync(file)) return null;
  const fd = openSync(file, "r");
  try {
    const line = readIndexedLine(fd, start, length);
    return line && { entry: line.entry, entrySha256: sha256(line.rawLine) };
  } finally {
    closeSync(fd);
  }
}

// Prompt lookup needs the role only. Keep the byte/entry budgets and skip
// collapsed tools without reopening and hashing each row as an identity check.
export function indexedMobileHistoryStart({ sessionPath, entryOffsets, deferredToolResults }, start, end) {
  if (!existsSync(sessionPath)) return start;
  let fd;
  try {
    return mobileHistoryStart({
      start, end,
      bytesAt: index => Number(entryOffsets[index]?.[1]),
      isDeferredTool: index => Boolean(findRecordByEntryIndex(deferredToolResults || [], index)),
      readEntry(index) {
        const at = Number(entryOffsets[index]?.[0]);
        const length = Number(entryOffsets[index]?.[1]);
        if (!validRange(at, length)) return null;
        fd ??= openSync(sessionPath, "r");
        return readIndexedLine(fd, at, length)?.entry;
      }
    });
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function projectIndexedHistoryEntries(input = {}) {
  const options = normalizeHistoryBodyOptions(input.options);
  if (!options.deferToolResults) return readSelectedEntries(input);
  const deferredRecords = input.deferredToolResults || [];
  const questionCallIds = new Set();
  const eagerIndexes = eagerToolResultIndexSet(input.toolResultEntryIndexes, deferredRecords, options.deferAll);
  return readSelectedEntries(input, {
    replacement(selection) {
      if (eagerIndexes.has(selection.entryIndex)) return null;
      const record = findRecordByEntryIndex(deferredRecords, selection.entryIndex);
      return record && !requiresInlineControlResult(record, input.options, questionCallIds) ? createDeferredEntry(record) : null;
    },
    visit: input.options?.toolResultBodies === HISTORY_ON_DEMAND_BODY_POLICY ? entry => trackQuestionCalls(entry, questionCallIds) : null,
    transform: (entry, selection) => requiresInlineControlResult(findRecordByEntryIndex(deferredRecords, selection.entryIndex), input.options, questionCallIds)
      ? projectQuestionResult(entry) : entry
  });
}

export function projectLoadedHistoryEntries(entries, startIndex, options = {}) {
  const normalized = normalizeHistoryBodyOptions(options);
  const located = values => values.map((original, index) => {
    const entry = options.mediaBodies === "lazy-v1" ? projectHistoryMedia(original, startIndex + index) : original;
    return options.entryLocators === true ? { ...entry, historyEntryIndex: startIndex + index } : entry;
  });
  if (!normalized.deferToolResults) return located(cloneJson(entries));
  const records = entries.map((entry, localIndex) => {
    const rawLine = JSON.stringify(entry);
    return inspectToolResultEntry(entry, startIndex + localIndex, Buffer.byteLength(rawLine, "utf8"), {
      canonicalChatId: options.canonicalChatId,
      rawLine
    });
  });
  const toolResultIndexes = Array.isArray(options.toolResultEntryIndexes)
    ? options.toolResultEntryIndexes
    : records.filter(Boolean).map((record) => record.entryIndex);
  const eagerIndexes = eagerToolResultIndexSet(toolResultIndexes, records.filter(isDeferrableHistoryRecord), normalized.deferAll);
  const questionCallIds = new Set(options.questionCallIds || []);
  return located(entries.map((entry, localIndex) => {
    if (options.toolResultBodies === HISTORY_ON_DEMAND_BODY_POLICY) trackQuestionCalls(entry, questionCallIds);
    const record = records[localIndex];
    if (record && requiresInlineControlResult(record, options, questionCallIds)) return projectQuestionResult(entry);
    return isDeferrableHistoryRecord(record) && !eagerIndexes.has(record.entryIndex)
      ? createDeferredEntry(record)
      : cloneJson(entry);
  }));
}

export function isDeferrableHistoryRecord(record) {
  return Boolean(record?.entryId && record?.toolCallId && record?.canonicalChatId);
}

function requiresInlineControlResult(record, options = {}, questionCallIds = new Set()) {
  if (options?.toolResultBodies !== HISTORY_ON_DEMAND_BODY_POLICY) return false;
  const toolName = stringValue(record?.toolName) || "";
  // Question receipts carry request ownership/cancellation, not merely output.
  // Legacy unnamed results are identified by their actual preceding call.
  return toolName.toLowerCase().split(/[./:]/).at(-1) === "request_user_input" || questionCallIds.has(record?.toolCallId);
}

export function trackQuestionCalls(entry, questionCallIds) {
  if (entry?.type !== "message" || entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) return;
  for (const part of entry.message.content) {
    if (part?.type !== "toolCall") continue;
    const id = stringValue(part.id);
    if (id && part.name === "request_user_input") questionCallIds.add(id);
    else if (id) questionCallIds.delete(id);
  }
}

export function historyQuestionCallIds(entries, endIndex) {
  const ids = new Set();
  for (let index = 0; index < endIndex; index += 1) trackQuestionCalls(entries[index], ids);
  return [...ids];
}

function projectQuestionResult(entry) {
  const projected = cloneJson(entry);
  projected.message.toolName = "request_user_input";
  return projected;
}

export function validateHistoryBodyRef(record, ref = {}) {
  if (!isDeferrableHistoryRecord(record)) throw new Error("Historical tool output is not available through this reference.");
  if (Number(ref.entryIndex) !== record.entryIndex) throw new Error("Historical tool output reference is stale.");
  if (stringValue(ref.entryId) !== record.entryId) throw new Error("Historical tool output reference does not match its entry.");
  if (stringValue(ref.canonicalChatId) !== record.canonicalChatId) throw new Error("Historical tool output reference belongs to another chat.");
  if (stringValue(ref.entrySha256) !== record.entrySha256) throw new Error("Historical tool output reference is stale.");
  if (ref.toolCallId && stringValue(ref.toolCallId) !== record.toolCallId) {
    throw new Error("Historical tool output reference does not match its tool call.");
  }
}

export function createHistoryBodyRef(record) {
  return {
    version: 1,
    canonicalChatId: record.canonicalChatId,
    entryIndex: record.entryIndex,
    entryId: record.entryId,
    entrySha256: record.entrySha256,
    toolCallId: record.toolCallId,
    toolName: record.toolName,
    bodyBytes: record.bodyBytes,
    contentTypes: [...record.contentTypes],
    imageCount: record.imageCount
  };
}

function eagerToolResultIndexSet(indexes = [], records = [], deferAll = false) {
  const eager = new Set();
  if (deferAll) return eager;
  let eagerBytes = 0;
  for (let index = indexes.length - 1; index >= 0 && eager.size < EAGER_HISTORY_TOOL_RESULTS; index -= 1) {
    const entryIndex = indexes[index];
    const record = findRecordByEntryIndex(records, entryIndex);
    if (!record) continue;
    const bodyBytes = Math.max(0, Number(record.bodyBytes) || 0);
    if (bodyBytes > MAX_EAGER_HISTORY_TOOL_RESULT_BYTES - eagerBytes) continue;
    eager.add(entryIndex);
    eagerBytes += bodyBytes;
  }
  return eager;
}

export function findRecordByEntryIndex(records, entryIndex) {
  let low = 0;
  let high = records.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const candidate = records[middle];
    if (candidate.entryIndex === entryIndex) return candidate;
    if (candidate.entryIndex < entryIndex) low = middle + 1;
    else high = middle - 1;
  }
  return null;
}

function createDeferredEntry(record) {
  return {
    ...cloneJson(record.envelope),
    historyBodyRef: createHistoryBodyRef(record)
  };
}

function createEnvelope(entry, message) {
  const {
    content: _content,
    details: _details,
    result: _result,
    output: _output,
    rawResult: _rawResult,
    ...messageMetadata
  } = message;
  const { message: _message, historyBodyRef: _historyBodyRef, ...entryMetadata } = entry;
  return {
    ...cloneJson(entryMetadata),
    type: "message",
    message: cloneJson(messageMetadata)
  };
}

// A JSONL range includes a possible CR but excludes LF. Never speculate past
// a gap or tool descriptor. Earlier calls can still affect question ownership.
function readPageBlock(fd, selected, index, at, length, deferred) {
  let size = length, last = index;
  for (let i = index + 1; i < selected.length; i++) {
    const next = selected[i];
    const offset = Number(next.offset?.[0]);
    const bytes = Number(next.offset?.[1]);
    if (next.entryIndex !== selected[i - 1].entryIndex + 1 || !validRange(offset, bytes)
      || offset !== at + size + 1 || size + 1 + bytes > 128 * 1024
      || (deferred && findRecordByEntryIndex(deferred, next.entryIndex))) break;
    size += 1 + bytes;
    last = i;
  }
  const buffer = Buffer.allocUnsafe(size);
  return { buffer, at, last, bytesRead: readRange(fd, buffer, at) };
}

function readSelectedEntries({ file, selected, options, deferredToolResults }, { replacement, visit, transform } = {}) {
  const locators = options?.entryLocators === true;
  const media = options?.mediaBodies === "lazy-v1";
  const entries = [];
  if (!Array.isArray(selected) || selected.length === 0 || !existsSync(file)) return entries;
  const fd = openSync(file, "r");
  try {
    let block;
    for (const [index, selection] of selected.entries()) {
      const projected = replacement?.(selection);
      if (projected) {
        visit?.(projected);
        entries.push(locators ? { ...projected, historyEntryIndex: selection.entryIndex } : projected);
        continue;
      }
      const offset = Number(selection.offset?.[0]);
      const length = Number(selection.offset?.[1]);
      if (!validRange(offset, length)) continue;
      if (!block || index > block.last) {
        block = readPageBlock(fd, selected, index, offset, length, replacement && deferredToolResults);
      }
      const from = offset - block.at;
      const buffer = block.buffer;
      if (from + length > block.bytesRead) continue;
      try {
        const parsed = JSON.parse(buffer.toString("utf8", from, from + length));
        const raw = transform ? transform(parsed, selection) : parsed;
        const entry = media ? projectHistoryMedia(raw, selection.entryIndex) : raw;
        visit?.(entry);
        entries.push(locators ? { ...entry, historyEntryIndex: selection.entryIndex } : entry);
      }
      catch {}
    }
  } finally {
    closeSync(fd);
  }
  return entries;
}

export function toolResultMatches(entry, needle) {
  const message = entry?.type === "message" ? entry.message : null;
  if (message?.role !== "toolResult") return false;
  const content = message.content;
  if (typeof content === "string" && content.toLowerCase().includes(needle)) return true;
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part?.type === "text" && String(part.text || "").toLowerCase().includes(needle)) return true;
    }
  }
  return searchableValueMatches(message.details, needle)
    || searchableValueMatches(message.output, needle)
    || searchableValueMatches(message.result, needle)
    || searchableValueMatches(message.rawResult, needle);
}

function searchableValueMatches(value, needle, depth = 0) {
  if (depth > 4 || value == null) return false;
  if (typeof value === "string") return value.toLowerCase().includes(needle);
  if (Array.isArray(value)) return value.some((entry) => searchableValueMatches(entry, needle, depth + 1));
  if (typeof value !== "object") return false;
  return Object.entries(value).some(([key, entry]) => {
    if (/^(?:data|image|base64|bytes)$/i.test(key)) return false;
    return searchableValueMatches(entry, needle, depth + 1);
  });
}

function contentTypes(content) {
  if (typeof content === "string") return ["text"];
  if (!Array.isArray(content)) return [];
  return [...new Set(content.map((part) => stringValue(part?.type)).filter(Boolean))];
}

function imageCount(content) {
  return Array.isArray(content) ? content.filter((part) => part?.type === "image").length : 0;
}

function sha256(value) {
  return createHash("sha256").update(String(value ?? ""), "utf8").digest("hex");
}

function stringValue(value) {
  return typeof value === "string" && value.trim() ? value : null;
}

function cloneJson(value) {
  try { return JSON.parse(JSON.stringify(value)); }
  catch { return Array.isArray(value) ? [] : {}; }
}
