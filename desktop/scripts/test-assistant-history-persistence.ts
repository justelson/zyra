import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import initSqlJs from 'sql.js/dist/sql-asm.js'
import type { AssistantActivity, AssistantDomainEvent, AssistantMessage, AssistantSession, AssistantThread } from '../src/shared/assistant/contracts'
import { initializeAssistantPersistenceSchema } from '../src/main/assistant/persistence-utils'
import { readAssistantPersistenceRecord, readAssistantTimelineProjectionRows } from '../src/main/assistant/persistence-read'
import { persistAssistantEvent, replaceAssistantSnapshot, upsertAssistantCanonicalTimelineProjection } from '../src/main/assistant/persistence-write'
import { createDefaultSnapshot } from '../src/main/assistant/projector'
import { applyAssistantDomainEvent } from '../src/shared/assistant/projector'

const createdAt = '2026-07-15T12:00:00.000Z'
const oldMessage: AssistantMessage = {
    id: 'message-old',
    role: 'user',
    text: 'Keep this older prompt.',
    turnId: null,
    streaming: false,
    createdAt,
    updatedAt: createdAt
}
const currentMessage: AssistantMessage = {
    id: 'message-current',
    role: 'assistant',
    text: 'Keep this current response.',
    turnId: 'turn-current',
    streaming: false,
    providerItemId: 'voice-provider-current',
    modality: 'voice',
    createdAt: '2026-07-15T12:01:00.000Z',
    updatedAt: '2026-07-15T12:01:00.000Z'
}
const oldActivity: AssistantActivity = {
    id: 'activity-old',
    kind: 'command',
    tone: 'tool',
    summary: 'Older command',
    turnId: 'turn-old',
    createdAt
}
const currentActivity: AssistantActivity = {
    id: 'activity-current',
    kind: 'error',
    tone: 'error',
    summary: 'Assistant error',
    turnId: 'turn-current',
    turnTerminalOutcome: 'failed',
    createdAt: '2026-07-15T12:01:00.000Z'
}

const thread: AssistantThread = {
    id: 'thread-history',
    providerThreadId: 'canonical:history',
    source: 'root',
    parentThreadId: null,
    providerParentThreadId: null,
    subagentDepth: null,
    agentNickname: null,
    agentRole: null,
    model: 'test-model',
    cwd: 'C:/project',
    messageCount: 2,
    lastSeenCompletedTurnId: null,
    runtimeMode: 'approval-required',
    interactionMode: 'default',
    state: 'ready',
    canonicalHistoryModifiedAt: '2026-07-15T12:01:00.000Z',
    canonicalHistoryEntryCount: 42,
    lastError: null,
    createdAt,
    updatedAt: currentMessage.updatedAt,
    latestTurn: null,
    activePlan: null,
    messages: [oldMessage, currentMessage],
    proposedPlans: [],
    activities: [oldActivity, currentActivity],
    pendingApprovals: [],
    pendingUserInputs: []
}
const session: AssistantSession = {
    id: 'session-history',
    title: 'History persistence test',
    titleManuallySet: true,
    mode: 'work',
    projectPath: 'C:/project',
    playgroundLabId: null,
    pendingLabRequest: null,
    archived: false,
    settled: true,
    settlementManual: true,
    createdAt,
    updatedAt: currentMessage.updatedAt,
    activeThreadId: thread.id,
    threadIds: [thread.id],
    threads: [thread]
}
const snapshot = createDefaultSnapshot()
snapshot.selectedSessionId = session.id
snapshot.sessions = [session]

