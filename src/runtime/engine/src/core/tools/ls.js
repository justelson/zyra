// Generated from the maintained TypeScript in ../source by scripts/build-owned-runtime.mjs.
import { readdir as fsReaddir, stat as fsStat } from "node:fs/promises";
import { Text } from "../../../../terminal/src/index.js";
import nodePath from "path";
import { Type } from "typebox";
import { keyHint } from "../../modes/interactive/components/keybinding-hints.js";
import { pathExists, resolveToCwd } from "./path-utils.js";
import { getTextOutput, renderToolPath, str } from "./render-utils.js";
import { wrapToolDefinition } from "./tool-definition-wrapper.js";
import { DEFAULT_MAX_BYTES, formatSize, truncateHead } from "./truncate.js";
const lsSchema = Type.Object({
  path: Type.Optional(Type.String({ description: "Directory to list (default: current directory)" })),
  limit: Type.Optional(Type.Number({ description: "Maximum number of entries to return (default: 500)" }))
});
const lsToolSystemPromptContribution = {
  snippet: "List directory contents",
  guidelines: []
};
const DEFAULT_LIMIT = 500;
const poolSize = Number.parseInt(process.env.UV_THREADPOOL_SIZE ?? "4", 10) || 4;
const LOCAL_IO_LIMIT = Math.max(1, Math.min(3, poolSize - 1));
const waiting = /* @__PURE__ */ new Set();
let inFlight = 0;
async function withLocalSlot(read, signal) {
  signal?.throwIfAborted();
  if (inFlight < LOCAL_IO_LIMIT) {
    inFlight++;
  } else {
    await new Promise((resolve, reject) => {
      const grant = () => {
        waiting.delete(grant);
        signal?.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        waiting.delete(grant);
        reject(new Error("Operation aborted"));
      };
      waiting.add(grant);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }
  try {
    signal?.throwIfAborted();
    return await read();
  } finally {
    const next = waiting.values().next().value;
    if (next) next();
    else inFlight--;
  }
}
const defaultLsOperations = {
  exists: pathExists,
  stat: fsStat,
  readdir: fsReaddir
};
function formatLsCall(args, theme, cwd) {
  const limit = args?.limit;
  const pathDisplay = renderToolPath(str(args?.path), theme, cwd, { emptyFallback: "." });
  let text = `${theme.fg("toolTitle", theme.bold("ls"))} ${pathDisplay}`;
  if (limit !== void 0) {
    text += theme.fg("toolOutput", ` (limit ${limit})`);
  }
  return text;
}
function formatLsResult(result, options, theme, showImages) {
  const output = getTextOutput(result, showImages).trim();
  let text = "";
  if (output) {
    const lines = output.split("\n");
    const maxLines = options.expanded ? lines.length : 20;
    const displayLines = lines.slice(0, maxLines);
    const remaining = lines.length - maxLines;
    text += `
${displayLines.map((line) => theme.fg("toolOutput", line)).join("\n")}`;
    if (remaining > 0) {
      text += `${theme.fg("muted", `
... (${remaining} more lines,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
    }
  }
  const entryLimit = result.details?.entryLimitReached;
  const truncation = result.details?.truncation;
  if (entryLimit || truncation?.truncated) {
    const warnings = [];
    if (entryLimit) warnings.push(`${entryLimit} entries limit`);
    if (truncation?.truncated) warnings.push(`${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
    text += `
${theme.fg("warning", `[Truncated: ${warnings.join(", ")}]`)}`;
  }
  return text;
}
function createLsToolDefinition(cwd, options) {
  const ops = options?.operations ?? defaultLsOperations;
  return {
    name: "ls",
    label: "ls",
    description: `List directory contents. Returns entries sorted alphabetically, with '/' suffix for directories. Includes dotfiles. Output is truncated to ${DEFAULT_LIMIT} entries or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first).`,
    promptSnippet: lsToolSystemPromptContribution.snippet,
    parameters: lsSchema,
    async execute(_toolCallId, { path, limit }, signal, _onUpdate, _ctx) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(new Error("Operation aborted"));
          return;
        }
        const onAbort = () => reject(new Error("Operation aborted"));
        signal?.addEventListener("abort", onAbort, { once: true });
        (async () => {
          try {
            const dirPath = resolveToCwd(path || ".", cwd);
            const effectiveLimit = limit ?? DEFAULT_LIMIT;
            const read = (operation) => ops === defaultLsOperations ? withLocalSlot(operation, signal) : operation();
            if (!await read(() => ops.exists(dirPath))) {
              reject(new Error(`Path not found: ${dirPath}`));
              return;
            }
            if (signal?.aborted) return;
            const stat = await read(() => ops.stat(dirPath));
            if (!stat.isDirectory()) {
              reject(new Error(`Not a directory: ${dirPath}`));
              return;
            }
            if (signal?.aborted) return;
            let entries;
            try {
              entries = await read(() => ops.readdir(dirPath));
            } catch (e) {
              reject(new Error(`Cannot read directory: ${e.message}`));
              return;
            }
            if (signal?.aborted) return;
            entries.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
            const formatted = [];
            let next = 0;
            let reserved = 0;
            const worker = async () => {
              while (!signal?.aborted && next < entries.length && reserved < effectiveLimit) {
                const index = next++;
                const entry = entries[index];
                reserved++;
                try {
                  const entryStat = await read(() => ops.stat(nodePath.join(dirPath, entry)));
                  formatted[index] = entryStat.isDirectory() ? entry + "/" : entry;
                } catch {
                  reserved--;
                }
              }
            };
            const workers = ops === defaultLsOperations ? LOCAL_IO_LIMIT : 1;
            await Promise.all(Array.from({ length: workers }, worker));
            if (signal?.aborted) return;
            const results = formatted.filter((entry) => entry !== void 0);
            const entryLimitReached = next < entries.length;
            if (results.length === 0) {
              resolve({ content: [{ type: "text", text: "(empty directory)" }], details: void 0 });
              return;
            }
            const rawOutput = results.join("\n");
            const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
            let output = truncation.content;
            const details = {};
            const notices = [];
            if (entryLimitReached) {
              notices.push(`${effectiveLimit} entries limit reached. Use limit=${effectiveLimit * 2} for more`);
              details.entryLimitReached = effectiveLimit;
            }
            if (truncation.truncated) {
              notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
              details.truncation = truncation;
            }
            if (notices.length > 0) {
              output += `

[${notices.join(". ")}]`;
            }
            resolve({
              content: [{ type: "text", text: output }],
              details: Object.keys(details).length > 0 ? details : void 0
            });
          } catch (e) {
            reject(e);
          } finally {
            signal?.removeEventListener("abort", onAbort);
          }
        })();
      });
    },
    renderCall(args, theme, context) {
      const text = context.lastComponent ?? new Text("", 0, 0);
      text.setText(formatLsCall(args, theme, context.cwd));
      return text;
    },
    renderResult(result, options2, theme, context) {
      const text = context.lastComponent ?? new Text("", 0, 0);
      text.setText(formatLsResult(result, options2, theme, context.showImages));
      return text;
    }
  };
}
function createLsTool(cwd, options) {
  return wrapToolDefinition(createLsToolDefinition(cwd, options));
}
export {
  createLsTool,
  createLsToolDefinition,
  lsToolSystemPromptContribution
};
