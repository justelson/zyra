import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { renderMemoryContextPrompt } from "./zyra-memory-prompts.mjs";
import { beginMemoryInputs } from "./zyra-memory-inputs.mjs";
import { filterMemoryLines, memoryTerms, rankMemory } from "./zyra-memory-ranking.mjs";

export function createMemoryReadPath(deps) {
  return {
    buildMemoryPrompt(root, options = {}) {
      return this.buildMemoryContext(root, options).prompt;
    },

    buildMemoryContext(root, options = {}) {
      // Use the exact text just checked or repaired for this turn's search.
      const inputs = beginMemoryInputs(options.session);
      deps.ensureMemoryWorkspace(root, inputs);
      const verifiedInputs = inputs.verified;
      const paths = deps.getMemoryPaths(root);
      const query = String(options.query ?? "").trim();
      const live = rolloutPaths(paths, verifiedInputs);
      const summary = filterMemoryLines(readText(paths.summary, inputs.read).slice(0, 64000), live, options.project);
      verifiedInputs.set(paths.summary, summary);
      const summaryExcerpt = summary.slice(0, Math.max(0, options.summaryMaxChars ?? 5000)).trimEnd();
      const { matches } = this.searchMemory(root, {
        queries: query ? [query] : ["reuse_rule", "Current State"], project: options.project,
        maxResults: query ? 5 : 3, contextLines: 1, matchMode: "any",
      }, { ...inputs, live });
      const results = [];
      const snippets = [];
      for (const match of matches) {
        // Never cite or charge for evidence that didn't fit in the prompt.
        if (match.source !== "summary" || !summaryExcerpt.includes(match.content)) {
          const snippet = `Source: ${sourceLabel(match)}\n${match.content.trim()}`;
          if ([...snippets, snippet].join("\n\n---\n\n").length > 8000) continue;
          snippets.push(snippet);
        }
        results.push(match);
      }
      const used = results.map(match => match.threadId).filter(Boolean);
      if (used.length) this.recordMemoryUsage(root, used, { fromVerifiedInputs: true });

      const entries = [];
      const summaryLineCount = summaryExcerpt ? summaryExcerpt.split(/\r?\n/).length : 0;
      if (summaryLineCount) {
        entries.push({
          path: path.relative(paths.root, paths.summary).replaceAll("\\", "/"),
          lineStart: 1,
          lineEnd: summaryLineCount,
          note: "prompt-loaded memory summary",
        });
      }
      for (const match of results) {
        entries.push({
          path: match.path,
          lineStart: match.contentStartLineNumber,
          lineEnd: match.contentEndLineNumber,
          note: `retrieved ${match.source}${match.threadId ? ` from ${match.threadId}` : ""} for ${query.slice(0, 160) || "startup context"}`,
        });
      }

      return {
        prompt: renderMemoryContextPrompt({
          root,
          summaryRelativePath: path.relative(root, paths.summary),
          summaryExcerpt,
          snippets,
        }),
        query,
        summaryPath: paths.summary,
        matches: results,
        citation: {
          entries,
          rolloutIds: [...new Set(results.map((match) => match.threadId).filter(Boolean))],
        },
      };
    },

    buildMemoryOverview(root, options = {}) {
      const inputs = beginMemoryInputs();
      const state = deps.ensureMemoryWorkspace(root, inputs);
      const paths = deps.getMemoryPaths(root);
      const outputs = deps.listStage1Outputs(root);
      const enabled = deps.listStage1Outputs(root, { enabledOnly: true });
      const summary = filterMemoryLines(readText(paths.summary), rolloutPaths(paths, inputs.verified));
      const summaryBullets = extractBullets(summary).slice(0, 6);
      const skillNames = listMemorySkillNames(paths.skills);
      const currentThreadId = sanitizeId(options.threadId);
      const lines = ["Zyra memory"];
      lines.push("", "Workspace");
      lines.push(`  Summary: ${path.relative(root, paths.summary)}`);
      lines.push(`  Handbook: ${path.relative(root, paths.handbook)}`);
      lines.push(`  Skills: ${skillNames.length}`);
      lines.push(`  Stage outputs: ${outputs.length}`);
      lines.push(`  Selected for context: ${enabled.length}`);
      lines.push(`  Last sync: ${state.phase2.lastInputSyncAt ?? "never"}`);
      if (currentThreadId) {
        lines.push(`  Current thread: ${currentThreadId} (${deps.getThreadMemoryMode(root, currentThreadId)})`);
      }

      lines.push("", "What is loaded");
      if (summaryBullets.length) {
        for (const bullet of summaryBullets) lines.push(`  ${bullet}`);
      } else {
        lines.push("  No durable summary yet.");
      }

      lines.push("", "Control");
      lines.push("  /memory toggles whether this chat is eligible for future memory logging.");
      return lines;
    },

    searchMemory(root, request = {}, inputs = {}) {
      const queries = memoryTerms(request);
      if (!queries.length) return { queries, matches: [], truncated: false };
      const paths = deps.getMemoryPaths(root);
      const files = memorySearchFiles(paths, request, inputs);
      return rankMemory(files, queries, request);
    },

    recordMemoryUsage(root, threadIds = [], options = {}) {
      const unique = [...new Set(threadIds.map(sanitizeId).filter(Boolean))];
      if (!unique.length) return deps.readMemoryState(root);
      const now = new Date().toISOString();
      const updated = [];
      for (const threadId of unique) {
        const output = deps.readStage1Output(root, threadId);
        if (!output) continue;
        output.usageCount = Number(output.usageCount ?? 0) + 1;
        output.lastUsage = now;
        const record = deps.upsertStage1OutputWithoutEnsure(root, output);
        updated.push(deps.stage1Metadata(record));
      }
      // Prompt hits already belong to the selected set. Raising their rank
      // cannot displace a source. Direct usage calls may promote other sources.
      if (updated.length && options.fromVerifiedInputs) {
        const next = deps.memoryState(root).updateSelectedUsage(updated);
        if (next) return next;
      }
      if (updated.length) deps.rebuildPhase2Inputs(root);
      return deps.readMemoryState(root);
    },

    listMemorySources(root) {
      deps.ensureMemoryWorkspace(root);
      const state = deps.readMemoryState(root);
      return deps.listStage1Outputs(root).map((output) => ({
        threadId: output.threadId,
        sourcePath: output.sourcePath,
        sourceUpdatedAt: output.sourceUpdatedAt,
        rolloutSummary: output.rolloutSummary,
        cwd: output.cwd,
        memoryMode: deps.effectiveStage1MemoryMode(state, output),
        sourceMemoryMode: output.memoryMode ?? "enabled",
        threadMemoryMode: deps.normalizeStoredMemoryMode(state.threadMemoryModes?.[output.threadId]),
        usageCount: output.usageCount ?? 0,
        lastUsage: output.lastUsage,
      }));
    },

    formatSearchResults,
    formatMemorySources,
  };
}

