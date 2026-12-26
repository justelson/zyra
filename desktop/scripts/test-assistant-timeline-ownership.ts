import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { mock } from 'bun:test'
import initSqlJs, { type Database } from 'sql.js/dist/sql-asm.js'
import type { AssistantDomainEvent, AssistantHistoryBodyRef, AssistantSession, AssistantSnapshot } from '../src/shared/assistant/contracts'
import { createDefaultAssistantSnapshot, applyAssistantDomainEvent } from '../src/shared/assistant/projector'
import { createAssistantThread } from '../src/main/assistant/service-state'
import { createAssistantSessionRecord, createRunningLatestTurn } from '../src/main/assistant/service-records'
import { initializeAssistantPersistenceSchema } from '../src/main/assistant/persistence-utils'
import { persistAssistantEvent, replaceAssistantSnapshot, upsertAssistantCanonicalTimelineProjection } from '../src/main/assistant/persistence-write'
import { readAssistantActivity, readAssistantHistoryAroundMessage, readAssistantHistoryPage, readAssistantReviewIndex, readAssistantTurnDetail } from '../src/main/assistant/persistence-history'
import { readAssistantSnapshot, readAssistantTimelineProjectionRows } from '../src/main/assistant/persistence-read'
import { searchAssistantChatsFallback } from '../src/main/assistant/assistant-search-index'
// Native SQLite and the FTS worker are covered by test-assistant-native-fork-search.

const noop = () => undefined
mock.module('electron-log', () => ({ default: { info: noop, warn: noop, error: noop, debug: noop } }))
mock.module('electron', () => ({
    app: { getPath: tmpdir, isReady: () => true, on: noop, once: noop },
    BrowserWindow: class { static getAllWindows() { return [] } },
    screen: { getAllDisplays: () => [] }, nativeImage: {}, webContents: {},
    safeStorage: { isEncryptionAvailable: () => false }, shell: {}, globalShortcut: {}
}))
const { projectCanonicalTimeline, AssistantService } = await import('../src/main/assistant/service')
const epoch = 1_790_000_000_000
const at = (ms: number) => new Date(epoch + ms).toISOString()
const callId = 'copied-command'
const activityId = 'zyra-tool-' + callId
const reference = (canonicalChatId: string): AssistantHistoryBodyRef => ({
    version: 1, canonicalChatId, entryIndex: 2, entryId: 'result', entrySha256: 'a'.repeat(64),
    toolCallId: callId, toolName: 'bash', bodyBytes: 800_000, contentTypes: ['text'], imageCount: 0
})

// A fork preserves the transcript's original IDs and timestamps. The local
// turn IDs and deferred tool destinations belong to each chat separately.
function chat(owner: string) {
    const entry = (id: string, ms: number, role: string, content: unknown[], extra = {}) => ({
        id, type: 'message', timestamp: at(ms), message: { role, timestamp: epoch + ms, content, ...extra }
    })
    const text = (body: string) => [{ type: 'text', text: body }]
    const entries = [
        entry('first', 0, 'user', text('Shared introduction')),
        entry('tool', 1, 'assistant', [{ type: 'toolCall', id: callId, name: 'bash', arguments: { command: 'echo fixture' } }]),
        { ...entry('result', 2, 'toolResult', [], { toolCallId: callId, toolName: 'bash' }), historyBodyRef: reference(owner) },
        entry('reply', 3, 'assistant', text('Copied response'), { zyraCanonicalMessage: { canonicalMessageId: 'voice_copied' } }),
        entry('last', 4, 'user', text('Shared followup')),
        entry('answer', 5, 'assistant', text('Closing answer for ' + owner))
    ]
    const { messages, activities } = projectCanonicalTimeline(entries, owner, owner, at(0), 0)
    assert.equal(messages.length, 4)
    assert.equal(activities[0]?.id, activityId)
    const thread = createAssistantThread(at(0))
    thread.id = 'thread-' + owner
    thread.providerThreadId = owner
    thread.messages = messages
    thread.activities = activities
    thread.messageCount = messages.length
    thread.activityCount = activities.length
    thread.latestTurn = { ...createRunningLatestTurn(messages[3]!.turnId!, at(4)), state: 'completed',
        completedAt: at(5), assistantMessageId: messages[3]!.id }
    const session = createAssistantSessionRecord({ sessionId: 'session-' + owner, projectPath: null, title: owner, thread, createdAt: at(0) })
    return { session, thread, owner }
}
type Chat = ReturnType<typeof chat>
function snapshot(...sessions: AssistantSession[]): AssistantSnapshot {
    return { ...createDefaultAssistantSnapshot(), sessions, selectedSessionId: sessions[0]!.id }
}
function patch(db: Database, state: AssistantSnapshot, { session, thread }: Chat,
    payload: Record<string, unknown>, type: AssistantDomainEvent['type'] = 'thread.updated') {
    const event: AssistantDomainEvent = { type, eventId: 'event-' + (state.snapshotSequence + 1),
        sequence: state.snapshotSequence + 1, occurredAt: at(10), threadId: thread.id, sessionId: session.id,
        payload: { sessionId: session.id, threadId: thread.id, ...payload } }
    const updated = applyAssistantDomainEvent(state, event)
    persistAssistantEvent(db, event, updated)
    return updated
}