const SQL = await initSqlJs()
const db = new SQL.Database()
initializeAssistantPersistenceSchema(db)
replaceAssistantSnapshot(db, snapshot)
assert.equal(readAssistantPersistenceRecord(db).snapshot.sessions[0]?.titleManuallySet, true, 'A manual name survives restart even before canonical attachment')
assert.equal(readAssistantPersistenceRecord(db).snapshot.sessions[0]?.settled, true, 'Cold desktop catalog retains server settlement without reapplying local age rules')
assert.equal(readAssistantPersistenceRecord(db).snapshot.sessions[0]?.settlementManual, true, 'Canonical migration marker survives catalog cache hydration')
const clearSettlementEvent: AssistantDomainEvent = {
    sequence: 2, eventId: 'clear-legacy-canonical-settlement', type: 'session.updated',
    occurredAt: createdAt, sessionId: session.id,
    payload: { sessionId: session.id, patch: { settled: null, settlementManual: null } }
}
const replayedClear = JSON.parse(JSON.stringify(clearSettlementEvent))
const clearedSettlement = applyAssistantDomainEvent(snapshot, replayedClear)
assert.equal(clearedSettlement.sessions[0]?.settled, undefined, 'Serializable clearing markers remove canonical authority in every client projector')
assert.equal(clearedSettlement.sessions[0]?.settlementManual, undefined)
persistAssistantEvent(db, replayedClear, clearedSettlement)
const reopenedSettlementDb = new SQL.Database(db.export())
assert.equal(readAssistantPersistenceRecord(reopenedSettlementDb).snapshot.sessions[0]?.settled, undefined, 'Cleared metadata stays absent after database reopen')
assert.equal(readAssistantPersistenceRecord(reopenedSettlementDb).snapshot.sessions[0]?.settlementManual, undefined)
reopenedSettlementDb.close()
replaceAssistantSnapshot(db, snapshot)
const persistedThread = readAssistantPersistenceRecord(db).snapshot.sessions[0]?.threads[0]
assert.equal(persistedThread?.canonicalHistoryModifiedAt, thread.canonicalHistoryModifiedAt)
assert.equal(persistedThread?.canonicalHistoryEntryCount, thread.canonicalHistoryEntryCount)
const persistedVoiceMessage = readAssistantTimelineProjectionRows(db, thread.id).messages.find((message) => message.id === currentMessage.id)
assert.equal(persistedVoiceMessage?.providerItemId, currentMessage.providerItemId, 'Voice provider identity must survive Assistant SQLite hydration')
assert.equal(persistedVoiceMessage?.modality, 'voice', 'Voice modality must survive Assistant SQLite hydration')
const persistedTerminalActivity = readAssistantTimelineProjectionRows(db, thread.id).activities.find((activity) => activity.id === currentActivity.id)
assert.equal(persistedTerminalActivity?.turnTerminalOutcome, 'failed', 'canonical reconciliation reads retain persisted terminal outcomes')

const streamingVoiceMessageId = 'voice_assistant_projector_handoff'
const streamingVoiceDeltaEvent: AssistantDomainEvent = {
    sequence: 10,
    eventId: 'event-voice-assistant-delta',
    type: 'thread.message.assistant.delta',
    occurredAt: '2026-07-15T12:02:00.000Z',
    sessionId: session.id,
    threadId: thread.id,
    payload: {
        threadId: thread.id,
        messageId: streamingVoiceMessageId,
        delta: 'Streaming Voice answer.',
        turnId: null
    }
}
const streamingVoiceCompletedEvent: AssistantDomainEvent = {
    sequence: 11,
    eventId: 'event-voice-assistant-completed',
    type: 'thread.message.assistant.completed',
    occurredAt: '2026-07-15T12:02:01.000Z',
    sessionId: session.id,
    threadId: thread.id,
    payload: {
        threadId: thread.id,
        messageId: streamingVoiceMessageId,
        text: 'Streaming Voice answer.',
        message: {
            id: streamingVoiceMessageId,
            role: 'assistant',
            text: 'Streaming Voice answer.',
            turnId: null,
            streaming: false,
            providerItemId: 'voice-provider-projector-handoff',
            modality: 'voice',
            createdAt: streamingVoiceDeltaEvent.occurredAt,
            updatedAt: '2026-07-15T12:02:01.000Z'
        }
    }
}
const projectedVoiceDelta = applyAssistantDomainEvent(snapshot, streamingVoiceDeltaEvent)
const projectedVoiceCompletion = applyAssistantDomainEvent(projectedVoiceDelta, streamingVoiceCompletedEvent)
const projectedVoiceMessage = projectedVoiceCompletion.sessions[0]?.threads[0]?.messages.find((message) => message.id === streamingVoiceMessageId)
assert.equal(projectedVoiceMessage?.providerItemId, 'voice-provider-projector-handoff', 'the canonical completion must transfer provider identity onto its existing streaming row')
assert.equal(projectedVoiceMessage?.modality, 'voice', 'the canonical completion must transfer Voice modality onto its existing streaming row')

