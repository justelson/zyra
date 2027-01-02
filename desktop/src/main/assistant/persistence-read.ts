import { decodeMessageBytes, decodeMessageMetadata, messageBytesSql, messageStreamingSql } from './persistence-message-fields'
import { logicalTimelineId } from './persistence-timeline-identity'
import { decodeApprovalScope } from './approval-persistence'
import { readChatWorkContext } from '../../shared/assistant/work-context'
import type { Database as SqlDatabase, SqlValue } from 'sql.js/dist/sql-asm.js'
import { readMemorySources, type ChatMemoryChoices } from '../../shared/assistant/chat-memory'
import type {
    AssistantActivity,
    AssistantLatestTurn,
    AssistantMessage,
    AssistantPendingApproval,
    AssistantPendingUserInput,
    AssistantPlaygroundLab,
    AssistantProposedPlan,
    AssistantSession,
    AssistantSessionTurnUsageEntry,
    AssistantSnapshot,
    AssistantThread
} from '../../shared/assistant/contracts'
import { reconcileAssistantMessageReplays } from '../../shared/assistant/message-reconciliation'
import { sanitizeAssistantProjectPath } from '../../shared/assistant/session-routing'
import { recoverPersistedSnapshot } from './projector'
import {
    type AssistantHydratedThreadData,
    hydrateSnapshotThreads,
    shouldKeepHydratedThread,
    summarizeThread
} from './persistence-snapshot'
import { deriveSessionTitleFromPrompt, isDefaultSessionTitle } from './utils'
import { readAssistantChatScopes } from './assistant-project-persistence'
import {
    type AssistantMetaRow,
    type AssistantPersistenceRecord,
    PERSISTENCE_VERSION,
    parseJson,
    shouldDeleteInvalidSession,
    toNullableString,
    toNumber
} from './persistence-utils'
import { assistantActivityPayloadColumns, assistantActivityTerminalOutcomeColumn, parseAssistantActivityPayload, parseAssistantActivityTerminalOutcome } from './persistence-activity-payload'
import { persistAssistantSnapshotMeta } from './persistence-write'
import { withSqliteContentionRetry } from './sqlite-contention'

function readAssistantUserMessageText(db: SqlDatabase, sessionId: string, direction: 'ASC' | 'DESC'): string | null {
    const row = db.exec(`
        SELECT assistant_messages.text
        FROM assistant_messages
        INNER JOIN assistant_threads ON assistant_threads.id = assistant_messages.thread_id
        WHERE assistant_threads.session_id = ? AND assistant_messages.role = 'user'
        ORDER BY assistant_messages.created_at ${direction}, assistant_messages.id ${direction}
        LIMIT 1
    `, [sessionId])[0]?.values?.[0]
    const messageText = String(row?.[0] || '').trim()
    return messageText || null
}

export function readAssistantFirstUserMessageText(db: SqlDatabase, sessionId: string): string | null {
    return readAssistantUserMessageText(db, sessionId, 'ASC')
}

export function readAssistantLatestUserMessageText(db: SqlDatabase, sessionId: string): string | null {
    return readAssistantUserMessageText(db, sessionId, 'DESC')
}

function snapshotRecord(snapshot: AssistantSnapshot): AssistantPersistenceRecord {
    return { version: PERSISTENCE_VERSION, snapshot, events: [] }
}

export function readAssistantPersistenceRecord(db: SqlDatabase): AssistantPersistenceRecord {
    return snapshotRecord(readAssistantSnapshot(db))
}

export async function loadAssistantPersistenceRecord(db: SqlDatabase): Promise<AssistantPersistenceRecord> {
    let cleaned = false
    const result = await withSqliteContentionRetry(() => {
        let readingSessions = false
        try {
            if (!cleaned) {
                pruneOrphanedAssistantThreadRows(db)
                cleaned = true
            }
            const snapshot = readConsistentSnapshot(db, () => { readingSessions = true })
            return { snapshot }
        } catch (error) {
            // The shared retry helper matches text. A constraint or trigger can
            // say "database is locked" too, so prefer the native result code.
            if (canRetryStartup(error, readingSessions)) throw error
            return { error }
        }
    })
    if ('error' in result) throw result.error
    return snapshotRecord(result.snapshot)
}

