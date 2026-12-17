import type { SessionEntry } from "../session-manager.ts";
import type { CompactionResult } from "./compaction.ts";

interface Candidate {
	key: string;
	ids: string[];
	controller: AbortController;
	result?: CompactionResult;
}

/** One speculative prefix per session. Never writes to the transcript or waits on the send path. */
export class BackgroundCompaction {
	private candidate?: Candidate;
	private attemptedHead?: string;
	enabled = false;

	setEnabled(value: boolean): void {
		this.enabled = value;
		if (!value) this.discard();
	}

	discard(): void {
		const prior = this.candidate;
		this.candidate = undefined;
		prior?.controller.abort();
	}

	private matches(candidate: Candidate, key: string, entries: SessionEntry[]): boolean {
		return candidate.key === key && candidate.ids.length <= entries.length &&
			candidate.ids.every((id, index) => entries[index].id === id) &&
			!entries.slice(candidate.ids.length).some(entry => entry.type === "compaction");
	}

	prepare(key: string, entries: SessionEntry[], used: number, threshold: number,
		generate: (signal: AbortSignal) => Promise<CompactionResult | undefined>): void {
		if (!this.enabled || !Number.isFinite(threshold) || !(threshold > 0 && used >= threshold * .65 && used < threshold)) return;
		if (this.candidate && !this.matches(this.candidate, key, entries)) this.discard();
		const head = entries.at(-1)?.id;
		if (!head || this.candidate || this.attemptedHead === head) return;
		this.attemptedHead = head;
		const candidate: Candidate = { key, ids: entries.map(entry => entry.id), controller: new AbortController() };
		this.candidate = candidate;
		const timeout = setTimeout(() => { if (this.candidate === candidate) this.discard(); }, 120_000);
		timeout.unref?.();
		const signal = candidate.controller.signal;
		signal.addEventListener("abort", () => clearTimeout(timeout), { once: true });
		void Promise.resolve().then(() => signal.aborted ? undefined : generate(signal)).then(result => {
			if (this.candidate !== candidate) return;
			if (result?.summary.trim() && candidate.ids.includes(result.firstKeptEntryId)) candidate.result = result;
			else this.discard();
		}).catch(() => { if (this.candidate === candidate) this.discard(); }).finally(() => clearTimeout(timeout));
	}

	/** Only the ordinary compaction path can consume a finished copy. It keeps all entries after the cut. */
	take(key: string, entries: SessionEntry[], tokensBefore: number, budget: number): CompactionResult | undefined {
		const candidate = this.candidate;
		this.discard();
		if (!candidate?.result || !this.matches(candidate, key, entries)) return;
		const result = candidate.result;
		const added = Math.max(0, tokensBefore - result.tokensBefore);
		if (!(added + Math.ceil(result.summary.length / 3) < budget)) return;
		return { ...result, tokensBefore };
	}
}
