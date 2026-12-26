import { decodeApprovalScope } from './approval-persistence'
import { normalizeAssistantMessageReferenceId } from '../../shared/assistant/message-identity'
import type { Database as SqlDatabase, SqlValue } from 'sql.js/dist/sql-asm.js'
import type {
    AssistantActivity,
    AssistantGetHistoryPageInput,
    AssistantGetHistoryAroundMessageInput,
    AssistantHistoryAroundMessageResult,
    AssistantHistoryPage,
    AssistantReviewChangeIndexEntry,
    AssistantReviewIndex,
    AssistantReviewMessagePreview,
    AssistantTurnDetail,
    AssistantMessage,
    AssistantPendingApproval,
    AssistantPendingUserInput,
    AssistantProposedPlan,
    AssistantSearchTurnsResult,
    AssistantThreadDetail
} from '../../shared/assistant/contracts'
import {
    getFileChangePatchStats,
    normalizeFileChangePath,
    normalizeFileChangePayload
} from '../../shared/assistant/contracts/file-change'
import { reconcileAssistantMessageReplays } from '../../shared/assistant/message-reconciliation'
import { reconcileAssistantReviewResponses, reconcileAssistantReviewUsers } from './persistence-review-users'
import { decodeMessageBytes, decodeMessageMetadata, messageBytesSql, messageStreamingSql, validMessageMetadataSql } from './persistence-message-fields'
import { logicalTimelineId, storedTimelineId, timelineKeys } from './persistence-timeline-identity'
import {
    findAssistantPersistedTurnAt,
    reconcileAssistantUserTurnIds,
    resolveAssistantTurnIdAlias
} from '../../shared/assistant/turn-reconciliation'
import { ASSISTANT_CHAT_SEARCH_MAX_INDEXED_MESSAGE_CHARACTERS } from '../../shared/assistant/chat-search'
import { decodeAssistantHistoryCursor, encodeAssistantHistoryCursor } from '../../shared/assistant/history-cursor'
import {
    ASSISTANT_TIMELINE_KIND_RANK,
    compareAssistantTimelineOrderKeys,
    getAssistantTimelineOrderKey,
    normalizeAssistantTimelineSequence,
    type AssistantTimelineOrderKey,
    type AssistantTimelineRecordKind
} from '../../shared/assistant/timeline-order'
import {
    ASSISTANT_ACTIVITY_PAYLOAD_MAX_CHARACTERS,
    ASSISTANT_TRUNCATED_ACTIVITY_PAYLOAD_ESTIMATED_CHARACTERS,
    assistantActivityPayloadColumns,
    assistantActivityPayloadFits,
    assistantActivityTerminalOutcomeColumn,
    parseAssistantActivityPayload,
    parseAssistantActivityTerminalOutcome
} from './persistence-activity-payload'
import { parseJson, readAssistantMetaValue, toNullableString, toNumber } from './persistence-utils'

export const INITIAL_ASSISTANT_HISTORY_TURN_LIMIT = 3
export const OLDER_ASSISTANT_HISTORY_TURN_LIMIT = 1
export const INITIAL_ASSISTANT_HISTORY_PAGE_MAX_RECORDS = 120
export const ASSISTANT_HISTORY_PAGE_MAX_RECORDS = 160
export const INITIAL_ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS = 900_000
export const ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS = 900_000
const LEGACY_RECORDS_PER_TURN = 8

function clampTurnLimit(value: number | undefined, fallback: number): number {
    if (!Number.isFinite(value)) return fallback
    return Math.max(1, Math.min(50, Math.floor(value!)))
}

type HistoryBoundary = AssistantTimelineOrderKey & { storedMessageOrder?: true }

const STALE_HISTORY_CURSOR = 'Assistant history cursor is malformed or stale. Reload the newest page.'

function encodeHistoryBoundary(threadId: string, key: HistoryBoundary) {
    const cursor = encodeAssistantHistoryCursor(threadId, key)
    // Never return a continuation the shared decoder would reject.
    if (cursor.length > 4_096) throw new Error(STALE_HISTORY_CURSOR)
    return cursor
}

// Native SQLite refuses to materialize 64-bit integers outside JS's safe
// range. Convert only the returned number. SQL comparisons and indexes keep
// the original integer, and unsafe cursor values use the stored tuple.
const HISTORY_SEQUENCE = "CASE WHEN typeof(timeline_sequence) = 'integer' THEN CAST(timeline_sequence AS REAL) ELSE timeline_sequence END"

// Both adapters can truncate TEXT at NUL. Read persisted message fields
// as exact bytes without letting a non-text value impersonate a text ID.
const historyKeyDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const HISTORY_TURN_ID = "CASE WHEN turn_id IS NULL THEN NULL WHEN typeof(turn_id) = 'text' THEN CAST(turn_id AS BLOB) ELSE 0 END"
const HISTORY_MESSAGE_COLUMNS = `CASE WHEN typeof(id) = 'text' THEN CAST(id AS BLOB) END, role,
    CASE WHEN typeof(text) = 'text' THEN CAST(text AS BLOB) END, ${HISTORY_TURN_ID}, ${messageStreamingSql},
    ${HISTORY_SEQUENCE}, created_at, updated_at, provider_item_id, modality, phase`
// SQLite LENGTH(TEXT) stops at NUL too. Use a conservative byte bound
// only for those records; normal Unicode text keeps its character budget.
const HISTORY_MESSAGE_COST = "CASE WHEN instr(text, char(0)) > 0 THEN LENGTH(CAST(text AS BLOB)) ELSE LENGTH(COALESCE(text, '')) END"

function historyText(value: SqlValue): string {
    if (typeof value === 'string') return value
    if (!(value instanceof Uint8Array)) throw new Error('Assistant history contains a non-text message field.')
    try {
        return historyKeyDecoder.decode(value)
    } catch {
        throw new Error('Assistant history contains invalid UTF-8.')
    }
}

function historyTurnId(value: SqlValue): string | null {
    return value === null ? null : (historyText(value) || null)
}

// Receipt cursors can carry the same stored-order flag for an activity or
// plan. Resolve the kind from the fixed table list for both reads and checks.
function storedHistoryTable(key: HistoryBoundary) {
    if (key.storedMessageOrder !== true) return null
    const source = HISTORY_COST_COLUMNS.find(([, kind]) => ASSISTANT_TIMELINE_KIND_RANK[kind] === key.kindRank)
    if (!source) throw new Error(STALE_HISTORY_CURSOR)
    return source[0]
}

// SQL.js can truncate a timestamp at NUL or round an integer. A text sequence
// also becomes null in a cursor. Keep only a flag on affected cursors and let
// SQLite compare the original tuple by primary key, scoped to this thread.
function historyTuple(threadId: string, key: HistoryBoundary): { sql: string; params: SqlValue[] } {
    const table = storedHistoryTable(key)
    if (table) {
        return {
            sql: `(SELECT created_at, COALESCE(timeline_sequence, -1), ?, id FROM ${table} WHERE thread_id = ? AND id = ?)`,
            params: [key.kindRank, threadId, key.id]
        }
    }
    return {
        sql: '(?, ?, ?, ?)',
        params: [key.createdAt, normalizeAssistantTimelineSequence(key.timelineSequence), key.kindRank, key.id]
    }
}

function keyRangeSql(threadId: string, kind: AssistantTimelineRecordKind, lower: AssistantTimelineOrderKey | null, upper: AssistantTimelineOrderKey | null): { sql: string; params: SqlValue[] } {
    const rank = ASSISTANT_TIMELINE_KIND_RANK[kind]
    const clauses: string[] = []
    const params: SqlValue[] = []
    if (lower) {
        const start = historyTuple(threadId, lower)
        clauses.push(`(created_at, COALESCE(timeline_sequence, -1), ?, id) >= ${start.sql}`)
        params.push(rank, ...start.params)
    }
    if (upper) {
        const end = historyTuple(threadId, upper)
        clauses.push(`(created_at, COALESCE(timeline_sequence, -1), ?, COALESCE(id, '')) < ${end.sql}`)
        params.push(rank, ...end.params)
    }
    return { sql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '', params }
}

function mapMessage(row: SqlValue[], threadId: string): AssistantMessage {
    return {
        id: logicalTimelineId(threadId, historyText(row[0])),
        ...decodeMessageMetadata(row[1], row[4], row[10]),
        text: historyText(row[2]),
        turnId: historyTurnId(row[3]),
        timelineSequence: typeof row[5] === 'number' ? row[5] : undefined,
        createdAt: String(row[6] || new Date(0).toISOString()),
        updatedAt: String(row[7] || new Date(0).toISOString()),
        providerItemId: toNullableString(row[8]) || undefined,
        modality: (toNullableString(row[9]) || undefined) as AssistantMessage['modality']
    }
}

function mapActivity(row: SqlValue[], threadId: string): AssistantActivity {
    const kind = String(row[1] || '')
    const payload = parseAssistantActivityPayload(row[9], row[10])
    const detail = toNullableString(row[4]) || undefined
    const turnTerminalOutcome = parseAssistantActivityTerminalOutcome(row[6], kind, payload, detail)
    return {
        id: logicalTimelineId(threadId, String(row[0] || '')),
        kind,
        tone: String(row[2] || 'info') as AssistantActivity['tone'],
        summary: String(row[3] || ''),
        detail,
        turnId: historyTurnId(row[5]),
        ...(turnTerminalOutcome ? { turnTerminalOutcome } : {}),
        timelineSequence: typeof row[7] === 'number' ? row[7] : undefined,
        createdAt: String(row[8] || new Date(0).toISOString()),
        payload
    }
}

function mapPlan(row: SqlValue[]): AssistantProposedPlan {
    return {
        id: String(row[0] || ''),
        turnId: historyTurnId(row[1]),
        planMarkdown: String(row[2] || ''),
        timelineSequence: typeof row[3] === 'number' ? row[3] : undefined,
        createdAt: String(row[4] || new Date(0).toISOString()),
        updatedAt: String(row[5] || new Date(0).toISOString())
    }
}

function readMessages(db: SqlDatabase, threadId: string, lower: AssistantTimelineOrderKey | null, upper: AssistantTimelineOrderKey | null): AssistantMessage[] {
    const range = keyRangeSql(threadId, 'message', lower, upper)
    const rows = db.exec(`SELECT ${HISTORY_MESSAGE_COLUMNS} FROM assistant_messages WHERE thread_id = ?${range.sql} ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC`, [threadId, ...range.params])[0]?.values || []
    return reconcileAssistantMessageReplays(rows.map(row => mapMessage(row, threadId)))
}