function canRetryStartup(error: unknown, readingSessions: boolean): boolean {
    if (!(error instanceof Error) || error instanceof AggregateError) return false
    if ('errcode' in error) {
        if (typeof error.errcode !== 'number') return false
        // SQLite's low byte is the primary code, including BUSY_SNAPSHOT (517).
        const primary = error.errcode & 0xff
        return primary === 5 || primary === 6
    }
    // Only the early reads and cleanup historically accepted message-only errors.
    return !readingSessions && /^(?:database (?:table )?is (?:locked|busy)|SQLITE_BUSY|SQLITE_LOCKED)$/i.test(error.message)
}

export function readAssistantSnapshot(db: SqlDatabase): AssistantSnapshot {
    pruneOrphanedAssistantThreadRows(db)
    return readConsistentSnapshot(db)
}

function startupTransaction<T>(db: SqlDatabase, begin: 'BEGIN' | 'BEGIN IMMEDIATE', work: () => T): T {
    db.run(begin)
    try {
        const value = work()
        db.run('COMMIT')
        return value
    } catch (error) {
        try {
            db.run('ROLLBACK')
        } catch (rollbackError) {
            // An interrupted rollback or a COMMIT that actually landed is not
            // safe to replay, even if either error looks like contention.
            throw new AggregateError([error, rollbackError], 'Assistant startup rollback failed')
        }
        throw error
    }
}

function readConsistentSnapshot(db: SqlDatabase, onSessionRead?: () => void): AssistantSnapshot {
    // BEGIN is deferred. WAL writers can commit during the bulk reads, but
    // metadata and sessions see a single revision. A stale repair rolls back.
    return startupTransaction(db, 'BEGIN', () => {
        const meta = readAssistantMeta(db)
        const playground = readAssistantPlaygroundState(db, meta.playgroundRootPath)
        onSessionRead?.()
        return finishAssistantSnapshot(db, meta, playground)
    })
}

function finishAssistantSnapshot(db: SqlDatabase, meta: SnapshotMeta, playground: AssistantSnapshot['playground']): AssistantSnapshot {
    const sessions = removeInvalidSessions(db, readAssistantSessionSummaries(db, meta))
    let selectedSessionId = meta.selectedSessionId

    if (selectedSessionId && !sessions.some((session) => session.id === selectedSessionId)) {
        selectedSessionId = sessions[0]?.id || null
    }

    let snapshot: AssistantSnapshot = {
        snapshotSequence: meta.snapshotSequence,
        updatedAt: meta.updatedAt,
        selectedSessionId,
        playground,
        sessions,
        knownModels: meta.knownModels,
        fleetByThreadId: {}
    }
    snapshot = recoverPersistedSnapshot(snapshot)
    if (selectedSessionId !== meta.selectedSessionId) {
        persistAssistantSnapshotMeta(db, snapshot)
    }
    return snapshot
}

export function readActiveThreadDetails(db: SqlDatabase, sessionId: string, snapshot: AssistantSnapshot): AssistantHydratedThreadData | null {
    const session = snapshot.sessions.find((entry) => entry.id === sessionId)
    const threadId = session?.activeThreadId || session?.threadIds[0] || null
    return threadId ? readThreadDetails(db, threadId) : null
}

export function readHydratedThreadDetails(
    db: SqlDatabase,
    snapshot: AssistantSnapshot,
    focusedSessionId: string | null
): Map<string, AssistantHydratedThreadData> {
    const detailsByThreadId = new Map<string, AssistantHydratedThreadData>()
    const threadIds = new Set<string>()

    for (const session of snapshot.sessions) {
        const shouldHydrateActiveThread = session.id === focusedSessionId
        const activeThreadId = session.activeThreadId || session.threadIds[0] || null
        if (shouldHydrateActiveThread && activeThreadId) {
            threadIds.add(activeThreadId)
        }
        for (const thread of session.threads) {
            if (shouldKeepHydratedThread(thread)) {
                threadIds.add(thread.id)
            }
        }
    }

    for (const threadId of threadIds) {
        const details = readThreadDetails(db, threadId)
        if (details) {
            detailsByThreadId.set(threadId, details)
        }
    }

    return detailsByThreadId
}

export function readAssistantTimelineProjectionRows(
    db: SqlDatabase,
    threadId: string
): Pick<AssistantHydratedThreadData, 'messages' | 'activities' | 'pendingUserInputs'> {
    return {
        messages: readAssistantMessages(db, threadId),
        activities: readAssistantActivities(db, threadId, false),
        pendingUserInputs: readAssistantPendingUserInputs(db, threadId)
    }
}

