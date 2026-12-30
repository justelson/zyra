// Zyra-maintained runtime. Derived from MIT-licensed Pi; see ../LICENSE and provenance.json.
import { isUtf8 } from "node:buffer";
import { constants, openSync, readSync } from "node:fs";

/**
 * A new session must be exclusive. An existing one must append atomically
 * without O_CREAT, even if it was removed immediately before this open.
 */
export function openSessionForAppend(file: string, create = false): number {
	if (create) return openSync(file, "ax+", 0o600);
	// Windows Bun 1.3.x accepts the Linux append bit in numeric flags, despite
	// exposing Windows O_APPEND (8). With 8 alone it overwrites the header.
	// Keep the native bit for fixed builds. Never combine this with O_CREAT.
	const compat = process.platform === "win32" && process.versions.bun?.startsWith("1.3.") ? 0x400 : 0;
	return openSync(file, constants.O_RDWR | constants.O_APPEND | compat);
}

interface LegacyEntry {
	type: string;
	id?: string;
	parentId?: string | null;
	firstKeptEntryIndex?: number;
	firstKeptEntryId?: string;
	message?: unknown;
}

/** Upgrade only the parsed view. Old headers can coexist with newer appended rows. */
export function normalizeLegacySession(header: { version?: number }, entries: LegacyEntry[]): boolean {
	const version = header.version ?? 1;
	if (version >= 3) return false;
	if (version < 2) {
		const ids = new Set<string>();
		for (const row of entries) if (row.id) ids.add(row.id);
		let parentId: string | null = null;
		for (const [index, row] of entries.entries()) {
			if (!row.id) {
				// The same ID must survive reopen, including after new children refer to it.
				const base = `legacy_${index + 1}`;
				let id = base;
				for (let suffix = 1; ids.has(id); suffix++) id = `${base}_${suffix}`;
				row.id = id;
				ids.add(id);
			}
			if (row.parentId === undefined) row.parentId = parentId;
			parentId = row.id;
		}
	}
	for (const row of entries) {
		if (version < 2 && row.type === "compaction" && typeof row.firstKeptEntryIndex === "number") {
			// The legacy index counts the header at position zero.
			const kept = entries[row.firstKeptEntryIndex - 1];
			if (kept) row.firstKeptEntryId ??= kept.id;
			delete row.firstKeptEntryIndex;
		}
		if (row.type === "message") {
			const message = row.message as { role?: string } | undefined;
			if (message?.role === "hookMessage") message.role = "custom";
		}
	}
	header.version = 3;
	return true;
}

const CHUNK_BYTES = 64 * 1024;

export class InvalidSessionHeaderError extends Error {
	constructor() {
		super("Session file header is invalid.");
	}
}

// Blank rows are ignorable. Malformed rows must remain distinguishable from blanks.
function decodeRecord(bytes: Buffer, first: boolean): Record<string, unknown> | null | undefined {
	if (!isUtf8(bytes)) return null;
	let line = bytes.toString("utf8");
	if (first && line.startsWith("\uFEFF")) line = line.slice(1);
	if (!line.trim()) return undefined;
	try {
		const row = JSON.parse(line);
		return row && typeof row === "object" && !Array.isArray(row) ? row : null;
	} catch {
		return null;
	}
}

function readChunk(fd: number, start: number, size: number): Buffer {
	const chunk = Buffer.allocUnsafe(size);
	let filled = 0;
	while (filled < size) {
		const count = readSync(fd, chunk, filled, size - filled, start + filled);
		if (!count) throw new Error("Session file changed while reading.");
		filled += count;
	}
	return chunk;
}

/** Read a fixed snapshot of a caller-owned descriptor. Assemble oversized lines only once. */
export function readSessionRecords(fd: number, size: number) {
	const records: Record<string, unknown>[] = [];
	let damaged = false;
	let incompleteTail = false;
	const parts: Buffer[] = [];
	function consume(bytes: Buffer, tail: boolean) {
		const row = decodeRecord(bytes, records.length === 0);
		if (row === undefined) return;
		if (records.length === 0 && (row?.type !== "session" || typeof row.id !== "string" || !row.id)) {
			throw new InvalidSessionHeaderError();
		}
		if (!row || (records.length && row.type === "session")) {
			damaged = true;
			incompleteTail = tail;
			return;
		}
		records.push(row);
	}
	for (let at = 0; at < size; at += CHUNK_BYTES) {
		const chunk = readChunk(fd, at, Math.min(CHUNK_BYTES, size - at));
		let start = 0;
		while (start < chunk.length) {
			const end = chunk.indexOf(10, start);
			if (end < 0) {
				parts.push(chunk.subarray(start));
				break;
			}
			const line = chunk.subarray(start, end);
			if (parts.length) {
				parts.push(line);
				consume(Buffer.concat(parts), false);
				parts.length = 0;
			} else {
				consume(line, false);
			}
			start = end + 1;
		}
	}
	if (parts.length) consume(parts.length === 1 ? parts[0] : Buffer.concat(parts), true);
	return { records, incompleteTail, damaged, needsNewline: parts.length > 0 };
}

/** Preserve a complete last row without sealing a writer's unfinished JSON or partial UTF-8. */
export function sessionAppendPrefix(fd: number, size: number): string {
	if (!size || readChunk(fd, size - 1, 1)[0] === 10) return "";
	const parts: Buffer[] = [];
	let end = size;
	while (end > 0) {
		const start = Math.max(0, end - CHUNK_BYTES);
		const chunk = readChunk(fd, start, end - start);
		const newline = chunk.lastIndexOf(10);
		parts.push(chunk.subarray(newline + 1));
		if (newline >= 0) break;
		end = start;
	}
	const line = parts.length === 1 ? parts[0] : Buffer.concat(parts.reverse());
	if (decodeRecord(line, line.length === size) === null) {
		throw new Error("Session file has an incomplete final record. Finish writing it before appending.");
	}
	return "\n";
}