function readMessageById(db: SqlDatabase, threadId: string, messageId: string): AssistantMessage | null {
    const row = db.exec(`SELECT ${HISTORY_MESSAGE_COLUMNS} FROM assistant_messages WHERE thread_id = ? AND id IN (?, ?) LIMIT 1`, [threadId, ...timelineKeys(threadId, messageId)])[0]?.values?.[0]
    return row ? mapMessage(row, threadId) : null
}

function readActivities(db: SqlDatabase, threadId: string, lower: AssistantTimelineOrderKey | null, upper: AssistantTimelineOrderKey | null): AssistantActivity[] {
    const range = keyRangeSql(threadId, 'activity', lower, upper)
    const rows = db.exec(`SELECT id, kind, tone, summary, detail, ${HISTORY_TURN_ID}, ${assistantActivityTerminalOutcomeColumn()}, ${HISTORY_SEQUENCE}, created_at, ${assistantActivityPayloadColumns()} FROM assistant_activities WHERE thread_id = ?${range.sql} ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC`, [threadId, ...range.params])[0]?.values || []
    return rows.map(row => mapActivity(row, threadId))
}

/** Bounded metadata hydration for cold runtime attachment, without reading messages or tools. */
export function readAssistantCompactionActivities(db: SqlDatabase, threadId: string): AssistantActivity[] {
    const rows = db.exec(`SELECT id, kind, tone, summary, detail, turn_id, ${assistantActivityTerminalOutcomeColumn()}, ${HISTORY_SEQUENCE}, created_at, ${assistantActivityPayloadColumns()} FROM assistant_activities WHERE thread_id = ? AND kind IN (?, ?) ORDER BY created_at DESC, COALESCE(timeline_sequence, -1) DESC, id DESC LIMIT ?`, [threadId, 'context.compaction', 'context-compaction', 256])[0]?.values || []
    return rows.map(row => mapActivity(row, threadId)).reverse()
}

export function readAssistantActivity(db: SqlDatabase, threadId: string, activityId: string): AssistantActivity | null {
    const row = db.exec(`SELECT id, kind, tone, summary, detail, ${HISTORY_TURN_ID}, ${assistantActivityTerminalOutcomeColumn()}, ${HISTORY_SEQUENCE}, created_at, ${assistantActivityPayloadColumns()} FROM assistant_activities WHERE thread_id = ? AND id IN (?, ?) LIMIT 1`, [threadId, ...timelineKeys(threadId, activityId)])[0]?.values?.[0]
    return row ? mapActivity(row, threadId) : null
}

function readPlans(db: SqlDatabase, threadId: string, lower: AssistantTimelineOrderKey | null, upper: AssistantTimelineOrderKey | null): AssistantProposedPlan[] {
    const range = keyRangeSql(threadId, 'plan', lower, upper)
    const rows = db.exec(`SELECT id, ${HISTORY_TURN_ID}, plan_markdown, ${HISTORY_SEQUENCE}, created_at, updated_at FROM assistant_proposed_plans WHERE thread_id = ?${range.sql} ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC`, [threadId, ...range.params])[0]?.values || []
    return rows.map(mapPlan)
}

const HISTORY_COST_COLUMNS = [
    ['assistant_messages', 'message', HISTORY_MESSAGE_COST],
    ['assistant_activities', 'activity', `LENGTH(COALESCE(summary, '')) + LENGTH(COALESCE(detail, '')) + CASE WHEN ${assistantActivityPayloadFits()} THEN LENGTH(COALESCE(payload_json, '')) ELSE ${ASSISTANT_TRUNCATED_ACTIVITY_PAYLOAD_ESTIMATED_CHARACTERS} END`],
    ['assistant_proposed_plans', 'plan', "LENGTH(COALESCE(plan_markdown, ''))"]
] as const

function historyRangeExceedsBudget(
    db: SqlDatabase,
    threadId: string,
    lower: AssistantTimelineOrderKey,
    upper: AssistantTimelineOrderKey | null,
    maxRecords: number,
    maxCharacters: number,
    used = { records: 0, characters: 0 }
): boolean {
    for (const [table, kind, characterExpression] of HISTORY_COST_COLUMNS) {
        const remainingRecordBudget = maxRecords - used.records
        if (remainingRecordBudget < 0) return true
        const range = keyRangeSql(threadId, kind, lower, upper)
        const rows = db.exec(`SELECT ${characterExpression} FROM ${table} WHERE thread_id = ?${range.sql} LIMIT ?`, [
            threadId,
            ...range.params,
            remainingRecordBudget + 1
        ])[0]?.values || []
        used.records += rows.length
        if (used.records > maxRecords) return true
        for (const row of rows) {
            used.characters += toNumber(row[0])
            if (used.characters > maxCharacters) return true
        }
    }
    return false
}

function hasRecordBefore(db: SqlDatabase, threadId: string, key: AssistantTimelineOrderKey): boolean {
    // SQLite permits NULL in a legacy TEXT PRIMARY KEY. ORDER BY puts it
    // before any valid ID, but a bare tuple comparison would silently drop it.
    const end = historyTuple(threadId, key)
    for (const [table, kind] of [
        ['assistant_messages', 'message'],
        ['assistant_activities', 'activity'],
        ['assistant_proposed_plans', 'plan']
    ] as const) {
        const rank = ASSISTANT_TIMELINE_KIND_RANK[kind]
        const row = db.exec(`SELECT ${kind === 'message' ? 'id' : '1'} FROM ${table} WHERE thread_id = ? AND (created_at, COALESCE(timeline_sequence, -1), ?, COALESCE(id, '')) < ${end.sql} LIMIT 1`, [threadId, rank, ...end.params])[0]?.values?.[0]
        if (!row) continue
        if (kind === 'message' && typeof row[0] === 'string') {
            const id = logicalTimelineId(threadId, row[0])
            if (normalizeAssistantMessageReferenceId(id) !== id) {
                // A legacy prelude may contain only an alias of the first
                // turn's answer. Verify it against the exact stored edge.
                const previous = mixedBoundaryRows(db, threadId, key, 'before', 1)[0]
                return Boolean(visibleLegacyNeighbor(db, threadId, previous, 'before'))
            }
        }
        return true
    }
    return false
}

// Merge a bounded index slice from each kind. SQLite must rank the raw
// tuples before any ID or timestamp is decoded or a 64-bit sequence rounded.
// Only the winning cursor needs to round-trip. An unrelated later damaged
// row must not prevent opening a receipt with a valid immediate successor.
function mixedBoundaryRows(
    db: SqlDatabase, threadId: string, anchor: HistoryBoundary | null,
    direction: 'before' | 'after' | 'from', limit: number, upper: HistoryBoundary | null = null, keysOnly = false
): SqlValue[][] {
    const edge = anchor && historyTuple(threadId, anchor)
    const order = direction === 'before' ? 'DESC' : 'ASC'
    const params: SqlValue[] = []
    const sources = HISTORY_COST_COLUMNS.map(([table, kind, cost]) => {
        const rank = ASSISTANT_TIMELINE_KIND_RANK[kind]
        const range = direction === 'from' ? keyRangeSql(threadId, kind, anchor, upper) : {
            sql: edge ? ` AND (created_at, COALESCE(timeline_sequence, -1), ${rank}, COALESCE(id, '')) ${direction === 'before' ? '<' : '>'} ${edge.sql}` : '',
            params: edge?.params ?? []
        }
        params.push(threadId, ...range.params, limit)
        return `SELECT * FROM (
            SELECT id, timeline_sequence, created_at, ${rank} AS kind_rank, ${keysOnly || direction === 'after' ? '0' : cost} AS body_cost
            FROM ${table} WHERE thread_id = ?${range.sql}
            ORDER BY created_at ${order}, COALESCE(timeline_sequence, -1) ${order}, id ${order} LIMIT ?
        )`
    })
    return db.exec(`SELECT ${HISTORY_BOUNDARY_COLUMNS}, kind_rank, body_cost FROM (${sources.join(' UNION ALL ')})
        ORDER BY created_at ${order}, COALESCE(timeline_sequence, -1) ${order}, kind_rank ${order}, id ${order} LIMIT ?`,
        [...params, limit])[0]?.values || []
}

// Histories without a prompt cannot be paged by turn. Keep one oversized
// record if necessary so every page makes progress in both directions.
function legacyPrefixSize(rows: SqlValue[][], maxRecords: number, maxCharacters: number): number {
    let characters = 0
    const size = Math.min(rows.length, maxRecords)
    for (let i = 0; i < size; i++) {
        characters += toNumber(rows[i]![5])
        if (characters > maxCharacters) return Math.max(1, i)
    }
    return size
}

const ALIAS_BATCH_SIZE = 32
const ALIAS_SCAN_LIMIT = 4096
const ALIAS_CHUNK_BYTES = 4096

// SQLite's text operators can silently repair malformed UTF-8. Only a
// large non-ASCII candidate needs a streaming check. Read at most 16
// chunks per query, including when a code point straddles two batches.
function plainAliasBody(db: SqlDatabase, threadId: string, storedId: string, bytes: number): boolean {
    if (!Number.isSafeInteger(bytes) || bytes <= ALIAS_CHUNK_BYTES || bytes > 4 * ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS) return false
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    for (let offset = 0; offset < bytes; offset += ALIAS_CHUNK_BYTES * 16) {
        const end = Math.min(bytes, offset + ALIAS_CHUNK_BYTES * 16)
        const length = end - offset
        const rows = db.exec(`
            WITH RECURSIVE chunks(pos) AS (
                VALUES (0) UNION ALL SELECT pos + ${ALIAS_CHUNK_BYTES} FROM chunks WHERE pos + ${ALIAS_CHUNK_BYTES} < ?
            ), part AS MATERIALIZED (
                SELECT substr(CAST(text AS BLOB), ?, ?) AS data FROM assistant_messages
                WHERE thread_id = ? AND id = ? AND role = 'assistant' AND typeof(text) = 'text' AND OCTET_LENGTH(text) = ?
            )
            SELECT substr(data, pos + 1, ${ALIAS_CHUNK_BYTES}) FROM part CROSS JOIN chunks ORDER BY pos
        `, [length, offset + 1, length, threadId, storedId, bytes])[0]?.values || []
        if (rows.length !== Math.ceil(length / ALIAS_CHUNK_BYTES)) return false
        for (const [i, [chunk]] of rows.entries()) {
            const start = offset + i * ALIAS_CHUNK_BYTES
            if (!(chunk instanceof Uint8Array) || chunk.length !== Math.min(ALIAS_CHUNK_BYTES, bytes - start)) return false
            try {
                const text = decoder.decode(chunk, { stream: start + chunk.length < bytes })
                if (text.includes('\0') || text.includes('\ufeff')) return false
            } catch {
                return false
            }
        }
    }
    return true
}

