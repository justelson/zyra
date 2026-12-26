interface LegacyEntry {
    type: string;
    id?: string;
    parentId?: string | null;
    firstKeptEntryIndex?: number;
    firstKeptEntryId?: string;
    message?: unknown;
}
/** Upgrade only the parsed view. Old headers can coexist with newer appended rows. */
export declare function normalizeLegacySession(header: {
    version?: number;
}, entries: LegacyEntry[]): boolean;
export declare class InvalidSessionHeaderError extends Error {
    constructor();
}
/** Read a fixed snapshot of a caller-owned descriptor. Assemble oversized lines only once. */
export declare function readSessionRecords(fd: number, size: number): {
    records: Record<string, unknown>[];
    incompleteTail: boolean;
    damaged: boolean;
    needsNewline: boolean;
};
/** Preserve a complete last row without sealing a writer's unfinished JSON or partial UTF-8. */
export declare function sessionAppendPrefix(fd: number, size: number): string;
export {};
