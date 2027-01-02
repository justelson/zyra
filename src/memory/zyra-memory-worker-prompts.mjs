import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  renderConsolidationInstructions,
  renderPhase2WorkerPrompt,
  renderStage1WorkerPrompt,
} from "./zyra-memory-prompts.mjs";
import { renderSkillsForPrompt } from "./zyra-memory-read.mjs";
import { filterMemoryLines } from "./zyra-memory-ranking.mjs";

export function createMemoryWorkerPromptPath(deps) {
  return {
    buildConsolidationInstructions(root, runtime, globalAgentFiles = []) {
      const prep = deps.prepareMemoryConsolidation(root, runtime);
      const paths = deps.getMemoryPaths(root);
      return renderConsolidationInstructions({ prep, paths, globalAgentFiles });
    },

    buildStage1WorkerPrompt(prep) {
      return renderStage1WorkerPrompt(prep);
    },

    buildPhase2WorkerPrompt(root, options = {}) {
      const inputs = { verified: new Map() };
      const state = deps.ensureMemoryWorkspace(root, inputs);
      const paths = deps.getMemoryPaths(root);
      let outputs = state.phase2.selectedThreadIds;
      if (options.limit !== undefined) {
        inputs.verified.clear();
        outputs = deps.rebuildPhase2Inputs(root, { ...options, inputs });
      }
      const workspaceDiff = existsSync(paths.workspaceDiff)
        ? readText(paths.workspaceDiff).trim()
        : "# Memory Workspace Diff\n\n## Status\n- not generated\n";
      const live = new Set();
      const summaries = [];
      for (const [file, text] of inputs.verified) {
        if (path.dirname(file) !== paths.rolloutSummaries) continue;
        const pointer = `rollout_summaries/${path.basename(file)}`;
        live.add(pointer);
        summaries.push(`## [source: ${pointer}]\n${text.trim()}`);
      }
      const skills = renderSkillsForPrompt(paths.skills, live);
      const rolloutSummaries = summaries.join("\n\n---\n\n");

      return renderPhase2WorkerPrompt({
        paths,
        outputs,
        workspaceDiff: currentDiff(workspaceDiff, live),
        skills,
        rolloutSummaries,
        summary: filterMemoryLines(readText(paths.summary), live).trim(),
        handbook: filterMemoryLines(readText(paths.handbook), live).trim(),
        rawMemories: inputs.verified.get(paths.rawMemories)?.trim(),
        options,
      });
    },
  };
}

// Preserve the change map and additions, not removed text or stale context
// lines. The live projections above are the only authoritative source bodies.
function currentDiff(diff, live) {
  const marker = diff.indexOf("## Diff");
  if (marker < 0) return filterMemoryLines(diff, live);
  const additions = diff.slice(marker).split(/\r?\n/)
    .filter(line => line.startsWith("+") || line.startsWith("diff --git "));
  return `${diff.slice(0, marker)}## Diff (additions only)\n${filterMemoryLines(additions.join("\n"), live)}`;
}

function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}