function draftPartner(id: string): string | null {
    const canonical = normalizeAssistantMessageReferenceId(id)
    return canonical && id !== canonical && id === id.trim() && !id.includes('\0') ? canonical : null
}

// Check both physical keys for every logical ID. A duplicate storage
// identity, unsupported body or damaged field cannot prove an alias.
function supersededDrafts(db: SqlDatabase, threadId: string, pairs: [string, string][]): Set<string> {
    const hidden = new Set<string>()
    for (let i = 0; i < pairs.length; i += ALIAS_BATCH_SIZE) {
        const batch = pairs.slice(i, i + ALIAS_BATCH_SIZE)
        const keys = batch.flatMap(([id, canonical]) => [...timelineKeys(threadId, id), ...timelineKeys(threadId, canonical)])
        // Ordinary text has no opaque NUL/BOM identity, so a plain marker
        // suffices. Keep oversized ASCII answers entirely inside SQLite.
        const rows = db.exec(`
            SELECT CAST(id AS BLOB), CASE
                WHEN ${validMessageMetadataSql} IS NOT TRUE OR typeof(text) <> 'text' THEN NULL
                WHEN OCTET_LENGTH(text) <= ${ALIAS_CHUNK_BYTES} THEN CAST(text AS BLOB)
                WHEN OCTET_LENGTH(text) = LENGTH(text) AND text NOT GLOB ('*[^' || char(1) || '-' || char(127) || ']*')
                    THEN x''
                ELSE OCTET_LENGTH(text)
            END, CASE WHEN turn_id IS NOT NULL AND OCTET_LENGTH(turn_id) > 4096 THEN 0 ELSE ${HISTORY_TURN_ID} END
            FROM assistant_messages
            WHERE thread_id = ? AND role = 'assistant' AND id IN (${keys.map(() => '?').join(', ')})
        `, [threadId, ...keys])[0]?.values || []
        const messages = new Map<string, AssistantMessage | null>()
        for (const [key, body, turn] of rows) {
            const stored = historyText(key)
            const id = logicalTimelineId(threadId, stored)
            if (messages.has(id)) {
                messages.set(id, null)
                continue
            }
            if (typeof body === 'number' && !plainAliasBody(db, threadId, stored, body)) {
                messages.set(id, null)
                continue
            }
            try {
                messages.set(id, {
                    id, role: 'assistant', text: typeof body === 'number' ? '' : historyText(body),
                    turnId: historyTurnId(turn), streaming: false, createdAt: '', updatedAt: ''
                })
            } catch {
                messages.set(id, null)
            }
        }
        for (const [id, canonical] of batch) {
            const draft = messages.get(id)
            const answer = messages.get(canonical)
            if (draft && answer && !reconcileAssistantMessageReplays([draft, answer]).some(row => row.id === id)) hidden.add(id)
        }
    }
    return hidden
}

function omitSupersededDrafts(db: SqlDatabase, threadId: string, messages: AssistantMessage[]): AssistantMessage[] {
    const pairs: [string, string][] = []
    for (const message of messages) {
        const canonical = message.role === 'assistant' && draftPartner(message.id)
        if (canonical) pairs.push([message.id, canonical])
    }
    if (!pairs.length) return messages
    const hidden = supersededDrafts(db, threadId, pairs)
    return messages.filter(message => message.role !== 'assistant' || !hidden.has(message.id))
}

// Inspect only the consecutive run of possible aliases. A malformed
// neighbor is a hard stop, even if the next position is a valid alias.
function hiddenLegacyPrefix(
    db: SqlDatabase, threadId: string, rows: SqlValue[][], size: number, wholeWindow = false
): number {
    const pairs: [string, string][] = []
    for (let i = 0; i < size; i++) {
        const row = rows[i]!
        if (row[4] !== ASSISTANT_TIMELINE_KIND_RANK.message) break
        const key = tryHistoryBoundaryKey(row)
        if (!key) break
        const id = logicalTimelineId(threadId, key.id)
        const canonical = draftPartner(id)
        if (!canonical) break
        pairs.push([id, canonical])
    }
    if (!pairs.length) return 0
    // A readable non-alias already proves this window has content. Leave
    // the one necessary alias check to the materialized page below.
    if (wholeWindow && pairs.length < size && tryHistoryBoundaryKey(rows[pairs.length]!)) return 0
    const hidden = supersededDrafts(db, threadId, pairs)
    const visible = pairs.findIndex(([id]) => !hidden.has(id))
    return visible === -1 ? pairs.length : visible
}

// A lookahead can itself be a hidden draft. Follow proven aliases in
// bounded batches, retaining a physical cursor for any unchecked tail.
function visibleLegacyNeighbor(
    db: SqlDatabase, threadId: string, row: SqlValue[] | undefined, direction: 'before' | 'after'
): SqlValue[] | undefined {
    if (!row || row[4] !== ASSISTANT_TIMELINE_KIND_RANK.message) return row
    let rows = [row]
    for (let skipped = 0; skipped < ALIAS_SCAN_LIMIT && rows.length;) {
        const hidden = hiddenLegacyPrefix(db, threadId, rows, rows.length)
        if (hidden < rows.length) return rows[hidden]
        skipped += hidden
        rows = mixedBoundaryRows(db, threadId, historyBoundaryKey(rows[hidden - 1]!), direction, ALIAS_BATCH_SIZE, null, true)
    }
    return rows[0]
}

// A retained cursor or a newly opened chat can start on a page of
// entirely hidden drafts. Move the physical read range past that page,
// keeping the caller's opposite edge and charging the next page afresh.
function readLegacyWindow(
    db: SqlDatabase, threadId: string, anchor: HistoryBoundary | null, direction: 'from' | 'before',
    count: number, maxCharacters: number, upper: HistoryBoundary | null = null
) {
    const readWindow = () => {
        const rows = mixedBoundaryRows(db, threadId, anchor, direction, count + 1, upper)
        return { anchor, rows, size: legacyPrefixSize(rows, count, maxCharacters), hidden: false }
    }
    for (let skipped = 0; skipped < ALIAS_SCAN_LIMIT;) {
        const window = readWindow()
        const { rows, size } = window
        const prefix = hiddenLegacyPrefix(db, threadId, rows, size, true)
        if (direction === 'from' && prefix && prefix < size && !tryHistoryBoundaryKey(rows[prefix]!)) {
            throw new Error(STALE_HISTORY_CURSOR)
        }
        if (!prefix || prefix < size) return window
        if (size === rows.length) return { ...window, hidden: true }
        skipped += prefix
        const edge = rows[direction === 'from' ? size : size - 1]!
        anchor = { ...historyBoundaryKey(edge), kindRank: toNumber(edge[4]) }
    }
    // Retain the next physical window and cursor for exceptionally long
    // runs. A single open must never scan an entire unbounded transcript.
    return readWindow()
}

function readLegacyFallbackPage(db: SqlDatabase, threadId: string, upper: HistoryBoundary | null, turnLimit: number): AssistantHistoryPage {
    const maxRecords = upper ? ASSISTANT_HISTORY_PAGE_MAX_RECORDS : INITIAL_ASSISTANT_HISTORY_PAGE_MAX_RECORDS
    const maxCharacters = upper ? ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS : INITIAL_ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS
    const count = Math.min(turnLimit * LEGACY_RECORDS_PER_TURN, maxRecords)
    const { rows, size, anchor: endKey } = readLegacyWindow(db, threadId, upper, 'before', count, maxCharacters)
    const keys = readableHistoryPrefix(threadId, rows.slice(0, size), true)
    let oldestKey = keys.at(-1) ?? null
    let lookahead = rows[keys.length]

    // If a raw record cut can separate a Pi draft and its final answer, look
    // for its partner within one affordable page. Advance across every record
    // between them, even if a tool burst separates the two stored messages.
    if (lookahead && keys.length === count && count < maxRecords) {
        const visible = new Map<string, string>()
        for (const key of keys) {
            if (key.kindRank !== ASSISTANT_TIMELINE_KIND_RANK.message) continue
            const id = logicalTimelineId(threadId, key.id)
            const normalized = normalizeAssistantMessageReferenceId(id)
            if (normalized && (id !== normalized || normalized.startsWith('assistant-message-zyra-message:'))) {
                visible.set(normalized, id)
            }
        }
        if (visible.size) {
            const more = mixedBoundaryRows(db, threadId, endKey, 'before', maxRecords + 1)
            const end = legacyPrefixSize(more, maxRecords, maxCharacters)
            const candidates = readableHistoryPrefix(threadId, more.slice(0, end), true)
            for (let i = count; i < candidates.length; i++) {
                const key = candidates[i]!
                if (key.kindRank !== ASSISTANT_TIMELINE_KIND_RANK.message) continue
                const id = logicalTimelineId(threadId, key.id)
                const partner = visible.get(normalizeAssistantMessageReferenceId(id) || '')
                if (partner && partner !== id) {
                    oldestKey = key
                    lookahead = more[i + 1]
                }
            }
        }
    }
    const messages = oldestKey ? omitSupersededDrafts(db, threadId, readMessages(db, threadId, oldestKey, endKey)) : []
    return {
        threadId,
        messages,
        activities: oldestKey ? readActivities(db, threadId, oldestKey, endKey) : [],
        proposedPlans: oldestKey ? readPlans(db, threadId, oldestKey, endKey) : [],
        pageInfo: {
            oldestCursor: oldestKey ? encodeHistoryBoundary(threadId, oldestKey) : null,
            newestCursor: upper ? encodeHistoryBoundary(threadId, upper) : null,
            hasOlder: Boolean(visibleLegacyNeighbor(db, threadId, lookahead, 'before')),
            hasNewer: Boolean(upper),
            turnCount: new Set(messages.map((message) => message.turnId).filter(Boolean)).size
        }
    }
}