const lateTurnMessageId = 'assistant-message-late-turn-identity'
const projectedLateTurnDelta = applyAssistantDomainEvent(projectedVoiceCompletion, {
    sequence: 12,
    eventId: 'event-late-turn-delta',
    type: 'thread.message.assistant.delta',
    occurredAt: '2026-07-15T12:03:00.000Z',
    sessionId: session.id,
    threadId: thread.id,
    payload: {
        threadId: thread.id,
        messageId: lateTurnMessageId,
        delta: 'Final response',
        turnId: null
    }
})
const projectedLateTurnCompletion = applyAssistantDomainEvent(projectedLateTurnDelta, {
    sequence: 13,
    eventId: 'event-late-turn-completed',
    type: 'thread.message.assistant.completed',
    occurredAt: '2026-07-15T12:03:01.000Z',
    sessionId: session.id,
    threadId: thread.id,
    payload: {
        threadId: thread.id,
        messageId: lateTurnMessageId,
        text: 'Final response',
        turnId: 'turn-late-identity'
    }
})
const projectedLateTurnMessage = projectedLateTurnCompletion.sessions[0]?.threads[0]?.messages.find((message) => message.id === lateTurnMessageId)
assert.equal(projectedLateTurnMessage?.turnId, 'turn-late-identity', 'a completed live response backfills turn identity so work can collapse without reloading history')

const partialThread: AssistantThread = {
    ...thread,
    messageCount: 1,
    messages: [currentMessage],
    activities: [currentActivity]
}
const partialSnapshot = {
    ...snapshot,
    snapshotSequence: snapshot.snapshotSequence + 1,
    sessions: [{ ...session, threads: [partialThread] }]
}
const partialEvent: AssistantDomainEvent = {
    sequence: 1,
    eventId: 'event-partial-history',
    type: 'thread.updated',
    occurredAt: currentMessage.updatedAt,
    sessionId: session.id,
    threadId: thread.id,
    payload: {
        threadId: thread.id,
        patch: {
            messages: partialThread.messages,
            activities: partialThread.activities
        }
    }
}
const projectedPartialSnapshot = applyAssistantDomainEvent(snapshot, partialEvent)
const projectedPartialThread = projectedPartialSnapshot.sessions[0]?.threads[0]
assert.equal(projectedPartialThread?.messages.length, 2, 'partial message patches must not erase older rows from live UI state')
assert.equal(projectedPartialThread?.activities.length, 2, 'partial activity patches must not erase older rows from live UI state')

persistAssistantEvent(db, partialEvent, partialSnapshot)

assert.equal(db.exec("SELECT COUNT(*) FROM assistant_messages WHERE thread_id = 'thread-history'")[0]?.values[0]?.[0], 2, 'partial message snapshots must not erase older persisted rows')
assert.equal(db.exec("SELECT COUNT(*) FROM assistant_activities WHERE thread_id = 'thread-history'")[0]?.values[0]?.[0], 2, 'partial activity snapshots must not erase older persisted rows')

