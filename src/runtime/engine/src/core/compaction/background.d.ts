import type { SessionEntry } from "../session-manager.js";
import type { CompactionResult } from "./compaction.js";
/** One speculative prefix per session. Never writes to the transcript or waits on the send path. */
export declare class BackgroundCompaction {
    private candidate?;
    private attemptedHead?;
    enabled: boolean;
    setEnabled(value: boolean): void;
    discard(): void;
    private matches;
    prepare(key: string, entries: SessionEntry[], used: number, threshold: number, generate: (signal: AbortSignal) => Promise<CompactionResult | undefined>): void;
    /** Only the ordinary compaction path can consume a finished copy. It keeps all entries after the cut. */
    take(key: string, entries: SessionEntry[], tokensBefore: number, budget: number): CompactionResult | undefined;
}