function readAssistantMessages(db: SqlDatabase, threadId: string): AssistantMessage[] {
    return reconcileAssistantMessageReplays(readThreadRows<AssistantMessage>(db, 'assistant_messages', threadId, [
        messageBytesSql('id'), 'role', messageBytesSql('text'), messageBytesSql('turn_id'), messageStreamingSql, 'timeline_sequence',
        'created_at', 'updated_at', 'provider_item_id', 'modality', 'phase'
    ], (row) => ({
        id: logicalTimelineId(threadId, decodeMessageBytes(row[0])),
        ...decodeMessageMetadata(row[1], row[4], row[10]),
        text: decodeMessageBytes(row[2]),
        turnId: row[3] === null ? null : decodeMessageBytes(row[3]),
        timelineSequence: typeof row[5] === 'number' ? row[5] : undefined,
        createdAt: String(row[6] || new Date(0).toISOString()),
        updatedAt: String(row[7] || new Date(0).toISOString()),
        providerItemId: toNullableString(row[8]) || undefined,
        modality: (toNullableString(row[9]) || undefined) as AssistantMessage['modality']
    })))
}

function readAssistantActivities(db: SqlDatabase, threadId: string, includePayload: boolean): AssistantActivity[] {
    const payloadColumns = includePayload ? [assistantActivityPayloadColumns()] : []
    return readThreadRows<AssistantActivity>(db, 'assistant_activities', threadId, [
        'id', 'kind', 'tone', 'summary', 'detail', 'turn_id', assistantActivityTerminalOutcomeColumn(), 'timeline_sequence', 'created_at', ...payloadColumns
    ], (row) => {
        const kind = String(row[1] || '')
        const payload = includePayload ? parseAssistantActivityPayload(row[9], row[10]) : undefined
        const detail = toNullableString(row[4]) || undefined
        const turnTerminalOutcome = parseAssistantActivityTerminalOutcome(row[6], kind, payload, detail)
        return {
            id: logicalTimelineId(threadId, String(row[0] || '')),
            kind,
            tone: String(row[2] || 'info') as AssistantActivity['tone'],
            summary: String(row[3] || ''),
            detail,
            turnId: toNullableString(row[5]),
            ...(turnTerminalOutcome ? { turnTerminalOutcome } : {}),
            timelineSequence: typeof row[7] === 'number' ? row[7] : undefined,
            createdAt: String(row[8] || new Date(0).toISOString()),
            ...(includePayload ? { payload } : {})
        }
    })
}

function readThreadDetails(db: SqlDatabase, threadId: string): AssistantHydratedThreadData | null {
    if (!threadId) return null

    const activePlanRow = db.exec('SELECT active_plan_json FROM assistant_threads WHERE id = ?', [threadId])[0]?.values?.[0] || null
    return {
        activePlan: parseJson(activePlanRow?.[0] ?? null, null),
        messages: readAssistantMessages(db, threadId),
        proposedPlans: readThreadRows<AssistantProposedPlan>(db, 'assistant_proposed_plans', threadId, [
            'id', 'turn_id', 'plan_markdown', 'timeline_sequence', 'created_at', 'updated_at'
        ], (row) => ({
            id: String(row[0] || ''),
            turnId: toNullableString(row[1]),
            planMarkdown: String(row[2] || ''),
            timelineSequence: typeof row[3] === 'number' ? row[3] : undefined,
            createdAt: String(row[4] || new Date(0).toISOString()),
            updatedAt: String(row[5] || new Date(0).toISOString())
        })),
        activities: readAssistantActivities(db, threadId, true),
        pendingApprovals: readThreadRows<AssistantPendingApproval>(db, 'assistant_pending_approvals', threadId, [
            'id', 'request_id', 'request_type', 'title', 'detail', 'command', 'paths_json', 'status', 'decision', 'turn_id', 'created_at', 'resolved_at'
        ], (row) => ({
            id: String(row[0] || ''),
            requestId: String(row[1] || ''),
            requestType: String(row[2] || 'command') as AssistantPendingApproval['requestType'],
            title: toNullableString(row[3]) || undefined,
            detail: toNullableString(row[4]) || undefined,
            command: toNullableString(row[5]) || undefined,
            ...decodeApprovalScope(parseJson<unknown>(row[6], undefined)),
            status: String(row[7] || 'pending') as AssistantPendingApproval['status'],
            decision: toNullableString(row[8]) as AssistantPendingApproval['decision'],
            turnId: toNullableString(row[9]),
            createdAt: String(row[10] || new Date(0).toISOString()),
            resolvedAt: toNullableString(row[11])
        })),
        pendingUserInputs: readAssistantPendingUserInputs(db, threadId)
    }
}

