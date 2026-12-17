import { open } from 'node:fs/promises';
import { normalizeReasoningChoice } from '../reasoning-choices.mjs';
import { normalizeZyraPermissionMode } from '../permission-mode.mjs';
import { normalizeCodexServiceTierPreference } from '../codex-service-tier-preference.mjs';
import { normalizeChatModel } from './chat-model.mjs';

const marker = Buffer.from('zyra.chat-config.v1');
const pageSize = 512 * 1024;
const recent = new Map();
const maxRecord = 16 * 1024;

// Match the bridge's last custom entry, including entries before a large tool
// result. Never deserialize history or return the rest of a private record.
export async function readSavedComposerConfiguration(path) {
  if (!path) return null;
  const file = await open(path, 'r');
  try {
    const before = await file.stat();
    if (!before.isFile()) return null;
    const revision = [before.dev, before.ino, before.size, before.mtimeMs, before.ctimeMs].join(':');
    const cached = recent.get(path);
    if (cached?.revision === revision) return { ...cached.config };
    let newer = Buffer.alloc(0);
    const floor = Math.max(0, before.size - 64 * 1024 * 1024);
    for (let end = before.size; end > floor;) {
      const start = Math.max(floor, end - pageSize);
      const page = Buffer.allocUnsafe(end - start + newer.length);
      const { bytesRead } = await file.read(page, 0, end - start, start);
      if (bytesRead !== end - start) return null;
      newer.copy(page, bytesRead);
      for (let at = page.lastIndexOf(marker); at >= 0; at = at ? page.lastIndexOf(marker, at - 1) : -1) {
        // A conversation about the marker can put it inside a large tool body.
        if (at > 64 && !/"customType"\s*:\s*"$/.test(page.toString('utf8', at - 64, at))) continue;
        const from = at ? page.lastIndexOf(10, at - 1) + 1 : 0;
        if (from >= bytesRead) continue;
        if (start && from === 0) {
          // A valid small split record will be complete in the next page.
          if (at >= maxRecord) return null;
          break;
        }
        const newline = page.indexOf(10, at);
        if (newline < 0 && start + page.length < before.size) return null;
        const to = newline < 0 ? page.length : newline;
        if (to - from > maxRecord) return null;
        const entry = JSON.parse(page.toString('utf8', from, to));
        if (entry?.type !== 'custom' || entry.customType !== 'zyra.chat-config.v1') continue;
        const after = await file.stat();
        if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) return null;
        const data = entry.data;
        const model = normalizeChatModel(data?.model);
        const thinking = normalizeReasoningChoice(data?.thinking);
        const runtimeMode = normalizeZyraPermissionMode(data?.runtimeMode);
        const codexServiceTier = normalizeCodexServiceTierPreference(data?.codexServiceTier);
        if (!model || !thinking || !runtimeMode || !codexServiceTier) return null;
        const config = { model, thinking, runtimeMode, codexServiceTier };
        if (recent.size >= 128) recent.delete(recent.keys().next().value);
        recent.set(path, { revision, config });
        return { ...config };
      }
      newer = page.subarray(0, maxRecord);
      end = start;
    }
    return null;
  } finally {
    await file.close();
  }
}