const explicitDeleteEvent: AssistantDomainEvent = {
    ...partialEvent,
    sequence: 2,
    eventId: 'event-explicit-delete',
    payload: {
        ...partialEvent.payload,
        removedMessageIds: [oldMessage.id],
        removedActivityIds: [oldActivity.id]
    }
}
const projectedDeleteSnapshot = applyAssistantDomainEvent(projectedPartialSnapshot, explicitDeleteEvent)
const projectedDeleteThread = projectedDeleteSnapshot.sessions[0]?.threads[0]
assert.deepEqual(projectedDeleteThread?.messages.map((entry) => entry.id), [currentMessage.id], 'explicit deletion removes only the requested message from live UI state')
assert.deepEqual(projectedDeleteThread?.activities.map((entry) => entry.id), [currentActivity.id], 'explicit deletion removes only the requested activity from live UI state')

persistAssistantEvent(db, explicitDeleteEvent, partialSnapshot)

assert.deepEqual(db.exec("SELECT id FROM assistant_messages WHERE thread_id = 'thread-history' ORDER BY id")[0]?.values, [[currentMessage.id]], 'explicit deletion removes only the requested message row')
assert.deepEqual(db.exec("SELECT id FROM assistant_activities WHERE thread_id = 'thread-history' ORDER BY id")[0]?.values, [[currentActivity.id]], 'explicit deletion removes only the requested activity row')

const unloadedDeleteEvent: AssistantDomainEvent = {
    ...partialEvent,
    sequence: 3,
    eventId: 'event-unloaded-delete',
    payload: {
        threadId: thread.id,
        patch: { messageCount: 0, activityCount: 0, updatedAt: currentMessage.updatedAt },
        removedMessageIds: [currentMessage.id],
        removedActivityIds: [currentActivity.id]
    }
}
const projectedUnloadedDelete = applyAssistantDomainEvent(projectedDeleteSnapshot, unloadedDeleteEvent)
assert.equal(projectedUnloadedDelete.sessions[0]?.threads[0]?.messages.length, 0, 'exact removed IDs update loaded renderer rows without a complete replacement array')
persistAssistantEvent(db, unloadedDeleteEvent, partialSnapshot)
assert.equal(db.exec("SELECT COUNT(*) FROM assistant_messages WHERE thread_id = 'thread-history'")[0]?.values[0]?.[0], 0, 'persistence deletes unloaded messages from exact IDs without renderer history bodies')
assert.equal(db.exec("SELECT COUNT(*) FROM assistant_activities WHERE thread_id = 'thread-history'")[0]?.values[0]?.[0], 0, 'persistence deletes unloaded activities from exact IDs without renderer history bodies')

// Even an unrelated write must clean up old replays outside the loaded page.
const replayMessage = (id: string, ms: number, text: string, role: AssistantMessage['role'] = 'assistant'): AssistantMessage => ({
    ...currentMessage, id, role, text, createdAt: new Date(Date.parse(createdAt) + ms).toISOString()
})
const image = (path: string) => `Photo\n\nAttached files (1):\n1. a.png [IMAGE]\npath: ${path}\nmime: image/png\nsize: 42`
const replayRows = [
    replayMessage('assistant-message-live', 0, 'exact'),
    replayMessage('assistant-message-zyra-message:assistant:1', 600_000, 'exact'),
    replayMessage('assistant-message-space', 0, 'exact '),
    replayMessage('assistant-message-image', 0, image('/original.png'), 'user'),
    replayMessage('assistant-message-user-zyra-message:user:2', 300_000, image('/copy.png'), 'user'),
    replayMessage('assistant-message-repeat', 900_000, '', 'user'),
    replayMessage('boundary', 901_000, 'next', 'user'),
    replayMessage('assistant-message-user-zyra-message:user:3', 902_000, '', 'user')
]
const project = (messages: AssistantMessage[]) => upsertAssistantCanonicalTimelineProjection(db, { threadId: thread.id, messages, activities: [] })
const seedReplay = (messages: AssistantMessage[]) => replaceAssistantSnapshot(db, {
    ...snapshot, sessions: [{ ...session, threads: [{ ...thread, messages }] }]
})
const storedReplay = () => db.exec('SELECT hex(id), text FROM assistant_messages ORDER BY rowid')
project([])
assert.deepEqual(storedReplay(), [], 'an empty projection must leave an empty thread intact')
const repeat = replayMessage('assistant-message-live', 0, 'repeat', 'user')
const boundary = replayMessage('\uFEFFassistant-message-user-zyra-message:user:1000', 1_000, 'distinct user message', 'user')
const repeated = replayMessage('assistant-message-user-zyra-message:user:2000', 2_000, 'repeat', 'user')
seedReplay([repeat, boundary, repeated])
const originalRows = storedReplay()
assert.equal(originalRows[0]?.values.length, 3)
project([])
assert.deepEqual(storedReplay(), originalRows, 'a BOM stripped by SQL.js must not hide an intervening user')

