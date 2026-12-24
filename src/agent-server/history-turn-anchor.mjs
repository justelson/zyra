import { openSync, closeSync, readSync } from 'node:fs';
import { normalizeCanonicalMessageSourceId } from '../message-identity.mjs';
import { readUserTurnRootMessageId } from '../user-turn-continuity.mjs';
import { isSupportingAgentMessage } from '../threads/message-origin.mjs';

// A page can start within a long turn. Keep just its originating identity,
// never a copy of the prompt, and only for this revision of the index.
const anchors = new WeakMap();
const recovered = new WeakMap();

function turnIdentity(entry, entryIndex) {
  if (entry?.type === 'message' && entry.message?.role === 'user') {
    const message = entry.message;
    const canonical = String(message.zyraCanonicalMessage?.canonicalMessageId || '').trim();
    const stamp = Number(message.timestamp);
    const sourceId = readUserTurnRootMessageId(message) || normalizeCanonicalMessageSourceId(canonical)
      || (Number.isFinite(stamp) && stamp > 0 ? 'zyra-message:user:' + Math.trunc(stamp) : String(message.id || entry.id || ''));
    return { entryIndex, sourceId };
  }
  const data = entry?.details;
  if (entry?.type === 'custom_message' && entry.customType === 'zyra_thread_message' && data?.origin === 'delegation'
    && data.messageId && data.senderThreadId && data.recipientThreadId && data.text && !isSupportingAgentMessage(data)) {
    return { entryIndex, sourceId: String(entry.id || '') };
  }
  return null;
}

export function beginTurnIndex(offsets, previous) {
  // Missing means restored from disk. Do not mistake a partial append for
  // a complete list of turns from an earlier version of the index.
  const existing = previous && anchors.get(previous);
  if (!previous || existing) anchors.set(offsets, existing?.slice() || []);
  const range = previous && recovered.get(previous);
  if (range) recovered.set(offsets, range);
}

export function noteTurnAnchor(offsets, entry, index) {
  const known = anchors.get(offsets);
  if (!known) return;
  const anchor = turnIdentity(entry, index);
  if (anchor) known.push(anchor);
}

// Batch adjacent small records on a cold index. Stop before bulky bodies
// so that finding a prompt never pulls a large deferred result into memory.
function readProbeBlock(fd, offsets, index, floor, end, maxBytes) {
  let start = offsets[index][0];
  for (let j = index - 1; j >= floor; j--) {
    const [at, length] = offsets[j];
    if (!Number.isSafeInteger(at) || at < 0 || at >= start || end - at > maxBytes
      || length > 1024 || start - at > 1026) break;
    start = at;
  }
  const size = end - start;
  const bytes = Buffer.allocUnsafe(size);
  if (readSync(fd, bytes, 0, size, start) !== size) return null;
  return { start, end, bytes };
}

export function precedingTurn(chat, start, first) {
  if (start <= 0 || turnIdentity(first, start)) return null;
  const offsets = chat.entryOffsets;
  const known = anchors.get(offsets);
  if (known) {
    let low = 0, high = known.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (known[mid].entryIndex < start) low = mid + 1;
      else high = mid;
    }
    return known[low - 1] || null;
  }

  // Existing v3 indexes lack prompt positions. Probe in reverse, skipping
  // parsing tool results and reusing the range on adjacent pages and appends.
  const previous = recovered.get(offsets);
  if (previous && previous.anchor.entryIndex < start && start <= previous.until) return previous.anchor;
  let budget = 8 * 1024 * 1024;
  const tools = chat.toolResultEntryIndexes || [];
  let lo = 0, hi = tools.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (tools[mid] < start) lo = mid + 1;
    else hi = mid;
  }
  const floor = Math.max(0, start - 16_384);
  let block;
  const fd = openSync(chat.sessionPath, 'r');
  try {
    for (let i = start - 1; i >= floor; i--) {
      if (previous && i < previous.until && i >= previous.anchor.entryIndex) {
        recovered.set(offsets, { anchor: previous.anchor, until: start });
        return previous.anchor;
      }
      if (lo && tools[lo - 1] === i) { lo--; continue; }
      const [at, length] = offsets[i];
      if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(length) || length <= 0 || length > budget) break;
      budget -= length;
      const end = at + length;
      if (!block || at < block.start || end > block.end) {
        block = readProbeBlock(fd, offsets, i, floor, end, block ? 128 * 1024 : 8192);
        if (!block) break;
      }
      let entry;
      try { entry = JSON.parse(block.bytes.toString('utf8', at - block.start, end - block.start)); } catch { break; }
      const anchor = turnIdentity(entry, i);
      if (anchor) {
        recovered.set(offsets, { anchor, until: start });
        return anchor;
      }
    }
  } finally {
    closeSync(fd);
  }
  return null;
}