export function renderSkillsForPrompt(skillsRoot, live) {
  const files = listMemorySkillFiles(skillsRoot);
  if (!files.length) return "No memory skills yet.";
  return files
    .map((file) => {
      const relative = path.relative(skillsRoot, file).replaceAll("\\", "/");
      const text = readText(file).trim();
      return [`## skills/${relative}`, live ? filterMemoryLines(text, live) : text].join("\n");
    })
    .join("\n\n---\n\n");
}

export function formatSearchResults(result) {
  const lines = ["Memory search"];
  if (!result.matches.length) {
    lines.push("", "  No matches.");
    return lines;
  }
  for (const match of result.matches) {
    lines.push("", sourceLabel(match));
    for (const line of match.content.split(/\r?\n/)) {
      lines.push(`  ${line}`);
    }
  }
  if (result.truncated) lines.push("", "  More matches exist. Narrow the query.");
  return lines;
}

export function formatMemorySources(sources) {
  const lines = ["Memory sources"];
  if (!sources.length) {
    lines.push("", "  No stage-1 outputs yet.");
    return lines;
  }
  for (const source of sources.slice(0, 30)) {
    lines.push("", `${source.threadId}  ${source.memoryMode ?? "enabled"}`);
    lines.push(`  Updated: ${source.sourceUpdatedAt ?? "unknown"}`);
    lines.push(`  Uses: ${source.usageCount ?? 0}${source.lastUsage ? `, last ${source.lastUsage}` : ""}`);
    if (source.cwd) lines.push(`  Cwd: ${source.cwd}`);
    if (source.rolloutSummary) lines.push(`  ${source.rolloutSummary}`);
  }
  return lines;
}

function sourceLabel(match) {
  return [`${match.path}:${match.matchLineNumber ?? match.contentStartLineNumber}`,
    match.threadId && `thread: ${match.threadId}`, match.cwd && `cwd: ${match.cwd}`,
    match.sourceUpdatedAt && `updated: ${match.sourceUpdatedAt}`].filter(Boolean).join(" | ");
}

function rolloutPaths(paths, verified) {
  const files = verified ? [...verified.keys()].filter(file => path.dirname(file) === paths.rolloutSummaries).map(file => path.basename(file))
    : safeReadDir(paths.rolloutSummaries).filter(name => name.endsWith(".md"));
  return new Set(files.map(name => `rollout_summaries/${name}`));
}

function* memorySearchFiles(paths, request, inputs) {
  // Filters select from a fixed inventory. Never resolve caller-supplied paths.
  const live = inputs.live ?? rolloutPaths(paths);
  const wanted = source => !request.sources || (Array.isArray(request.sources)
    ? request.sources.includes(source) : request.sources === source);
  function* select(source, file) {
    if (!wanted(source)) return;
    const relative = path.relative(paths.root, file).replaceAll("\\", "/");
    if (request.path && relative !== request.path) return;
    yield {
      source, path: relative, live,
      read: () => inputs.verified?.get(file) ?? readText(file, inputs.read),
    };
  }
  yield* select("summary", paths.summary);
  yield* select("handbook", paths.handbook);
  yield* select("raw", paths.rawMemories);
  if (wanted("rollout")) for (const relative of live) yield* select("rollout", path.join(paths.root, relative));
  if (wanted("skill") && (!request.path || request.path.startsWith("skills/"))) {
    for (const file of listMemorySkillFiles(paths.skills, 128)) yield* select("skill", file);
  }
}

function listMemorySkillFiles(skillsRoot, limit = Infinity) {
  const files = [];
  function visit(dir, depth) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (files.length >= limit) return;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 8) visit(file, depth + 1);
      else if (depth && entry.isFile() && /\.(md|txt|json|ya?ml|py|js|mjs|sh|ps1)$/i.test(file)) files.push(file);
    }
  }
  visit(skillsRoot, 0);
  return files.sort();
}

function listMemorySkillNames(skillsRoot) {
  return safeReadDir(skillsRoot)
    .filter((skillName) => {
      const skillDir = path.join(skillsRoot, skillName);
      return existsSync(path.join(skillDir, "SKILL.md"));
    })
    .sort();
}

function sanitizeId(value) {
  return String(value ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9_.-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

function safeReadDir(dir) {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

function readText(file, read = readFileSync) {
  try {
    return read(file, "utf8");
  } catch {
    return "";
  }
}

function extractBullets(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim())
    .filter(Boolean);
}
