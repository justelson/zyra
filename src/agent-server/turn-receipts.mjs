import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

// Separate from the bounded replay window. This index never stores prompts,
// tool arguments, results or permission grants. A new worker cannot inherit
// an old command, even if the client still has a live-looking transcript.
export class TurnReceipts {
  constructor(journal) {
    this.file = journal.file + '.turns';
    this.owner = randomUUID();
    this.records = new Map();
    let contents;
    try { contents = readFileSync(this.file, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const lines = (contents || '').split('\n');
    // An incomplete final append was never acknowledged. Preserve the last
    // complete state for that turn. Never ignore corruption in the middle.
    if (lines.at(-1)) {
      try { JSON.parse(lines.at(-1)); } catch { lines.pop(); }
    }
    for (const line of lines) {
      if (!line) continue;
      const record = JSON.parse(line);
      this.records.set(record.id, record);
    }
    if (contents && (!contents.endsWith('\n') || lines.length > this.records.size * 3 + 256)) {
      const temp = this.file + '.' + this.owner + '.tmp';
      const rows = [...this.records.values()].map(record => JSON.stringify(record));
      writeFileSync(temp, rows.join('\n') + '\n', { mode: 0o600, flush: true });
      renameSync(temp, this.file);
    }
  }

  record(id, patch) {
    const row = { id, owner: this.owner, ...this.records.get(id), ...patch };
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, JSON.stringify(row) + '\n', { mode: 0o600, flush: !patch.lastToolEvent });
    this.records.set(id, row);
    return row;
  }

  accept(id, sequence) {
    if (this.records.has(id)) return false;
    this.record(id, { state: 'running', sequence, acceptedAt: Date.now() });
    return true;
  }

  observe({ event, requestContext, sequence }) {
    const id = requestContext?.turnId || event.turnId;
    const current = this.records.get(id);
    if (!current || current.completedAt) return;
    if (event.type === 'zyra_server_turn_completed') {
      this.record(id, { sequence, completedAt: Date.now(), state: event.outcome === 'failed' ? 'error' : event.outcome });
    } else if (event.type === 'tool_execution_start' || event.type === 'tool_execution_end') {
      // Arguments and results stay in the existing event journal. Track just
      // incomplete operation identities across journal rotation.
      const key = String(event.toolCallId || event.id || '').slice(0, 256);
      if (!key) return;
      const pending = new Set(current.pending || []);
      if (event.type === 'tool_execution_start') pending.add(key);
      else pending.delete(key);
      this.record(id, { sequence, pending: [...pending], lastToolEvent: event.type });
    }
  }

  status(id) {
    const record = this.records.get(id);
    return record ? { ...record } : null;
  }
}
