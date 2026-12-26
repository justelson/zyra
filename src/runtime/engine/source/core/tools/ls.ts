// Zyra-maintained runtime. Derived from MIT-licensed Pi; see ../LICENSE and provenance.json.
import { readdir as fsReaddir, stat as fsStat } from "node:fs/promises";
import type { AgentTool } from "../../../../agent/source/index.js";
import { Text } from "../../../../terminal/source/index.js";
import nodePath from "path";
import { type Static, Type } from "typebox";
import { keyHint } from "../../modes/interactive/components/keybinding-hints.ts";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { ToolDefinition, ToolRenderResultOptions } from "../extensions/types.ts";
import { pathExists, resolveToCwd } from "./path-utils.ts";
import { getTextOutput, renderToolPath, str } from "./render-utils.ts";
import { wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { DEFAULT_MAX_BYTES, formatSize, type TruncationResult, truncateHead } from "./truncate.ts";

const lsSchema = Type.Object({
	path: Type.Optional(Type.String({ description: "Directory to list (default: current directory)" })),
	limit: Type.Optional(Type.Number({ description: "Maximum number of entries to return (default: 500)" })),
});

export const lsToolSystemPromptContribution = {
	snippet: "List directory contents",
	guidelines: [],
} as const;

export type LsToolInput = Static<typeof lsSchema>;

const DEFAULT_LIMIT = 500;
// Leave room in libuv's pool for unrelated I/O. All local listings share
// these slots, including their initial directory checks and reads.
const poolSize = Number.parseInt(process.env.UV_THREADPOOL_SIZE ?? "4", 10) || 4;
const LOCAL_IO_LIMIT = Math.max(1, Math.min(3, poolSize - 1));
const waiting = new Set<() => void>();
let inFlight = 0;

async function withLocalSlot<T>(read: () => T | Promise<T>, signal?: AbortSignal): Promise<T> {
	signal?.throwIfAborted();
	if (inFlight < LOCAL_IO_LIMIT) {
		inFlight++;
	} else {
		await new Promise<void>((resolve, reject) => {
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
		// Native stat cannot be interrupted. Transfer its slot only once the
		// underlying read settles, even if the caller already cancelled.
		const next = waiting.values().next().value;
		if (next) next();
		else inFlight--;
	}
}

export interface LsToolDetails {
	truncation?: TruncationResult;
	entryLimitReached?: number;
}

/**
 * Pluggable operations for the ls tool.
 * Override these to delegate directory listing to remote systems (for example SSH).
 */
export interface LsOperations {
	/** Check if path exists */
	exists: (absolutePath: string) => Promise<boolean> | boolean;
	/** Get file or directory stats. Throws if not found. */
	stat: (absolutePath: string) => Promise<{ isDirectory: () => boolean }> | { isDirectory: () => boolean };
	/** Read directory entries */
	readdir: (absolutePath: string) => Promise<string[]> | string[];
}

const defaultLsOperations: LsOperations = {
	exists: pathExists,
	stat: fsStat,
	readdir: fsReaddir,
};

export interface LsToolOptions {
	/** Custom operations for directory listing. Default: local filesystem */
	operations?: LsOperations;
}

function formatLsCall(args: { path?: string; limit?: number } | undefined, theme: Theme, cwd: string): string {
	const limit = args?.limit;
	const pathDisplay = renderToolPath(str(args?.path), theme, cwd, { emptyFallback: "." });
	let text = `${theme.fg("toolTitle", theme.bold("ls"))} ${pathDisplay}`;
	if (limit !== undefined) {
		text += theme.fg("toolOutput", ` (limit ${limit})`);
	}
	return text;
}

function formatLsResult(
	result: {
		content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
		details?: LsToolDetails;
	},
	options: ToolRenderResultOptions,
	theme: Theme,
	showImages: boolean,
): string {
	const output = getTextOutput(result, showImages).trim();
	let text = "";
	if (output) {
		const lines = output.split("\n");
		const maxLines = options.expanded ? lines.length : 20;
		const displayLines = lines.slice(0, maxLines);
		const remaining = lines.length - maxLines;
		text += `\n${displayLines.map((line) => theme.fg("toolOutput", line)).join("\n")}`;
		if (remaining > 0) {
			text += `${theme.fg("muted", `\n... (${remaining} more lines,`)} ${keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
		}
	}

	const entryLimit = result.details?.entryLimitReached;
	const truncation = result.details?.truncation;
	if (entryLimit || truncation?.truncated) {
		const warnings: string[] = [];
		if (entryLimit) warnings.push(`${entryLimit} entries limit`);
		if (truncation?.truncated) warnings.push(`${formatSize(truncation.maxBytes ?? DEFAULT_MAX_BYTES)} limit`);
		text += `\n${theme.fg("warning", `[Truncated: ${warnings.join(", ")}]`)}`;
	}
	return text;
}

export function createLsToolDefinition(
	cwd: string,
	options?: LsToolOptions,
): ToolDefinition<typeof lsSchema, LsToolDetails | undefined> {
	const ops = options?.operations ?? defaultLsOperations;
	return {
		name: "ls",
		label: "ls",
		description: `List directory contents. Returns entries sorted alphabetically, with '/' suffix for directories. Includes dotfiles. Output is truncated to ${DEFAULT_LIMIT} entries or ${DEFAULT_MAX_BYTES / 1024}KB (whichever is hit first).`,
		promptSnippet: lsToolSystemPromptContribution.snippet,
		parameters: lsSchema,
		async execute(
			_toolCallId,
			{ path, limit }: { path?: string; limit?: number },
			signal?: AbortSignal,
			_onUpdate?,
			_ctx?,
		) {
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
						const read = <T>(operation: () => T | Promise<T>) =>
							ops === defaultLsOperations ? withLocalSlot(operation, signal) : operation();

						// Check if path exists.
						if (!(await read(() => ops.exists(dirPath)))) {
							reject(new Error(`Path not found: ${dirPath}`));
							return;
						}
						if (signal?.aborted) return;

						// Check if path is a directory.
						const stat = await read(() => ops.stat(dirPath));
						if (!stat.isDirectory()) {
							reject(new Error(`Not a directory: ${dirPath}`));
							return;
						}
						if (signal?.aborted) return;

						// Read directory entries.
						let entries: string[];
						try {
							entries = await read(() => ops.readdir(dirPath));
						} catch (e: any) {
							reject(new Error(`Cannot read directory: ${e.message}`));
							return;
						}
						if (signal?.aborted) return;

						// Sort alphabetically, case-insensitive.
						entries.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

						// Reserve one output slot per pending stat. A failed stat frees its
						// reservation, so no worker needs to read past the requested limit.
						const formatted: string[] = [];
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
						// Custom backends may require sequential access.
						const workers = ops === defaultLsOperations ? LOCAL_IO_LIMIT : 1;
						await Promise.all(Array.from({ length: workers }, worker));
						if (signal?.aborted) return;
						const results = formatted.filter(entry => entry !== undefined);
						const entryLimitReached = next < entries.length;

						if (results.length === 0) {
							resolve({ content: [{ type: "text", text: "(empty directory)" }], details: undefined });
							return;
						}

						const rawOutput = results.join("\n");
						// Apply byte truncation. There is no separate line limit because entry count is already capped.
						const truncation = truncateHead(rawOutput, { maxLines: Number.MAX_SAFE_INTEGER });
						let output = truncation.content;
						const details: LsToolDetails = {};
						// Build actionable notices for truncation and entry limits.
						const notices: string[] = [];
						if (entryLimitReached) {
							notices.push(`${effectiveLimit} entries limit reached. Use limit=${effectiveLimit * 2} for more`);
							details.entryLimitReached = effectiveLimit;
						}
						if (truncation.truncated) {
							notices.push(`${formatSize(DEFAULT_MAX_BYTES)} limit reached`);
							details.truncation = truncation;
						}
						if (notices.length > 0) {
							output += `\n\n[${notices.join(". ")}]`;
						}

						resolve({
							content: [{ type: "text", text: output }],
							details: Object.keys(details).length > 0 ? details : undefined,
						});
					} catch (e: any) {
						reject(e);
					} finally {
						signal?.removeEventListener("abort", onAbort);
					}
				})();
			});
		},
		renderCall(args, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(formatLsCall(args, theme, context.cwd));
			return text;
		},
		renderResult(result, options, theme, context) {
			const text = (context.lastComponent as Text | undefined) ?? new Text("", 0, 0);
			text.setText(formatLsResult(result as any, options, theme, context.showImages));
			return text;
		},
	};
}

export function createLsTool(cwd: string, options?: LsToolOptions): AgentTool<typeof lsSchema> {
	return wrapToolDefinition(createLsToolDefinition(cwd, options));
}
