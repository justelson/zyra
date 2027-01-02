import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, watch } from 'node:fs';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { setImmediate as nextTick, setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import lockfile from 'proper-lockfile';
import { isTransientWriteError } from '../file-replacement.mjs';
import { getProjectSessionsDir } from '../project-paths.mjs';
import { readChatWorkContext } from '../chat-work-context.mjs';

// Only sibling Desktop profiles participate. Never open another installation's
// catalog, or publish private app metadata into a potentially shared project.
function sharedDirectory({ stateDirectory, channel }) {
  const profile = path.resolve(stateDirectory, '../..');
  if (channel !== 'desktop' || path.join(profile, 'assistant', 'agent-server') !== stateDirectory
    || !/^Zyra(?: Preview|-dev(?:-[a-z0-9_-]{1,32})?)?$/i.test(path.basename(profile))) return null;
  return path.join(path.dirname(profile), 'Zyra Shared', 'chat-display-v1');
}

const key = value => createHash('sha256').update(value).digest('hex');
const pathKey = value => process.platform === 'win32' ? value.toLowerCase() : value;
const validTime = value => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value));
const time = value => validTime(value) ? Date.parse(value) : 0;
const sources = new Set(['initial', 'provisional', 'model', 'refresh', 'manual']);
const titleRank = source => source === 'initial' ? 0 : source === 'provisional' ? 1 : source === 'manual' || !source ? 3 : 2;

// Reconstruct a strict display-only record. Never spread a shared file into a
// host's catalog: in particular cwd, permissions, deletion and receipts are local.
function display(value) {
  const row = {};
  const legacyTime = validTime(value?.updatedAt) ? value.updatedAt : undefined;
  if (typeof value?.title === 'string' && value.title.trim() && value.title.length <= 240) {
    row.title = value.title;
    row.titleSource = sources.has(value.titleSource) ? value.titleSource : null;
    row.titleChangedAt = validTime(value.titleChangedAt) ? value.titleChangedAt : legacyTime;
  }
  const choice = value?.settlement;
  if (['active', 'settled'].includes(choice?.state) && Number.isSafeInteger(choice.messageCount) && choice.messageCount >= 0 && time(choice.changedAt)) {
    row.settlement = { state: choice.state, messageCount: choice.messageCount, changedAt: choice.changedAt };
  }
  if (typeof value?.archived === 'boolean') {
    row.archived = value.archived;
    row.archivedAt = value.archived && time(value.archivedAt) ? value.archivedAt : null;
    row.archiveChangedAt = validTime(value.archiveChangedAt) ? value.archiveChangedAt : row.archivedAt || legacyTime;
  }
  const work = readChatWorkContext(value?.workContext);
  if (work) row.workContext = work;
  return row;
}

// Legacy profiles can have different fields. Resolve each independently;
// archiving a chat cannot advance the timestamp of an old rename.
function reconcile(saved, local) {
  const row = display(saved);
  const candidate = display(local);
  if (candidate.title && (!row.title || titleRank(candidate.titleSource) > titleRank(row.titleSource)
    || (titleRank(candidate.titleSource) === titleRank(row.titleSource) && time(candidate.titleChangedAt) > time(row.titleChangedAt)))) {
    row.title = candidate.title;
    row.titleSource = candidate.titleSource;
    row.titleChangedAt = candidate.titleChangedAt;
  }
  if (time(candidate.settlement?.changedAt) > time(row.settlement?.changedAt)) row.settlement = candidate.settlement;
  if (candidate.archived !== undefined && (row.archived === undefined || time(candidate.archiveChangedAt) > time(row.archiveChangedAt))) {
    row.archived = candidate.archived;
    row.archivedAt = candidate.archivedAt;
    row.archiveChangedAt = candidate.archiveChangedAt;
  }
  if (time(candidate.workContext?.updatedAt) > time(row.workContext?.updatedAt)) row.workContext = candidate.workContext;
  return row;
}

function revision(file) {
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 32n * 1024n * 1024n) throw new Error('Unexpected shared chat display file.');
  return `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`;
}

function read(file, cached) {
  const stamp = revision(file);
  if (cached?.stamp === stamp) return cached;
  const rows = stamp ? JSON.parse(readFileSync(file, 'utf8')) : {};
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) throw new Error('Invalid shared chat display data.');
  return { stamp, rows };
}

