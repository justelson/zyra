import type { Database as SqlDatabase, SqlValue } from 'sql.js/dist/sql-asm.js'
import type { AssistantMessage, AssistantThread } from '../../shared/assistant/contracts'
import {
    areReplayTurnsCompatible, findAssistantMessageReplayDuplicateIds, hasPlainReplayIdentity,
    isCanonicalProjectedMessage, MAX_MESSAGE_REPLAY_WINDOW_MS, USER_REPLAY_WINDOW_MS
} from '../../shared/assistant/message-reconciliation'
import { normalizeAssistantMessageReferenceId } from '../../shared/assistant/message-identity'
import { decodeMessageBytes, messageBytesSql, messageStreamingSql } from './persistence-message-fields'
import { logicalTimelineId } from './persistence-timeline-identity'

function replayMetadata(row: SqlValue[], threadId: string) {
    const id = logicalTimelineId(threadId, decodeMessageBytes(row[0]))
    return {
        id, role: decodeMessageBytes(row[1]), at: Date.parse(decodeMessageBytes(row[2])),
        turnId: row[3] === null ? null : decodeMessageBytes(row[3]),
        canonical: isCanonicalProjectedMessage({ id })
    }
}

type ReplayMetadata = ReturnType<typeof replayMetadata>

function possiblePair(left: ReplayMetadata, right: ReplayMetadata): boolean {
    if (left.canonical === right.canonical || left.role !== right.role || !areReplayTurnsCompatible(left, right)) return false
    if (!Number.isFinite(left.at) || !Number.isFinite(right.at)) return true
    if (left.role === 'user') {
        const delay = left.canonical ? left.at - right.at : right.at - left.at
        return delay >= 0 && delay <= USER_REPLAY_WINDOW_MS
    }
    return Math.abs(left.at - right.at) <= MAX_MESSAGE_REPLAY_WINDOW_MS
}

const metadataSql = ['id', 'role', 'created_at', 'turn_id'] as const
const candidateColumns = metadataSql.map(messageBytesSql).join(', ')

const PROBE_ROWS = 32
const PROBE_BYTES = 256 * 1024

// Check the smaller side of the pairing in SQLite. An ordinary identity
// can only match another stored row with the same bytes. Previous identical
// prompts are common, so check their direction and turn before reading bodies.
// A negative result only skips work. No inferred deletion is authorized here.
function noPlainReplayTargets(db: SqlDatabase, threadId: string, ids: string[]): boolean {
    if (!ids.length || ids.length > PROBE_ROWS) return false
    const placeholders = ids.map(() => '?').join(', ')
    // A larger probe should not materialize more total text than the old
    // four 64 KiB bodies, even if all of the candidates are large.
    const perMessage = Math.min(64 * 1024, Math.floor(PROBE_BYTES / ids.length))
    const rows = db.exec(`
        SELECT ${candidateColumns}, ${messageBytesSql('text')} FROM assistant_messages
        WHERE thread_id = ? AND id IN (${placeholders}) AND length(CAST(text AS BLOB)) <= ?
    `, [threadId, ...ids, perMessage])[0]?.values || []
    if (rows.length !== ids.length) return false
    const keys: ReplayMetadata[] = []
    const bodies: string[] = []
    try {
        for (const row of rows) {
            const body = decodeMessageBytes(row[4])
            if (!ids.includes(decodeMessageBytes(row[0])) || !hasPlainReplayIdentity(body)) return false
            keys.push(replayMetadata(row, threadId))
            bodies.push(body)
        }
    } catch {
        return false
    }
    // The probe rows themselves have the same provenance, so possiblePair
    // rejects them without a separate NOT IN check on every stored message.
    const matches = db.exec(`
        SELECT ${candidateColumns} FROM assistant_messages
        WHERE thread_id = ? AND text IN (${placeholders})
        LIMIT ${PROBE_ROWS + ids.length + 1}
    `, [threadId, ...bodies])[0]?.values || []
    if (matches.length > PROBE_ROWS + ids.length) return false
    try {
        return matches.every(row => {
            const other = replayMetadata(row, threadId)
            return keys.every(key => !possiblePair(key, other))
        })
    } catch {
        return false
    }
}

type Candidates = { rowIds: number[]; expected: Set<string> }
function empty(): Candidates { return { rowIds: [], expected: new Set() } }

function isAlias(threadId: string, raw: SqlValue): boolean {
    if (typeof raw !== 'string') return true
    const id = logicalTimelineId(threadId, raw)
    return normalizeAssistantMessageReferenceId(id) !== id
}

const unusualIdsSql = "id NOT GLOB 'assistant-message-*zyra-message:*' AND id NOT GLOB 'voice_*'"