const userInputColumns = ['id', 'request_id', 'questions_json', 'status', 'answers_json', 'response_message_id', 'turn_id', 'created_at', 'resolved_at', 'input_mode']

function pendingUserInputFromRow(row: SqlValue[]): AssistantPendingUserInput {
    return {
        mode: row[9] === 'async' ? 'async' : 'blocking',
        id: String(row[0] || ''),
        requestId: String(row[1] || ''),
        questions: parseJson(row[2], []),
        status: String(row[3] || 'pending') as AssistantPendingUserInput['status'],
        answers: parseJson<Record<string, string | string[]> | null>(row[4], null),
        responseMessageId: toNullableString(row[5]),
        turnId: toNullableString(row[6]),
        createdAt: String(row[7] || new Date(0).toISOString()),
        resolvedAt: toNullableString(row[8])
    }
}

function readAssistantPendingUserInputs(db: SqlDatabase, threadId: string): AssistantPendingUserInput[] {
    return readThreadRows(db, 'assistant_pending_user_inputs', threadId, userInputColumns, pendingUserInputFromRow)
}

export function readAssistantPendingUserInput(db: SqlDatabase, requestId: string): { threadId: string; userInput: AssistantPendingUserInput } | null {
    const row = db.exec(`SELECT ${userInputColumns.join(', ')}, thread_id FROM assistant_pending_user_inputs WHERE request_id = ? AND status = 'pending' LIMIT 1`, [requestId])[0]?.values?.[0]
    return row ? { threadId: String(row[userInputColumns.length]), userInput: pendingUserInputFromRow(row) } : null
}

export function readAssistantSessionTurnUsage(db: SqlDatabase, sessionId?: string, since?: string, includeMemorySources = false): AssistantSessionTurnUsageEntry[] {
    const rows = db.exec(`
        SELECT
            assistant_turns.id,
            assistant_threads.session_id,
            assistant_turns.thread_id,
            assistant_turns.model,
            assistant_turns.state,
            assistant_turns.requested_at,
            assistant_turns.started_at,
            assistant_turns.completed_at,
            assistant_turns.assistant_message_id,
            assistant_turns.effort,
            assistant_turns.service_tier,
            assistant_turns.usage_json,
            assistant_turns.updated_at,
            assistant_threads.provider_thread_id
            ${includeMemorySources && sessionId ? ", (SELECT value FROM assistant_meta WHERE key = 'memorySources:' || assistant_turns.id)" : ''}
        FROM assistant_turns
        INNER JOIN assistant_threads ON assistant_threads.id = assistant_turns.thread_id
        WHERE ${sessionId ? 'assistant_threads.session_id = ?' : 'assistant_turns.requested_at >= ?'}
        ORDER BY assistant_turns.requested_at ASC, assistant_turns.id ASC
    `, [sessionId || since || new Date(0).toISOString()])[0]?.values || []

    return rows.map((row) => ({
        id: String(row[0] || ''),
        sessionId: String(row[1] || ''),
        threadId: String(row[2] || ''),
        model: String(row[3] || ''),
        state: String(row[4] || 'running') as AssistantLatestTurn['state'],
        requestedAt: String(row[5] || new Date(0).toISOString()),
        startedAt: toNullableString(row[6]),
        completedAt: toNullableString(row[7]),
        assistantMessageId: logicalTimelineId(String(row[2] || ''), String(row[8] || '')) || null,
        effort: toNullableString(row[9]) as AssistantLatestTurn['effort'],
        serviceTier: toNullableString(row[10]) as AssistantLatestTurn['serviceTier'],
        usage: parseJson(row[11], null),
        updatedAt: String(row[12] || new Date(0).toISOString()),
        canonicalThreadId: toNullableString(row[13]),
        ...(row[14] ? { memorySources: readMemorySources(parseJson(row[14], null)) } : {})
    }))
}

interface SnapshotMeta extends AssistantMetaRow {
    chatMemory: Map<string, ChatMemoryChoices>
    workContexts: Map<string, NonNullable<AssistantSession['workContext']>>
    manualTitles: Map<string, boolean>
    forkOrigins: Map<string, AssistantSession['forkOrigin']>
    canonicalSettlement: Map<string, Pick<AssistantSession, 'settled' | 'settlementManual'>>
}

