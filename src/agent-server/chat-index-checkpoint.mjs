import { randomUUID } from 'node:crypto';
import { mkdir, open, unlink } from 'node:fs/promises';
import { renameSync } from 'node:fs';
import path from 'node:path';

// The JSONL transcript is authoritative. This is only a checkpoint of the
// derived offsets, never a delayed write of a user message or catalog change.
// Scans replace chat records, so capturing their references creates a stable
// snapshot without duplicating every offset and tool descriptor on the heap.
export class ChatIndexCheckpoint {
  constructor(file, getIndex, reportError) {
    this.file = file;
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

  async write(epoch) {
    const { version, updatedAt, chats } = this.getIndex();
    const entries = Object.entries(chats);
    const temporary = this.file + '.' + randomUUID() + '.tmp';
    await mkdir(path.dirname(this.file), { recursive: true });
    const handle = await open(temporary, 'wx', 0o600);
    let published = false;
    try {
      try {
        let chunk = '{"version":' + JSON.stringify(version) + ',"chats":{';
        let since = performance.now();
        for (const [i, [id, chat]] of entries.entries()) {
          if (epoch !== this.epoch) return;
          chunk += (i ? ',' : '') + JSON.stringify(id) + ':' + JSON.stringify(chat);
          if (chunk.length >= 128 * 1024 || performance.now() - since >= 4) {
            await handle.writeFile(chunk, 'utf8');
            chunk = '';
            since = performance.now();
          }
        }
        await handle.writeFile(chunk + '},"updatedAt":' + JSON.stringify(updatedAt) + '}', 'utf8');
      } finally {
        await handle.close();
      }
      // No await between the epoch check and atomic replacement.
      if (epoch !== this.epoch) return;
      renameSync(temporary, this.file);
      published = true;
    } finally {
      if (!published) await unlink(temporary);
    }
  }
}