// ISO-dated transcripts often contain only old entry IDs. A few canonical
// replies may still be present after a reconnect. Prove absence symmetrically.
function checkFewCanonical(db: SqlDatabase, threadId: string, tryLocal = false): Candidates | null {
    let rows = db.exec(`
        SELECT id, created_at FROM assistant_messages WHERE thread_id = ?
          AND (id NOT GLOB 'assistant-message-*' OR instr(id, 'zyra-message:') > 0 OR instr(id, 'pi-message:') > 0)
        LIMIT ${PROBE_ROWS + 1}
    `, [threadId])[0]?.values || []
    // A burst of local messages can be the only cached rows in a long
    // canonical transcript. Probe the other side once before fetching bodies.
    const probingLocals = tryLocal && rows.length > PROBE_ROWS
    if (probingLocals) {
        rows = db.exec(`
            SELECT id, created_at FROM assistant_messages WHERE thread_id = ? AND ${unusualIdsSql} LIMIT ${PROBE_ROWS + 1}
        `, [threadId])[0]?.values || []
    }
    if (rows.some(([id]) => isAlias(threadId, id))) return null
    if (rows.length > PROBE_ROWS) return windowedCandidates(db, threadId, rows[0]?.[1])
    // A non-numeric Pi ID can be canonical without being a remappable alias.
    // Keep it on the opposite side of the comparison, even within this batch.
    const ids = rows.map(([id]) => String(id))
        .filter(id => !probingLocals || !isCanonicalProjectedMessage({ id }))
    return !ids.length || noPlainReplayTargets(db, threadId, ids) ? empty() : null
}

// A partial snapshot can only choose a probe, never exclude a stored row.
function readReplayCandidates(db: SqlDatabase, threadId: string, loaded: readonly AssistantMessage[]): Candidates | null {
    const recent = loaded.slice(-12)
    if (recent.filter(message => typeof message.id !== 'string' || !isCanonicalProjectedMessage(message)).length >= 3) {
        return recent.length < 12 ? null : checkFewCanonical(db, threadId, true)
    }
    const unusual = db.exec(`
        SELECT id, created_at FROM assistant_messages
        WHERE thread_id = ? AND ${unusualIdsSql}
        ORDER BY created_at DESC LIMIT ${PROBE_ROWS + 1}
    `, [threadId])[0]?.values || []
    if (unusual.length > PROBE_ROWS) return checkFewCanonical(db, threadId)
    if (unusual.some(([id]) => isAlias(threadId, id))) return null

    const local = unusual.map(([id]) => String(id)).filter(id => !isCanonicalProjectedMessage({ id }))
    if (!local.length || noPlainReplayTargets(db, threadId, local)) return empty()
    return windowedCandidates(db, threadId, unusual.find(([id]) => local[0] === id)?.[1])
}

// Sort the small keys using the history index. Qualify the source columns
// so a byte-exact read cannot order by its projected BLOB aliases instead.
const replayOrder = 'ORDER BY assistant_messages.created_at, COALESCE(assistant_messages.timeline_sequence, -1), assistant_messages.id'

function windowedCandidates(db: SqlDatabase, threadId: string, hint: SqlValue | undefined): Candidates | null {
    // Use a dense-window hint only to opt into the full matcher. Its ordering
    // need not agree with parsed timestamps in legacy offset formats.
    if (hint) {
        const span = MAX_MESSAGE_REPLAY_WINDOW_MS
        const bucketStart = Math.floor(Date.parse(String(hint)) / span) * span
        const from = new Date(bucketStart - span)
        const to = new Date(bucketStart + 2 * span)
        if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) return null
        if (db.exec(`
            SELECT 1 FROM assistant_messages
            WHERE thread_id = ? AND created_at >= ? AND created_at < ?
            LIMIT 1 OFFSET 500
        `, [threadId, from.toISOString(), to.toISOString()]).length) {
            return null
        }
    }

    // Native SQLite throws on oversized integers. REAL lets us reject them
    // before binding. Decoded text IDs (e.g. a leading BOM) may not round-trip.
    const keys = db.exec(`
        SELECT CAST(rowid AS REAL), id, created_at FROM assistant_messages WHERE thread_id = ?
        ${replayOrder}
    `, [threadId])[0]?.values || []
    const seen = new Set<string>()
    const local = new Set<number>()
    const projected = new Set<number>()
    const buckets: number[] = []
    const bucket = (date: SqlValue) => Math.floor(Date.parse(String(date || '')) / MAX_MESSAGE_REPLAY_WINDOW_MS)
    for (const [rowId, id, date] of keys) {
        // Aliases and decoded ID collisions can affect matches at any distance.
        if (!Number.isSafeInteger(rowId) || typeof id !== 'string') return null
        if (seen.has(id) || isAlias(threadId, id)) return null
        seen.add(id)
        const at = bucket(date)
        if (!Number.isFinite(at)) return null
        buckets.push(at)
        const windows = isCanonicalProjectedMessage({ id }) ? projected : local
        windows.add(at - 1)
        windows.add(at)
        windows.add(at + 1)
    }
    const rowIds: number[] = []
    const expected = new Set<string>()
    // A pair is at most one bucket apart. Its endpoints and every
    // intervening boundary lie in reach of both kinds of message.
    for (let i = 0; i < keys.length; i++) {
        const at = buckets[i]!
        if (!local.has(at) || !projected.has(at)) continue
        const [rowId, id] = keys[i]!
        rowIds.push(Number(rowId))
        expected.add(String(id))
        if (rowIds.length > 500) return null
    }
    return { rowIds, expected }
}

