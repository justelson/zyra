import assert from 'node:assert/strict'
import initSqlJs from 'sql.js/dist/sql-asm.js'
import type { Database } from 'sql.js/dist/sql-asm.js'
import type { AssistantDomainEvent, AssistantPendingApproval, AssistantPendingUserInput } from '../src/shared/assistant/contracts'
import { createDefaultAssistantSnapshot, applyAssistantDomainEvent } from '../src/shared/assistant/projector'
import { createAssistantThread } from '../src/main/assistant/service-state'
import { createAssistantSessionRecord } from '../src/main/assistant/service-records'
import { initializeAssistantPersistenceSchema, readAssistantMetaValue } from '../src/main/assistant/persistence-utils'
import { persistAssistantEvent, persistAssistantSnapshotMeta, replaceAssistantSnapshot } from '../src/main/assistant/persistence-write'
import { readAssistantPendingUserInput, readAssistantTimelineProjectionRows } from '../src/main/assistant/persistence-read'
import { openNativeAssistantDatabase } from '../src/main/assistant/native-sqlite-adapter'

const at = '2026-10-01T19:00:00.000Z'
const question: AssistantPendingUserInput = {
    id: 'durable-question', requestId: 'legacy-request',
    questions: [{ id: 'choice', header: 'Choice', question: 'Which?', type: 'text', options: [], required: true, allowOther: false }],
    status: 'resolved', answers: { choice: 'Small fix' }, responseMessageId: 'answer',
    turnId: 'turn', createdAt: at, resolvedAt: at
}
const approval: AssistantPendingApproval = {
    id: 'durable-approval', requestId: 'legacy-approval-request', requestType: 'command',
    title: 'Allow command', status: 'resolved', decision: 'acceptOnce', turnId: 'turn', createdAt: at, resolvedAt: at
}

function checkMetadataWrites(db: Database, backend: string) {
    const snapshot = createDefaultAssistantSnapshot()
    const thread = createAssistantThread(at)
    const session = createAssistantSessionRecord({ sessionId: 'meta-session', title: 'Initial', projectPath: null, createdAt: at, thread })
    session.titleManuallySet = true
    session.settled = false
    snapshot.sessions = [session]
    snapshot.selectedSessionId = session.id
    snapshot.knownModels = [{ id: 'model', label: 'Before' }]
    replaceAssistantSnapshot(db, snapshot)
    const changes = () => Number(db.exec('SELECT total_changes()')[0]!.values[0]![0])
    const initial = changes()
    persistAssistantSnapshotMeta(db, snapshot)
    assert.equal(changes(), initial, `${backend}: replaying identical metadata writes no rows`)

    session.title = 'Changed'
    thread.state = 'ready'
    snapshot.snapshotSequence = 3
    snapshot.updatedAt = at
    const event: AssistantDomainEvent = {
        eventId: 'update', type: 'thread.updated', sequence: 3, occurredAt: at,
        sessionId: session.id, threadId: thread.id, payload: { patch: { state: thread.state } }
    }
    persistAssistantEvent(db, event, snapshot)
    assert.equal(changes() - initial, 4, `${backend}: one write each for sequence, timestamp, session and thread`)
    assert.equal(readAssistantMetaValue(db, 'snapshotSequence'), '3')
    assert.equal(readAssistantMetaValue(db, 'updatedAt'), at)

    session.title = 'Session without a matching thread'
    session.settled = true
    snapshot.knownModels[0]!.label = 'After'
    snapshot.selectedSessionId = null
    persistAssistantEvent(db, { ...event, threadId: 'missing' }, snapshot)
    assert.equal(db.exec('SELECT title FROM assistant_sessions WHERE id = ?', [session.id])[0]!.values[0]![0], session.title)
    assert.equal(readAssistantMetaValue(db, `canonicalSettlement:${session.id}`), JSON.stringify({ settled: true, settlementManual: false }))
    assert.equal(readAssistantMetaValue(db, 'knownModels'), JSON.stringify(snapshot.knownModels))
    assert.equal(readAssistantMetaValue(db, 'selectedSessionId'), null)
    console.log(`${backend}: metadata replay, changed values and single session writes: ok`)
}