// Retrieve the original bytes for cursor keys. Text projections can truncate
// at NUL or silently substitute a different ID for malformed UTF-8.
const HISTORY_BOUNDARY_COLUMNS = `CAST(id AS BLOB), ${HISTORY_SEQUENCE}, CAST(created_at AS BLOB),
    typeof(id) = 'text' AND typeof(created_at) = 'text'`

function tryHistoryBoundaryKey(row: SqlValue[]): HistoryBoundary | null {
    const [idBytes, sequence, timeBytes, textKeys] = row
    if (!textKeys || !(idBytes instanceof Uint8Array) || !(timeBytes instanceof Uint8Array)) return null
    let id: string
    let createdAt: string
    try {
        id = historyKeyDecoder.decode(idBytes)
        createdAt = historyKeyDecoder.decode(timeBytes)
    } catch {
        return null
    }
    if (!id || id.includes('\0')) return null
    // SQLite orders UTF-8 bytes, JS compares UTF-16 code units. Only compare
    // ordinary ASCII keys in JS, even when a Unicode key round-trips intact.
    const exact = (sequence === null || (typeof sequence === 'number' && Math.abs(sequence) <= Number.MAX_SAFE_INTEGER))
        && createdAt.length > 0 && !/[^ -~]/.test(createdAt) && !/[^ -~]/.test(id)
    return {
        id,
        timelineSequence: typeof sequence === 'number' ? sequence : null,
        createdAt: createdAt || new Date(0).toISOString(),
        kindRank: ASSISTANT_TIMELINE_KIND_RANK.message,
        ...(exact ? {} : { storedMessageOrder: true })
    }
}

function historyBoundaryKey(row: SqlValue[]): HistoryBoundary {
    const key = tryHistoryBoundaryKey(row)
    if (!key) throw new Error(STALE_HISTORY_CURSOR)
    return key
}

// A malformed lookahead cannot invalidate a nearer, readable page. Stop at
// that boundary, never skip over it or bind a lossy version of its ID.
function readableHistoryPrefix(threadId: string, rows: SqlValue[][], mixedKinds = false): HistoryBoundary[] {
    const keys: HistoryBoundary[] = []
    for (const row of rows) {
        const key = tryHistoryBoundaryKey(row)
        if (!key) break
        if (mixedKinds) key.kindRank = toNumber(row[4])
        // Avoid serializing ordinary keys. Even fully JSON-escaped, 400
        // characters plus the fixed fields fit in the shared cursor limit.
        if (threadId.length + key.id.length + key.createdAt.length > 400
            && encodeAssistantHistoryCursor(threadId, key).length > 4_096) break
        keys.push(key)
    }
    if (rows.length && !keys.length) throw new Error(STALE_HISTORY_CURSOR)
    return keys
}

// Steering bubbles share a canonical turn with their original prompt. Page
// whole tasks so reopening cannot strand the reader at a later correction.
const USER_TURN_BOUNDARY_SQL = `(turn_id IS NULL OR turn_id = '' OR NOT EXISTS (
    SELECT 1 FROM assistant_messages AS original
    WHERE original.thread_id = assistant_messages.thread_id AND original.role = 'user'
      AND original.turn_id = assistant_messages.turn_id
      AND (original.created_at, COALESCE(original.timeline_sequence, -1), original.id)
          < (assistant_messages.created_at, COALESCE(assistant_messages.timeline_sequence, -1), assistant_messages.id)
))`

function readForwardAssistantHistoryPage(
    db: SqlDatabase,
    threadId: string,
    lower: HistoryBoundary,
    turnLimit: number,
    maxRecords: number,
    maxCharacters: number,
    checkedFirstTurn?: { upper: AssistantTimelineOrderKey | null; records: number; characters: number }
): AssistantHistoryPage {
    const start = historyTuple(threadId, lower)
    const boundaryRows = db.exec(`SELECT ${HISTORY_BOUNDARY_COLUMNS} FROM assistant_messages WHERE thread_id = ? AND role = 'user' AND ${USER_TURN_BOUNDARY_SQL} AND (created_at, COALESCE(timeline_sequence, -1), 0, id) >= ${start.sql} ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC LIMIT ?`, [threadId, ...start.params, turnLimit + 1])[0]?.values || []
    const boundaries = readableHistoryPrefix(threadId, boundaryRows)
    const damagedLookahead = boundaries.length < boundaryRows.length
    let legacySuffix = false
    let continuation: HistoryBoundary | null | undefined
    // The renderer may evict a task suffix at a steering bubble. Preserve that
    // inclusive cursor instead of jumping to the following task's root.
    const first = boundaries[0]
    if (!first || first.storedMessageOrder !== lower.storedMessageOrder || compareAssistantTimelineOrderKeys(lower, first) !== 0) {
        const hasSuffix = ([['assistant_messages', 'message'], ['assistant_activities', 'activity'], ['assistant_proposed_plans', 'plan']] as const).some(([table, kind]) => {
            const range = keyRangeSql(threadId, kind, lower, first ?? null)
            return Boolean(db.exec(`SELECT 1 FROM ${table} WHERE thread_id = ?${range.sql} LIMIT 1`, [threadId, ...range.params])[0]?.values?.[0])
        })
        if (hasSuffix) {
            let includeSuffix = true
            // A suffix inside a real turn stays intact. Only an unowned
            // prelude or a prompt-free import needs record-based paging.
            if (!db.exec(`SELECT 1 FROM assistant_messages WHERE thread_id = ? AND role = 'user'
                AND (created_at, COALESCE(timeline_sequence, -1), 0, id) <= ${start.sql} LIMIT 1`,
                [threadId, ...start.params]).length) {
                legacySuffix = true
                const window = readLegacyWindow(db, threadId, lower, 'from', maxRecords, maxCharacters, first ?? null)
                lower = window.anchor ?? lower
                includeSuffix = !window.hidden
                const next = window.rows[window.size]
                if (next) {
                    const edge = historyBoundaryKey(next)
                    edge.kindRank = toNumber(next[4])
                    // The next cursor is inclusive. It owns the first record
                    // we could not fit and is never a second complete turn.
                    boundaries.splice(0, boundaries.length, edge)
                    turnLimit = 1
                    const visible = visibleLegacyNeighbor(db, threadId, next, 'after')
                    // The first hidden row remains a safe inclusive cursor
                    // when the key beyond it is damaged or too large.
                    if (!visible) continuation = null
                    else if (visible !== next) {
                        const key = tryHistoryBoundaryKey(visible)
                        if (key) {
                            key.kindRank = toNumber(visible[4])
                            if (encodeAssistantHistoryCursor(threadId, key).length <= 4_096) continuation = key
                        }
                    }
                }
            }
            if (includeSuffix) boundaries.unshift(lower)
        }
    }
    if (boundaries.length === 0) {
        return {
            threadId,
            messages: [],
            activities: [],
            proposedPlans: [],
            pageInfo: {
                oldestCursor: encodeHistoryBoundary(threadId, lower),
                newestCursor: null,
                hasOlder: hasRecordBefore(db, threadId, lower),
                hasNewer: false,
                turnCount: 0
            }
        }
    }

    const pageLower = boundaries[0]!
    let selectedTurnCount = 1
    // A forward page needs the next prompt's inclusive key. Keep the last
    // readable key as the continuation rather than crossing a damaged one.
    const availableTurns = Math.min(turnLimit, boundaries.length - (damagedLookahead ? 1 : 0))
    if (!availableTurns) throw new Error(STALE_HISTORY_CURSOR)
    // Charge adjacent ranges once. Reuse a search preflight only if its next
    // boundary is still current. Ordinary paging keeps its first turn whole.
    // Recheck the complete prefix when a normalized key cannot establish equality.
    const incremental = !boundaries.some(key => key.storedMessageOrder)
    const checked = incremental && checkedFirstTurn?.upper && boundaries[1]
        && compareAssistantTimelineOrderKeys(checkedFirstTurn.upper, boundaries[1]) === 0 ? checkedFirstTurn : null
    const used = checked ?? { records: 0, characters: 0 }
    let probeLower = checked?.upper ?? pageLower
    for (let count = 2; count <= availableTurns; count += 1) {
        const candidateUpper = boundaries[count] ?? null
        if (historyRangeExceedsBudget(db, threadId, probeLower, candidateUpper, maxRecords, maxCharacters, incremental ? used : undefined)) break
        selectedTurnCount = count
        if (!candidateUpper) break
        if (incremental) probeLower = candidateUpper
    }
    const pageUpper = boundaries[selectedTurnCount] ?? null
    const nextCursor = continuation === undefined ? pageUpper : continuation
    const messages = readMessages(db, threadId, pageLower, pageUpper)
    return {
        threadId,
        messages: legacySuffix ? omitSupersededDrafts(db, threadId, messages) : messages,
        activities: readActivities(db, threadId, pageLower, pageUpper),
        proposedPlans: readPlans(db, threadId, pageLower, pageUpper),
        pageInfo: {
            oldestCursor: encodeHistoryBoundary(threadId, pageLower),
            newestCursor: nextCursor ? encodeHistoryBoundary(threadId, nextCursor) : null,
            hasOlder: hasRecordBefore(db, threadId, pageLower),
            hasNewer: Boolean(nextCursor),
            turnCount: selectedTurnCount
        }
    }
}

export function readAssistantHistoryPage(db: SqlDatabase, input: AssistantGetHistoryPageInput): AssistantHistoryPage {
    // SQL.js executes synchronously within the persistence queue. Read rows and
    // their event watermark together so the renderer can replay only later work.
    return {
        ...readAssistantHistoryPageRows(db, input),
        snapshotSequence: Number(readAssistantMetaValue(db, 'snapshotSequence') || 0)
    }
}