// Sorting candidate bodies in a SQLite temporary B-tree can exhaust
// SQL.js memory even for two rows. Fetch by rowid and restore key order.
function inKeyOrder(expected: Set<string>, rows: SqlValue[][]): SqlValue[][] | null {
    if (rows.length !== expected.size) return null
    const byId = new Map<string, SqlValue[]>()
    for (const row of rows) {
        const id = row[0]
        if (typeof id !== 'string' || !expected.has(id) || byId.has(id)) return null
        byId.set(id, row)
    }
    return Array.from(expected, id => byId.get(id)!)
}

export function readAssistantMessageReplayDuplicateIds(db: SqlDatabase, thread: Pick<AssistantThread, 'id' | 'messages'>): string[] {
    const candidates = readReplayCandidates(db, thread.id, thread.messages)
    if (candidates?.rowIds.length === 0) return []
    const read = (rowIds: number[] | null, exact = false) => db.exec(`
        SELECT ${exact ? [
            messageBytesSql('id'), messageBytesSql('role'), messageBytesSql('text'), messageBytesSql('created_at'),
            messageBytesSql('turn_id'), messageStreamingSql, messageBytesSql('phase')
        ].join(', ') : `id, role, text, created_at, turn_id, ${messageStreamingSql}, phase`}
        FROM assistant_messages ${rowIds ? 'NOT INDEXED' : ''}
        WHERE thread_id = ? ${rowIds ? `AND rowid IN (${rowIds.map(() => '?').join(', ')})` : replayOrder}
    `, [thread.id, ...(rowIds || [])])[0]?.values || []
    const match = (rows: SqlValue[][]) => findAssistantMessageReplayDuplicateIds(rows.map(row => ({
        id: logicalTimelineId(thread.id, String(row[0] || '')),
        role: String(row[1] || 'assistant') as AssistantMessage['role'],
        text: String(row[2] || ''),
        createdAt: String(row[3] || ''),
        turnId: typeof row[4] === 'string' ? row[4] : null,
        streaming: row[5] === 1,
        phase: (row[6] || undefined) as AssistantMessage['phase']
    })))
    // The subset can prove there is nothing to remove. Always verify a
    // positive result against the complete ordered thread in this transaction.
    if (candidates) {
        const subset = inKeyOrder(candidates.expected, read(candidates.rowIds))
        if (subset && !match(subset).length) return []
    } else if (!match(read(null)).length) return []
    const rows = read(null, true)
    // The speculative read may miss a match. Only byte-exact values may
    // authorize deletion. A damaged record must not block unrelated saves.
    for (const row of rows) {
        if (!Array.isArray(row) || row.length !== 7 || (row[5] !== 0 && row[5] !== 1)) return []
        try {
            row[0] = decodeMessageBytes(row[0])
            row[1] = decodeMessageBytes(row[1])
            row[2] = decodeMessageBytes(row[2])
            row[3] = decodeMessageBytes(row[3])
            if (row[4] !== null) row[4] = decodeMessageBytes(row[4])
            if (row[6] !== null) row[6] = decodeMessageBytes(row[6])
        } catch {
            return []
        }
    }
    const ids = match(rows)
    if (!ids.length) return []
    // A decoder can truncate at NUL, strip a BOM or replace invalid UTF-8.
    // Never rebind an ambiguous ID for an inferred deletion.
    const seen = new Set<string>()
    for (const [id] of rows) {
        if (typeof id !== 'string' || !id || seen.has(id)) return []
        seen.add(id)
    }
    if (db.exec(`
        SELECT 1 FROM assistant_messages
        WHERE thread_id = ? AND (instr(id, char(0)) OR unicode(id) = 65279)
        LIMIT 1
    `, [thread.id]).length) return []
    return ids
}
