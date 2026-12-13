import { type Edit } from "../../../../agent/src/harness/tools/edit-diff.js";
export { applyEditsToNormalizedContent, applyReplacementsPreservingUnchangedLines, type AppliedEditsResult, detectLineEnding, type Edit, type FuzzyMatchResult, fuzzyFindText, generateDiffString, generateUnifiedPatch, normalizeForFuzzyMatch, normalizeToLF, restoreLineEndings, } from "../../../../agent/src/harness/tools/edit-diff.js";
export interface EditDiffResult {
    diff: string;
    firstChangedLine: number | undefined;
}
export interface EditDiffError {
    error: string;
}
/**
 * Compute the diff for one or more edit operations without applying them.
 * Used for preview rendering in the TUI before the tool executes.
 */
export declare function computeEditsDiff(path: string, edits: Edit[], cwd: string): Promise<EditDiffResult | EditDiffError>;
/**
 * Compute the diff for a single edit operation without applying it.
 * Kept as a convenience wrapper for single-edit callers.
 */
export declare function computeEditDiff(path: string, oldText: string, newText: string, cwd: string): Promise<EditDiffResult | EditDiffError>;