function checkStreamingReplay(db: Database, backend: string) {
    const thread = createAssistantThread(at)
    const snapshot = createDefaultAssistantSnapshot()
    const session = createAssistantSessionRecord({ sessionId: 'replay-session', title: 'Replay', projectPath: null, createdAt: at, thread })
    snapshot.sessions = [session]
    const incoming = { id: 'assistant-message-zyra-message:assistant:123', role: 'assistant' as const,
        text: 'same', turnId: 'turn', streaming: true, createdAt: at, updatedAt: at }
    thread.messages = [
        { ...incoming, id: 'assistant-message-pi-message:assistant:123', text: 'old alias' },
        { ...incoming, id: 'assistant-message-local' },
        { ...incoming, id: 'assistant-message-earlier', createdAt: '2026-10-01T18:00:00.000Z' },
        { ...incoming, id: 'assistant-message-other', text: 'different' },
        { ...incoming, id: 'assistant-message-user', role: 'user' }
    ]
    replaceAssistantSnapshot(db, snapshot)
    thread.messages.push(incoming)
    const exec = db.exec.bind(db)
    const replayReads: string[][] = []
    db.exec = (...args: Parameters<typeof exec>) => {
        const result = exec(...args)
        if (/FROM assistant_messages\b/i.test(args[0])) replayReads.push(result[0]?.columns ?? [])
        return result
    }
    try {
        persistAssistantEvent(db, {
            eventId: 'delta', type: 'thread.message.assistant.delta', sequence: 1, occurredAt: at,
            sessionId: session.id, threadId: thread.id, payload: { messageId: incoming.id }
        }, snapshot)
    } finally { db.exec = exec }
    assert.deepEqual(exec('SELECT id FROM assistant_messages ORDER BY id')[0]!.values, [
        ['assistant-message-earlier'], ['assistant-message-other'], ['assistant-message-user'], [incoming.id]
    ], backend + ': only the historic alias and matching local replay are removed')
    assert.deepEqual(replayReads, [['id', 'role', 'text', 'created_at']], backend + ': read only replay identity fields on a delta')
}