// The first turn is always kept, even when it alone exceeds the budget.
function lastAffordableHistoryBoundary(
    db: SqlDatabase, threadId: string, keys: HistoryBoundary[], upper: AssistantTimelineOrderKey | null,
    maxRecords: number, maxCharacters: number
): number {
    if (keys.length < 2) return 0
    // Most opens fit all three turns. Check just their costs, avoiding the
    // extra sort and copying ids and timestamps out of SQL.js for each row.
    const probeRanges = () => {
        for (let index = keys.length - 1; index > 0; index--) {
            if (!historyRangeExceedsBudget(db, threadId, keys[index]!, upper, maxRecords, maxCharacters)) return index
        }
        return 0
    }
    if (keys.length <= INITIAL_ASSISTANT_HISTORY_TURN_LIMIT || keys.some(key => key.storedMessageOrder)) return probeRanges()
    // For deeper reads, walk one ordered prefix per table with a sentinel.
    const sources = HISTORY_COST_COLUMNS.map(([table, kind, cost]) => {
        const range = keyRangeSql(threadId, kind, keys[keys.length - 1]!, upper)
        const rows = db.exec(`SELECT ${HISTORY_BOUNDARY_COLUMNS}, ${cost}
            FROM ${table} WHERE thread_id = ?${range.sql}
            ORDER BY created_at DESC, COALESCE(timeline_sequence, -1) DESC, id DESC LIMIT ?`,
            [threadId, ...range.params, maxRecords + 1])[0]?.values || []
        return { rows, kindRank: ASSISTANT_TIMELINE_KIND_RANK[kind], offset: 0 }
    })
    // When the entire bounded range fits, no individual cost row has to
    // become a decoded cursor. Preserve the exact fallback for partial pages.
    if (sources.reduce((count, source) => count + source.rows.length, 0) <= maxRecords) {
        let total = 0
        for (const source of sources) for (const row of source.rows) total += toNumber(row[4])
        if (total <= maxCharacters) return keys.length - 1
    }
    let records = 0
    let characters = 0
    for (const [index, key] of keys.entries()) {
        for (const source of sources) {
            while (source.offset < source.rows.length) {
                const row = source.rows[source.offset]!
                const rowKey = tryHistoryBoundaryKey(row)
                // SQL can still charge a malformed row's full cost without
                // decoding its ID, even when it lies outside the chosen page.
                if (!rowKey || rowKey.storedMessageOrder) return probeRanges()
                rowKey.kindRank = source.kindRank
                if (compareAssistantTimelineOrderKeys(rowKey, key) < 0) break
                source.offset++
                records++
                characters += toNumber(row[4])
                if (records > maxRecords || characters > maxCharacters) return Math.max(0, index - 1)
            }
        }
    }
    return keys.length - 1
}

function readAssistantHistoryPageRows(db: SqlDatabase, input: AssistantGetHistoryPageInput): AssistantHistoryPage {
    const threadId = String(input.threadId || '').trim()
    if (!threadId) throw new Error('Assistant thread id is required.')
    if (!db.exec('SELECT 1 FROM assistant_threads WHERE id = ? LIMIT 1', [threadId])[0]?.values?.[0]) {
        throw new Error('Assistant thread not found.')
    }

    if (input.before && input.after) throw new Error('Assistant history accepts either a before or after cursor, not both.')
    const upper = decodeAssistantHistoryCursor(threadId, input.before)
    const forwardLower = decodeAssistantHistoryCursor(threadId, input.after)
    const anchor: HistoryBoundary | null = upper ?? forwardLower
    if (anchor && (!anchor.id || anchor.id.includes('\0'))) throw new Error(STALE_HISTORY_CURSOR)
    // A damaged key needs the stored row for its exact ordering. Once that
    // row is gone, a null SQL tuple would incorrectly report an empty page.
    const anchorTable = anchor && storedHistoryTable(anchor)
    if (anchor && anchorTable && !db.exec(
        `SELECT 1 FROM ${anchorTable} WHERE thread_id = ? AND id = ? LIMIT 1`, [threadId, anchor.id]
    )[0]?.values[0]) {
        throw new Error(STALE_HISTORY_CURSOR)
    }
    if (forwardLower) {
        return readForwardAssistantHistoryPage(
            db,
            threadId,
            forwardLower,
            clampTurnLimit(input.turnLimit, OLDER_ASSISTANT_HISTORY_TURN_LIMIT),
            ASSISTANT_HISTORY_PAGE_MAX_RECORDS,
            ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS
        )
    }
    return readReverseHistoryPage(db, threadId, upper, input.turnLimit)
}

function readReverseHistoryPage(
    db: SqlDatabase, threadId: string, upper: HistoryBoundary | null, requestedTurns?: number
): AssistantHistoryPage {
    const maxRecords = upper ? ASSISTANT_HISTORY_PAGE_MAX_RECORDS : INITIAL_ASSISTANT_HISTORY_PAGE_MAX_RECORDS
    const maxCharacters = upper ? ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS : INITIAL_ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS
    const turnLimit = clampTurnLimit(requestedTurns, upper ? OLDER_ASSISTANT_HISTORY_TURN_LIMIT : INITIAL_ASSISTANT_HISTORY_TURN_LIMIT)
    const end = upper ? historyTuple(threadId, upper) : null
    const beforeClause = end ? ` AND (created_at, COALESCE(timeline_sequence, -1), 0, COALESCE(id, '')) < ${end.sql}` : ''
    const boundaryRows = db.exec(`SELECT ${HISTORY_BOUNDARY_COLUMNS} FROM assistant_messages WHERE thread_id = ? AND role = 'user' AND ${USER_TURN_BOUNDARY_SQL}${beforeClause} ORDER BY created_at DESC, COALESCE(timeline_sequence, -1) DESC, id DESC LIMIT ?`, [threadId, ...(end?.params ?? []), turnLimit])[0]?.values || []

    if (boundaryRows.length === 0) return readLegacyFallbackPage(db, threadId, upper, turnLimit)

    const keys = readableHistoryPrefix(threadId, boundaryRows)
    const selectedBoundaryIndex = lastAffordableHistoryBoundary(db, threadId, keys, upper, maxRecords, maxCharacters)
    const selectedTurnCount = selectedBoundaryIndex + 1
    const lower = keys[selectedBoundaryIndex]!
    return {
        threadId,
        messages: readMessages(db, threadId, lower, upper),
        activities: readActivities(db, threadId, lower, upper),
        proposedPlans: readPlans(db, threadId, lower, upper),
        pageInfo: {
            oldestCursor: encodeHistoryBoundary(threadId, lower),
            newestCursor: upper ? encodeHistoryBoundary(threadId, upper) : null,
            hasOlder: hasRecordBefore(db, threadId, lower),
            hasNewer: Boolean(upper),
            turnCount: selectedTurnCount
        }
    }
}

function nextHistoryBoundary(db: SqlDatabase, threadId: string, key: HistoryBoundary): HistoryBoundary | null {
    const rows = mixedBoundaryRows(db, threadId, key, 'after', 1)
    return readableHistoryPrefix(threadId, rows, true)[0] ?? null
}

function anchorPageFits(page: AssistantHistoryPage): boolean {
    return page.messages.length + page.activities.length + page.proposedPlans.length <= ASSISTANT_HISTORY_PAGE_MAX_RECORDS
        && JSON.stringify(page).length <= ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS
}

function constrainAssistantHistoryAnchorPage(
    db: SqlDatabase,
    threadId: string,
    target: HistoryBoundary,
    page?: AssistantHistoryPage,
    knownSuccessor?: HistoryBoundary | null
): AssistantHistoryPage {
    const receipt = target.kindRank === ASSISTANT_TIMELINE_KIND_RANK.activity
    const targetId = logicalTimelineId(threadId, target.id)
    const activity = receipt ? page?.activities.find(item => item.id === targetId) : null
    if (page && (!receipt || activity) && anchorPageFits(page)) return page

    // A compact page contains one record. Its cursors must not skip the rest
    // of the turn or later turns that only fit before JSON serialization.
    const message = receipt ? null : page
        ? page.messages.find(item => item.id === targetId)
        : readMessageById(db, threadId, targetId)
    const exactActivity = receipt ? activity ?? readAssistantActivity(db, threadId, targetId) : null
    const missing = receipt ? 'Assistant thread message was not found.' : 'Assistant search message was not found.'
    if (!message && !exactActivity) throw new Error(missing)
    const upper = knownSuccessor === undefined ? nextHistoryBoundary(db, threadId, target) : knownSuccessor
    const compact: AssistantHistoryPage = {
        threadId,
        ...(page?.snapshotSequence === undefined ? {} : { snapshotSequence: page.snapshotSequence }),
        messages: message ? [message] : [],
        activities: exactActivity ? [exactActivity] : [],
        proposedPlans: [],
        pageInfo: {
            oldestCursor: encodeHistoryBoundary(threadId, target),
            newestCursor: upper ? encodeHistoryBoundary(threadId, upper) : null,
            hasOlder: hasRecordBefore(db, threadId, target),
            hasNewer: Boolean(upper),
            turnCount: 1
        }
    }
    if (!anchorPageFits(compact)) throw new Error(missing)
    return compact
}