// Each chunk goes through an awaited file write. Large projects do not need
// one uninterrupted stringify or a second in-memory copy of the entire JSON.
async function* encodeRows(rows) {
  let buffer = '{', separator = '', size = 2;
  for (const slot of Object.keys(rows)) {
    const entry = `${separator}${JSON.stringify(slot)}:${JSON.stringify(rows[slot])}`;
    size += Buffer.byteLength(entry);
    if (size > 32 * 1024 * 1024) throw new Error('Shared chat display is full.');
    separator = ',';
    buffer += entry;
    if (buffer.length >= 64 * 1024) {
      yield Buffer.from(buffer);
      buffer = '';
    }
  }
  yield Buffer.from(buffer + '}');
}

async function commit(file, rows) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, encodeRows(rows), { flag: 'wx', mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try { await rename(temporary, file); return; }
      catch (error) {
        if (!isTransientWriteError(error) || attempt >= 5) throw error;
        await delay(15 * 2 ** attempt);
      }
    }
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export class SharedChatDisplay {
  constructor(paths) {
    this.directory = sharedDirectory(paths);
    this.projects = new Map();
    this.bindings = new Map();
    this.pending = new Set();
  }

  ensureDirectory() {
    for (const folder of [path.dirname(this.directory), this.directory]) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (!lstatSync(folder).isDirectory()) throw new Error('Unsafe shared chat display directory.');
    }
  }

  project(folder) {
    const name = `${key(folder)}.json`;
    let project = this.projects.get(name);
    if (!project) {
      project = { file: path.join(this.directory, name), ids: new Map(), cache: null };
      this.projects.set(name, project);
    }
    return project;
  }

  needsBinding(local) {
    return Boolean(this.directory && local && !local.displayKey && !local.deleted && !local.agentCreatedBy && !local.forkPending
      && (local.title || local.settlement || typeof local.archived === 'boolean' || local.workContext));
  }

  // Only a complete discovery of registered projects can associate an old,
  // ID-only record with a transcript. Never scan excluded roots on its behalf.
  bindLegacy(chats, metadata, roots, knownRoots) {
    if (!this.directory) return [];
    const scanned = new Set(roots.map(pathKey));
    if (knownRoots.some(root => !scanned.has(pathKey(root)))) return [];
    const candidates = [];
    for (const chat of chats) {
      const local = metadata[chat.canonicalChatId];
      if (!this.needsBinding(local)) continue;
      const ref = this.reference(chat, local, true);
      if (ref && !ref.conflict) candidates.push([local, ref.slot, chat.canonicalChatId]);
    }
    const bound = [];
    for (const [local, slot, id] of candidates) {
      if (this.bindings.get(id) !== slot) continue;
      local.displayKey = slot;
      bound.push(local);
    }
    return bound;
  }

  reference(chat, local, binding = false) {
    if (!this.directory || !chat?.storageProject || !chat.sessionPath || !chat.canonicalChatId || chat.agentThread
      || local?.deleted || local?.forkPending || local?.agentCreatedBy) return null;
    const folder = pathKey(getProjectSessionsDir(chat.storageProject));
    const file = pathKey(path.resolve(chat.sessionPath));
    if (path.dirname(file) !== folder || !file.toLowerCase().endsWith('.jsonl')) return null;
    const project = this.project(folder);
    const slot = key(JSON.stringify([file, chat.canonicalChatId, chat.createdAt]));
    const id = chat.canonicalChatId;
    if (!this.bindings.has(id)) this.bindings.set(id, slot);
    else if (this.bindings.get(id) !== slot) this.bindings.set(id, null);
    const bound = local?.displayKey || this.bindings.get(id);
    const conflict = bound !== slot || (!binding && this.needsBinding(local));
    project.ids.set(slot, chat.canonicalChatId);
    return { project, slot, conflict };
  }

  // One revision check per project, not per row on every sidebar refresh.
  async prepare(chats, metadata, roots = []) {
    if (!this.directory) return;
    const groups = new Map();
    for (const root of roots) groups.set(this.project(pathKey(getProjectSessionsDir(root))), []);
    for (const chat of chats) {
      const local = metadata[chat.canonicalChatId];
      const ref = this.reference(chat, local);
      if (!ref) continue;
      if (!groups.has(ref.project)) groups.set(ref.project, []);
      if (local && !ref.conflict) groups.get(ref.project).push([ref.slot, local]);
    }
    for (const [project, entries] of groups) {
      try {
        const current = read(project.file, project.cache);
        project.cache = current;
        project.observed ??= current;
        const changes = entries.filter(([slot, local]) => {
          const saved = current.rows[slot];
          return JSON.stringify(display(saved)) !== JSON.stringify(display(reconcile(saved, local)));
        });
        if (!changes.length) continue;
        await this.write(project, rows => {
          for (const [slot, local] of changes) rows[slot] = reconcile(rows[slot], local);
        });
      } catch { /* A missing or unreadable display cache must not hide chat history. */ }
    }
  }

  metadata(chat, local = {}) {
    const ref = this.reference(chat, local);
    if (!ref) return local;
    if (ref.conflict) local = {};
    const saved = ref.project.cache?.rows[ref.slot];
    return saved ? { ...local, ...reconcile(saved, local) } : local;
  }

  async write(project, edit) {
    this.ensureDirectory();
    const release = await lockfile.lock(project.file, { realpath: false, stale: 30_000,
      retries: { retries: 12, factor: 1.5, minTimeout: 8, maxTimeout: 120 } });
    try {
      const current = read(project.file, project.cache);
      const rows = { ...current.rows };
      const result = edit(rows);
      if (result !== false) {
        project.committing = true;
        await commit(project.file, rows);
        project.cache = { stamp: revision(project.file), rows };
        // The local mutation already publishes its catalog event. Only advance
        // the watch baseline when no unseen peer revision preceded this write.
        if (project.observed?.stamp === current.stamp) project.observed = project.cache;
      } else project.cache = current;
      return result;
    } finally {
      project.committing = false;
      await release();
    }
  }

  publishActivity(chat, metadata) {
    const pending = nextTick().then(() => this.prepare([chat], metadata));
    this.pending.add(pending);
    const done = () => this.pending.delete(pending);
    void pending.then(done, done);
  }

  async flush() { await Promise.allSettled([...this.pending]); }

  // The caller checks expected titles and settlement guards against the latest
  // shared revision while holding the same lock as the write.
  async change(chat, getLocal, select) {
    const ref = this.reference(chat, getLocal());
    if (!ref) return select(getLocal());
    if (ref.conflict) throw new Error('The saved chat identity changed. Reopen the original chat.');
    let next, previous;
    await this.write(ref.project, rows => {
      const local = getLocal();
      previous = local;
      const existing = { ...local, ...reconcile(rows[ref.slot], local) };
      next = select(existing);
      if (!next) return false;
      next.displayKey = ref.slot;
      rows[ref.slot] = display(next);
    });
    // Do not revert namespace-local state that changed during disk I/O.
    if (!next) return next;
    for (const [field, value] of Object.entries(getLocal())) {
      if (value !== previous[field]) next[field] = value;
    }
    return next;
  }

  watch(notify) {
    if (!this.directory) return;
    this.ensureDirectory();
    let timer;
    const changed = new Set();
    const watcher = watch(this.directory, { persistent: false }, (_event, name) => {
      // Windows may report just the temporary name from an atomic replacement.
      const file = name?.match(/^([a-f0-9]{64}\.json)(?:\.|$)/)?.[1];
      if (name && !this.projects.has(file)) return;
      if (!name) for (const project of this.projects.values()) changed.add(project);
      else changed.add(this.projects.get(file));
      if (timer) return;
      timer = setTimeout(function drain() {
        timer = null;
        const batch = [...changed];
        changed.clear();
        const ids = new Set();
        let discover = false;
        for (const project of batch) {
          // A Windows rename notification can arrive before the matching
          // promise resolves. Wait for our own revision stamp before comparing.
          if (project.committing) { changed.add(project); continue; }
          try {
            const current = read(project.file, project.cache);
            if (current.stamp === project.observed?.stamp) continue;
            const previous = project.observed?.rows || {};
            project.observed = project.cache = current;
            for (const slot of new Set([...Object.keys(previous), ...Object.keys(current.rows)])) {
              if (JSON.stringify(previous[slot]) === JSON.stringify(current.rows[slot])) continue;
              const id = project.ids.get(slot);
              if (id) ids.add(id);
              else discover = true;
            }
          } catch { /* Keep the last complete display until a later change. */ }
        }
        // A first scan can reconcile an entire project. Refresh the catalog
        // once while still delivering metadata to each attached session.
        if (changed.size) {
          timer = setTimeout(drain, 45);
          timer.unref?.();
        }
        if (ids.size || discover) notify([...ids], discover);
      }, 45);
      timer.unref?.();
    });
    watcher.on('error', () => watcher.close());
    return () => { clearTimeout(timer); watcher.close(); };
  }
}