function checkChat(db: Database, { owner, thread }: Chat) {
    const threadId = thread.id
    const ids = thread.messages.map(message => message.id)
    const rows = readAssistantTimelineProjectionRows(db, threadId)
    assert.deepEqual(rows.messages.map(message => [message.id, message.text, message.turnId]),
        thread.messages.map(message => [message.id, message.text, message.turnId]), owner + ': all four messages keep their original IDs and content')
    assert.deepEqual(rows.activities.map(activity => activity.id), [activityId])
    assert.equal((readAssistantActivity(db, threadId, activityId)?.payload?.historyBodyRef as AssistantHistoryBodyRef)?.canonicalChatId, owner)
    const cold = readAssistantSnapshot(db).sessions.flatMap(session => session.threads).find(row => row.id === threadId)
    assert.equal(cold?.messageCount, 4)
    assert.equal(cold?.activityCount, 1)
    assert.equal(cold?.latestTurn?.assistantMessageId, ids[3])
    const page = readAssistantHistoryPage(db, { threadId, turnLimit: 1 })
    assert.deepEqual(page.messages.map(row => row.id), ids.slice(2))
    assert.ok(page.pageInfo.oldestCursor)
    const older = readAssistantHistoryPage(db, { threadId, before: page.pageInfo.oldestCursor, turnLimit: 1 })
    assert.deepEqual(older.messages.map(row => row.id), ids.slice(0, 2))
    assert.equal(older.activities[0]?.id, activityId)
    assert.ok(older.pageInfo.newestCursor)
    const newer = readAssistantHistoryPage(db, { threadId, after: older.pageInfo.newestCursor, turnLimit: 1 })
    assert.deepEqual(newer.messages.map(row => row.id), ids.slice(2))
    const match = searchAssistantChatsFallback(db, { query: 'Closing answer for ' + owner }).matches
    assert.deepEqual(match.map(row => [row.threadId, row.messageId]), [[threadId, ids[3]]])
    const jump = readAssistantHistoryAroundMessage(db, { threadId, messageId: ids[3]! })
    assert.equal(jump.messageId, ids[3])
    assert.ok(jump.page.messages.some(row => row.id === ids[3] && row.text === thread.messages[3]!.text))
    const review = readAssistantReviewIndex(db, threadId)
    assert.deepEqual(review.turns.reverse().flatMap(turn => [turn.prompt?.id, turn.response?.id]), ids)
    assert.deepEqual(readAssistantTurnDetail(db, threadId, thread.messages[0]!.turnId!).messages.map(row => row.id), ids.slice(0, 2))
}

async function checkBodies(db: Database, state: AssistantSnapshot, owners: string[]) {
    // Exercise the real activity ownership check and cache. Only the remote
    // body fetch is synthetic, and carries the chat ID it was asked for.
    const reader = Object.assign(Object.create(AssistantService.prototype), {
        ensureReady: async () => {}, state: { snapshot: state }, getSessionRuntimeCwd: () => process.cwd(),
        canonicalHistoryBodyCache: new Map(), canonicalHistoryBodyCacheBytes: 0,
        persistence: { readActivity: (threadId: string, id: string) => readAssistantActivity(db, threadId, id) },
        runtime: { readCanonicalHistoryEntryBody: async (owner: string) => ({
            entry: { id: 'result', type: 'message', message: { role: 'toolResult', toolCallId: callId, toolName: 'bash',
                content: [{ type: 'text', text: 'body ' + owner }] } }
        }) }
    }) as InstanceType<typeof AssistantService>
    for (const owner of [...owners, ...owners]) {
        const result = await reader.hydrateHistoryBody({ activityId, ref: reference(owner) })
        assert.equal(result.body.payload.output, 'body ' + owner)
        await assert.rejects(reader.hydrateHistoryBody({ activityId, ref: { ...reference(owner), bodyBytes: 1 } }), /stored activity/)
    }
}