export function readAssistantHistoryAroundMessage(
    db: SqlDatabase,
    input: AssistantGetHistoryAroundMessageInput
): AssistantHistoryAroundMessageResult {
    const threadId = String(input.threadId || '').trim()
    const requestedMessageId = String(input.messageId || '').trim()
    if (!threadId || !requestedMessageId) throw new Error('Assistant thread and message ids are required.')
    if (requestedMessageId.startsWith('zyra-thread-message:')) {
        const row = db.exec(`SELECT ${HISTORY_BOUNDARY_COLUMNS}, (SELECT value FROM assistant_meta WHERE key = 'snapshotSequence')
            FROM assistant_activities WHERE thread_id = ? AND id IN (?, ?) AND kind = 'thread-message' LIMIT 1`, [threadId, ...timelineKeys(threadId, requestedMessageId)])[0]?.values?.[0]
        if (!row) throw new Error('Assistant thread message was not found.')
        const target = historyBoundaryKey(row)
        target.kindRank = ASSISTANT_TIMELINE_KIND_RANK.activity
        const upper = nextHistoryBoundary(db, threadId, target)
        // This boundary was just read from the same database. Avoid a cursor
        // encode/decode cycle and repeated validation of an external request.
        const page = readReverseHistoryPage(db, threadId, upper, input.turnLimit)
        page.snapshotSequence = Number(typeof row[4] === 'string' ? row[4] : 0)
        return { messageId: requestedMessageId, page: constrainAssistantHistoryAnchorPage(db, threadId, target, page, upper) }
    }
    const canonicalMessageId = normalizeAssistantMessageReferenceId(requestedMessageId) || requestedMessageId
    const targetRow = db.exec(`
        SELECT ${HISTORY_BOUNDARY_COLUMNS}
        FROM assistant_messages
        WHERE thread_id = ? AND id IN (?, ?, ?, ?) AND streaming = 0
          AND ${HISTORY_MESSAGE_COST} <= ${ASSISTANT_CHAT_SEARCH_MAX_INDEXED_MESSAGE_CHARACTERS}
          AND (
            role = 'user'
            OR (
              role = 'assistant'
              AND EXISTS (
                SELECT 1 FROM assistant_turns AS turns
                WHERE turns.thread_id = assistant_messages.thread_id
                  AND turns.assistant_message_id = assistant_messages.id
              )
            )
          )
        ORDER BY CASE WHEN id IN (?, ?) THEN 0 ELSE 1 END
        LIMIT 1
    `, [threadId, ...timelineKeys(threadId, canonicalMessageId), ...timelineKeys(threadId, requestedMessageId),
        ...timelineKeys(threadId, canonicalMessageId)])[0]?.values?.[0]
    if (!targetRow) throw new Error('Assistant search message was not found.')
    const targetKey = historyBoundaryKey(targetRow)
    const messageId = logicalTimelineId(threadId, targetKey.id)
    const target = historyTuple(threadId, targetKey)
    const boundaryRow = db.exec(`
        SELECT ${HISTORY_BOUNDARY_COLUMNS}
        FROM assistant_messages
        WHERE thread_id = ?
          AND role = 'user'
          AND ${USER_TURN_BOUNDARY_SQL}
          AND (created_at, COALESCE(timeline_sequence, -1), 0, COALESCE(id, '')) <= ${target.sql}
        ORDER BY created_at DESC, COALESCE(timeline_sequence, -1) DESC, id DESC
        LIMIT 1
    `, [threadId, ...target.params])[0]?.values?.[0]
    const turnLimit = clampTurnLimit(input.turnLimit, 4)
    if (boundaryRow) {
        const lower = historyBoundaryKey(boundaryRow)
        const start = historyTuple(threadId, lower)
        const nextBoundaryRow = db.exec(`
            SELECT ${HISTORY_BOUNDARY_COLUMNS}
            FROM assistant_messages
            WHERE thread_id = ?
              AND role = 'user'
              AND ${USER_TURN_BOUNDARY_SQL}
              AND (created_at, COALESCE(timeline_sequence, -1), 0, id) > ${start.sql}
            ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC
            LIMIT 1
        `, [threadId, ...start.params])[0]?.values?.[0]
        const firstUpper = nextBoundaryRow ? historyBoundaryKey(nextBoundaryRow) : null
        const checkedFirstTurn = { upper: firstUpper, records: 0, characters: 0 }
        if (historyRangeExceedsBudget(
            db,
            threadId,
            lower,
            firstUpper,
            ASSISTANT_HISTORY_PAGE_MAX_RECORDS,
            ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS,
            checkedFirstTurn
        )) {
            return { messageId, page: constrainAssistantHistoryAnchorPage(db, threadId, targetKey) }
        }
        const page = readForwardAssistantHistoryPage(
            db,
            threadId,
            lower,
            turnLimit,
            ASSISTANT_HISTORY_PAGE_MAX_RECORDS,
            ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS,
            checkedFirstTurn
        )
        return {
            messageId,
            page: constrainAssistantHistoryAnchorPage(db, threadId, targetKey, page)
        }
    }

    const nextBoundaryRow = db.exec(`
        SELECT ${HISTORY_BOUNDARY_COLUMNS}
        FROM assistant_messages
        WHERE thread_id = ?
          AND role = 'user'
          AND ${USER_TURN_BOUNDARY_SQL}
          AND (created_at, COALESCE(timeline_sequence, -1), 0, id) > ${target.sql}
        ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC
        LIMIT 1
    `, [threadId, ...target.params])[0]?.values?.[0]
    const upper = nextBoundaryRow ? historyBoundaryKey(nextBoundaryRow) : null
    if (historyRangeExceedsBudget(
        db,
        threadId,
        targetKey,
        upper,
        ASSISTANT_HISTORY_PAGE_MAX_RECORDS,
        ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS
    )) {
        return { messageId, page: constrainAssistantHistoryAnchorPage(db, threadId, targetKey) }
    }
    const page: AssistantHistoryPage = {
        threadId,
        messages: readMessages(db, threadId, targetKey, upper),
        activities: readActivities(db, threadId, targetKey, upper),
        proposedPlans: readPlans(db, threadId, targetKey, upper),
        pageInfo: {
            oldestCursor: encodeHistoryBoundary(threadId, targetKey),
            newestCursor: upper ? encodeHistoryBoundary(threadId, upper) : null,
            hasOlder: hasRecordBefore(db, threadId, targetKey),
            hasNewer: Boolean(upper),
            turnCount: 1
        }
    }
    return { messageId, page: constrainAssistantHistoryAnchorPage(db, threadId, targetKey, page) }
}

function readPendingApprovals(db: SqlDatabase, threadId: string): AssistantPendingApproval[] {
    const rows = db.exec(`SELECT id, request_id, request_type, title, detail, command, paths_json, status, decision, turn_id, created_at, resolved_at FROM assistant_pending_approvals WHERE thread_id = ? ORDER BY created_at ASC, id ASC`, [threadId])[0]?.values || []
    return rows.map((row) => ({
        id: String(row[0] || ''), requestId: String(row[1] || ''), requestType: String(row[2] || 'command') as AssistantPendingApproval['requestType'],
        title: toNullableString(row[3]) || undefined, detail: toNullableString(row[4]) || undefined, command: toNullableString(row[5]) || undefined,
        ...decodeApprovalScope(parseJson<unknown>(row[6], undefined)), status: String(row[7] || 'pending') as AssistantPendingApproval['status'],
        decision: toNullableString(row[8]) as AssistantPendingApproval['decision'], turnId: toNullableString(row[9]), createdAt: String(row[10] || new Date(0).toISOString()), resolvedAt: toNullableString(row[11])
    }))
}

function readPendingUserInputs(db: SqlDatabase, threadId: string): AssistantPendingUserInput[] {
    const rows = db.exec(`SELECT id, request_id, questions_json, status, answers_json, response_message_id, turn_id, created_at, resolved_at, input_mode FROM assistant_pending_user_inputs WHERE thread_id = ? ORDER BY created_at ASC, id ASC`, [threadId])[0]?.values || []
    return rows.map((row) => ({
        mode: row[9] === 'async' ? 'async' : 'blocking',
        id: String(row[0] || ''), requestId: String(row[1] || ''), questions: parseJson(row[2], []), status: String(row[3] || 'pending') as AssistantPendingUserInput['status'],
        answers: parseJson<Record<string, string | string[]> | null>(row[4], null), responseMessageId: toNullableString(row[5]), turnId: toNullableString(row[6]), createdAt: String(row[7] || new Date(0).toISOString()), resolvedAt: toNullableString(row[8])
    }))
}

const REVIEW_INDEX_PREVIEW_LIMIT = 900

type MutableReviewIndexTurn = {
    id: string
    state: 'running' | 'completed' | 'interrupted' | 'error'
    requestedAt: string
    updatedAt: string
    assistantMessageId: string | null
    prompt: AssistantReviewMessagePreview | null
    response: AssistantReviewMessagePreview | null
    changes: AssistantReviewChangeIndexEntry[]
}

function reconcileDuplicateReviewLedgerTurns(turnsById: Map<string, MutableReviewIndexTurn>): void {
    const turnsByAssistantMessageId = new Map<string, MutableReviewIndexTurn[]>()
    for (const turn of turnsById.values()) {
        if (!turn.assistantMessageId) continue
        const matches = turnsByAssistantMessageId.get(turn.assistantMessageId) || []
        matches.push(turn)
        turnsByAssistantMessageId.set(turn.assistantMessageId, matches)
    }

    const evidenceScore = (turn: MutableReviewIndexTurn): number => (
        (turn.prompt ? 4 : 0)
        + (turn.response ? 2 : 0)
        + (turn.changes.length > 0 ? 1 : 0)
    )
    for (const duplicates of turnsByAssistantMessageId.values()) {
        if (duplicates.length < 2) continue
        const ordered = duplicates.slice().sort((left, right) => (
            evidenceScore(right) - evidenceScore(left)
            || left.requestedAt.localeCompare(right.requestedAt)
            || left.id.localeCompare(right.id)
        ))
        const keeper = ordered[0]!
        for (const duplicate of ordered.slice(1)) {
            if (!keeper.prompt && duplicate.prompt) keeper.prompt = duplicate.prompt
            if (!keeper.response || (duplicate.response && keeper.response.createdAt < duplicate.response.createdAt)) {
                keeper.response = duplicate.response || keeper.response
            }
            const knownChangeIds = new Set(keeper.changes.map((change) => `${change.activityId}:${change.filePath}`))
            keeper.changes.push(...duplicate.changes.filter((change) => !knownChangeIds.has(`${change.activityId}:${change.filePath}`)))
            keeper.updatedAt = laterTimestamp(keeper.updatedAt, duplicate.updatedAt)
            turnsById.delete(duplicate.id)
        }
    }
}

function buildReviewMessagePreview(message: AssistantMessage): AssistantReviewMessagePreview {
    const truncated = message.text.length > REVIEW_INDEX_PREVIEW_LIMIT
    return {
        id: message.id,
        text: truncated ? `${message.text.slice(0, REVIEW_INDEX_PREVIEW_LIMIT).trimEnd()}…` : message.text,
        truncated,
        createdAt: message.createdAt,
        updatedAt: message.updatedAt
    }
}

function laterTimestamp(left: string, right: string): string {
    return left.localeCompare(right) >= 0 ? left : right
}