// This user sorts after both sends as text, but falls between them in UTC.
const offsetTime = new Date(Date.parse(boundary.createdAt) + 3_600_000).toISOString().replace('Z', '+01:00')
seedReplay([repeat, { ...boundary, id: 'offset-user', createdAt: offsetTime }, repeated])
const offsetRows = storedReplay()
project([])
assert.deepEqual(storedReplay(), offsetRows, 'preserve user boundaries across UTC offsets')

// Simulate an incomplete candidate read that would otherwise erase the first send.
const replayExec = db.exec.bind(db)
let truncated = false
db.exec = (sql, params) => {
    const result = replayExec(sql, params)
    if (/rowid IN \(/i.test(sql) && result[0]?.values.length === 3) {
        result[0].values.splice(1, 1)
        truncated = true
    }
    return result
}
project([])
db.exec = replayExec
assert.ok(truncated)
assert.deepEqual(storedReplay(), offsetRows, 'retry the full read before reconciling an incomplete subset')

let substituted = false
db.exec = (sql, params) => {
    const result = replayExec(sql, params)
    if (/rowid IN \(/i.test(sql) && result[0]?.values.length === 3) {
        const values = result[0].values
        const boundary = values.findIndex(row => row[0] === 'offset-user')
        assert.ok(boundary >= 0)
        values[boundary] = [...values[0]!]
        substituted = true
    }
    return result
}
try {
    project([])
} finally {
    db.exec = replayExec
}
assert.ok(substituted)
assert.deepEqual(storedReplay(), offsetRows, 'a same-sized subset with the wrong identities must also fall back')

// Inferred deletion must be proved independently of a lossy key or body read.
for (const fault of ['missing boundary key', 'changed boundary role']) {
    let exercised = false
    db.exec = (sql, params) => {
        const result = replayExec(sql, params)
        if (!result[0] || exercised) return result
        const values = result[0].values
        if (fault === 'missing boundary key' && /CAST\(rowid AS REAL\)/i.test(sql)) {
            const index = values.findIndex(row => row[1] === 'offset-user')
            assert.ok(index >= 0)
            values.splice(index, 1)
            exercised = true
        } else if (fault === 'changed boundary role' && /rowid IN \(/i.test(sql)) {
            const boundary = values.find(row => row[0] === 'offset-user')!
            assert.ok(boundary)
            boundary[1] = 'assistant'
            exercised = true
        }
        return result
    }
    try {
        project([])
    } finally {
        db.exec = replayExec
    }
    assert.ok(exercised)
    assert.deepEqual(storedReplay(), offsetRows, fault)
}

seedReplay([repeat, repeated, replayMessage('\uFEFF' + repeated.id, 86_400_000, 'distinct', 'user')])
const collision = storedReplay()
project([])
assert.deepEqual(storedReplay(), collision, 'ambiguous IDs cannot authorize replay cleanup')

// The reported duplicate must never be rebound to an unrelated stored row.
for (const damaged of ['\uFEFF' + repeat.id, repeat.id + '\0suffix']) {
    seedReplay([repeat, replayMessage(damaged, 500, 'new text', 'user'), { ...repeated, text: 'new text' }])
    const before = storedReplay()
    assert.equal(before[0]?.values.length, 3)
    project([])
    assert.deepEqual(storedReplay(), before, 'keep both stored IDs when a decoded replay ID collides')
}

// Even when a separate pair is a true match, a damaged ID makes it unsafe
// to infer deletions from this read. Exercise the native and fallback guards.
for (const badKey of ['\uFEFFdamaged-id', 'damaged\0suffix']) {
    seedReplay([repeat, repeated, replayMessage(badKey, 86_400_000, 'other')])
    const before = storedReplay()
    project([])
    assert.deepEqual(storedReplay(), before, 'a damaged ID keeps automatic cleanup conservative')
}
const historic = replayMessage('assistant-message-pi-message:assistant:777', 0, 'old body')
const replacement = replayMessage('assistant-message-zyra-message:assistant:777', 86_400_000, 'new body')
seedReplay([historic, replacement])
project([])
assert.deepEqual(db.exec('SELECT id FROM assistant_messages')[0]?.values, [[replacement.id]], 'legacy aliases need no local replay candidate')

seedReplay(replayRows)
project([replayMessage('unrelated', 86_400_000, 'later')])
assert.deepEqual(db.exec(`
    SELECT id, text FROM assistant_messages
    WHERE id IN ('assistant-message-live', 'assistant-message-space', 'assistant-message-image', 'assistant-message-repeat')
    ORDER BY id
`)[0]?.values, [['assistant-message-repeat', ''], ['assistant-message-space', 'exact ']], 'preserve user boundaries and exact text')
project([replayMessage('assistant-message-pi-message:assistant:1', -86_400_000, 'legacy')])
assert.equal(db.exec("SELECT id FROM assistant_messages WHERE id = 'assistant-message-pi-message:assistant:1'").length, 0, 'aliases have no time limit')

const persistenceSource = readFileSync(new URL('../src/main/assistant/persistence.ts', import.meta.url), 'utf8')
assert.match(persistenceSource, /this\.pendingEvents\.unshift\(\.\.\.eventsToPersist\)/, 'a failed persistence batch remains queued for retry')
assert.match(persistenceSource, /async close\(\): Promise<void>[\s\S]*await this\.flush\(\)[\s\S]*this\.db\?\.close\(\)/, 'Assistant shutdown flushes pending events before closing SQLite')
assert.match(persistenceSource, /if \(databaseWriteError\) throw databaseWriteError/, 'SQL.js shutdown cannot report success after its database export fails')

const asyncQuestionEvent: AssistantDomainEvent = {
    sequence: 100, eventId: 'async-question', type: 'thread.user-input.updated', occurredAt: createdAt, sessionId: session.id, threadId: thread.id,
    payload: { threadId: thread.id, userInput: { id: 'async-input', requestId: 'async-request', mode: 'async',
        questions: [{ id: 'choice', header: 'Choice', question: 'Which branch?', type: 'text', options: [], required: true, allowOther: true }],
        status: 'pending', answers: null, turnId: null, createdAt, resolvedAt: null } }
}
const withAsync = applyAssistantDomainEvent(snapshot, asyncQuestionEvent)
assert.equal(withAsync.sessions[0].threads[0].hasPendingUserInputs, false, 'Answer-later questions do not put the running thread into a blocking phase')
replaceAssistantSnapshot(db, withAsync)
assert.equal(readAssistantTimelineProjectionRows(db, thread.id).pendingUserInputs[0]?.mode, 'async', 'Async question mode survives SQLite history hydration')
assert.equal(readAssistantPersistenceRecord(db).snapshot.sessions[0].threads[0].hasPendingUserInputs, false, 'Cold shell does not mistake async questions for blockers')

db.close()
console.log('Assistant history persistence contract: ok')