async function exercise(db: Database, first: Chat, second: Chat) {
    const both = snapshot(first.session, second.session)
    const blank = both.sessions.map(session => ({ ...session, threads: session.threads.map(thread => ({
        ...thread, messages: [], activities: [], messageCount: 0, activityCount: 0
    })) }))
    replaceAssistantSnapshot(db, snapshot(...blank))
    const project = ({ thread }: Chat, start = 0) => upsertAssistantCanonicalTimelineProjection(db, {
        threadId: thread.id, messages: thread.messages.slice(start), activities: thread.activities
    })
    project(first)
    project(second)
    for (const chat of [first, second]) checkChat(db, chat)
    project(first, 1)
    project(second, 2)
    for (const chat of [first, second]) checkChat(db, chat)
    await checkBodies(db, both, [first.owner, second.owner])
    replaceAssistantSnapshot(db, both)
    for (const chat of [first, second]) checkChat(db, chat)
    for (const [target, untouched] of [[first, second], [second, first]] as const) {
        const changed = { ...target.thread.messages[3]!, text: 'Changed closing answer' }
        const updated = patch(db, both, target, { patch: { messages: [changed] } })
        checkChat(db, untouched)
        assert.equal(readAssistantTimelineProjectionRows(db, target.thread.id).messages[3]?.text, changed.text)
        patch(db, updated, target, { removedMessageIds: [changed.id], removedActivityIds: [activityId] })
        assert.equal(readAssistantTimelineProjectionRows(db, target.thread.id).messages.length, 3)
        assert.equal(readAssistantActivity(db, target.thread.id, activityId), null)
        checkChat(db, untouched)
        project(target)
        checkChat(db, target)
    }
    // A free original key must not duplicate a surviving fork's saved copy.
    patch(db, both, first, {}, 'session.deleted')
    project(second)
    checkChat(db, second)
}

// Same-chat cache repair is the one legitimate owner transfer. A third,
// unrelated chat can already own the very same raw transcript keys.
function checkRepair(db: Database, otherFirst: boolean) {
    const target = chat('source'), imported = chat('source'), other = chat('other')
    imported.thread.id = 'assistant-thread:shared:source'
    Object.assign(imported.session, {
        id: 'assistant-session:shared:source', activeThreadId: imported.thread.id, threadIds: [imported.thread.id]
    })
    const partial = { ...target.thread, latestTurn: null, messages: target.thread.messages.slice(0, 3), messageCount: 3 }
    partial.messages[1] = { ...partial.messages[1]!, text: 'Unfinished prefix', streaming: true }
    const existing = { ...target.session, threads: [partial] }
    const before = otherFirst
        ? snapshot(other.session, existing, imported.session)
        : snapshot(imported.session, existing, other.session)
    replaceAssistantSnapshot(db, before)
    // A stale or mismatched merge cannot move or discard an unrelated fork.
    const rejected = patch(db, before, other, {
        duplicateSessionId: imported.session.id, duplicateThreadId: imported.thread.id
    }, 'session.merged')
    assert.equal(rejected.sessions.length, 3)
    assert.equal(readAssistantSnapshot(db).sessions.length, 3)
    checkChat(db, imported)
    checkChat(db, other)
    const after = patch(db, rejected, target, {
        duplicateSessionId: imported.session.id, duplicateThreadId: imported.thread.id
    }, 'session.merged')
    assert.equal(after.sessions.length, 2)
    assert.equal(readAssistantSnapshot(db).sessions.length, 2)
    checkChat(db, target)
    checkChat(db, other)
}

const SQL = await initSqlJs()
const db = new SQL.Database()
try {
    initializeAssistantPersistenceSchema(db)
    await exercise(db, chat('source'), chat('fork'))
    await exercise(db, chat('fork'), chat('source'))
    checkRepair(db, true)
    checkRepair(db, false)
} finally {
    db.close()
}
console.log('Forked chat IDs, search, history, deferred tools, snapshots and isolated updates: ok')