function checkPersistence(db: Database, backend: string) {
    initializeAssistantPersistenceSchema(db)
    checkStreamingReplay(db, backend)
    checkMetadataWrites(db, backend)
    const thread = createAssistantThread(at)
    thread.id = 'request-thread'
    thread.state = 'ready'
    thread.pendingUserInputs = [question]
    thread.pendingApprovals = [approval]
    const snapshot = createDefaultAssistantSnapshot()
    snapshot.sessions = [createAssistantSessionRecord({ sessionId: 'request-session', title: 'Requests', projectPath: null, createdAt: at, thread })]
    replaceAssistantSnapshot(db, snapshot)
    let sequence = 0
    const write = (type: 'thread.user-input.updated' | 'thread.approval.updated', value: AssistantPendingUserInput | AssistantPendingApproval) => {
        if (type === 'thread.user-input.updated') thread.pendingUserInputs = [value as AssistantPendingUserInput]
        else thread.pendingApprovals = [value as AssistantPendingApproval]
        const event: AssistantDomainEvent = {
            eventId: `event-${++sequence}`, type, sequence, occurredAt: at, sessionId: 'request-session', threadId: thread.id,
            payload: { threadId: thread.id, [type === 'thread.user-input.updated' ? 'userInput' : 'approval']: value }
        }
        persistAssistantEvent(db, event, snapshot)
        return event
    }

    // Recovery preserves the durable row ID while enriching its request identity.
    const recovered = { ...question, requestId: 'canonical-request' }
    const event = write('thread.user-input.updated', recovered)
    persistAssistantEvent(db, event, snapshot)
    assert.deepEqual(readAssistantTimelineProjectionRows(db, thread.id).pendingUserInputs, [{ ...recovered, mode: 'blocking' }], `${backend}: legacy input defaults to blocking after recovery and replay`)
    write('thread.user-input.updated', { ...recovered, id: 'new-projection-id' })
    assert.equal(readAssistantTimelineProjectionRows(db, thread.id).pendingUserInputs.length, 1, `${backend}: request identity still reconciles changed projection IDs`)
    write('thread.approval.updated', { ...approval, requestId: 'canonical-approval-request' })
    assert.equal(db.exec('SELECT request_id FROM assistant_pending_approvals WHERE id = ?', [approval.id])[0]!.values[0]![0], 'canonical-approval-request', `${backend}: approvals accept stable row ID updates`)
    assert.equal(readAssistantPendingUserInput(db, recovered.requestId), null, `${backend}: resolved records never restore a pending form`)
    const pending = { ...question, id: 'cold-pending', requestId: 'cold-request', status: 'pending' as const, answers: null, resolvedAt: null, responseMessageId: null }
    write('thread.user-input.updated', pending)
    assert.deepEqual(readAssistantPendingUserInput(db, pending.requestId), { threadId: thread.id, userInput: { ...pending, mode: 'blocking' } }, `${backend}: exact indexed lookup restores saved request ownership and schema`)
    assert.equal(readAssistantPendingUserInput(db, 'missing-request'), null)
    assert.equal(readAssistantPendingUserInput(db, "' OR 1=1 --"), null, `${backend}: request identity is bound, not interpreted as SQL`)
    console.log(`${backend}: stable IDs, request IDs, replay, and approval writes: ok`)

    for (const [type, original, table] of [
        ['thread.user-input.updated', question, 'assistant_pending_user_inputs'],
        ['thread.approval.updated', approval, 'assistant_pending_approvals']
    ] as const) {
        const left = { ...original, id: `${table}-left`, requestId: `${table}-legacy` }
        const right = { ...original, id: `${table}-right`, requestId: `${table}-canonical` }
        const unrelated = { ...original, id: `${table}-unrelated`, requestId: `${table}-unrelated-request`, status: 'pending' as const }
        write(type, left); write(type, right); write(type, unrelated)
        const merged = { ...left, requestId: right.requestId }
        const replay = write(type, merged)
        for (let retry = 0; retry < 3; retry++) persistAssistantEvent(db, replay, snapshot)
        assert.deepEqual(db.exec(`SELECT id, request_id FROM ${table} WHERE id IN (?, ?) ORDER BY id`, [left.id, right.id])[0]!.values, [[left.id, right.requestId]], `${backend}: both stored aliases converge without another unique-constraint failure`)
        assert.equal(db.exec(`SELECT status FROM ${table} WHERE id = ?`, [unrelated.id])[0]!.values[0]![0], 'pending', 'Unrelated pending requests survive alias reconciliation')

        const projectedAliases = structuredClone(snapshot)
        const target = projectedAliases.sessions[0]!.threads[0]!
        if (type === 'thread.user-input.updated') target.pendingUserInputs = [left, right, unrelated] as AssistantPendingUserInput[]
        else target.pendingApprovals = [left, right, unrelated] as AssistantPendingApproval[]
        const projected = applyAssistantDomainEvent(projectedAliases, replay).sessions[0]!.threads[0]!
        const values = type === 'thread.user-input.updated' ? projected.pendingUserInputs : projected.pendingApprovals
        assert.deepEqual(values.map(value => value.id), [merged.id, unrelated.id], 'Projection collapses both aliases while keeping unrelated requests')
        assert.equal((type === 'thread.user-input.updated' ? target.pendingUserInputs : target.pendingApprovals).length, 3, 'Projection preserves its previous snapshot')

        // A colliding provider ID from another chat must never steal this row.
        const foreignThread = createAssistantThread(at)
        foreignThread.id = `${table}-foreign-thread`
        snapshot.sessions[0]!.threads.push(foreignThread)
        snapshot.sessions[0]!.threadIds.push(foreignThread.id)
        persistAssistantEvent(db, { ...replay, type: 'thread.created', threadId: foreignThread.id }, snapshot)
        const foreign = { ...merged, requestId: `${table}-foreign-request` }
        if (type === 'thread.user-input.updated') foreignThread.pendingUserInputs = [foreign as AssistantPendingUserInput]
        else foreignThread.pendingApprovals = [foreign as AssistantPendingApproval]
        const failedSnapshot = { ...snapshot, snapshotSequence: 99, updatedAt: at, selectedSessionId: 'failed' }
        assert.throws(() => persistAssistantEvent(db, { ...replay, threadId: foreignThread.id, payload: { [type === 'thread.user-input.updated' ? 'userInput' : 'approval']: foreign } }, failedSnapshot), /collision across threads/, 'Cross-thread collision rolls back instead of overwriting a different question')
        assert.equal(readAssistantMetaValue(db, 'snapshotSequence'), String(snapshot.snapshotSequence))
        assert.equal(readAssistantMetaValue(db, 'updatedAt'), snapshot.updatedAt)
        assert.equal(readAssistantMetaValue(db, 'selectedSessionId'), snapshot.selectedSessionId)
        assert.deepEqual(db.exec(`SELECT thread_id, request_id FROM ${table} WHERE id = ?`, [merged.id])[0]!.values, [[thread.id, merged.requestId]])
    }
    console.log(`${backend}: existing aliases, replay retries, projection deduplication, unrelated requests, and cross-thread rollback: ok`)

    // A failed batch must not prevent subsequent, unrelated writes once replayed.
    thread.messages = [{ id: 'later-answer', role: 'assistant', text: 'Saved after the recovered question', turnId: 'turn', streaming: false, createdAt: at, updatedAt: at }]
    persistAssistantEvent(db, { ...event, eventId: 'later-event', sequence: ++sequence, type: 'thread.message.assistant.completed', payload: { messageId: 'later-answer' } }, snapshot)
    assert.equal(readAssistantTimelineProjectionRows(db, thread.id).messages[0]!.id, 'later-answer')

    const projected = applyAssistantDomainEvent(snapshot, { ...event, payload: { userInput: { ...thread.pendingUserInputs[0]!, requestId: 'latest-request' }, threadId: thread.id } })
    assert.equal(projected.sessions[0]!.threads[0]!.pendingUserInputs.length, 1, 'Question projection updates a stable ID instead of appending a duplicate')
}

const SQL = await initSqlJs()
for (const [backend, db] of [['sql.js', new SQL.Database()], ['native SQLite', await openNativeAssistantDatabase(':memory:')]] as const) {
    try { checkPersistence(db, backend) } finally { db.close() }
}