function readReviewFileChanges(activity: AssistantActivity, turnId: string): AssistantReviewChangeIndexEntry[] {
    const payload = activity.payload || {}
    const normalized = normalizeFileChangePayload(payload, {
        provider: payload.provider === 'pi' ? 'pi' : 'codex',
        startedAt: activity.createdAt,
        status: 'completed'
    })
    if (normalized.status === 'failed') return []
    const status: AssistantReviewChangeIndexEntry['status'] = normalized.status === 'running' ? 'running' : 'completed'

    const pathEntries = normalized.changes.length > 0
        ? normalized.changes.map((change) => ({
            path: change.path,
            previousPath: change.previousPath,
            changeKind: change.kind,
            isNew: change.isNew,
            ...getFileChangePatchStats(change.diff)
        }))
        : normalized.paths.map((path) => ({
            path,
            previousPath: undefined,
            changeKind: undefined,
            isNew: normalized.createdPaths.some((createdPath) => normalizeFileChangePath(createdPath) === normalizeFileChangePath(path)),
            additions: 0,
            deletions: 0
        }))
    if (pathEntries.length === 0) return []

    const knownAdditions = pathEntries.reduce((sum, entry) => sum + entry.additions, 0)
    const knownDeletions = pathEntries.reduce((sum, entry) => sum + entry.deletions, 0)
    pathEntries[0]!.additions += Math.max(0, (normalized.additions || 0) - knownAdditions)
    pathEntries[0]!.deletions += Math.max(0, (normalized.deletions || 0) - knownDeletions)

    return pathEntries.flatMap((entry) => {
        const filePath = normalizeFileChangePath(entry.path)
        if (!filePath) return []
        return [{
            activityId: activity.id,
            turnId,
            filePath,
            previousPath: entry.previousPath ? normalizeFileChangePath(entry.previousPath) : undefined,
            changeKind: entry.changeKind,
            isNew: entry.isNew,
            additions: entry.additions,
            deletions: entry.deletions,
            status,
            authoritative: normalized.authoritative,
            truncated: normalized.truncated,
            unavailableReason: normalized.diffUnavailableReason,
            createdAt: activity.createdAt
        }]
    })
}

// Review reads sparse turn summaries and direct lookups independently from
// the paged transcript. Keep every key and body exact on both SQLite drivers.
const reviewMessageColumns = [
    messageBytesSql('id'), 'role', messageBytesSql('text'), messageBytesSql('turn_id'), messageStreamingSql,
    'timeline_sequence', 'created_at', 'updated_at', 'provider_item_id', 'modality', 'phase'
].join(', ')

function decodeReviewReference(value: SqlValue): string | null {
    return value === null ? null : decodeMessageBytes(value)
}

function mapReviewMessage(row: SqlValue[], threadId: string): AssistantMessage {
    const values = row.slice()
    values[0] = decodeMessageBytes(row[0])
    values[2] = decodeMessageBytes(row[2])
    values[3] = decodeReviewReference(row[3])
    return mapMessage(values, threadId)
}

export function readAssistantReviewIndex(db: SqlDatabase, threadId: string): AssistantReviewIndex {
    const normalizedThreadId = String(threadId || '').trim()
    if (!normalizedThreadId) throw new Error('Assistant thread id is required.')
    const threadRow = db.exec('SELECT source, agent_nickname, agent_role FROM assistant_threads WHERE id = ? LIMIT 1', [normalizedThreadId])[0]?.values?.[0]
    if (!threadRow) throw new Error('Assistant thread not found.')
    const agentLabel = toNullableString(threadRow[1])
        || toNullableString(threadRow[2])
        || (String(threadRow[0] || 'root') === 'subagent' ? 'Subagent' : 'Agent')

    const persistedTurnRows = db.exec(`
        SELECT ${messageBytesSql('id')}, state, requested_at, updated_at, completed_at, ${messageBytesSql('assistant_message_id')}
        FROM assistant_turns
        WHERE thread_id = ?
        ORDER BY requested_at ASC, id ASC
    `, [normalizedThreadId])[0]?.values || []
    const turnsById = new Map<string, MutableReviewIndexTurn>()
    const persistedTurns = persistedTurnRows.map((row) => {
        const id = decodeReviewReference(row[0]) || ''
        const requestedAt = String(row[2] || new Date(0).toISOString())
        const turn: MutableReviewIndexTurn = {
            id,
            state: String(row[1] || 'completed') as MutableReviewIndexTurn['state'],
            requestedAt,
            updatedAt: String(row[3] || requestedAt),
            assistantMessageId: logicalTimelineId(normalizedThreadId, decodeReviewReference(row[5]) || '') || null,
            prompt: null,
            response: null,
            changes: []
        }
        if (id) turnsById.set(id, turn)
        return {
            id,
            requestedAt,
            completedAt: toNullableString(row[4])
        }
    }).filter((turn) => Boolean(turn.id))

    const ensureTurn = (id: string, createdAt: string): MutableReviewIndexTurn => {
        const existing = turnsById.get(id)
        if (existing) return existing
        const turn: MutableReviewIndexTurn = {
            id,
            state: 'completed',
            requestedAt: createdAt,
            updatedAt: createdAt,
            assistantMessageId: null,
            prompt: null,
            response: null,
            changes: []
        }
        turnsById.set(id, turn)
        return turn
    }

    const userRows = db.exec(`
        SELECT ${reviewMessageColumns}
        FROM assistant_messages
        WHERE thread_id = ? AND role = 'user'
        ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC
    `, [normalizedThreadId])[0]?.values || []
    const users = reconcileAssistantReviewUsers(db, normalizedThreadId, userRows.map(row => mapReviewMessage(row, normalizedThreadId)))
    const { resolvedTurnIdByMessageId, turnIdAliases } = reconcileAssistantUserTurnIds(users, persistedTurns)

    for (const user of users) {
        const resolvedTurnId = resolvedTurnIdByMessageId.get(user.id) || user.turnId || `message:${user.id}`
        const turn = ensureTurn(resolvedTurnId, user.createdAt)
        if (!turn.prompt) turn.prompt = buildReviewMessagePreview(user)
        turn.updatedAt = laterTimestamp(turn.updatedAt, user.updatedAt)
    }

    const responseRows = db.exec(`
        WITH ranked_responses AS (
            SELECT id, role, text, turn_id, streaming, timeline_sequence, created_at, updated_at, provider_item_id, modality, phase,
                ROW_NUMBER() OVER (
                    PARTITION BY turn_id
                    ORDER BY created_at DESC, COALESCE(timeline_sequence, -1) DESC, id DESC
                ) AS response_rank
            FROM assistant_messages
            WHERE thread_id = ? AND role = 'assistant' AND turn_id IS NOT NULL
        )
        SELECT ${reviewMessageColumns}
        FROM ranked_responses
        WHERE response_rank = 1
    `, [normalizedThreadId])[0]?.values || []
    const nullTurnResponses = (db.exec(`
        SELECT ${reviewMessageColumns}
        FROM assistant_messages
        WHERE thread_id = ? AND role = 'assistant' AND turn_id IS NULL
        ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC
    `, [normalizedThreadId])[0]?.values || []).map(row => mapReviewMessage(row, normalizedThreadId))
    const resolveTimelineTurnId = (createdAt: string): string | null => {
        for (let index = users.length - 1; index >= 0; index -= 1) {
            const user = users[index]
            if (user && user.createdAt <= createdAt) return resolvedTurnIdByMessageId.get(user.id) || null
        }
        return null
    }

    for (const response of reconcileAssistantReviewResponses(users, [...responseRows.map(row => mapReviewMessage(row, normalizedThreadId)), ...nullTurnResponses])) {
        const sourceTurnId = resolveAssistantTurnIdAlias(response.turnId, turnIdAliases)
        const sourceTurnAlreadyKnown = Boolean(sourceTurnId && turnsById.has(sourceTurnId))
        const persistedTurn = sourceTurnAlreadyKnown
            ? null
            : findAssistantPersistedTurnAt(persistedTurns, response.createdAt)
        const timelineTurnId = resolveTimelineTurnId(response.createdAt)
        const resolvedTurnId = sourceTurnAlreadyKnown
            ? sourceTurnId
            : sourceTurnId
                ? persistedTurn?.id || timelineTurnId || sourceTurnId
                : timelineTurnId || persistedTurn?.id
        if (!resolvedTurnId) continue
        const turn = ensureTurn(resolvedTurnId, response.createdAt)
        if (!turn.response || turn.response.createdAt <= response.createdAt) {
            turn.response = buildReviewMessagePreview(response)
        }
        turn.updatedAt = laterTimestamp(turn.updatedAt, response.updatedAt)
    }

    const fileActivities = (db.exec(`
        SELECT id, kind, tone, summary, detail, turn_id, ${assistantActivityTerminalOutcomeColumn()}, timeline_sequence, created_at, ${assistantActivityPayloadColumns()}
        FROM assistant_activities
        WHERE thread_id = ? AND kind = 'file-change'
        ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC
    `, [normalizedThreadId])[0]?.values || []).map(row => mapActivity(row, normalizedThreadId))
    for (const activity of fileActivities) {
        const sourceTurnId = resolveAssistantTurnIdAlias(activity.turnId, turnIdAliases)
        const sourceTurnAlreadyKnown = Boolean(sourceTurnId && turnsById.has(sourceTurnId))
        const persistedTurn = sourceTurnAlreadyKnown
            ? null
            : findAssistantPersistedTurnAt(persistedTurns, activity.createdAt)
        const timelineTurnId = resolveTimelineTurnId(activity.createdAt)
        const resolvedTurnId = sourceTurnAlreadyKnown
            ? sourceTurnId
            : sourceTurnId
                ? persistedTurn?.id || timelineTurnId || sourceTurnId
                : timelineTurnId || persistedTurn?.id
        if (!resolvedTurnId) continue
        const turn = ensureTurn(resolvedTurnId, activity.createdAt)
        turn.changes.push(...readReviewFileChanges(activity, resolvedTurnId))
        turn.updatedAt = laterTimestamp(turn.updatedAt, activity.createdAt)
    }

    reconcileDuplicateReviewLedgerTurns(turnsById)
    const chronological = [...turnsById.values()]
        .sort((left, right) => left.requestedAt.localeCompare(right.requestedAt) || left.id.localeCompare(right.id))
    const turns = chronological.map((turn, index) => ({
        id: turn.id,
        number: index + 1,
        state: turn.state,
        prompt: turn.prompt,
        response: turn.response,
        agentLabel,
        requestedAt: turn.requestedAt,
        updatedAt: turn.updatedAt,
        changes: turn.changes
    })).reverse()

    return { threadId: normalizedThreadId, totalTurns: turns.length, turns }
}