function readAssistantMeta(db: SqlDatabase): SnapshotMeta {
    const values = new Map<string, string>()
    const workContexts: SnapshotMeta['workContexts'] = new Map()
    const manualTitles: SnapshotMeta['manualTitles'] = new Map()
    const forkOrigins: SnapshotMeta['forkOrigins'] = new Map()
    const canonicalSettlement: SnapshotMeta['canonicalSettlement'] = new Map()
    const chatMemory: SnapshotMeta['chatMemory'] = new Map()
    for (const row of db.exec("SELECT key, value FROM assistant_meta WHERE key NOT GLOB 'memorySources:*'")[0]?.values || []) {
        const key = typeof row[0] === 'string' ? row[0] : ''
        // The old SQL LIKE filters folded ASCII prefix case only. IDs can contain colons.
        const prefix = /^[A-Za-z]+:/.exec(key)?.[0]
        if (!prefix) {
            if (key) values.set(key, typeof row[1] === 'string' ? row[1] : '')
            continue
        }
        const sessionId = key.slice(prefix.length)
        switch (prefix.toLowerCase()) {
            case 'chatmemory:': {
                const value = parseJson<ChatMemoryChoices | null>(row[1], null)
                if (value) chatMemory.set(sessionId, {
                    memoryUse: value.memoryUse !== false, memoryContribute: value.memoryContribute !== false
                })
                break
            }
            case 'workcontext:': {
                const value = readChatWorkContext(parseJson<unknown>(row[1], null))
                if (value) workContexts.set(sessionId, value)
                break
            }
            case 'manualtitle:': {
                const value = parseJson<unknown>(row[1], null)
                if (typeof value === 'boolean') manualTitles.set(sessionId, value)
                break
            }
            case 'forkorigin:': {
                const value = parseJson<AssistantSession['forkOrigin']>(row[1], null)
                if (value && typeof value.canonicalChatId === 'string' && typeof value.entryId === 'string' && typeof value.createdAt === 'string') forkOrigins.set(sessionId, value)
                break
            }
            case 'canonicalsettlement:': {
                const cached = parseJson<Record<string, unknown> | null>(row[1], null)
                if (cached && typeof cached.settled === 'boolean') canonicalSettlement.set(sessionId, { settled: cached.settled, settlementManual: cached.settlementManual === true })
                break
            }
        }
    }
    return {
        snapshotSequence: Number(values.get('snapshotSequence') || '0') || 0,
        updatedAt: values.get('updatedAt') || new Date(0).toISOString(),
        selectedSessionId: values.get('selectedSessionId') || null,
        playgroundRootPath: values.get('playgroundRootPath') || null,
        knownModels: parseJson(values.get('knownModels') || '', []),
        chatMemory, workContexts, manualTitles, forkOrigins, canonicalSettlement
    }
}

// The same whitespace as String.trim(). SQLite's default TRIM only strips
// ASCII spaces. GLOB stops at the first visible character without making a
// trimmed copy of a potentially multi-megabyte message in SQLite's heap.
const NONBLANK_TITLE_PROMPT = '*[^\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*'

function readTitlePrompts(db: SqlDatabase, sessions: AssistantSession[]): Map<string, string> {
    const titles = new Map<string, string>()
    const ids = sessions.filter(session => isDefaultSessionTitle(session.title)).map(session => session.id)
    // Stay below SQLite's bind limit without loading prompts for named sessions.
    const batchSize = 500
    for (let start = 0; start < ids.length; start += batchSize) {
        const batch = ids.slice(start, start + batchSize)
        // Seek the first usable prompt on each thread. Compare only those
        // keys across the session, then fetch the winning body without a
        // text-bearing sort. Keep the whole prompt for attachment-only titles.
        const rows = db.exec(`
            SELECT sessions.id, assistant_messages.text
            FROM assistant_sessions AS sessions
            JOIN assistant_messages ON assistant_messages.rowid = (
                SELECT candidate.rowid
                FROM assistant_threads AS threads
                JOIN assistant_messages AS candidate ON candidate.rowid = (
                    SELECT prompt.rowid
                    FROM assistant_messages AS prompt
                    WHERE prompt.thread_id = threads.id
                      AND prompt.role = 'user'
                      AND prompt.text GLOB '${NONBLANK_TITLE_PROMPT}'
                    ORDER BY prompt.created_at, prompt.id
                    LIMIT 1
                )
                WHERE threads.session_id = sessions.id
                ORDER BY candidate.created_at, candidate.id
                LIMIT 1
            )
            WHERE sessions.id IN (${batch.map(() => '?').join(',')})
        `, batch)[0]?.values || []

        for (const row of rows) {
            const sessionId = String(row[0] || '')
            if (!sessionId || titles.has(sessionId)) continue
            const messageText = String(row[1] || '').trim()
            if (!messageText) continue
            titles.set(sessionId, messageText)
        }
    }
    return titles
}

