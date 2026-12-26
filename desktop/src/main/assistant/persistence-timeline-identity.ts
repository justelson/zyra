import type { Database as SqlDatabase } from 'sql.js/dist/sql-asm.js'
import { decodeMessageBytes, messageBytesSql } from './persistence-message-fields'

export type TimelineTable = 'assistant_messages' | 'assistant_activities'

// Forks inherit the exact same transcript and tool IDs. The existing SQLite
// primary keys are global. Keep a colliding key private to its owning thread,
// leaving the transcript, UI IDs and any non-conflicting legacy rows intact.
const ownerMarker = '\u001ezyra-row-v1/'
function ownerSuffix(threadId: string): string {
    return ownerMarker + encodeURIComponent(threadId)
}

export function logicalTimelineId(threadId: string, stored: string): string {
    if (!stored.includes(ownerMarker)) return stored
    const suffix = ownerSuffix(threadId)
    return stored.endsWith(suffix) ? stored.slice(0, -suffix.length) : stored
}

export function timelineKeys(threadId: string, logical: string): [string, string] {
    const scoped = logical + ownerSuffix(threadId)
    // Always escape an opaque input that itself looks like a private key.
    return [logical.includes(ownerMarker) ? scoped : logical, scoped]
}

export function timelineInsertKeySql(table: TimelineTable): string {
    // Two primary-key probes. A scoped key remains stable after the original
    // owner goes away. The decision and write occur in one statement.
    return `CASE WHEN EXISTS (SELECT 1 FROM ${table} WHERE id = ? AND thread_id <> ?)
                    OR EXISTS (SELECT 1 FROM ${table} WHERE id = ?)
                 THEN ? ELSE ? END`
}

export function timelineInsertKeyValues(threadId: string, logical: string): string[] {
    const [plain, scoped] = timelineKeys(threadId, logical)
    return [plain, threadId, scoped, scoped, plain]
}

export function storedTimelineId(db: SqlDatabase, table: TimelineTable, threadId: string, logical: string): string {
    const [plain, scoped] = timelineKeys(threadId, logical)
    if (plain === scoped) return scoped
    return db.exec(`SELECT 1 AS scoped FROM ${table} WHERE thread_id = ? AND id = ? LIMIT 1`, [threadId, scoped]).length
        ? scoped : plain
}

// A cold turn summary may already have named the answer before the first
// history page arrived. The search index joins against the physical ID.
export function repairTimelineReferences(db: SqlDatabase, threadId: string, answers: string[]): void {
    const suffix = ownerSuffix(threadId)
    for (let start = 0; start < answers.length; start += 900) {
        const ids = answers.slice(start, start + 900)
        db.run(`UPDATE assistant_turns SET assistant_message_id = assistant_message_id || ?
            WHERE thread_id = ? AND assistant_message_id IN (${ids.map(() => '?').join(', ')})
              AND EXISTS (SELECT 1 FROM assistant_messages AS m
                  WHERE m.id = assistant_turns.assistant_message_id || ?
                    AND m.thread_id = assistant_turns.thread_id AND m.role = 'assistant')`,
        [suffix, threadId, ...ids, suffix])
    }
}

// Only a verified same-chat session merge transfers rows between owners.
// Preserve the preferred destination's activities and use the same completed,
// then newer response precedence as mergeAssistantChatRecords.
export function transferTimelineRows(db: SqlDatabase, table: TimelineTable, source: string, target: string): void {
    const messages = table === 'assistant_messages'
    const fields = messages ? ', streaming, updated_at' : ''
    const read = (suffix: string, params: string[]) => db.exec(`
        SELECT ${messageBytesSql('id')}${fields} FROM ${table} WHERE ${suffix}
    `, params)[0]?.values || []
    // Most repairs are a single UPDATE. Only conflicting records need a remap.
    const rows = read(`thread_id = ? AND (instr(id, ?) > 0 OR EXISTS (
        SELECT 1 FROM ${table} AS dest WHERE dest.id = ${table}.id || ? AND dest.thread_id = ?
    ))`, [source, ownerMarker, ownerSuffix(target), target])
    for (const [raw, streaming, updated] of rows) {
        const id = decodeMessageBytes(raw)
        const logical = logicalTimelineId(source, id)
        const [plain, scoped] = timelineKeys(target, logical)
        const existing = read('thread_id = ? AND id IN (?, ?)', [target, plain, scoped])[0]
        const next = existing ? decodeMessageBytes(existing[0]) : scoped
        if (messages) {
            db.run('UPDATE assistant_turns SET assistant_message_id = ? WHERE thread_id = ? AND assistant_message_id = ?',
                [next, source, id])
        }
        if (existing) {
            const useSource = messages && (Number(streaming) < Number(existing[1])
                || (streaming === existing[1] && String(updated) > String(existing[2])))
            db.run(`DELETE FROM ${table} WHERE thread_id = ? AND id = ?`, useSource ? [target, next] : [source, id])
            if (!useSource) continue
        }
        db.run(`UPDATE ${table} SET id = ?, thread_id = ? WHERE thread_id = ? AND id = ?`, [next, target, source, id])
    }
    db.run(`UPDATE ${table} SET thread_id = ? WHERE thread_id = ?`, [target, source])
}
