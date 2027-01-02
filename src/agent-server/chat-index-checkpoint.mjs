import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// The JSONL transcript is authoritative. This is only a checkpoint of the
// derived offsets, never a delayed write of a user message or catalog change.
// Scans replace chat records, so capturing their references creates a stable
// snapshot without duplicating every offset and tool descriptor on the heap.
export class ChatIndexCheckpoint {
  constructor(file, getIndex, reportError) {
    this.file = file;
    this.parts = file + '.parts';
    this.saved = new Map();
    this.getIndex = getIndex;
    this.reportError = reportError;
    this.epoch = 0;
    this.dirty = false;
  }

  schedule() {
    this.dirty = true;
    if (this.timer || this.running) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.start().catch(this.reportError);
    }, 750);
    this.timer.unref();
  }

  // A newer successful synchronous commit must win over an older staged file.
  supersede() {
    this.epoch++;
    this.dirty = false;
    clearTimeout(this.timer);
    this.timer = null;
  }

  start() {
    if (this.running) return this.running;
    const epoch = this.epoch;
    this.dirty = false;
    this.running = this.write(epoch).then(() => {
      this.running = null;
      if (this.dirty) this.schedule();
    }, error => {
      this.running = null;
      // Retry on the next change or orderly shutdown, without a tight loop
      // when disk space or access is unavailable.
      if (epoch === this.epoch) this.dirty = true;
      else if (this.dirty) this.schedule();
      throw error;
    });
    return this.running;
  }

  async flush() {
    while (this.dirty || this.running) {
      clearTimeout(this.timer);
      this.timer = null;
      await this.start();
    }
  }

  // Immutable parts are staged before the root rename. Reference equality is
  // sufficient: scans, catalog edits and model backfill replace chat records.
  plan() {
    const { version, chats, updatedAt } = this.getIndex();
    const entries = Object.entries(chats);
    const compact = entries.length <= 1 || (!this.saved.size && entries.length <= 8
      && entries.reduce((n, [, c]) => n + c.entryOffsets.length, 0) <= 1024);
    const saved = new Map(), files = [], names = Object.create(null);
    if (!compact) for (const [id, chat] of entries) {
      let part = this.saved.get(id);
      if (part?.chat !== chat) {
        part = { chat, name: randomUUID() + '.json' };
        files.push([path.join(this.parts, part.name), chat]);
      }
      saved.set(id, part);
      names[id] = part.name;
    }
    const temporary = this.file + '.' + randomUUID() + '.tmp';
    files.push([temporary, compact ? { version, updatedAt, chats: Object.fromEntries(entries) }
      : { version, updatedAt, parts: names }]);
    return { files, temporary, saved };
  }

  publish(plan) {
    renameSync(plan.temporary, this.file);
    const previous = this.saved;
    this.saved = plan.saved;
    for (const [id, part] of previous) if (plan.saved.get(id) !== part) discard(path.join(this.parts, part.name));
  }

  writeSync() {
    const plan = this.plan();
    mkdirSync(plan.saved.size ? this.parts : path.dirname(this.file), { recursive: true });
    try {
      for (const [file, value] of plan.files) writeFileSync(file, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      this.publish(plan);
    } catch (error) { for (const [file] of plan.files) discard(file); throw error; }
  }

  async write(epoch) {
    const plan = this.plan();
    let published = false;
    try {
      await mkdir(plan.saved.size ? this.parts : path.dirname(this.file), { recursive: true });
      for (const [file, value] of plan.files) {
        if (epoch !== this.epoch) return;
        await writeFile(file, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      }
      if (epoch !== this.epoch) return;
      this.publish(plan);
      published = true;
    } finally { if (!published) for (const [file] of plan.files) discard(file); }
  }
}

function discard(file) {
  try { rmSync(file, { force: true }); } catch { /* Unreferenced cache file. */ }
}

export function readCheckpoint(checkpoint, empty) {
  try {
    const root = JSON.parse(readFileSync(checkpoint.file, 'utf8'));
    if (root.version !== empty.version) return empty;
    const chats = Object.create(null);
    if (root.parts) {
      for (const [id, name] of Object.entries(root.parts)) {
        if (typeof name !== 'string' || !/^[a-f0-9-]{36}\.json$/.test(name)) continue;
        try {
          const chat = JSON.parse(readFileSync(path.join(checkpoint.parts, name), 'utf8'));
          if (chat?.canonicalChatId !== id || !Array.isArray(chat.entryOffsets)) continue;
          chats[id] = chat;
          checkpoint.saved.set(id, { chat, name });
        } catch { /* A missing or corrupt part is rebuilt by the project scan. */ }
      }
    } else Object.assign(chats, root.chats);
    return { ...empty, updatedAt: root.updatedAt || empty.updatedAt, chats };
  } catch { return empty; }
}