function readAssistantSessionSummaries(db: SqlDatabase, meta: SnapshotMeta): AssistantSession[] {
    const sessions = new Map<string, AssistantSession>()
    const chatScopes = readAssistantChatScopes(db)
    const { workContexts, manualTitles, forkOrigins, canonicalSettlement } = meta
    const sessionRoutePatches: Array<{
        sessionId: string
        mode: AssistantSession['mode']
        projectPath: string | null
        playgroundLabId: string | null
        pendingLabRequest: null
    }> = []
    const threadCwdPatches: Array<{ threadId: string; cwd: string | null }> = []
    const threadMessageCountPatches: Array<{ threadId: string; messageCount: number }> = []
    const sessionRows = db.exec(`
        SELECT id, title, mode, project_path, playground_lab_id, pending_lab_request_json, archived, created_at, updated_at, active_thread_id
        FROM assistant_sessions
        ORDER BY updated_at DESC, id DESC
    `)[0]?.values || []

    for (const row of sessionRows) {
        const sessionId = String(row[0] || '')
        const chatScope = chatScopes.get(sessionId) || null
        const session: AssistantSession = {
            id: sessionId,
            ...canonicalSettlement.get(sessionId),
            title: String(row[1] || 'New Session'),
            titleManuallySet: manualTitles.get(sessionId),
            workContext: workContexts.get(sessionId),
            forkOrigin: forkOrigins.get(sessionId),
            mode: String(row[2] || 'work') === 'playground' ? 'playground' : 'work',
            projectPath: toNullableString(row[3]),
            projectId: chatScope?.projectId || null,
            workingRoot: chatScope?.workingRoot || toNullableString(row[3]),
            chatScope,
            playgroundLabId: toNullableString(row[4]),
            pendingLabRequest: parseJson(row[5], null),
            archived: toNumber(row[6]) === 1,
            createdAt: String(row[7] || new Date(0).toISOString()),
            updatedAt: String(row[8] || new Date(0).toISOString()),
            activeThreadId: toNullableString(row[9]),
            threadIds: [],
            threads: []
        }
        sessions.set(session.id, session)
    }

    const firstUserMessageTextBySessionId = readTitlePrompts(db, [...sessions.values()])

    const readCountMap = (table: string, where = '') => {
        const counts = new Map<string, number>()
        const rows = db.exec(`SELECT thread_id, COUNT(*) FROM ${table}${where} GROUP BY thread_id`)[0]?.values || []
        for (const row of rows) {
            const threadId = String(row[0] || '')
            if (threadId) counts.set(threadId, toNumber(row[1]))
        }
        return counts
    }
    const messageCountByThreadId = new Map<string, number>()
    const lastMessageAtByThreadId = new Map<string, string>()
    for (const row of db.exec("SELECT thread_id, COUNT(*), MAX(CASE WHEN role != 'system' THEN created_at END) FROM assistant_messages GROUP BY thread_id")[0]?.values || []) {
        if (typeof row[0] !== 'string') continue
        messageCountByThreadId.set(row[0], toNumber(row[1]))
        if (typeof row[2] === 'string') lastMessageAtByThreadId.set(row[0], row[2])
    }
    const activityCountByThreadId = readCountMap('assistant_activities')
    const proposedPlanCountByThreadId = readCountMap('assistant_proposed_plans')
    const pendingApprovalCountByThreadId = readCountMap('assistant_pending_approvals', ` WHERE status = 'pending'`)
    const pendingUserInputCountByThreadId = readCountMap('assistant_pending_user_inputs', ` WHERE status = 'pending' AND COALESCE(input_mode, 'blocking') != 'async'`)

    const threadRows = db.exec(`
        SELECT
            id,
            session_id,
            provider_thread_id,
            source,
            parent_thread_id,
            provider_parent_thread_id,
            subagent_depth,
            agent_nickname,
            agent_role,
            model,
            thinking,
            profile,
            cwd,
            message_count,
            last_seen_completed_turn_id,
            runtime_mode,
            interaction_mode,
            web_search,
            web_fetch,
            state,
            canonical_presence_json,
            last_error,
            created_at,
            updated_at,
            latest_turn_json,
            active_plan_json,
            canonical_history_modified_at,
            canonical_history_entry_count
        FROM assistant_threads
        ORDER BY session_id ASC, updated_at DESC, id DESC
    `)[0]?.values || []

    for (const row of threadRows) {
        const threadId = String(row[0] || '')
        const sessionId = String(row[1] || '')
        const session = sessions.get(sessionId)
        if (!session) continue
        const persistedMessageCount = toNumber(row[13])
        const messageCount = messageCountByThreadId.get(threadId) ?? 0
        const thread: AssistantThread = summarizeThread({
            id: threadId,
            providerThreadId: toNullableString(row[2]),
            ...meta.chatMemory.get(toNullableString(row[2]) || threadId),
            source: String(row[3] || 'root') as AssistantThread['source'],
            parentThreadId: toNullableString(row[4]),
            providerParentThreadId: toNullableString(row[5]),
            subagentDepth: typeof row[6] === 'number' && Number.isFinite(row[6]) ? row[6] : null,
            agentNickname: toNullableString(row[7]),
            agentRole: toNullableString(row[8]),
            model: String(row[9] || ''),
            thinking: toNullableString(row[10]) as AssistantThread['thinking'],
            profile: toNullableString(row[11]),
            cwd: toNullableString(row[12]),
            messageCount,
            lastMessageAt: lastMessageAtByThreadId.get(threadId) || null,
            activityCount: activityCountByThreadId.get(threadId) ?? 0,
            proposedPlanCount: proposedPlanCountByThreadId.get(threadId) ?? 0,
            lastSeenCompletedTurnId: toNullableString(row[14]),
            runtimeMode: String(row[15] || 'approval-required') as AssistantThread['runtimeMode'],
            interactionMode: 'default',
            webSearch: typeof row[17] === 'number' ? row[17] === 1 : null,
            webFetch: typeof row[18] === 'number' ? row[18] === 1 : null,
            state: String(row[19] || 'idle') as AssistantThread['state'],
            canonicalHistoryModifiedAt: toNullableString(row[26]),
            canonicalHistoryEntryCount: typeof row[27] === 'number' ? row[27] : null,
            canonicalPresence: parseJson(row[20], undefined),
            lastError: toNullableString(row[21]),
            createdAt: String(row[22] || new Date(0).toISOString()),
            updatedAt: String(row[23] || new Date(0).toISOString()),
            latestTurn: parseJson(row[24], null),
            hasPendingApprovals: (pendingApprovalCountByThreadId.get(threadId) ?? 0) > 0,
            hasPendingUserInputs: (pendingUserInputCountByThreadId.get(threadId) ?? 0) > 0,
            hasActivePlan: Boolean(parseJson(row[25], null)),
            activePlan: null,
            messages: [],
            proposedPlans: [],
            activities: [],
            pendingApprovals: [],
            pendingUserInputs: []
        })
        session.threads.push(thread)
        session.threadIds.push(thread.id)
        if (messageCount !== persistedMessageCount) {
            threadMessageCountPatches.push({ threadId: thread.id, messageCount })
        }
    }

    for (const session of sessions.values()) {
        const originalMode = session.mode
        const originalProjectPath = session.projectPath
        const originalPlaygroundLabId = session.playgroundLabId
        const originalPendingLabRequest = session.pendingLabRequest
        const sanitizedProjectPath = sanitizeAssistantProjectPath(session.projectPath)
        const firstUserMessageText = firstUserMessageTextBySessionId.get(session.id) || ''

        session.mode = 'work'
        session.projectPath = sanitizedProjectPath
        session.playgroundLabId = null
        session.pendingLabRequest = null
        for (const thread of session.threads) {
            if (!isLegacyPlaygroundThreadCwd(thread.cwd)) continue
            const nextCwd = sanitizedProjectPath || null
            if (thread.cwd === nextCwd) continue
            thread.cwd = nextCwd
            threadCwdPatches.push({ threadId: thread.id, cwd: nextCwd })
        }

        if (
            session.mode !== originalMode
            || session.projectPath !== originalProjectPath
            || session.playgroundLabId !== originalPlaygroundLabId
            || originalPendingLabRequest !== null
        ) {
            sessionRoutePatches.push({
                sessionId: session.id,
                mode: session.mode,
                projectPath: session.projectPath,
                playgroundLabId: session.playgroundLabId,
                pendingLabRequest: null
            })
        }

        if (!firstUserMessageText) continue
        if (!isDefaultSessionTitle(session.title)) continue

        session.title = deriveSessionTitleFromPrompt(firstUserMessageText)
    }

    // Repairs belong to the transaction that read the affected rows.
    for (const patch of sessionRoutePatches) {
        db.run(`
            UPDATE assistant_sessions
            SET mode = ?, project_path = ?, playground_lab_id = ?, pending_lab_request_json = ?
            WHERE id = ?
        `, [patch.mode, patch.projectPath, patch.playgroundLabId, patch.pendingLabRequest, patch.sessionId])
    }
    for (const patch of threadCwdPatches) {
        db.run('UPDATE assistant_threads SET cwd = ? WHERE id = ?', [patch.cwd, patch.threadId])
    }
    for (const patch of threadMessageCountPatches) {
        db.run('UPDATE assistant_threads SET message_count = ? WHERE id = ?', [patch.messageCount, patch.threadId])
    }

    return [...sessions.values()]
}

