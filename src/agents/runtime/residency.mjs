// The durable run lives in the fleet store. Only idle live sessions are cached.
export class ResidentSessions extends Map {
  constructor({ limit = 2, idleMs = 120_000, busy, release }) {
    super();
    this.limit = Math.max(0, limit);
    this.idleMs = idleMs;
    this.busy = busy;
    this.release = release;
    this.timers = new Map();
  }

  set(id, host) {
    if (this.has(id) && this.get(id) !== host) this.evict(id);
    super.set(id, host);
    this.touch(id);
    return this;
  }

  touch(id) {
    if (!this.has(id)) return;
    const host = this.get(id);
    super.delete(id);
    super.set(id, host);
    clearTimeout(this.timers.get(id));
    const timer = setTimeout(() => {
      if (this.busy(id)) this.touch(id);
      else this.evict(id);
    }, this.idleMs);
    timer.unref?.();
    this.timers.set(id, timer);
    this.trim();
  }

  trim(limit = this.limit) {
    for (const id of this.keys()) {
      if (this.size <= limit) break;
      if (!this.busy(id)) this.evict(id);
    }
  }

  evict(id) {
    const host = this.get(id);
    if (this.delete(id)) host?.dispose?.();
  }

  delete(id) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    if (!super.delete(id)) return false;
    this.release(id);
    return true;
  }

  clear() {
    for (const id of this.keys()) this.delete(id);
  }
}
