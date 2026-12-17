// Generated from the maintained TypeScript in ../source by scripts/build-owned-runtime.mjs.
class BackgroundCompaction {
  candidate;
  attemptedHead;
  enabled = false;
  setEnabled(value) {
    this.enabled = value;
    if (!value) this.discard();
  }
  discard() {
    const prior = this.candidate;
    this.candidate = void 0;
    prior?.controller.abort();
  }
  matches(candidate, key, entries) {
    return candidate.key === key && candidate.ids.length <= entries.length && candidate.ids.every((id, index) => entries[index].id === id) && !entries.slice(candidate.ids.length).some((entry) => entry.type === "compaction");
  }
  prepare(key, entries, used, threshold, generate) {
    if (!this.enabled || !Number.isFinite(threshold) || !(threshold > 0 && used >= threshold * 0.65 && used < threshold)) return;
    if (this.candidate && !this.matches(this.candidate, key, entries)) this.discard();
    const head = entries.at(-1)?.id;
    if (!head || this.candidate || this.attemptedHead === head) return;
    this.attemptedHead = head;
    const candidate = { key, ids: entries.map((entry) => entry.id), controller: new AbortController() };
    this.candidate = candidate;
    const timeout = setTimeout(() => {
      if (this.candidate === candidate) this.discard();
    }, 12e4);
    timeout.unref?.();
    const signal = candidate.controller.signal;
    signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
    void Promise.resolve().then(() => signal.aborted ? void 0 : generate(signal)).then((result) => {
      if (this.candidate !== candidate) return;
      if (result?.summary.trim() && candidate.ids.includes(result.firstKeptEntryId)) candidate.result = result;
      else this.discard();
    }).catch(() => {
      if (this.candidate === candidate) this.discard();
    }).finally(() => clearTimeout(timeout));
  }
  /** Only the ordinary compaction path can consume a finished copy. It keeps all entries after the cut. */
  take(key, entries, tokensBefore, budget) {
    const candidate = this.candidate;
    this.discard();
    if (!candidate?.result || !this.matches(candidate, key, entries)) return;
    const result = candidate.result;
    const added = Math.max(0, tokensBefore - result.tokensBefore);
    if (!(added + Math.ceil(result.summary.length / 3) < budget)) return;
    return { ...result, tokensBefore };
  }
}
export {
  BackgroundCompaction
};