function isLegacyPlaygroundThreadCwd(value?: string | null): boolean {
    const normalized = String(value || '').trim().replace(/[\\/]+$/, '')
    return /[\\/]assistant[\\/]playground-chat-only$/i.test(normalized)
}

const threadChildTables = [
    'assistant_turns',
    'assistant_messages',
    'assistant_activities',
    'assistant_proposed_plans',
    'assistant_pending_approvals',
    'assistant_pending_user_inputs'
]

// Each index starts with thread_id. LIMIT -1 keeps SQLite from pushing the parent
// lookup below DISTINCT and repeating it for every message in a long thread.
const hasOrphanedChildrenSql = `SELECT EXISTS(${threadChildTables.map(table => `
    SELECT 1 FROM (SELECT DISTINCT thread_id FROM ${table} LIMIT -1)
    WHERE thread_id NOT IN (SELECT id FROM assistant_threads)
`).join(' UNION ALL ')})`

function pruneOrphanedAssistantThreadRows(db: SqlDatabase): void {
    const removeChildren = () => {
        for (const table of threadChildTables) {
            db.run(`DELETE FROM ${table} WHERE thread_id NOT IN (SELECT id FROM assistant_threads)`)
        }
    }
    // Reserve the writer before the first read so another connection cannot change
    // the set of orphaned children between the probe and the cleanup.
    startupTransaction(db, 'BEGIN IMMEDIATE', () => {
        if (db.exec(hasOrphanedChildrenSql)[0]?.values[0]?.[0] !== 0) removeChildren()
        db.run('DELETE FROM assistant_threads WHERE session_id NOT IN (SELECT id FROM assistant_sessions)')
        // Legacy stores may not cascade the thread deletion to its children.
        if (db.exec('SELECT changes()')[0]?.values[0]?.[0] !== 0) removeChildren()
    })
}

