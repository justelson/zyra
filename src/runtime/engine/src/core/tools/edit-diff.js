// Generated from the maintained TypeScript in ../source by scripts/build-owned-runtime.mjs.
import { constants } from "fs";
import { access, readFile } from "fs/promises";
import { splitBom } from "../../utils/text.js";
import { resolveToCwd } from "./path-utils.js";
import { applyEditsToNormalizedContent, generateDiffString, normalizeToLF } from "../../../../agent/src/harness/tools/edit-diff.js";
import {
  applyEditsToNormalizedContent as applyEditsToNormalizedContent2,
  applyReplacementsPreservingUnchangedLines,
  detectLineEnding,
  fuzzyFindText,
  generateDiffString as generateDiffString2,
  generateUnifiedPatch,
  normalizeForFuzzyMatch,
  normalizeToLF as normalizeToLF2,
  restoreLineEndings
} from "../../../../agent/src/harness/tools/edit-diff.js";
async function computeEditsDiff(path, edits, cwd) {
  const absolutePath = resolveToCwd(path, cwd);
  try {
    try {
      await access(absolutePath, constants.R_OK);
    } catch (error) {
      const errorMessage = error instanceof Error && "code" in error ? `Error code: ${error.code}` : String(error);
      return { error: `Could not edit file: ${path}. ${errorMessage}.` };
    }
    const rawContent = await readFile(absolutePath, "utf-8");
    const { text: content } = splitBom(rawContent);
    const normalizedContent = normalizeToLF(content);
    const { baseContent, newContent } = applyEditsToNormalizedContent(normalizedContent, edits, path);
    return generateDiffString(baseContent, newContent);
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
async function computeEditDiff(path, oldText, newText, cwd) {
  return computeEditsDiff(path, [{ oldText, newText }], cwd);
}
export {
  applyEditsToNormalizedContent2 as applyEditsToNormalizedContent,
  applyReplacementsPreservingUnchangedLines,
  computeEditDiff,
  computeEditsDiff,
  detectLineEnding,
  fuzzyFindText,
  generateDiffString2 as generateDiffString,
  generateUnifiedPatch,
  normalizeForFuzzyMatch,
  normalizeToLF2 as normalizeToLF,
  restoreLineEndings
};
