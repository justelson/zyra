// Generated from the maintained TypeScript in ../source by scripts/build-owned-runtime.mjs.
class RuntimeCredentials {
  store;
  overrides = /* @__PURE__ */ new Map();
  availability = /* @__PURE__ */ new WeakMap();
  constructor(store) {
    this.store = store;
  }
  setRuntimeApiKey(providerId, apiKey) {
    this.overrides.set(providerId, apiKey);
  }
  removeRuntimeApiKey(providerId) {
    this.overrides.delete(providerId);
  }
  hasRuntimeApiKey(providerId) {
    return this.overrides.has(providerId);
  }
  /** Share reads only inside one all-provider availability pass. A private
   * signal keeps concurrent sends and checks using the caller's signal live. */
  async withAvailabilitySnapshot(signal, check) {
    if (!this.store.readAvailabilitySnapshot) return check(signal);
    signal.throwIfAborted();
    const pass = AbortSignal.any([signal]);
    const snapshot = await this.store.readAvailabilitySnapshot({ signal: pass });
    pass.throwIfAborted();
    this.availability.set(pass, snapshot);
    try {
      await check(pass);
    } finally {
      this.availability.delete(pass);
    }
  }
  async read(providerId, options) {
    options?.signal?.throwIfAborted();
    const override = this.overrides.get(providerId);
    if (override) return { type: "api_key", key: override };
    const snapshot = options?.signal && this.availability.get(options.signal);
    return snapshot ? structuredClone(snapshot.get(providerId)) : this.store.read(providerId, options);
  }
  async list(options) {
    const snapshot = options?.signal && this.availability.get(options.signal);
    const stored = snapshot ? Array.from(snapshot, ([providerId, credential]) => ({ providerId, type: credential.type })) : await this.store.list(options);
    const entries = new Map(stored.map((entry) => [entry.providerId, entry]));
    options?.signal?.throwIfAborted();
    for (const providerId of this.overrides.keys()) {
      entries.set(providerId, { providerId, type: "api_key" });
    }
    return [...entries.values()];
  }
  modify(providerId, fn, options) {
    return this.store.modify(providerId, fn, options);
  }
  async delete(providerId, options) {
    options?.signal?.throwIfAborted();
    await this.store.delete(providerId, options);
    this.overrides.delete(providerId);
  }
}
export {
  RuntimeCredentials
};