function readAssistantPlaygroundState(db: SqlDatabase, rootPath: string | null): AssistantSnapshot['playground'] {
    const labRows = db.exec(`
        SELECT id, title, root_path, source, repo_url, created_at, updated_at
        FROM assistant_playground_labs
        ORDER BY updated_at DESC, id DESC
    `)[0]?.values || []

    const labs: AssistantPlaygroundLab[] = labRows.map((row) => ({
        id: String(row[0] || ''),
        title: String(row[1] || 'Lab'),
        rootPath: String(row[2] || ''),
        source: String(row[3] || 'empty') as AssistantPlaygroundLab['source'],
        repoUrl: toNullableString(row[4]),
        createdAt: String(row[5] || new Date(0).toISOString()),
        updatedAt: String(row[6] || new Date(0).toISOString())
    }))

    return {
        rootPath,
        labs
    }
}

function removeInvalidSessions(db: SqlDatabase, sessions: AssistantSession[]): AssistantSession[] {
    const invalidSessionIds = sessions.filter(shouldDeleteInvalidSession).map((session) => session.id)
    if (invalidSessionIds.length === 0) return sessions

    for (const sessionId of invalidSessionIds) {
        db.run('DELETE FROM assistant_sessions WHERE id = ?', [sessionId])
    }

    return sessions.filter((session) => !invalidSessionIds.includes(session.id))
}

function readThreadRows<T>(db: SqlDatabase, tableName: string, threadId: string, columns: string[], mapRow: (row: SqlValue[]) => T): T[] {
    const result = db.exec(`
        SELECT ${columns.join(', ')}
        FROM ${tableName}
        WHERE thread_id = ?
        ORDER BY created_at ASC, ${tableName}.id ASC
    `, [threadId])[0]?.values || []
    return result.map((row) => mapRow(row))
}

export function readAssistantUsageOwners(db: SqlDatabase): string[] {
    const rows = db.exec('SELECT id, session_id, provider_thread_id FROM assistant_threads')[0]?.values || []
    return [...new Set(rows.flatMap(row => row.filter((value): value is string => typeof value === 'string' && value.length > 0)))]
}