export function searchAssistantTurns(db: SqlDatabase, threadId: string, query: string, requestedLimit?: number): AssistantSearchTurnsResult {
    const normalized = String(query || '').trim().toLowerCase()
    if (!normalized) return { threadId, turnIds: [] }
    const like = `%${normalized}%`
    const limit = Math.max(1, Math.min(200, Math.floor(requestedLimit || 100)))
    const rows = db.exec(`
        SELECT assistant_turns.id
        FROM assistant_turns
        WHERE assistant_turns.thread_id = ?
          AND (
            LOWER(assistant_turns.id) LIKE ?
            OR EXISTS (
                SELECT 1 FROM assistant_messages
                WHERE assistant_messages.thread_id = assistant_turns.thread_id
                  AND (assistant_messages.turn_id = assistant_turns.id OR (assistant_messages.role = 'user' AND assistant_messages.created_at = assistant_turns.requested_at))
                  AND LOWER(assistant_messages.text) LIKE ?
            )
            OR EXISTS (
                SELECT 1 FROM assistant_activities
                WHERE assistant_activities.thread_id = assistant_turns.thread_id
                  AND assistant_activities.turn_id = assistant_turns.id
                  AND LOWER(
                    COALESCE(assistant_activities.summary, '') || ' '
                    || COALESCE(assistant_activities.detail, '') || ' '
                    || CASE
                        WHEN LENGTH(COALESCE(assistant_activities.payload_json, '')) <= ${ASSISTANT_ACTIVITY_PAYLOAD_MAX_CHARACTERS}
                        THEN COALESCE(assistant_activities.payload_json, '')
                        ELSE ''
                    END
                  ) LIKE ?
            )
        )
        ORDER BY assistant_turns.requested_at DESC, assistant_turns.id DESC
        LIMIT ?
    `, [threadId, like, like, like, limit])[0]?.values || []
    return { threadId, turnIds: rows.map((row) => String(row[0] || '')).filter(Boolean) }
}

export function mergeAssistantSearchTurnIds(
    db: SqlDatabase,
    threadId: string,
    existingTurnIds: string[],
    activityIds: string[],
    requestedLimit?: number
): AssistantSearchTurnsResult {
    if (activityIds.length === 0) return { threadId, turnIds: existingTurnIds }
    const limit = Math.max(1, Math.min(200, Math.floor(requestedLimit || 100)))
    const turnPlaceholders = existingTurnIds.map(() => '?').join(', ')
    const keys = activityIds.flatMap(id => timelineKeys(threadId, id))
    const activityPlaceholders = keys.map(() => '?').join(', ')
    const existingCandidates = existingTurnIds.length > 0
        ? `UNION SELECT id FROM assistant_turns WHERE thread_id = ? AND id IN (${turnPlaceholders})`
        : ''
    const rows = db.exec(`
        WITH candidates(turn_id) AS (
            SELECT turn_id FROM assistant_activities
            WHERE thread_id = ? AND id IN (${activityPlaceholders}) AND turn_id IS NOT NULL
            ${existingCandidates}
        )
        SELECT turn_id
        FROM candidates
        ORDER BY COALESCE(
            (SELECT requested_at FROM assistant_turns WHERE assistant_turns.id = candidates.turn_id LIMIT 1),
            (SELECT MIN(created_at) FROM assistant_messages WHERE assistant_messages.thread_id = ? AND assistant_messages.turn_id = candidates.turn_id),
            (SELECT MIN(created_at) FROM assistant_activities WHERE assistant_activities.thread_id = ? AND assistant_activities.turn_id = candidates.turn_id),
            ''
        ) DESC, turn_id DESC
        LIMIT ?
    `, [threadId, ...keys, ...(existingTurnIds.length > 0 ? [threadId, ...existingTurnIds] : []), threadId, threadId, limit])[0]?.values || []
    return { threadId, turnIds: rows.map((row) => String(row[0] || '')).filter(Boolean) }
}

function storedReviewBoundary(db: SqlDatabase, threadId: string, message: AssistantMessage) {
    return { ...getAssistantTimelineOrderKey('message', message), id: storedTimelineId(db, 'assistant_messages', threadId, message.id) }
}

export function readAssistantTurnDetail(db: SqlDatabase, threadId: string, turnId: string): AssistantTurnDetail {
    const turnRow = db.exec('SELECT requested_at FROM assistant_turns WHERE id = ? AND thread_id = ? LIMIT 1', [turnId, threadId])[0]?.values?.[0]
    const directMessageRows = db.exec(`SELECT ${reviewMessageColumns} FROM assistant_messages WHERE thread_id = ? AND turn_id = ? ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC`, [threadId, turnId])[0]?.values || []
    const directActivityRows = db.exec(`SELECT id, kind, tone, summary, detail, turn_id, ${assistantActivityTerminalOutcomeColumn()}, timeline_sequence, created_at, ${assistantActivityPayloadColumns()} FROM assistant_activities WHERE thread_id = ? AND turn_id = ? ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC`, [threadId, turnId])[0]?.values || []
    const directPlanRows = db.exec(`SELECT id, turn_id, plan_markdown, timeline_sequence, created_at, updated_at FROM assistant_proposed_plans WHERE thread_id = ? AND turn_id = ? ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC`, [threadId, turnId])[0]?.values || []

    if (turnRow || directMessageRows.length > 0 || directActivityRows.length > 0 || directPlanRows.length > 0) {
        const requestedAt = String(turnRow?.[0] || directMessageRows[0]?.[6] || directActivityRows[0]?.[8] || directPlanRows[0]?.[4] || '')
        const messages = directMessageRows.map(row => mapReviewMessage(row, threadId))
        if (!messages.some((message) => message.role === 'user')) {
            const userRows = db.exec(`
                SELECT ${reviewMessageColumns}
                FROM assistant_messages
                WHERE thread_id = ? AND role = 'user'
                ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC
            `, [threadId])[0]?.values || []
            const users = reconcileAssistantReviewUsers(db, threadId, userRows.map(row => mapReviewMessage(row, threadId)))
            const persistedTurnRows = db.exec(`
                SELECT ${messageBytesSql('id')}, requested_at
                FROM assistant_turns
                WHERE thread_id = ?
                ORDER BY requested_at ASC, id ASC
            `, [threadId])[0]?.values || []
            const persistedTurns = persistedTurnRows.map((row) => ({ id: decodeReviewReference(row[0]) || '', requestedAt: String(row[1] || '') }))
            const reconciliation = reconcileAssistantUserTurnIds(users, persistedTurns)
            const promptIndex = users.findIndex((user) => reconciliation.resolvedTurnIdByMessageId.get(user.id) === turnId)
            if (promptIndex >= 0) {
                const prompt = users[promptIndex]!
                const nextPrompt = users[promptIndex + 1] || null
                const lower = storedReviewBoundary(db, threadId, prompt)
                const upper = nextPrompt ? storedReviewBoundary(db, threadId, nextPrompt) : null
                return {
                    threadId,
                    turnId,
                    messages: readMessages(db, threadId, lower, upper),
                    activities: readActivities(db, threadId, lower, upper),
                    proposedPlans: readPlans(db, threadId, lower, upper)
                }
            }
            const promptRow = db.exec(`SELECT ${reviewMessageColumns} FROM assistant_messages WHERE thread_id = ? AND role = 'user' AND created_at <= ? ORDER BY created_at DESC, COALESCE(timeline_sequence, -1) DESC, id DESC LIMIT 1`, [threadId, requestedAt])[0]?.values?.[0]
            if (promptRow) messages.unshift(mapReviewMessage(promptRow, threadId))
        }
        return {
            threadId,
            turnId,
            messages,
            activities: directActivityRows.map(row => mapActivity(row, threadId)),
            proposedPlans: directPlanRows.map(mapPlan)
        }
    }

    const syntheticMessageId = turnId.startsWith('message:') ? turnId.slice('message:'.length) : ''
    const promptRow = syntheticMessageId
        ? db.exec(`SELECT ${reviewMessageColumns} FROM assistant_messages WHERE thread_id = ? AND id IN (?, ?) AND role = 'user' LIMIT 1`, [threadId, ...timelineKeys(threadId, syntheticMessageId)])[0]?.values?.[0]
        : null
    if (!promptRow) throw new Error('Assistant turn not found.')
    const prompt = mapReviewMessage(promptRow, threadId)
    const lower = storedReviewBoundary(db, threadId, prompt)
    const nextPromptRow = db.exec(`
        SELECT ${reviewMessageColumns}
        FROM assistant_messages
        WHERE thread_id = ? AND role = 'user'
          AND (created_at, COALESCE(timeline_sequence, -1), id) > (?, ?, ?)
        ORDER BY created_at ASC, COALESCE(timeline_sequence, -1) ASC, id ASC
        LIMIT 1
    `, [threadId, prompt.createdAt, normalizeAssistantTimelineSequence(prompt.timelineSequence), lower.id])[0]?.values?.[0]
    const upper = nextPromptRow ? storedReviewBoundary(db, threadId, mapReviewMessage(nextPromptRow, threadId)) : null
    return {
        threadId,
        turnId,
        messages: readMessages(db, threadId, lower, upper),
        activities: readActivities(db, threadId, lower, upper),
        proposedPlans: readPlans(db, threadId, lower, upper)
    }
}

export function readAssistantThreadRequests(db: SqlDatabase, threadId: string): Pick<AssistantThreadDetail, 'pendingApprovals' | 'pendingUserInputs'> {
    return { pendingApprovals: readPendingApprovals(db, threadId), pendingUserInputs: readPendingUserInputs(db, threadId) }
}

export function readAssistantThreadDetail(db: SqlDatabase, threadId: string): AssistantThreadDetail {
    const page = readAssistantHistoryPage(db, { threadId, turnLimit: INITIAL_ASSISTANT_HISTORY_TURN_LIMIT })
    const row = db.exec('SELECT active_plan_json FROM assistant_threads WHERE id = ?', [threadId])[0]?.values?.[0]
    return {
        threadId,
        activePlan: parseJson(row?.[0] ?? null, null),
        ...readAssistantThreadRequests(db, threadId),
        history: {
            ...page,
            initialLoading: false,
            loadingOlder: false,
            loadingNewer: false,
            loadOlderError: null,
            loadNewerError: null,
            fullyLoaded: !page.pageInfo.hasOlder && !page.pageInfo.hasNewer
        }
    }
}
