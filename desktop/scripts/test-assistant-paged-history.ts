import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import initSqlJs from 'sql.js/dist/sql-asm.js'
import type { AssistantActivity, AssistantMessage, AssistantProposedPlan, AssistantSession, AssistantThread } from '../src/shared/assistant/contracts'
import { compareAssistantTimelineOrderKeys, getAssistantTimelineOrderKey } from '../src/shared/assistant/timeline-order'
import {
    ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS,
    ASSISTANT_HISTORY_PAGE_MAX_RECORDS,
    INITIAL_ASSISTANT_HISTORY_TURN_LIMIT,
    INITIAL_ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS,
    INITIAL_ASSISTANT_HISTORY_PAGE_MAX_RECORDS,
    readAssistantActivity,
    readAssistantHistoryAroundMessage,
    readAssistantHistoryPage,
    readAssistantReviewIndex,
    readAssistantThreadDetail,
    readAssistantTurnDetail,
    searchAssistantTurns
} from '../src/main/assistant/persistence-history'
import {
    ASSISTANT_ACTIVITY_PAYLOAD_MAX_CHARACTERS,
    assistantActivityPayloadColumns,
    assistantActivityPayloadFits,
    serializeAssistantActivityPayload
} from '../src/main/assistant/persistence-activity-payload'
import { initializeAssistantPersistenceSchema } from '../src/main/assistant/persistence-utils'
import { readAssistantPersistenceRecord, readHydratedThreadDetails } from '../src/main/assistant/persistence-read'
import { CanonicalHistoryRefreshTracker, shouldRefreshCanonicalHistory } from '../src/main/assistant/canonical-history-refresh-policy'
import { replaceAssistantSnapshot, upsertAssistantCanonicalTimelineProjection } from '../src/main/assistant/persistence-write'
import { createDefaultSnapshot } from '../src/main/assistant/projector'
import { toAssistantShellSnapshot } from '../src/main/assistant/persistence-snapshot'
import {
    ACTIVE_ASSISTANT_HISTORY_MAX_RECORDS,
    applyAssistantHistoryPage,
    applyAssistantRetainedHistory,
    applyAssistantThreadDetail,
    boundAssistantActiveHistoryWindow,
    dematerializeAssistantHistories,
    hasRenderableAssistantRetainedHistory,
    isAssistantRetainedHistoryFresh,
    DETAIL_CACHE_MAX_TIMELINE_CHARACTERS,
    formatAssistantHistoryLoadError,
    hasAssistantPersistedThreadContent,
    pruneAssistantHistoryCache,
    replaceAssistantVisibleHistory,
    shouldPreserveAssistantLoadedHistoryRange,
    shouldRehydrateAssistantHistoryAfterCanonicalEvent,
    shouldShowAssistantThreadHistoryLoader
} from '../src/renderer/src/lib/assistant/assistant-history-state'
import { computeStableAssistantTimelineRows } from '../src/renderer/src/pages/assistant/assistant-virtual-timeline-rows'
import { buildAssistantDiffTurns } from '../src/renderer/src/pages/assistant/assistant-diff-turns'
import { getAssistantThreadHydrationRevision } from '../src/renderer/src/lib/assistant/assistant-thread-hydration-revision'
import { estimateAssistantTimelineCollectionsCharacters } from '../src/renderer/src/lib/assistant/session-hydration-cache'
import type { TimelineDisplayRow } from '../src/renderer/src/pages/assistant/assistant-timeline-helpers'
import { createAssistantLongHistoryFixture } from './fixtures/assistant-long-history-fixture'
import {
    ASSISTANT_DEVELOPMENT_HEAVY_SESSION_ID,
    createAssistantDevelopmentChatFixtures
} from '../src/main/assistant/development-chat-fixtures'

const at = (minute: number) => new Date(Date.parse('2026-07-16T10:00:00.000Z') + minute * 60_000).toISOString()
assert.equal(shouldRefreshCanonicalHistory({ canonicalModifiedAt: at(1), persistedCanonicalModifiedAt: at(1), canonicalEntryCount: 50, persistedCanonicalEntryCount: 50 }), false, 'an up-to-date persisted chat must not rescan canonical history on every launch')
assert.equal(shouldRefreshCanonicalHistory({ canonicalModifiedAt: at(2), persistedCanonicalModifiedAt: at(1), canonicalEntryCount: 50, persistedCanonicalEntryCount: 50 }), true, 'a newer canonical transcript requests background reconciliation')
assert.equal(shouldRefreshCanonicalHistory({ canonicalModifiedAt: at(1), persistedCanonicalModifiedAt: at(1), canonicalEntryCount: 49, persistedCanonicalEntryCount: 50 }), true, 'canonical truncation requests background reconciliation even when local counters include extra activity kinds')
assert.equal(shouldRefreshCanonicalHistory({ canonicalModifiedAt: at(1), persistedCanonicalModifiedAt: null, canonicalEntryCount: 50, persistedCanonicalEntryCount: null }), true, 'legacy threads reconcile once to persist an explicit canonical revision')
const refreshTracker = new CanonicalHistoryRefreshTracker()
const firstRefreshGeneration = refreshTracker.mark('canonical:test')
const secondRefreshGeneration = refreshTracker.mark('canonical:test')
assert.equal(refreshTracker.clearIfCurrent('canonical:test', firstRefreshGeneration), false, 'an older in-flight refresh cannot erase a newer transcript change')
assert.equal(refreshTracker.current('canonical:test'), secondRefreshGeneration)
assert.equal(refreshTracker.clearIfCurrent('canonical:test', secondRefreshGeneration), true)
assert.equal(shouldRehydrateAssistantHistoryAfterCanonicalEvent({
    type: 'thread.updated',
    threadId: 'paged-thread',
    payload: { threadId: 'paged-thread', patch: { canonicalHistoryEntryCount: 500 } }
}, 'paged-thread'), true, 'canonical reconciliation invalidates stale local pageInfo for the selected thread')
assert.equal(shouldRehydrateAssistantHistoryAfterCanonicalEvent({
    type: 'thread.updated',
    threadId: 'paged-thread',
    payload: { threadId: 'paged-thread', patch: { state: 'ready' } }
}, 'paged-thread'), false, 'ordinary thread state changes do not remount history')
assert.equal(shouldRehydrateAssistantHistoryAfterCanonicalEvent({
    type: 'thread.updated',
    threadId: 'other-thread',
    payload: { threadId: 'other-thread', patch: { canonicalHistoryEntryCount: 500 } }
}, 'paged-thread'), false, 'another thread cannot invalidate the selected history page')
const messages: AssistantMessage[] = []
const activities: AssistantActivity[] = []
const proposedPlans: AssistantProposedPlan[] = []
for (let index = 1; index <= 4; index += 1) {
    const turnId = `turn-${index}`
    messages.push({ id: `user-${index}`, role: 'user', text: `Prompt ${index}`, turnId, streaming: false, timelineSequence: index * 10, createdAt: at(index), updatedAt: at(index) })
    activities.push({
        id: `activity-${index}`,
        kind: index === 2 ? 'file-change' : index === 4 ? 'error' : 'command',
        tone: index === 4 ? 'warning' : 'tool',
        summary: index === 4 ? 'Assistant interrupted' : `Tool ${index}`,
        ...(index === 4 ? { detail: 'Request was aborted' } : {}),
        turnId,
        ...(index === 4 ? { turnTerminalOutcome: 'interrupted' as const } : {}),
        // The interrupted turn ends after its last visible assistant text.
        timelineSequence: index * 10 + (index === 4 ? 3 : 1),
        createdAt: at(index),
        payload: index === 2 ? {
            category: 'file-change',
            provider: 'pi',
            status: 'completed',
            source: 'provider-result',
            authoritative: true,
            revision: 2,
            paths: ['src/review-index.ts'],
            createdPaths: [],
            changes: [{ path: 'src/review-index.ts', kind: 'update', diff: '@@ -1 +1 @@\n-old\n+new' }],
            patch: '--- a/src/review-index.ts\n+++ b/src/review-index.ts\n@@ -1 +1 @@\n-old\n+new',
            fileCount: 1,
            startedAt: at(index),
            completedAt: at(index)
        } : index === 4 ? {
            status: 'cancelled',
            stopReason: 'error',
            completedAt: at(index)
        } : { status: 'completed' }
    })
    messages.push({ id: `assistant-${index}`, role: 'assistant', text: `Response ${index}`, turnId, streaming: false, timelineSequence: index * 10 + 2, createdAt: at(index), updatedAt: at(index) })
}
proposedPlans.push({ id: 'plan-3', turnId: 'turn-3', planMarkdown: 'Plan three', timelineSequence: 33, createdAt: at(3), updatedAt: at(3) })

const thread: AssistantThread = {
    id: 'paged-thread', providerThreadId: null, source: 'root', parentThreadId: null, providerParentThreadId: null,
    subagentDepth: null, agentNickname: null, agentRole: null, model: 'test', cwd: 'C:/fixture',
    messageCount: messages.length, activityCount: activities.length, proposedPlanCount: proposedPlans.length,
    lastSeenCompletedTurnId: 'turn-4', runtimeMode: 'approval-required', interactionMode: 'default', state: 'ready',
    lastError: null, createdAt: at(0), updatedAt: at(4), latestTurn: null,
    hasPendingApprovals: false, hasPendingUserInputs: false, hasActivePlan: false,
    activePlan: null, messages, activities, proposedPlans, pendingApprovals: [], pendingUserInputs: []
}
const session: AssistantSession = {
    id: 'paged-session', title: 'Paged fixture', mode: 'work', projectPath: 'C:/fixture', playgroundLabId: null,
    pendingLabRequest: null, archived: false, createdAt: at(0), updatedAt: at(4), activeThreadId: thread.id,
    threadIds: [thread.id], threads: [thread]
}
const snapshot = createDefaultSnapshot()
snapshot.selectedSessionId = session.id
snapshot.sessions = [session]

const SQL = await initSqlJs()
const legacySchemaDb = new SQL.Database()
legacySchemaDb.run(`
    CREATE TABLE assistant_activities (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        tone TEXT NOT NULL,
        summary TEXT NOT NULL,
        detail TEXT,
        turn_id TEXT,
        timeline_sequence INTEGER,
        created_at TEXT NOT NULL,
        payload_json TEXT
    )
`)
initializeAssistantPersistenceSchema(legacySchemaDb)
assert.equal(
    legacySchemaDb.exec('PRAGMA table_info(assistant_activities)')[0]?.values.some((row) => row[1] === 'turn_terminal_outcome'),
    true,
    'existing Assistant databases add the nullable terminal-outcome column without a reset'
)
legacySchemaDb.close()

const recoveredTurnId = 'turn-recovered-after-assistant-error'
const recoveredErrorActivityId = 'shared-error:synthetic-recovered-attempt'
const recoveredFinalToolId = 'zyra-tool-synthetic-final-tool'
const recoveredAt = (second: number) => new Date(Date.parse('2026-07-16T11:00:00.000Z') + second * 1_000).toISOString()
const recoveredMessages: AssistantMessage[] = [
    {
        id: 'synthetic-recovered-user',
        role: 'user',
        text: 'Complete this synthetic task.',
        turnId: recoveredTurnId,
        streaming: false,
        timelineSequence: 1,
        createdAt: recoveredAt(0),
        updatedAt: recoveredAt(0)
    },
    {
        id: 'synthetic-recovered-assistant',
        role: 'assistant',
        text: 'Recovered response.',
        turnId: recoveredTurnId,
        streaming: false,
        timelineSequence: 4,
        createdAt: recoveredAt(3),
        updatedAt: recoveredAt(3)
    }
]
const recoveredActivities: AssistantActivity[] = [
    {
        id: recoveredErrorActivityId,
        kind: 'error',
        tone: 'warning',
        summary: 'Assistant interrupted',
        detail: 'Request was aborted',
        turnId: recoveredTurnId,
        timelineSequence: 2,
        createdAt: recoveredAt(1),
        payload: {
            status: 'cancelled',
            stopReason: 'error',
            canonicalMessageId: 'assistant-message-synthetic-recovered-attempt'
        }
    },
    {
        id: recoveredFinalToolId,
        kind: 'command',
        tone: 'tool',
        summary: 'Final tool completed',
        turnId: recoveredTurnId,
        timelineSequence: 3,
        createdAt: recoveredAt(2),
        payload: { status: 'completed', stopReason: 'error' }
    }
]
const recoveredThread: AssistantThread = {
    ...thread,
    id: 'recovered-persistence-thread',
    providerThreadId: 'canonical:synthetic-recovered-persistence',
    messageCount: recoveredMessages.length,
    activityCount: recoveredActivities.length,
    proposedPlanCount: 0,
    lastSeenCompletedTurnId: recoveredTurnId,
    createdAt: recoveredAt(0),
    updatedAt: recoveredAt(3),
    messages: recoveredMessages,
    activities: recoveredActivities,
    proposedPlans: []
}
const recoveredSession: AssistantSession = {
    ...session,
    id: 'recovered-persistence-session',
    title: 'Synthetic recovered assistant attempt',
    createdAt: recoveredAt(0),
    updatedAt: recoveredAt(3),
    activeThreadId: recoveredThread.id,
    threadIds: [recoveredThread.id],
    threads: [recoveredThread]
}
const recoveredSnapshot = createDefaultSnapshot()
recoveredSnapshot.selectedSessionId = recoveredSession.id
recoveredSnapshot.sessions = [recoveredSession]
const recoveredDb = new SQL.Database()
initializeAssistantPersistenceSchema(recoveredDb)
replaceAssistantSnapshot(recoveredDb, recoveredSnapshot)

const recoveredPage = readAssistantHistoryPage(recoveredDb, { threadId: recoveredThread.id, turnLimit: 1 })
assert.equal(
    recoveredPage.messages.find((message) => message.id === 'synthetic-recovered-assistant')?.turnId,
    recoveredTurnId,
    'the persistence regression fixture must include the later successful assistant response in the same turn'
)
const recoveredBootstrap = readAssistantThreadDetail(recoveredDb, recoveredThread.id)
const recoveredTurnDetail = readAssistantTurnDetail(recoveredDb, recoveredThread.id, recoveredTurnId)
const recoveredDirect = readAssistantActivity(recoveredDb, recoveredThread.id, recoveredErrorActivityId)
const recoveredShell = readAssistantPersistenceRecord(recoveredDb).snapshot
assert.equal(recoveredShell.sessions[0]!.threads[0]!.lastMessageAt, recoveredMessages.at(-1)!.createdAt, 'cold lightweight snapshots derive latest message time from persisted history')
const recoveredHydrated = readHydratedThreadDetails(recoveredDb, recoveredShell, recoveredSession.id).get(recoveredThread.id)
for (const [reader, recoveredError] of [
    ['page', recoveredPage.activities.find((activity) => activity.id === recoveredErrorActivityId)],
    ['bootstrap', recoveredBootstrap.history.activities.find((activity) => activity.id === recoveredErrorActivityId)],
    ['turn detail', recoveredTurnDetail.activities.find((activity) => activity.id === recoveredErrorActivityId)],
    ['direct', recoveredDirect],
    ['hydrated', recoveredHydrated?.activities.find((activity) => activity.id === recoveredErrorActivityId)]
] as const) {
    assert.ok(recoveredError, `${reader} persistence reader must return the earlier assistant error`)
    assert.equal(
        recoveredError.turnTerminalOutcome,
        undefined,
        `${reader} persistence reader must keep an earlier assistant error nonterminal after a later successful response in the same turn`
    )
}
const recoveredFinalTool = readAssistantActivity(recoveredDb, recoveredThread.id, recoveredFinalToolId)
assert.ok(recoveredFinalTool, 'the direct persistence reader must return the final tool')
assert.equal(
    recoveredFinalTool.turnTerminalOutcome,
    undefined,
    'a final tool never supplies whole-turn terminal metadata'
)
assert.notEqual(
    recoveredDb.exec('SELECT turn_terminal_outcome FROM assistant_activities WHERE id = ?', [recoveredErrorActivityId])[0]?.values?.[0]?.[0],
    null,
    'newly projected nonterminal activities must remain distinguishable from legacy rows with missing metadata'
)
recoveredDb.run('UPDATE assistant_activities SET turn_terminal_outcome = NULL WHERE id = ?', [recoveredErrorActivityId])
for (const candidate of [
    readAssistantHistoryPage(recoveredDb, { threadId: recoveredThread.id, turnLimit: 1 }).activities.find(activity => activity.id === recoveredErrorActivityId),
    readAssistantThreadDetail(recoveredDb, recoveredThread.id).history.activities.find(activity => activity.id === recoveredErrorActivityId),
    readAssistantTurnDetail(recoveredDb, recoveredThread.id, recoveredTurnId).activities.find(activity => activity.id === recoveredErrorActivityId),
    readAssistantActivity(recoveredDb, recoveredThread.id, recoveredErrorActivityId),
    readHydratedThreadDetails(recoveredDb, recoveredShell, recoveredSession.id).get(recoveredThread.id)?.activities.find(activity => activity.id === recoveredErrorActivityId)
]) {
    assert.ok(candidate)
    assert.equal(candidate.turnTerminalOutcome, undefined, 'a later persisted assistant response also disambiguates a recovered legacy NULL row')
}
recoveredDb.close()

const db = new SQL.Database()
initializeAssistantPersistenceSchema(db)
const historyOrderPlan = db.exec(`EXPLAIN QUERY PLAN SELECT id FROM assistant_messages WHERE thread_id = ? ORDER BY created_at DESC, COALESCE(timeline_sequence, -1) DESC, id DESC LIMIT 20`, [thread.id])[0]?.values || []
assert.equal(historyOrderPlan.some((row) => String(row[3] || '').includes('USE TEMP B-TREE')), false, 'history ordering uses the expression-matched index instead of a temporary sort')
replaceAssistantSnapshot(db, snapshot)
for (let index = 1; index <= 4; index += 1) {
    db.run(`INSERT OR REPLACE INTO assistant_turns (id, thread_id, model, state, requested_at, started_at, completed_at, assistant_message_id, effort, service_tier, usage_json, updated_at) VALUES (?, ?, ?, 'completed', ?, ?, ?, ?, NULL, NULL, NULL, ?)`, [`turn-${index}`, thread.id, thread.model, at(index), at(index), at(index), `assistant-${index}`, at(index)])
}
db.run(`INSERT INTO assistant_messages (id, thread_id, role, text, turn_id, streaming, timeline_sequence, created_at, updated_at) VALUES (?, ?, 'assistant', ?, 'turn-2', 0, 23, ?, ?)`, ['assistant-2-final', thread.id, 'Final response 2 from the agent', at(2), at(2)])

const newest = readAssistantHistoryPage(db, { threadId: thread.id, turnLimit: 2 })
assert.deepEqual(newest.messages.filter((message) => message.role === 'user').map((message) => message.id), ['user-3', 'user-4'])
assert.equal(newest.pageInfo.turnCount, 2)
assert.equal(newest.pageInfo.hasOlder, true)
assert.deepEqual(newest.activities.map((activity) => activity.id), ['activity-3', 'activity-4'])
assert.equal(newest.activities.find((activity) => activity.id === 'activity-4')?.turnTerminalOutcome, 'interrupted', 'paged history preserves authoritative turn-terminal metadata')
assert.deepEqual(newest.proposedPlans.map((plan) => plan.id), ['plan-3'])

const older = readAssistantHistoryPage(db, { threadId: thread.id, before: newest.pageInfo.oldestCursor, turnLimit: 2 })
assert.deepEqual(older.messages.filter((message) => message.role === 'user').map((message) => message.id), ['user-1', 'user-2'])
assert.equal(older.pageInfo.hasOlder, false)
assert.equal(older.pageInfo.hasNewer, true)
assert.equal(typeof older.pageInfo.newestCursor, 'string')
const forwardToNewest = readAssistantHistoryPage(db, { threadId: thread.id, after: older.pageInfo.newestCursor, turnLimit: 2 })
assert.deepEqual(forwardToNewest.messages.filter((message) => message.role === 'user').map((message) => message.id), ['user-3', 'user-4'], 'newer paging reverses the same complete-turn boundary without overlap')
assert.equal(forwardToNewest.pageInfo.hasNewer, false)
assert.throws(() => readAssistantHistoryPage(db, { threadId: thread.id, before: newest.pageInfo.oldestCursor, after: older.pageInfo.newestCursor }), /either a before or after cursor/)
assert.equal(ASSISTANT_HISTORY_PAGE_MAX_RECORDS, 160, 'older pages keep a strict renderer-work budget')
assert.equal(ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS, 900_000, 'older pages keep a strict transfer-memory budget')
assert.equal(new Set([...newest.messages, ...older.messages].map((message) => message.id)).size, newest.messages.length + older.messages.length)
assert.throws(() => readAssistantHistoryPage(db, { threadId: thread.id, before: 'malformed' }), /malformed or stale/)

// Count character checks on a separate connection so each budget probe is observable.
const forwardDb = new SQL.Database() as typeof db & { create_function(name: string, fn: (value: string) => number): void }
try {
    initializeAssistantPersistenceSchema(forwardDb)
    replaceAssistantSnapshot(forwardDb, snapshot)
    const charged: string[] = []
    forwardDb.create_function('length', (value: string | Uint8Array) => {
        if (typeof value === 'string' && value.startsWith('Response ')) charged.push(value)
        return value.length // This fixture uses ASCII.
    })
    const jump = () => readAssistantHistoryAroundMessage(forwardDb, { threadId: thread.id, messageId: 'user-1', turnLimit: 4 }).page
    const all = jump()
    assert.equal(all.pageInfo.turnCount, 4)
    const responses = ['Response 1', 'Response 2', 'Response 3', 'Response 4']
    assert.deepEqual(charged.splice(0).sort(), responses, 'search should measure each response once')
    const forward = readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: all.pageInfo.oldestCursor, turnLimit: 4 })
    assert.deepEqual(forward.messages, all.messages)
    assert.deepEqual(charged.splice(0).sort(), responses, 'forward paging should measure each response once')

    // Count a plan and activities tied with the third prompt by their kind rank.
    forwardDb.run("UPDATE assistant_proposed_plans SET timeline_sequence = 30, plan_markdown = ''")
    forwardDb.run("UPDATE assistant_activities SET summary = '', detail = NULL, payload_json = NULL")
    const readForward = () => readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: all.pageInfo.oldestCursor, turnLimit: 4 })
    const baseCharacters = messages.slice(0, 6).reduce((total, row) => total + row.text.length, 0)
    forwardDb.run("UPDATE assistant_messages SET text = text || ? WHERE id = 'user-3'", ['x'.repeat(ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS - baseCharacters)])
    assert.equal(readForward().pageInfo.turnCount, 3, 'exact cumulative character limit fits')
    forwardDb.run("UPDATE assistant_messages SET text = text || 'x' WHERE id = 'user-3'")
    charged.length = 0
    const bounded = jump()
    assert.equal(bounded.pageInfo.turnCount, 2, 'one character over budget leaves the whole third turn for later')
    assert.equal(bounded.pageInfo.hasNewer, true)
    assert.equal(charged.includes('Response 4'), false, 'an over-budget turn stops the scan before later turns')
    const next = readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: bounded.pageInfo.newestCursor, turnLimit: 1 })
    assert.equal(next.messages[0]?.id, 'user-3')

    forwardDb.run("UPDATE assistant_messages SET text = 'Prompt 3' WHERE id = 'user-3'")
    const addTiedActivity = (index: number) => forwardDb.run(`
        INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, turn_id, timeline_sequence, created_at)
        VALUES (?, ?, 'command', 'tool', 'tied', 'turn-3', 30, ?)
    `, [`tied-${index}`, thread.id, at(3)])
    // Three complete turns already have six messages, three activities and one plan.
    for (let i = 0; i < ASSISTANT_HISTORY_PAGE_MAX_RECORDS - 10; i++) addTiedActivity(i)
    const exact = jump()
    assert.equal(exact.pageInfo.turnCount, 3)
    assert.equal(exact.messages.length + exact.activities.length + exact.proposedPlans.length, ASSISTANT_HISTORY_PAGE_MAX_RECORDS)
    addTiedActivity(ASSISTANT_HISTORY_PAGE_MAX_RECORDS)
    assert.equal(jump().pageInfo.turnCount, 2, 'one extra tied activity excludes the entire third turn')
    forwardDb.run("UPDATE assistant_activities SET detail = ? WHERE id = 'activity-1'", ['x'.repeat(ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS)])
    charged.length = 0
    const compactTurn = jump()
    assert.deepEqual(compactTurn.messages.map(item => item.id), ['user-1'], 'an oversized search target keeps only the anchor')
    assert.deepEqual(charged, ['Response 1'], 'the anchor guard stops before reading later responses')
    assert.ok(compactTurn.pageInfo.newestCursor)
    const suffix = readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: compactTurn.pageInfo.newestCursor })
    assert.deepEqual(suffix.activities.map(item => item.id), ['activity-1'], 'a compact search result keeps its own turn suffix reachable')
    assert.deepEqual(suffix.messages.map(item => item.id), ['assistant-1'])

    // SQL.js normalizes some damaged keys differently from SQLite's ORDER BY.
    // In the unsafe pair, the reply sorts between the rounded IDs, before both prompts.
    const damagedKeys = [
        "UPDATE assistant_messages SET timeline_sequence = 'invalid' WHERE id = 'user-4'",
        "UPDATE assistant_messages SET created_at = created_at || char(0) || 'x', timeline_sequence = 1 WHERE id = 'user-4'",
        `UPDATE assistant_messages SET timeline_sequence = 9007199254740992 WHERE id = 'user-4';
         UPDATE assistant_messages SET timeline_sequence = 9007199254740993 WHERE id = 'user-3';
         UPDATE assistant_messages SET timeline_sequence = 9007199254740992, id = 'user-3a' WHERE id = 'assistant-4'`
    ]
    const records = messages.length + activities.length + proposedPlans.length
    const ids = (page: ReturnType<typeof readForward>) =>
        [...page.messages, ...page.activities, ...page.proposedPlans].map(item => item.id).sort()
    for (const damage of damagedKeys) {
        replaceAssistantSnapshot(forwardDb, snapshot)
        for (let i = records; i < ASSISTANT_HISTORY_PAGE_MAX_RECORDS; i++) addTiedActivity(i)
        for (const table of ['assistant_messages', 'assistant_activities', 'assistant_proposed_plans']) {
            forwardDb.run(`UPDATE ${table} SET created_at = ?`, [at(1)])
        }
        forwardDb.exec(damage)
        const full = readForward()
        for (const page of [jump(), full]) {
            assert.equal(page.pageInfo.turnCount, 4, 'malformed ordering still permits an exact full page')
            assert.equal(ids(page).length, ASSISTANT_HISTORY_PAGE_MAX_RECORDS)
            assert.equal(page.pageInfo.newestCursor, null, 'forward cursor must terminate at the last stored turn')
        }
        addTiedActivity(ASSISTANT_HISTORY_PAGE_MAX_RECORDS)
        const expected = [...ids(full), `tied-${ASSISTANT_HISTORY_PAGE_MAX_RECORDS}`].sort()
        for (const page of [jump(), readForward()]) {
            assert.equal(page.pageInfo.turnCount, 3)
            assert.ok(page.pageInfo.newestCursor && page.pageInfo.newestCursor !== page.pageInfo.oldestCursor)
            assert.ok(ids(page).length > 0 && ids(page).length <= ASSISTANT_HISTORY_PAGE_MAX_RECORDS)
            const tail = readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: page.pageInfo.newestCursor, turnLimit: 4 })
            assert.equal(tail.pageInfo.turnCount, 1)
            assert.equal(tail.pageInfo.hasNewer, false)
            assert.deepEqual([...ids(page), ...ids(tail)].sort(), expected, 'a corrupt boundary cannot repeat or drop rows')
            const target = tail.messages.find(item => item.role === 'user')!
            assert.deepEqual(ids(readAssistantHistoryAroundMessage(forwardDb, { threadId: thread.id, messageId: target.id }).page), ids(tail))
        }
        const last = readAssistantHistoryPage(forwardDb, { threadId: thread.id, turnLimit: 4 })
        assert.ok(last.pageInfo.hasOlder && ids(last).length <= INITIAL_ASSISTANT_HISTORY_PAGE_MAX_RECORDS)
        const previous = readAssistantHistoryPage(forwardDb, { threadId: thread.id, before: last.pageInfo.oldestCursor, turnLimit: 4 })
        assert.deepEqual([...ids(previous), ...ids(last)].sort(), expected, 'reverse budget checks use stored prompt order too')
        for (const direction of ['before', 'after'] as const) {
            let cursor = direction === 'before' ? null : all.pageInfo.oldestCursor
            const seen: string[] = []
            for (let index = 0; index < 4; index++) {
                const page = readAssistantHistoryPage(forwardDb, { threadId: thread.id, [direction]: cursor, turnLimit: 1 })
                assert.equal(page.messages.filter(item => item.role === 'user').length, 1)
                seen.push(...ids(page))
                cursor = direction === 'before' ? page.pageInfo.oldestCursor : page.pageInfo.newestCursor
                assert.equal(direction === 'before' ? page.pageInfo.hasOlder : page.pageInfo.hasNewer, index < 3)
            }
            assert.deepEqual(seen.sort(), expected, `one-turn ${direction} cursors must cross every damaged key`)
        }
    }

    replaceAssistantSnapshot(forwardDb, snapshot)
    forwardDb.run("UPDATE assistant_messages SET created_at = ?, text = CASE WHEN id = 'user-4' THEN ? ELSE 'a' END", [
        at(1), 'x'.repeat(ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS - messages.length + 1)
    ])
    forwardDb.run("UPDATE assistant_activities SET summary = '', detail = NULL, payload_json = NULL")
    forwardDb.run("UPDATE assistant_proposed_plans SET plan_markdown = ''")
    forwardDb.exec(damagedKeys[0]!)
    assert.equal(readForward().pageInfo.turnCount, 4, 'a damaged key still fits at the exact character budget')
    assert.deepEqual(jump().messages.map(item => item.id), ['user-1'], 'search enforces its serialized response guard')
    forwardDb.run("UPDATE assistant_messages SET text = text || 'x' WHERE id = 'user-4'")
    const beforeDamaged = readForward()
    assert.equal(beforeDamaged.pageInfo.turnCount, 3)
    assert.deepEqual(ids(jump()), ids(beforeDamaged), 'search keeps the anchor while excluding an oversized later prompt')
    assert.ok(beforeDamaged.pageInfo.newestCursor)
    const remaining = readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: beforeDamaged.pageInfo.newestCursor })
    assert.equal(remaining.pageInfo.hasNewer, false)
    assert.equal(ids(beforeDamaged).length + ids(remaining).length, records)
    assert.deepEqual(remaining.messages.map(item => item.id), ['user-4'])
    forwardDb.run("DELETE FROM assistant_messages WHERE id = 'user-4'")
    for (const direction of ['before', 'after'] as const) {
        assert.throws(() => readAssistantHistoryPage(forwardDb, {
            threadId: thread.id, [direction]: beforeDamaged.pageInfo.newestCursor
        }), /malformed or stale/, 'a missing damaged anchor cannot silently look like the end of history')
    }
    replaceAssistantSnapshot(forwardDb, snapshot)
    forwardDb.run("UPDATE assistant_messages SET timeline_sequence = 20.5 WHERE id = 'user-2'")
    const fractional = readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: all.pageInfo.oldestCursor, turnLimit: 1 })
    const decoded = JSON.parse(Buffer.from(fractional.pageInfo.newestCursor!, 'base64url').toString())
    assert.equal(decoded.timelineSequence, 20.5)
    assert.equal(decoded.storedMessageOrder, undefined, 'finite fractional values round-trip through ordinary cursors')

    const keepPrompts = (count: number) => {
        replaceAssistantSnapshot(forwardDb, snapshot)
        forwardDb.run("DELETE FROM assistant_messages WHERE role != 'user' OR timeline_sequence > ?", [count * 10])
        forwardDb.run('DELETE FROM assistant_activities')
        forwardDb.run('DELETE FROM assistant_proposed_plans')
    }
    keepPrompts(3)
    forwardDb.run(`UPDATE assistant_messages SET text = 'body' || char(0) || id,
        turn_id = CASE WHEN id = 'user-3' THEN NULL ELSE 'turn' || char(0) || id END`)
    forwardDb.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, turn_id, timeline_sequence, created_at)
        VALUES ('tool', ?, 'command', 'info', 'Output', 'turn' || char(0) || 'user-1', 11, ?)`, [thread.id, at(1)])
    forwardDb.run(`INSERT INTO assistant_proposed_plans (id, thread_id, plan_markdown, turn_id, timeline_sequence, created_at, updated_at)
        VALUES ('plan', ?, 'Plan', 'turn' || char(0) || 'user-2', 21, ?, ?)`, [thread.id, at(2), at(2)])
    for (const page of [readAssistantHistoryPage(forwardDb, { threadId: thread.id }), readForward(), jump()]) {
        assert.deepEqual(page.messages.map(item => [item.text, item.turnId]), [
            ['body\0user-1', 'turn\0user-1'], ['body\0user-2', 'turn\0user-2'], ['body\0user-3', null]
        ])
        assert.equal(page.activities[0]?.turnId, 'turn\0user-1')
        assert.equal(page.proposedPlans[0]?.turnId, 'turn\0user-2')
    }
    forwardDb.run("UPDATE assistant_messages SET text = char(0) || ? WHERE id = 'user-2'", ['x'.repeat(ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS)])
    assert.deepEqual(ids(readForward()), ['tool', 'user-1'], 'characters after NUL must still count toward the page budget')
    assert.throws(() => readAssistantHistoryAroundMessage(forwardDb, { threadId: thread.id, messageId: 'user-2' }), /not found/)
    forwardDb.run("UPDATE assistant_messages SET text = CAST(x'C181' AS TEXT) WHERE id = 'user-2'")
    assert.throws(readForward, /invalid UTF-8/, 'ambiguous text must not silently turn into a replacement character')

    // A damaged prompt blocks crossing its own boundary, not showing the
    // readable turns on either side that have a valid continuation.
    for (const id of ["''", "'bad' || char(0) || 'id'", 'NULL', "CAST(x'C181' AS TEXT)"]) {
        keepPrompts(3)
        forwardDb.run(`UPDATE assistant_messages SET id = ${id} WHERE id = 'user-2'`)
        const latest = readAssistantHistoryPage(forwardDb, { threadId: thread.id })
        assert.deepEqual(ids(latest), ['user-3'])
        assert.ok(latest.pageInfo.hasOlder && latest.pageInfo.oldestCursor)
        assert.throws(() => readAssistantHistoryPage(forwardDb, {
            threadId: thread.id, before: latest.pageInfo.oldestCursor
        }), /malformed or stale/, 'a required damaged prompt cannot be skipped')

        keepPrompts(4)
        forwardDb.run(`UPDATE assistant_messages SET id = ${id} WHERE id = 'user-3'`)
        const prefix = readForward()
        assert.deepEqual(ids(prefix), ['user-1'])
        assert.ok(prefix.pageInfo.hasNewer && prefix.pageInfo.newestCursor)
        assert.equal(JSON.parse(Buffer.from(prefix.pageInfo.newestCursor, 'base64url').toString()).id, 'user-2')
        assert.deepEqual(ids(jump()), ids(prefix))
        assert.throws(() => readAssistantHistoryPage(forwardDb, {
            threadId: thread.id, after: prefix.pageInfo.newestCursor
        }), /malformed or stale/, 'the next page cannot issue a damaged continuation')
    }

    keepPrompts(2)
    forwardDb.run("UPDATE assistant_messages SET id = NULL, created_at = ?, timeline_sequence = 20 WHERE id = 'user-1'", [at(2)])
    const tiedNull = readAssistantHistoryPage(forwardDb, { threadId: thread.id })
    assert.deepEqual(ids(tiedNull), ['user-2'])
    assert.ok(tiedNull.pageInfo.hasOlder, 'a tied NULL primary key sorts before the valid prompt')
    assert.throws(() => readAssistantHistoryPage(forwardDb, { threadId: thread.id, before: tiedNull.pageInfo.oldestCursor }), /malformed or stale/)

    keepPrompts(4)
    forwardDb.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, timeline_sequence, created_at)
        VALUES (CAST(x'C181' AS TEXT), ?, 'command', 'info', ?, 12, ?)`,
        [thread.id, 'x'.repeat(ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS), at(1)])
    const affordable = readAssistantHistoryPage(forwardDb, { threadId: thread.id, turnLimit: 4 })
    assert.deepEqual(ids(affordable), ['user-2', 'user-3', 'user-4'], 'a damaged activity outside the selected budget cannot block the newer range')
    assert.ok(affordable.pageInfo.hasOlder)

    keepPrompts(2)
    forwardDb.run("UPDATE assistant_messages SET text = CASE WHEN id = 'user-1' THEN 'a' ELSE ? END",
        ['x'.repeat(ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS - 1)])
    const compact = readAssistantHistoryAroundMessage(forwardDb, { threadId: thread.id, messageId: 'user-1', turnLimit: 2 }).page
    assert.deepEqual(ids(compact), ['user-1'], 'serialization overhead can reduce an exact text budget to the anchor')
    assert.ok(compact.pageInfo.hasNewer && compact.pageInfo.newestCursor, 'discarded records remain reachable')
    assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: compact.pageInfo.newestCursor })), ['user-2'])

    keepPrompts(4)
    forwardDb.run('UPDATE assistant_messages SET created_at = ?', [at(1)])
    forwardDb.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 117)
        INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, turn_id, timeline_sequence, created_at)
        SELECT 'invalid-' || i, ?, 'command', 'info', 'Output', 'turn-4', 'bad', ? FROM n`, [thread.id, at(1)])
    const deep = readAssistantHistoryPage(forwardDb, { threadId: thread.id, turnLimit: 4 })
    assert.equal(ids(deep).length, INITIAL_ASSISTANT_HISTORY_PAGE_MAX_RECORDS, 'invalid activity sequences count against the reverse budget')
    assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, before: deep.pageInfo.oldestCursor })), ['user-1'])

    keepPrompts(2)
    const receiptId = 'zyra-thread-message:damaged'
    forwardDb.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, turn_id, timeline_sequence, created_at)
        VALUES (?, ?, 'thread-message', 'info', 'Receipt', 'turn-1', 'bad', ?)`, [receiptId, thread.id, at(1.5)])
    const receiptPage = () => readAssistantHistoryAroundMessage(forwardDb, { threadId: thread.id, messageId: receiptId }).page
    const damagedReceipt = receiptPage()
    assert.deepEqual(ids(damagedReceipt), ['user-1', receiptId])
    assert.ok(damagedReceipt.pageInfo.newestCursor)
    assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: damagedReceipt.pageInfo.newestCursor })),
        ['user-2'], 'a damaged receipt cannot be its own successor')
    forwardDb.run("UPDATE assistant_messages SET text = ? WHERE id = 'user-1'", ['a'.repeat(ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS + 1)])
    const compactReceipt = receiptPage()
    assert.deepEqual(ids(compactReceipt), [receiptId], 'receipt navigation must not return an oversized prompt')
    assert.ok(JSON.stringify(compactReceipt).length <= ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS)
    assert.ok(compactReceipt.pageInfo.hasOlder && compactReceipt.pageInfo.hasNewer)
    assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, before: compactReceipt.pageInfo.oldestCursor })), ['user-1'])
    assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: compactReceipt.pageInfo.newestCursor })), ['user-2'])
    forwardDb.run('UPDATE assistant_activities SET summary = ?', ['x'.repeat(ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS)])
    assert.throws(receiptPage, /not found/, 'a receipt too large to send alone must not cross the transfer limit')

    keepPrompts(2)
    forwardDb.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, timeline_sequence, created_at)
        VALUES (?, ?, 'thread-message', 'info', 'Receipt', 15, ?)`, [receiptId, thread.id, at(1.5)])
    forwardDb.run(`INSERT INTO assistant_proposed_plans (id, thread_id, plan_markdown, timeline_sequence, created_at, updated_at)
        VALUES ('next-plan', ?, 'Plan', 9007199254740993, ?, ?)`, [thread.id, at(3), at(3)])
    const largeSequence = receiptPage()
    assert.deepEqual(ids(largeSequence), ['user-1', receiptId], 'a later unsafe sequence must not block receipt lookup')
    assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: largeSequence.pageInfo.newestCursor })),
        ['next-plan', 'user-2'], 'the next prompt and later plan remain readable')

    for (const damage of ["id = CAST(x'C181' AS TEXT)", "id = 'plan' || char(0) || 'tail'", "created_at = CAST(x'C181' AS TEXT)"]) {
        forwardDb.run(`UPDATE assistant_proposed_plans SET ${damage}`)
        assert.deepEqual(receiptPage(), largeSequence, 'a malformed later record cannot block the valid next prompt')
        forwardDb.run("UPDATE assistant_proposed_plans SET id = 'next-plan', created_at = ?", [at(3)])
    }

    forwardDb.run("DELETE FROM assistant_messages WHERE id = 'user-2'")
    forwardDb.run("UPDATE assistant_messages SET text = ?", ['x'.repeat(ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS + 1)])
    forwardDb.run("UPDATE assistant_proposed_plans SET timeline_sequence = 9007199254740992")
    forwardDb.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, timeline_sequence, created_at)
        VALUES ('other', ?, 'command', 'info', 'Next', 9007199254740993, ?)`, [thread.id, at(3)])
    const assertPlanFirst = () => {
        const page = receiptPage()
        assert.deepEqual(ids(page), [receiptId])
        assert.ok(page.pageInfo.newestCursor)
        assert.equal(JSON.parse(Buffer.from(page.pageInfo.newestCursor, 'base64url').toString()).id, 'next-plan')
        assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: page.pageInfo.newestCursor })),
            ['next-plan', 'other'], 'SQLite must select the first successor before compacting to the receipt')
    }
    assertPlanFirst() // Adjacent integers that round to the same JS number.
    forwardDb.run('UPDATE assistant_proposed_plans SET created_at = ?, timeline_sequence = 10', ['\uE000'])
    forwardDb.run("UPDATE assistant_activities SET created_at = ?, timeline_sequence = 10 WHERE id = 'other'", ['\u{10000}'])
    assertPlanFirst() // Binary UTF-8 order is the reverse of JS string order here.

    forwardDb.run("DELETE FROM assistant_activities WHERE id = 'other'")
    forwardDb.run('UPDATE assistant_proposed_plans SET created_at = ?', ['z'.repeat(4_096)])
    assert.throws(receiptPage, /malformed or stale/, 'do not emit a continuation longer than the cursor decoder accepts')
    forwardDb.run("UPDATE assistant_proposed_plans SET created_at = CAST(x'C181' AS TEXT)")
    assert.throws(receiptPage, /malformed or stale/, 'invalid UTF-8 must not silently resolve to a different timestamp')
    forwardDb.run("UPDATE assistant_proposed_plans SET created_at = ?, id = CAST(x'C181' AS TEXT)", [at(3)])
    assert.throws(receiptPage, /malformed or stale/, 'invalid UTF-8 must not silently resolve to a different ID')
    forwardDb.run("UPDATE assistant_proposed_plans SET id = 'plan' || char(0) || 'truncated'")
    assert.throws(receiptPage, /malformed or stale/, 'a truncated ID cannot identify the original stored row')

    // Before the first prompt, the fallback has no prompt key for its lower
    // edge. It must not build that cursor from a rounded or normalized plan.
    const previousPage = (before?: string | null) => readAssistantHistoryPage(forwardDb, { threadId: thread.id, before, turnLimit: 1 })
    for (const [timestamp, sequence] of [[at(0), '9007199254740995'], ['', '1']] as const) {
        keepPrompts(1)
        forwardDb.run(`INSERT INTO assistant_proposed_plans (id, thread_id, plan_markdown, timeline_sequence, created_at, updated_at)
            VALUES ('prelude', ?, 'Plan', ?, ?, ?)`, [thread.id, sequence, timestamp, at(0)])
        const prelude = previousPage(previousPage().pageInfo.oldestCursor)
        assert.deepEqual(ids(prelude), ['prelude'])
        assert.ok(prelude.pageInfo.oldestCursor)
        assert.equal(prelude.pageInfo.hasOlder, false)
        assert.deepEqual(ids(previousPage(prelude.pageInfo.oldestCursor)), [], 'the oldest plan is never its own predecessor')
        assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: prelude.pageInfo.oldestCursor })), ['prelude'])
        forwardDb.run('DELETE FROM assistant_proposed_plans')
        assert.throws(() => previousPage(prelude.pageInfo.oldestCursor), /malformed or stale/)
    }

    // Adjacent integers round to the same JS value. A kind-rank tiebreak
    // would put the plan after the activities and split the page incorrectly.
    keepPrompts(0)
    forwardDb.run(`INSERT INTO assistant_proposed_plans (id, thread_id, plan_markdown, timeline_sequence, created_at, updated_at)
        VALUES ('older-plan', ?, 'Plan', 9007199254740995, ?, ?)`, [thread.id, at(0), at(0)])
    forwardDb.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 8)
        INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, timeline_sequence, created_at)
        SELECT 'newer-' || i, ?, 'command', 'info', 'Output', 9007199254740996, ? FROM n`, [thread.id, at(0)])
    const newer = previousPage()
    assert.ok(newer.pageInfo.hasOlder && newer.pageInfo.oldestCursor)
    assert.equal(newer.activities.length, 8)
    assert.equal(newer.proposedPlans.length, 0)
    const older = previousPage(newer.pageInfo.oldestCursor)
    assert.deepEqual(ids(older), ['older-plan'])
    assert.equal(older.pageInfo.hasOlder, false)
    assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: older.pageInfo.newestCursor })), ids(newer))

    // The one-row lookahead must not split a canonical answer from a legacy
    // draft sitting on the 24-record initial fallback page boundary.
    for (const timestamp of ['', at(1)]) {
        keepPrompts(0)
        const canonicalId = 'assistant-message-zyra-message:assistant:123'
        forwardDb.run(`INSERT INTO assistant_messages (id, thread_id, role, text, streaming, timeline_sequence, created_at, updated_at)
            VALUES (?, ?, 'assistant', 'Final', 0, 0, ?, ?),
                   ('assistant-message-pi-message:assistant:123', ?, 'assistant', 'Draft', 0, 1, ?, ?)`,
            [canonicalId, thread.id, timestamp, timestamp, thread.id, timestamp, timestamp])
        forwardDb.run(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < 23)
            INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, timeline_sequence, created_at)
            SELECT 'next-' || i, ?, 'command', 'info', 'Output', i+1, ? FROM n`, [thread.id, timestamp])
        const newestPage = () => readAssistantHistoryPage(forwardDb, { threadId: thread.id })
        const first = newestPage()
        assert.deepEqual(first.messages.map(item => [item.id, item.text]), [[canonicalId, 'Final']])
        assert.equal(first.activities.length, 23)
        assert.equal(first.pageInfo.hasOlder, false)
        forwardDb.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, timeline_sequence, created_at)
            VALUES ('prior', ?, 'command', 'info', 'Prior', -1, ?)`, [thread.id, timestamp])
        const latest = newestPage()
        assert.ok(latest.pageInfo.hasOlder && latest.pageInfo.oldestCursor)
        assert.deepEqual(ids(latest), ids(first))
        const prior = previousPage(latest.pageInfo.oldestCursor)
        assert.deepEqual(ids(prior), ['prior'])
        assert.equal(prior.pageInfo.hasOlder, false)
        assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: prior.pageInfo.newestCursor })), ids(first))
    }

    // A chat imported without user turns has no natural boundary. A forward
    // continuation still has to observe the same budgets and include its edge.
    keepPrompts(0)
    const seedLegacyActivities = (size: number, width: number) => forwardDb.run(`
        WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i < ?)
        INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, timeline_sequence, created_at)
        SELECT 'legacy-' || i, ?, 'command', 'info', ?, i, ? FROM n`, [size, thread.id, 'x'.repeat(width), at(1)])
    seedLegacyActivities(501, 2100)
    const walkLegacy = (turnLimit: number) => {
        let page = readAssistantHistoryPage(forwardDb, { threadId: thread.id, turnLimit })
        const reversed: string[] = []
        for (;;) {
            assert.ok(ids(page).length <= (reversed.length ? ASSISTANT_HISTORY_PAGE_MAX_RECORDS : INITIAL_ASSISTANT_HISTORY_PAGE_MAX_RECORDS))
            reversed.push(...ids(page))
            if (!page.pageInfo.hasOlder) break
            assert.ok(page.pageInfo.oldestCursor && reversed.length < 1000)
            page = readAssistantHistoryPage(forwardDb, { threadId: thread.id, turnLimit, before: page.pageInfo.oldestCursor })
        }
        let after = page.pageInfo.oldestCursor
        const seen: string[] = []
        for (;;) {
            assert.ok(after && seen.length < 1000)
            page = readAssistantHistoryPage(forwardDb, { threadId: thread.id, turnLimit, after })
            assert.ok(ids(page).length <= ASSISTANT_HISTORY_PAGE_MAX_RECORDS, 'a legacy continuation cannot read every activity')
            assert.ok(page.activities.reduce((sum, item) => sum + item.summary.length, 0) <= ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS)
            seen.push(...ids(page))
            if (!page.pageInfo.hasNewer) break
            assert.notEqual(page.pageInfo.newestCursor, after)
            after = page.pageInfo.newestCursor
        }
        assert.deepEqual(seen.sort(), reversed.sort(), 'both directions reach the same rows with no skipped joins')
        return seen
    }
    for (const limit of [1, 50]) {
        assert.deepEqual(walkLegacy(limit), Array.from({ length: 501 }, (_, i) => 'legacy-' + (i + 1)).sort())
    }
    keepPrompts(0)
    seedLegacyActivities(5, 300_000)
    assert.equal(walkLegacy(1).length, 5)

    // The final and its legacy draft need not be adjacent in an import.
    for (const [finalAt, draftAt] of [[0, 26], [26, 0]] as const) {
        keepPrompts(0)
        seedLegacyActivities(25, 6)
        const canonicalId = 'assistant-message-zyra-message:assistant:123'
        forwardDb.run(`INSERT INTO assistant_messages (id, thread_id, role, text, streaming, timeline_sequence, created_at, updated_at)
            VALUES (?, ?, 'assistant', 'Final', 0, ?, ?, ?),
                   ('assistant-message-pi-message:assistant:123', ?, 'assistant', 'Draft', 0, ?, ?, ?)`,
            [canonicalId, thread.id, finalAt, at(1), at(1), thread.id, draftAt, at(1), at(1)])
        const page = readAssistantHistoryPage(forwardDb, { threadId: thread.id })
        assert.deepEqual(page.messages.map(item => [item.id, item.text]), [[canonicalId, 'Final']])
        assert.equal(page.activities.length, 25)
        assert.equal(page.pageInfo.hasOlder, false)
        assert.deepEqual(walkLegacy(1), ids(page))
        // The pair is wider than either page. Only the canonical position
        // should display the response, whichever direction the reader takes.
        forwardDb.run('DELETE FROM assistant_activities')
        seedLegacyActivities(199, 6)
        forwardDb.run('UPDATE assistant_messages SET timeline_sequence = 200 WHERE timeline_sequence = 26')
        const wide = readAssistantHistoryPage(forwardDb, { threadId: thread.id })
        assert.ok(wide.pageInfo.hasOlder)
        assert.ok(wide.messages.every(item => item.text === 'Final'))
        assert.deepEqual(walkLegacy(3), Array.from({ length: 199 }, (_, i) => 'legacy-' + (i + 1)).concat(canonicalId).sort())
    }

    // The sentinel is a stored row. It cannot promise another visible
    // page when all remaining records are aliases of a retained answer.
    const seedSeparatedAnswer = (between: number, draftFirst: boolean) => {
        keepPrompts(0)
        seedLegacyActivities(between, 1)
        forwardDb.run(`INSERT INTO assistant_messages (id, thread_id, role, text, streaming, timeline_sequence, created_at, updated_at)
            VALUES ('assistant-message-zyra-message:assistant:17', ?, 'assistant', 'Final', 0, ?, ?, ?),
                   ('assistant-message-pi-message:assistant:17', ?, 'assistant', 'Draft', 0, ?, ?, ?)`,
            [thread.id, draftFirst ? between + 1 : 0, at(1), at(1), thread.id, draftFirst ? 0 : between + 1, at(1), at(1)])
    }
    const openLegacy = () => readAssistantHistoryPage(forwardDb, { threadId: thread.id, turnLimit: 50 })
    seedSeparatedAnswer(119, true)
    const reverseEdge = openLegacy()
    assert.equal(ids(reverseEdge).length, 120)
    assert.equal(reverseEdge.pageInfo.hasOlder, false, 'one hidden draft cannot advertise a blank older page')
    seedSeparatedAnswer(159, false)
    const firstEdge = previousPage(openLegacy().pageInfo.oldestCursor)
    let oldest = firstEdge
    while (oldest.pageInfo.hasOlder) oldest = previousPage(oldest.pageInfo.oldestCursor)
    const forwardEdge = readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: oldest.pageInfo.oldestCursor })
    assert.equal(ids(forwardEdge).length, 160)
    assert.equal(forwardEdge.pageInfo.newestCursor, null)
    assert.equal(forwardEdge.pageInfo.hasNewer, false, 'hidden drafts cannot advertise a blank newer page')

    seedSeparatedAnswer(199, false)
    forwardDb.run("UPDATE assistant_messages SET text = ? WHERE timeline_sequence = 0", ['x'.repeat(1_000_001)])
    const read = forwardDb.exec.bind(forwardDb)
    const checkOffPage = (maxBytes: number) => {
        let largest = 0
        forwardDb.exec = (...args: Parameters<typeof read>) => {
            const result = read(...args)
            for (const value of result[0]?.values.flat() ?? []) {
                if (typeof value === 'string' || value instanceof Uint8Array) largest = Math.max(largest, value.length)
            }
            return result
        }
        try {
            assert.deepEqual(openLegacy().messages, [], 'the answer still supersedes its draft')
            assert.ok(largest <= maxBytes, 'alias checks must bound each transfer of the unseen answer')
        } finally { forwardDb.exec = read }
    }
    checkOffPage(128)
    for (const invalid of ["phase = 'bad'", "phase = 'final_answer' || char(0)", 'streaming = 2', 'streaming = 9223372036854775807']) {
        forwardDb.run(`UPDATE assistant_messages SET ${invalid} WHERE timeline_sequence = 0`)
        assert.deepEqual(openLegacy().messages.map(row => row.text), ['Draft'], 'an unreadable older answer cannot hide a valid draft')
        forwardDb.run('UPDATE assistant_messages SET phase = NULL, streaming = 0 WHERE timeline_sequence = 0')
    }
    checkOffPage(128)
    for (const bad of ["CAST(x'ff' AS TEXT)", "x'7172'", "char(65279) || 'Final'", "'Final' || char(0) || 'incomplete'"]) {
        forwardDb.run(`UPDATE assistant_messages SET text = ${bad} WHERE timeline_sequence = 0`)
        assert.deepEqual(openLegacy().messages.map(row => row.text), ['Draft'], 'unreadable or ambiguous aliases stay visible')
    }

    // Verify at and just above the ordinary inline check, including UTF-8
    // split across chunk and batch boundaries. Only the actual answer shows.
    for (const text of ['é'.repeat(2048), 'é'.repeat(2048) + 'a', 'x'.repeat(65535) + '📌']) {
        forwardDb.run('UPDATE assistant_messages SET text = ? WHERE timeline_sequence = 0', [text])
        checkOffPage(4096)
        assert.equal(walkLegacy(50).length, 200)
    }
    for (const tail of ["x'ff'", "x'f090'", "char(65279)", "char(0) || 'tail'"]) {
        forwardDb.run('UPDATE assistant_messages SET text = CAST(? || ' + tail + ' AS TEXT) WHERE timeline_sequence = 0',
            ['x'.repeat(4095) + 'é'])
        assert.deepEqual(openLegacy().messages.map(row => row.text), ['Draft'], 'damaged or opaque long answers keep the draft')
    }

    // The first hidden draft is a valid continuation even when what follows
    // cannot be encoded. Only the subsequent read should see the bad key.
    for (const [invalid, answerLast] of [["CAST(x'ff' AS TEXT)", false], ["'cut' || char(0) || 'id'", true]] as const) {
        seedSeparatedAnswer(159, false)
        let after = forwardEdge.pageInfo.oldestCursor
        if (answerLast) {
            forwardDb.run('UPDATE assistant_messages SET timeline_sequence = 162 WHERE timeline_sequence = 0')
            forwardDb.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, timeline_sequence, created_at)
                VALUES ('earliest', ?, 'command', 'info', 'start', 0, ?)`, [thread.id, at(1)])
            after = readAssistantHistoryPage(forwardDb, { threadId: thread.id, before: openLegacy().pageInfo.oldestCursor, turnLimit: 50 }).pageInfo.oldestCursor
        }
        forwardDb.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, timeline_sequence, created_at)
            VALUES (${invalid}, ?, 'command', 'info', 'broken', 161, ?)`, [thread.id, at(1)])
        const head = readAssistantHistoryPage(forwardDb, { threadId: thread.id, after })
        assert.equal(ids(head).length, 160)
        assert.ok(head.pageInfo.hasNewer && head.pageInfo.newestCursor)
        assert.throws(() => readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: head.pageInfo.newestCursor }),
            /malformed or stale/)
    }

    // A long run needs bounded batches of primary-key probes, in both
    // directions. Each true answer must remain available exactly once.
    keepPrompts(0)
    forwardDb.run(`WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i < 330)
        INSERT INTO assistant_messages (id, thread_id, role, text, streaming, timeline_sequence, created_at, updated_at)
        SELECT 'assistant-message-zyra-message:assistant:' || i, ?, 'assistant', 'Final', 0, i, ?, ? FROM n
        UNION ALL SELECT 'assistant-message-pi-message:assistant:' || i, ?, 'assistant', 'Draft', 0, i+331, ?, ? FROM n`,
        [thread.id, at(1), at(1), thread.id, at(1), at(1)])
    for (const draftsFirst of [false, true]) {
        if (draftsFirst) forwardDb.run('UPDATE assistant_messages SET timeline_sequence = 661 - timeline_sequence')
        let queries = 0
        forwardDb.exec = (...args: Parameters<typeof read>) => { queries++; return read(...args) }
        try {
            assert.deepEqual(walkLegacy(50), Array.from({ length: 331 }, (_, i) => 'assistant-message-zyra-message:assistant:' + i).sort())
            assert.ok(queries < 200, 'hidden aliases should not need one query per row')
        } finally { forwardDb.exec = read }
    }

    // An initial window can itself contain only hidden aliases. Follow
    // them in either direction without manufacturing a blank first page.
    seedSeparatedAnswer(0, false)
    forwardDb.run('DELETE FROM assistant_activities')
    forwardDb.run("UPDATE assistant_messages SET text = ? WHERE timeline_sequence = 0", ['x'.repeat(1_000_001)])
    const onlyAnswer = openLegacy()
    assert.equal(onlyAnswer.messages[0]?.text.length, 1_000_001)
    assert.equal(onlyAnswer.pageInfo.hasOlder, false)
    forwardDb.run('DELETE FROM assistant_messages WHERE timeline_sequence = 0')
    const remapCursor = openLegacy().pageInfo.oldestCursor
    forwardDb.run(`INSERT INTO assistant_messages (id, thread_id, role, text, streaming, timeline_sequence, created_at, updated_at)
        VALUES ('assistant-message-zyra-message:assistant:17', ?, 'assistant', ?, 0, 2, ?, ?)`,
        [thread.id, 'x'.repeat(1_000_001), at(1), at(1)])
    const nextAnswer = readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: remapCursor })
    assert.equal(nextAnswer.messages[0]?.text.length, 1_000_001)
    assert.equal(nextAnswer.pageInfo.hasOlder, false)

    // A legacy draft can sit before the first user prompt while the
    // canonical reply sorts after it. Opening the prompt reaches the start.
    forwardDb.run('UPDATE assistant_messages SET text = ? WHERE timeline_sequence = 2', ['Complete'])
    forwardDb.run(`INSERT INTO assistant_messages (id, thread_id, role, text, streaming, timeline_sequence, created_at, updated_at)
        VALUES ('first-prompt', ?, 'user', 'Prompt', 0, 1.5, ?, ?)`, [thread.id, at(1), at(1)])
    for (const page of [openLegacy(), readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: remapCursor })]) {
        assert.deepEqual(page.messages.map(row => row.text), ['Prompt', 'Complete'])
        assert.equal(page.pageInfo.hasOlder, false, 'a superseded prelude cannot be the only older page')
    }

    // A receipt can end its page at an activity or plan, even when SQL orders
    // a damaged sequence after every numeric key at the same timestamp.
    for (const [table, id] of [['assistant_activities', 'activity-1'], ['assistant_proposed_plans', 'plan-3']] as const) {
        replaceAssistantSnapshot(forwardDb, snapshot)
        const receipt = 'zyra-thread-message:fixture'
        forwardDb.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, turn_id, timeline_sequence, created_at)
            VALUES (?, ?, 'thread-message', 'info', 'Receipt', 'turn-1', 13, ?)`, [receipt, thread.id, at(1)])
        forwardDb.run(`UPDATE ${table} SET created_at = ?, timeline_sequence = 'invalid', turn_id = 'turn-1' WHERE id = ?`, [at(1), id])
        const openReceipt = () => readAssistantHistoryAroundMessage(forwardDb, { threadId: thread.id, messageId: receipt }).page
        const page = openReceipt()
        assert.ok(ids(page).includes(receipt) && ids(page).includes('user-1'), 'the receipt opens with its original prompt')
        assert.ok(!ids(page).includes(id) && page.pageInfo.newestCursor)
        const after = page.pageInfo.newestCursor
        assert.deepEqual(ids(readAssistantHistoryPage(forwardDb, { threadId: thread.id, after, turnLimit: 1 })), [id],
            'the next page starts at the exact record without repeating the receipt')
        if (table === 'assistant_activities') {
            forwardDb.run("UPDATE assistant_proposed_plans SET created_at = ?, timeline_sequence = 14 WHERE id = 'plan-3'", [at(1)])
            const firstPage = openReceipt()
            assert.ok(!ids(firstPage).includes('plan-3'), 'the numeric plan precedes the invalid activity key in SQLite')
            const tail = readAssistantHistoryPage(forwardDb, { threadId: thread.id, after: firstPage.pageInfo.newestCursor, turnLimit: 1 })
            assert.deepEqual(ids(tail), ['activity-1', 'plan-3'])
        }
        forwardDb.run(`DELETE FROM ${table} WHERE id = ?`, [id])
        assert.throws(() => readAssistantHistoryPage(forwardDb, { threadId: thread.id, after }), /malformed or stale/)
    }
} finally {
    forwardDb.close()
}

const detail = readAssistantThreadDetail(db, thread.id)
assert.equal(INITIAL_ASSISTANT_HISTORY_TURN_LIMIT, 3, 'first paint requests enough recent turns to read as an existing conversation')
assert.equal(detail.history.pageInfo.turnCount, 3, 'thread bootstrap exposes three recent turns before the first visible frame')
assert.deepEqual(detail.history.messages.filter((message) => message.role === 'user').map((message) => message.id), ['user-2', 'user-3', 'user-4'])
assert.equal(detail.history.activities.find((activity) => activity.id === 'activity-4')?.turnTerminalOutcome, 'interrupted', 'thread bootstrap preserves turn-terminal metadata')
assert.equal(detail.history.fullyLoaded, false, 'older turns remain available to the scroll stream')
const interruptedTurnDetail = readAssistantTurnDetail(db, thread.id, 'turn-4')
assert.equal(interruptedTurnDetail.activities.find((activity) => activity.id === 'activity-4')?.turnTerminalOutcome, 'interrupted', 'turn rehydration preserves turn-terminal metadata')
const turnDetail = readAssistantTurnDetail(db, thread.id, 'turn-2')
assert.deepEqual(turnDetail.messages.map((message) => message.id), ['user-2', 'assistant-2', 'assistant-2-final'])
assert.deepEqual(turnDetail.activities.map((activity) => activity.id), ['activity-2'])
assert.deepEqual(searchAssistantTurns(db, thread.id, 'Prompt 2').turnIds, ['turn-2'])
assert.deepEqual(searchAssistantTurns(db, thread.id, 'Tool 3').turnIds, ['turn-3'])

db.run(`UPDATE assistant_activities SET turn_terminal_outcome = NULL WHERE id = 'activity-4'`)
const legacyTerminalPage = readAssistantHistoryPage(db, { threadId: thread.id, turnLimit: 2 })
assert.equal(
    legacyTerminalPage.activities.find((activity) => activity.id === 'activity-4')?.turnTerminalOutcome,
    'interrupted',
    'legacy canonical error rows recover interruption only from their stored assistant stopReason'
)
const legacyFailedActivityId = 'legacy-failed-assistant-error'
db.run(`
    INSERT INTO assistant_activities (
        id, thread_id, kind, tone, summary, detail, turn_id, turn_terminal_outcome, timeline_sequence, created_at, payload_json
    ) VALUES (?, ?, 'error', 'error', 'Assistant error', 'Provider rejected the request', 'turn-3', NULL, 35, ?, ?)
`, [
    legacyFailedActivityId,
    thread.id,
    new Date(Date.parse(at(3)) + 30_000).toISOString(),
    serializeAssistantActivityPayload({
        status: 'failed',
        stopReason: 'error',
        canonicalMessageId: 'assistant-message-legacy-failed'
    })
])
assert.equal(
    readAssistantActivity(db, thread.id, legacyFailedActivityId)?.turnTerminalOutcome,
    'failed',
    'legacy failed assistant rows remain failed when their error detail is not interruption-class'
)

db.run(`INSERT INTO assistant_turns (id, thread_id, model, state, requested_at, started_at, completed_at, assistant_message_id, effort, service_tier, usage_json, updated_at) VALUES (?, ?, ?, 'completed', ?, ?, ?, 'assistant-2', NULL, NULL, NULL, ?)`, [
    'turn-2-replay-orphan',
    thread.id,
    thread.model,
    new Date(Date.parse(at(2)) + 30_000).toISOString(),
    new Date(Date.parse(at(2)) + 30_000).toISOString(),
    new Date(Date.parse(at(2)) + 30_000).toISOString(),
    new Date(Date.parse(at(2)) + 30_000).toISOString()
])
const reviewIndex = readAssistantReviewIndex(db, thread.id)
assert.equal(reviewIndex.totalTurns, 4, 'Review counts the complete persisted chat instead of the loaded page')
assert.equal(reviewIndex.turns.some((turn) => turn.id === 'turn-2-replay-orphan'), false, 'Review merges a replay-only ledger row that reuses an existing final assistant message')
assert.deepEqual(reviewIndex.turns.map((turn) => turn.number), [4, 3, 2, 1], 'Review numbering remains stable and chronological')
const indexedTurnTwo = reviewIndex.turns.find((turn) => turn.id === 'turn-2')
assert.equal(indexedTurnTwo?.prompt?.text, 'Prompt 2')
assert.equal(indexedTurnTwo?.response?.text, 'Final response 2 from the agent', 'Review keeps only the final agent message for the turn')
assert.deepEqual(indexedTurnTwo?.changes.map((change) => change.filePath), ['src/review-index.ts'], 'Review exposes persisted file links without loading full turn details')
assert.equal(indexedTurnTwo?.changes[0]?.additions, 1)
assert.equal(indexedTurnTwo?.changes[0]?.deletions, 1)

const canonicalReplayTurnId = 'shared-turn:review-replay:user-2'
const canonicalReplayCreatedAt = new Date(Date.parse(at(2)) + 148).toISOString()
const canonicalReplayAssistantAt = new Date(Date.parse(at(2)) + 224).toISOString()
const canonicalReplayActivityAt = new Date(Date.parse(at(2)) + 500).toISOString()
const canonicalReplayFinalAt = new Date(Date.parse(at(2)) + 1_000).toISOString()
db.run(`UPDATE assistant_messages SET turn_id = ?, created_at = ?, updated_at = ? WHERE id = 'user-2'`, [canonicalReplayTurnId, canonicalReplayCreatedAt, canonicalReplayCreatedAt])
db.run(`UPDATE assistant_messages SET turn_id = ?, created_at = ?, updated_at = ? WHERE id = 'assistant-2'`, [canonicalReplayTurnId, canonicalReplayAssistantAt, canonicalReplayAssistantAt])
db.run(`UPDATE assistant_messages SET turn_id = ?, created_at = ?, updated_at = ? WHERE id = 'assistant-2-final'`, [canonicalReplayTurnId, canonicalReplayFinalAt, canonicalReplayFinalAt])
db.run(`UPDATE assistant_activities SET turn_id = ?, created_at = ? WHERE id = 'activity-2'`, [canonicalReplayTurnId, canonicalReplayActivityAt])
db.run(`INSERT INTO assistant_messages (id, thread_id, role, text, turn_id, streaming, timeline_sequence, created_at, updated_at) VALUES (?, ?, 'user', 'Prompt 2', NULL, 0, 999, ?, ?)`, ['assistant-message-optimistic-user-2', thread.id, new Date(Date.parse(at(2)) + 50).toISOString(), new Date(Date.parse(at(2)) + 50).toISOString()])
const reconciledReviewIndex = readAssistantReviewIndex(db, thread.id)
const reconciledTurnTwo = reconciledReviewIndex.turns.find((turn) => turn.id === 'turn-2')
assert.equal(reconciledReviewIndex.totalTurns, 4, 'a canonical replay timestamped just after the local request must not duplicate one Review turn')
assert.equal(reconciledTurnTwo?.prompt?.text, 'Prompt 2')
assert.equal(reconciledTurnTwo?.response?.text, 'Final response 2 from the agent')
assert.deepEqual(reconciledTurnTwo?.changes.map((change) => change.filePath), ['src/review-index.ts'])
const reconciledTurnDetail = readAssistantTurnDetail(db, thread.id, 'turn-2')
assert.deepEqual(reconciledTurnDetail.messages.map((message) => message.id), ['user-2', 'assistant-2', 'assistant-2-final'])
assert.deepEqual(reconciledTurnDetail.activities.map((activity) => activity.id), ['activity-2'])

const replayMessages = [
    ...messages.map((message) => message.turnId === 'turn-2'
    ? {
        ...message,
        turnId: canonicalReplayTurnId,
        ...(message.role === 'user'
            ? { createdAt: canonicalReplayCreatedAt, updatedAt: canonicalReplayCreatedAt }
            : { createdAt: canonicalReplayAssistantAt, updatedAt: canonicalReplayAssistantAt })
    }
    : message),
    {
        id: 'assistant-message-optimistic-user-2',
        role: 'user' as const,
        text: 'Prompt 2',
        turnId: null,
        streaming: false,
        timelineSequence: 999,
        createdAt: new Date(Date.parse(at(2)) + 50).toISOString(),
        updatedAt: new Date(Date.parse(at(2)) + 50).toISOString()
    }
]
const replayActivities = activities.map((activity) => activity.turnId === 'turn-2'
    ? { ...activity, turnId: canonicalReplayTurnId, createdAt: canonicalReplayActivityAt }
    : activity)
const reconciledDetailedTurns = buildAssistantDiffTurns({
    messages: replayMessages,
    activities: replayActivities,
    turns: reconciledReviewIndex.turns,
    projectRootPath: thread.cwd
})
assert.equal(reconciledDetailedTurns.length, 4, 'loaded Review detail must reconcile canonical turn IDs and optimistic message replays')
assert.equal(reconciledDetailedTurns.find((turn) => turn.id === 'turn-2')?.response, 'Response 2')
upsertAssistantCanonicalTimelineProjection(db, { threadId: thread.id, messages: [], activities: [] })
assert.equal(db.exec(`SELECT COUNT(*) FROM assistant_messages WHERE id = 'assistant-message-optimistic-user-2'`)[0]?.values?.[0]?.[0], 0, 'canonical persistence removes an optimistic user-message replay atomically')

db.run(`UPDATE assistant_messages SET turn_id = 'turn-2', created_at = ?, updated_at = ? WHERE id IN ('user-2', 'assistant-2', 'assistant-2-final')`, [at(2), at(2)])
db.run(`UPDATE assistant_activities SET turn_id = 'turn-2', created_at = ? WHERE id = 'activity-2'`, [at(2)])

upsertAssistantCanonicalTimelineProjection(db, {
    threadId: thread.id,
    messages: [],
    activities: [{
        id: 'canonical-review-file-change',
        kind: 'file-change',
        tone: 'tool',
        summary: 'Edited file',
        detail: 'src/canonical-review.ts',
        turnId: 'turn-1',
        timelineSequence: 12,
        createdAt: at(1),
        payload: {
            category: 'file-change',
            provider: 'pi',
            status: 'completed',
            source: 'provider-result',
            authoritative: true,
            revision: 3,
            paths: ['src/canonical-review.ts'],
            createdPaths: [],
            changes: [{ path: 'src/canonical-review.ts', kind: 'update', diff: '@@ -1 +1 @@\n-old\n+new' }],
            patch: '--- a/src/canonical-review.ts\n+++ b/src/canonical-review.ts\n@@ -1 +1 @@\n-old\n+new',
            fileCount: 1
        }
    }]
})
const canonicalReviewIndex = readAssistantReviewIndex(db, thread.id)
assert.deepEqual(
    canonicalReviewIndex.turns.find((turn) => turn.id === 'turn-1')?.changes.map((change) => change.filePath),
    ['src/canonical-review.ts'],
    'canonical/TUI backfill rows must be visible through the unchanged Desktop Review index'
)

const shell = toAssistantShellSnapshot(snapshot)
assert.equal('messages' in shell.sessions[0]!.threads[0]!, false)
assert.equal(JSON.stringify(shell).includes('Response 4'), false)
assert.equal(shell.sessions[0]!.threads[0]!.messageCount, messages.length)

const shellSnapshot = {
    ...snapshot,
    sessions: [{
        ...snapshot.sessions[0]!,
        threads: [{
            ...snapshot.sessions[0]!.threads[0]!,
            activePlan: null,
            messages: [],
            activities: [],
            proposedPlans: [],
            pendingApprovals: [],
            pendingUserInputs: []
        }]
    }]
}
const retainedHistory = {
    threadId: thread.id,
    messages: [...older.messages, ...newest.messages],
    activities: [...older.activities, ...newest.activities],
    proposedPlans: [...older.proposedPlans, ...newest.proposedPlans],
    pageInfo: { ...older.pageInfo, newestCursor: newest.pageInfo.newestCursor, hasNewer: newest.pageInfo.hasNewer },
    initialLoading: false,
    loadingOlder: false,
    loadOlderError: null,
    fullyLoaded: true,
    lastUsedAt: Date.now(),
    shellRevision: getAssistantThreadHydrationRevision(shellSnapshot.sessions[0]!.threads[0]!)
}
assert.equal(isAssistantRetainedHistoryFresh(retainedHistory, shellSnapshot.sessions[0]!.threads[0]!), true)
const refreshedNewestHistory = {
    ...newest,
    initialLoading: false,
    loadingOlder: false,
    loadOlderError: null,
    fullyLoaded: false
}
assert.equal(shouldPreserveAssistantLoadedHistoryRange(retainedHistory, refreshedNewestHistory), true)
const reconciledAfterOlderPages = applyAssistantThreadDetail(shellSnapshot, {
    threadId: thread.id,
    activePlan: null,
    pendingApprovals: [],
    pendingUserInputs: [],
    history: refreshedNewestHistory
}, retainedHistory)
assert.equal(reconciledAfterOlderPages.history.pageInfo.oldestCursor, retainedHistory.pageInfo.oldestCursor, 'canonical refresh preserves the cursor for already-loaded older rows')
assert.equal(reconciledAfterOlderPages.history.fullyLoaded, true, 'canonical refresh cannot make a fully loaded older range partial again')
assert.equal(reconciledAfterOlderPages.history.messages.length, retainedHistory.messages.length, 'canonical refresh keeps non-overlapping older rows while replacing the newest page')
const reopenedAtLatest = applyAssistantThreadDetail(reconciledAfterOlderPages.snapshot, {
    threadId: thread.id,
    activePlan: null,
    pendingApprovals: [],
    pendingUserInputs: [],
    history: refreshedNewestHistory
})
assert.deepEqual(reopenedAtLatest.history.messages.map((message) => message.id), refreshedNewestHistory.messages.map((message) => message.id), 'reopening a long chat discards previously loaded older messages before painting the newest page')
assert.deepEqual(reopenedAtLatest.history.activities.map((activity) => activity.id), refreshedNewestHistory.activities.map((activity) => activity.id), 'reopening a long chat discards previously loaded older activities before timeline derivation')
assert.equal(reopenedAtLatest.history.pageInfo.oldestCursor, refreshedNewestHistory.pageInfo.oldestCursor, 'reopening resumes from the newest bounded cursor')
assert.equal(reopenedAtLatest.history.fullyLoaded, refreshedNewestHistory.fullyLoaded, 'reopening cannot inherit stale fully-loaded state from an expanded reader')
const staleOverlappingMessage = {
    ...refreshedNewestHistory.messages.at(-1)!,
    id: 'stale-overlapping-message'
}
const reconciledWithoutStaleOverlap = applyAssistantThreadDetail(shellSnapshot, {
    threadId: thread.id,
    activePlan: null,
    pendingApprovals: [],
    pendingUserInputs: [],
    history: refreshedNewestHistory
}, {
    ...retainedHistory,
    messages: [...retainedHistory.messages, staleOverlappingMessage]
})
assert.equal(reconciledWithoutStaleOverlap.history.messages.some((message) => message.id === staleOverlappingMessage.id), false, 'canonical refresh drops stale cached rows inside the refreshed newest-page range')
assert.equal(isAssistantRetainedHistoryFresh(retainedHistory, {
    ...shellSnapshot.sessions[0]!.threads[0]!,
    updatedAt: at(6),
    messageCount: thread.messageCount - 1
}), false, 'shell revisions invalidate retained rows after external deletion or replacement')
const restoredFromRetainedHistory = applyAssistantRetainedHistory(shellSnapshot, thread.id, retainedHistory)
assert.equal(hasRenderableAssistantRetainedHistory(retainedHistory), true)
assert.equal(
    restoredFromRetainedHistory.sessions[0]!.threads[0]!.messages.length,
    retainedHistory.messages.length,
    'fresh retained history must rematerialize a shell-only thread instead of leaving a blank selected chat'
)
assert.equal(
    restoredFromRetainedHistory.sessions[0]!.threads[0]!.activities.length,
    retainedHistory.activities.length,
    'retained activity rows must survive a shell refresh alongside chat messages'
)
const dematerializedSnapshot = dematerializeAssistantHistories(restoredFromRetainedHistory, new Set())
for (const direction of ['older', 'newer'] as const) {
    const pagedFromShell = applyAssistantHistoryPage(dematerializedSnapshot, retainedHistory, direction === 'older' ? older : newest, direction)
    assert.deepEqual(pagedFromShell.history.messages.map(message => message.id), retainedHistory.messages.map(message => message.id), `${direction} paging must preserve the retained messages when the shell arrays are empty`)
    assert.deepEqual(pagedFromShell.history.activities.map(activity => activity.id), retainedHistory.activities.map(activity => activity.id), `${direction} paging must preserve retained actions`)
    assert.deepEqual(pagedFromShell.history.proposedPlans.map(plan => plan.id), retainedHistory.proposedPlans.map(plan => plan.id), `${direction} paging must preserve retained plans`)
}
assert.equal(dematerializedSnapshot.sessions[0]!.threads[0]!.messages.length, 0, 'evicted inactive history releases message payloads from the renderer snapshot')
assert.equal(dematerializedSnapshot.sessions[0]!.threads[0]!.activities.length, 0, 'evicted inactive history releases activity payloads from the renderer snapshot')
assert.equal(dematerializedSnapshot.sessions[0]!.threads[0]!.messageCount, thread.messageCount, 'history eviction preserves shell counters for the chat rail')
assert.equal(
    hasRenderableAssistantRetainedHistory({
        ...retainedHistory,
        messages: [],
        activities: [],
        proposedPlans: []
    }),
    false,
    'an authoritative empty history remains cacheable without pretending it can restore timeline rows'
)

const oversizedInactiveHistories = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [
    `oversized-history-${index}`,
    {
        ...retainedHistory,
        messages: [{ ...retainedHistory.messages.at(-1)!, id: `oversized-cache-message-${index}`, text: String(index).repeat(1_400_000) }],
        activities: [],
        proposedPlans: [],
        lastUsedAt: Date.now() - index
    }
]))
const prunedOversizedHistories = pruneAssistantHistoryCache(oversizedInactiveHistories, new Set())
const retainedInactiveCharacters = Object.values(prunedOversizedHistories).reduce((total, history) => (
    total + estimateAssistantTimelineCollectionsCharacters(history)
), 0)
assert.equal(retainedInactiveCharacters <= DETAIL_CACHE_MAX_TIMELINE_CHARACTERS, true, 'inactive long-chat history uses a renderer-wide content budget')
assert.equal(Object.keys(prunedOversizedHistories).length < Object.keys(oversizedInactiveHistories).length, true, 'switching chats releases oversized inactive timeline payloads')

const metadataOnlyThread: AssistantThread = {
    ...thread,
    messageCount: 0,
    activityCount: 0,
    proposedPlanCount: 0,
    hasActivePlan: false,
    hasPendingApprovals: false,
    hasPendingUserInputs: false,
    activePlan: null,
    messages: [],
    activities: [],
    proposedPlans: [],
    pendingApprovals: [],
    pendingUserInputs: [],
    latestTurn: {
        id: 'missing-history-turn', state: 'completed', requestedAt: at(5), startedAt: at(5), completedAt: at(5),
        assistantMessageId: 'missing-history-message', usage: null
    }
}
assert.equal(hasAssistantPersistedThreadContent(metadataOnlyThread), false, 'completed-turn metadata without persisted timeline rows is not loadable chat history')
assert.equal(shouldShowAssistantThreadHistoryLoader({
    selectionHydrating: false,
    snapshotLoading: false,
    historyLoaded: false,
    historyLoadFailed: false,
    hasPersistedContent: true
}), true, 'persisted timeline rows show a loader until initial hydration finishes')
assert.equal(shouldShowAssistantThreadHistoryLoader({
    selectionHydrating: false,
    snapshotLoading: false,
    historyLoaded: true,
    historyLoadFailed: false,
    hasPersistedContent: true
}), false, 'an authoritative empty hydration result ends the chat loader')
assert.equal(shouldShowAssistantThreadHistoryLoader({
    selectionHydrating: false,
    snapshotLoading: false,
    historyLoaded: false,
    historyLoadFailed: true,
    hasPersistedContent: true
}), false, 'a failed hydration cannot leave the chat loader spinning forever')
assert.match(formatAssistantHistoryLoadError(new Error('Aborted(OOM). Build with -sASSERTIONS for more info.')), /Restart Zyra/, 'SQL.js memory failures explain how to activate the bounded reader')

const tiedMessage = { ...messages[0]!, id: 'tie-message', timelineSequence: undefined, createdAt: at(9) }
const tiedActivity = { ...activities[0]!, id: 'tie-activity', timelineSequence: undefined, createdAt: at(9) }
assert.notEqual(compareAssistantTimelineOrderKeys(getAssistantTimelineOrderKey('message', tiedMessage), getAssistantTimelineOrderKey('activity', tiedActivity)), 0)
assert.ok(compareAssistantTimelineOrderKeys(getAssistantTimelineOrderKey('message', tiedMessage), getAssistantTimelineOrderKey('activity', tiedActivity)) < 0)

const initialRows: TimelineDisplayRow[] = newest.messages.map((message) => ({ kind: 'message', id: message.id, createdAt: message.createdAt, message }))
const stableInitial = computeStableAssistantTimelineRows(null, initialRows)
const changedLastMessage = { ...newest.messages[newest.messages.length - 1]!, text: 'Updated live response' }
const stableUpdate = computeStableAssistantTimelineRows(stableInitial, initialRows.map((row, index) => (
    index === initialRows.length - 1 && row.kind === 'message' ? { ...row, message: changedLastMessage } : row
)))
assert.equal(stableUpdate.rows[0], stableInitial.rows[0], 'updating one live message preserves unrelated row identity')
assert.notEqual(stableUpdate.rows[stableUpdate.rows.length - 1], stableInitial.rows[stableInitial.rows.length - 1])
const prependedRow: TimelineDisplayRow = { kind: 'message', id: older.messages[0]!.id, createdAt: older.messages[0]!.createdAt, message: older.messages[0]! }
const stablePrepend = computeStableAssistantTimelineRows(stableUpdate, [prependedRow, ...stableUpdate.rows])
assert.equal(stablePrepend.rows[1], stableUpdate.rows[0], 'prepending a page retains existing row object references')

const queryPlan = db.exec(`EXPLAIN QUERY PLAN SELECT id FROM assistant_messages WHERE thread_id = ? AND role = 'user' ORDER BY created_at DESC, timeline_sequence DESC, id DESC LIMIT 20`, [thread.id])[0]?.values || []
assert.equal(queryPlan.some((row) => row.some((value) => String(value).includes('idx_assistant_messages_history'))), true)

db.run(`INSERT INTO assistant_messages (id, thread_id, role, text, turn_id, streaming, timeline_sequence, created_at, updated_at) VALUES (?, ?, 'user', ?, NULL, 0, 80, ?, ?)`, ['legacy-user', thread.id, 'Legacy prompt without a ledger row', at(8), at(8)])
db.run(`INSERT INTO assistant_messages (id, thread_id, role, text, turn_id, streaming, timeline_sequence, created_at, updated_at) VALUES (?, ?, 'assistant', ?, NULL, 0, 81, ?, ?)`, ['legacy-assistant', thread.id, 'Legacy final response', at(8), at(8)])
const legacyReviewIndex = readAssistantReviewIndex(db, thread.id)
const legacyIndexTurn = legacyReviewIndex.turns.find((turn) => turn.id === 'message:legacy-user')
assert.equal(legacyReviewIndex.totalTurns, 5, 'legacy user prompts remain part of the complete Review count')
assert.equal(legacyIndexTurn?.response?.text, 'Legacy final response')
const legacyDetail = readAssistantTurnDetail(db, thread.id, 'message:legacy-user')
assert.deepEqual(legacyDetail.messages.map((message) => message.id), ['legacy-user', 'legacy-assistant'], 'opening a legacy index row lazily loads only its timeline window')

const largePrompt = 'x'.repeat(350_000)
for (let index = 1; index <= 6; index += 1) {
    const createdAt = at(20 + index)
    const sequenceBase = 1_000 + index * 100
    db.run(`INSERT INTO assistant_messages (id, thread_id, role, text, turn_id, streaming, timeline_sequence, created_at, updated_at) VALUES (?, ?, 'user', ?, ?, 0, ?, ?, ?)`, [`budget-user-${index}`, thread.id, largePrompt, `budget-turn-${index}`, sequenceBase, createdAt, createdAt])
    for (let activityIndex = 1; activityIndex <= 70; activityIndex += 1) {
        db.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, detail, turn_id, timeline_sequence, created_at, payload_json) VALUES (?, ?, 'command', 'tool', ?, NULL, ?, ?, ?, '{}')`, [`budget-activity-${index}-${activityIndex}`, thread.id, `Activity ${activityIndex}`, `budget-turn-${index}`, sequenceBase + activityIndex, createdAt])
    }
    db.run(`INSERT INTO assistant_messages (id, thread_id, role, text, turn_id, streaming, timeline_sequence, created_at, updated_at) VALUES (?, ?, 'assistant', ?, ?, 0, ?, ?, ?)`, [`budget-assistant-${index}`, thread.id, `Budget response ${index}`, `budget-turn-${index}`, sequenceBase + 71, createdAt, createdAt])
}
const budgetedPage = readAssistantHistoryPage(db, { threadId: thread.id, turnLimit: 20 })
assert.equal(budgetedPage.pageInfo.turnCount, 1, 'initial history keeps complete newest turns within its smaller first-paint budget')
assert.equal(budgetedPage.messages.some((message) => message.id === 'budget-user-5'), false, 'the oldest over-budget turn remains on the next page')
assert.equal(budgetedPage.messages.some((message) => message.id === 'budget-user-6'), true, 'the newest turn is always retained')
assert.equal(budgetedPage.messages.reduce((total, message) => total + message.text.length, 0) <= INITIAL_ASSISTANT_HISTORY_PAGE_MAX_CHARACTERS, true)
assert.equal(budgetedPage.messages.length + budgetedPage.activities.length + budgetedPage.proposedPlans.length <= INITIAL_ASSISTANT_HISTORY_PAGE_MAX_RECORDS, true)
assert.equal(budgetedPage.pageInfo.hasOlder, true)

const oversizedCreatedAt = at(40)
const oversizedPayload = JSON.stringify({
    status: 'completed',
    toolName: 'read',
    toolCallId: 'oversized-read',
    historyBodyRef: {
        version: 1,
        canonicalChatId: 'canonical:oversized',
        entryIndex: 20,
        entryId: 'entry:oversized-read',
        entrySha256: 'd'.repeat(64),
        toolCallId: 'oversized-read',
        toolName: 'read',
        bodyBytes: ASSISTANT_ACTIVITY_PAYLOAD_MAX_CHARACTERS * 3
    },
    paths: ['assets/large-image.png'],
    surface: { version: 1, kind: 'file-read', lifecycle: 'completed' },
    result: { content: [{ type: 'image', data: 'a'.repeat(ASSISTANT_ACTIVITY_PAYLOAD_MAX_CHARACTERS * 3) }] }
})
db.run(`INSERT INTO assistant_messages (id, thread_id, role, text, turn_id, streaming, timeline_sequence, created_at, updated_at) VALUES (?, ?, 'user', 'Inspect image', 'oversized-turn', 0, 2000, ?, ?)`, ['oversized-user', thread.id, oversizedCreatedAt, oversizedCreatedAt])
db.run(`INSERT INTO assistant_activities (id, thread_id, kind, tone, summary, detail, turn_id, timeline_sequence, created_at, payload_json) VALUES (?, ?, 'file-read', 'tool', 'Read file', 'assets/large-image.png', 'oversized-turn', 2001, ?, ?)`, ['oversized-activity', thread.id, oversizedCreatedAt, oversizedPayload])
db.run(`INSERT INTO assistant_messages (id, thread_id, role, text, turn_id, streaming, timeline_sequence, created_at, updated_at) VALUES (?, ?, 'assistant', 'Image inspected', 'oversized-turn', 0, 2002, ?, ?)`, ['oversized-assistant', thread.id, oversizedCreatedAt, oversizedCreatedAt])
const oversizedPage = readAssistantHistoryPage(db, { threadId: thread.id, turnLimit: 1 })
assert.deepEqual(oversizedPage.messages.map((message) => message.id), ['oversized-user', 'oversized-assistant'], 'an oversized complete turn still loads')
assert.equal(oversizedPage.activities[0]?.payload?.persistencePayloadTruncated, true, 'historical reads omit oversized embedded result bodies before SQL.js materializes them')
assert.equal(oversizedPage.activities[0]?.payload?.originalPayloadCharacters, oversizedPayload.length)
const compactedPayload = serializeAssistantActivityPayload(JSON.parse(oversizedPayload))
const parsedCompactedPayload = JSON.parse(compactedPayload)
assert.equal(compactedPayload.length < ASSISTANT_ACTIVITY_PAYLOAD_MAX_CHARACTERS, true, 'new oversized activity payloads are compacted before persistence')
assert.deepEqual(parsedCompactedPayload.paths, ['assets/large-image.png'], 'payload compaction preserves useful file metadata')
assert.equal(parsedCompactedPayload.historyBodyRef.entryId, 'entry:oversized-read', 'payload compaction preserves deferred-output hydration identity')
assert.equal(parsedCompactedPayload.toolCallId, 'oversized-read')
assert.equal('result' in parsedCompactedPayload, false, 'payload compaction removes the embedded result body')

const payloadRows = db.exec(`SELECT ${assistantActivityPayloadColumns('body')} FROM (SELECT NULL AS body UNION ALL SELECT '"猫"')`)
assert.deepEqual(payloadRows[0]?.values, [[null, 0], ['"猫"', 3]], 'payload reads keep both columns and count characters even on the fast path')

// Count scans on an isolated connection. The projected character count still needs its
// own LENGTH, so measure only the cap test and keep the production database untouched.
const scanDb = new SQL.Database() as typeof db & { create_function(name: string, fn: (value: string) => number): void }
try {
    let scans = 0
    scanDb.create_function('length', (value: string) => { scans += 1; return [...value].length })
    const fits = (body: string) => scanDb.exec(
        `SELECT CASE WHEN ${assistantActivityPayloadFits('body')} THEN 1 ELSE 0 END FROM (SELECT ? AS body)`, [body]
    )[0]?.values[0][0]
    assert.equal(fits('x'.repeat(ASSISTANT_ACTIVITY_PAYLOAD_MAX_CHARACTERS)), 1)
    assert.equal(scans, 0, 'a small byte count should avoid a character scan')
    assert.equal(fits('猫'.repeat(ASSISTANT_ACTIVITY_PAYLOAD_MAX_CHARACTERS)), 1)
    assert.equal(scans, 1, 'large byte counts still need the exact character count')
} finally {
    scanDb.close()
}

// The previous turn fits alongside a truncation marker but not a full payload at the cap.
db.run(`UPDATE assistant_messages SET text = ? WHERE id = 'budget-user-6'`, ['x'.repeat(400_000)])
const textAtCap = '😀' + 'x'.repeat(ASSISTANT_ACTIVITY_PAYLOAD_MAX_CHARACTERS - JSON.stringify({ text: '' }).length - 1)
const updatePayload = `UPDATE assistant_activities SET payload_json = ? WHERE id = 'oversized-activity'`
db.run(updatePayload, [JSON.stringify({ text: textAtCap })])
const atCapPage = readAssistantHistoryPage(db, { threadId: thread.id, turnLimit: 2 })
assert.equal(atCapPage.pageInfo.turnCount, 1, 'a multibyte payload at the character cap costs its full length')
assert.equal(atCapPage.activities[0]?.payload?.text, textAtCap)
db.run(updatePayload, [JSON.stringify({ text: textAtCap + 'x' })])
const overCapPage = readAssistantHistoryPage(db, { threadId: thread.id, turnLimit: 2 })
assert.equal(overCapPage.pageInfo.turnCount, 2)
assert.equal(overCapPage.activities.at(-1)?.payload?.originalPayloadCharacters, ASSISTANT_ACTIVITY_PAYLOAD_MAX_CHARACTERS + 1)

const serviceSource = readFileSync(new URL('../src/main/assistant/service.ts', import.meta.url), 'utf8')
const assistantPageSource = readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantPage.tsx', import.meta.url), 'utf8')
const assistantStoreSource = readFileSync(new URL('../src/renderer/src/lib/assistant/assistant-store-core.ts', import.meta.url), 'utf8')
const detailBootstrapSource = serviceSource.split('async getThreadDetailBootstrap')[1]?.split('async getHistoryPage')[0] || ''
assert.ok(detailBootstrapSource.indexOf('await this.ensureCanonicalHistoryLoaded') < detailBootstrapSource.indexOf('const detail = await this.persistence.readThreadDetail'), 'chat bootstrap converges canonical history before exposing selected-thread rows')
assert.equal(serviceSource.includes('CANONICAL_CHAT_HISTORY_PAGE_LIMIT = 160'), true, 'canonical first-open acquisition is bounded to the renderer page scale')
assert.match(serviceSource, /readCanonicalImportWindow\(\{[\s\S]{0,1400}candidate\.messages\.some[\s\S]{0,180}origin === 'delegation'/, 'canonical import uses the visible user and delegation boundaries tested by the import-window cases')
assert.match(serviceSource.split('async selectSession')[1]?.split('async selectThread')[0] || '', /const snapshot = selectionEvents \? undefined : toAssistantShellSnapshot[\s\S]{0,180}scheduleSelectedCanonicalSessionSynchronization/, 'session selection returns its authoritative shell before canonical attachment')
assert.match(serviceSource.split('async selectThread')[1]?.split('async getThreadDetailBootstrap')[0] || '', /const snapshot = selectionEvents \? undefined : toAssistantShellSnapshot[\s\S]{0,180}scheduleSelectedCanonicalSessionSynchronization/, 'thread selection returns its authoritative shell before canonical attachment')
assert.match(assistantPageSource, /buildAssistantDiffTurns\(\{[\s\S]{0,180}turns: reviewIndex\?\.turns/, 'Review detail rows must receive persisted index boundaries before merging')
const pageLoaderSource = assistantStoreSource.split('private async loadHistoryPage(')[1].split('\n    private ')[0]
assert.ok(pageLoaderSource.includes('const requestedRevision = currentHistory.shellRevision'))
assert.match(pageLoaderSource, /!canReplayAssistantHistoryRead\(historyRead, result.page\) && \(\s*latest.shellRevision !== requestedRevision\s*\|\| \(latestThread && getAssistantThreadHydrationRevision\(latestThread\) !== requestedRevision\)/, 'unreplayable older-page responses are rejected when the thread revision changes in flight')
assert.match(assistantStoreSource, /queuedEvents\.some\(\(event\) => shouldRehydrateAssistantHistoryAfterCanonicalEvent\(event, selectedThreadId\)\)[\s\S]{0,180}scheduleCanonicalHistoryRehydration/, 'background canonical reconciliation refreshes stale pagination after the local-first paint')
assert.match(assistantStoreSource, /selectionTransitionKey === targetHydrationKey[\s\S]{0,120}selectionHydrationKey === targetHydrationKey/, 'history pagination is blocked while the selected chat is changing or resetting its loaded range')
assert.match(assistantStoreSource, /requestedTurnLimit = Math\.max\(1, Math\.min\(3, Math\.floor\(turnLimit \|\| 1\)\)\)/, 'scroll demand is defensively capped at one to three turns')
assert.equal(assistantStoreSource.includes('turnLimit: requestedTurnLimit'), true, 'the bounded adaptive turn count reaches the history-page IPC')
assert.doesNotMatch(assistantStoreSource, /olderLoadNotBeforeByThreadId|ASSISTANT_OLDER_HISTORY_MIN_INTERVAL_MS/, 'time-based cooldowns cannot stall continuous upward reading')
assert.match(assistantStoreSource, /if \(revisionChanged\)[\s\S]{0,700}requestSessionHydration\(targetSessionId, targetThreadId\)/, 'stale older-page work converges through a fresh bounded hydration')
assert.doesNotMatch(assistantStoreSource, /revisionRetryAttempt|loadOlderHistory\(targetThreadId, revisionRetryAttempt/, 'a revision-rejected older page cannot automatically chain another page onto a reopen')

const virtualTimelineSource = readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantVirtualTimeline.tsx', import.meta.url), 'utf8')
assert.equal(virtualTimelineSource.includes('initialScrollAtEnd'), true, 'LegendList starts initial positioning at the newest row')
const initialTimelineLoadSource = virtualTimelineSource.split('const handleInitialLoad')[1]?.split('useLayoutEffect')[0] || ''
const startupTimelinePresentationSource = virtualTimelineSource.split('const scheduleInitialPresentation')[1]?.split('const stopFollowingForUserNavigation')[0] || ''
assert.doesNotMatch(initialTimelineLoadSource, /scrollToEnd/, 'measured initial layout is not overridden after LegendList reaches its correct end position')
assert.doesNotMatch(startupTimelinePresentationSource, /scrollToEnd/, 'chat switching does not stack estimated end corrections over LegendList anchoring')
assert.equal(virtualTimelineSource.includes('maintainVisibleContentPosition={maintainVisibleContentPosition}'), true, 'older-page prepends and row measurements preserve the visible anchor')
assert.equal(virtualTimelineSource.includes('onLoad={handleInitialLoad}'), true, 'the virtual list waits for measured initial layout before arming older history')
assert.equal(virtualTimelineSource.includes('INITIAL_END_FOLLOW_DELAYS_MS'), false, 'initial positioning does not replay timer-driven viewport corrections')
assert.match(virtualTimelineSource, /addEventListener\('wheel', handleWheel, \{ passive: true \}\)/, 'physical wheel motion stays compositor-owned during virtual history updates')
assert.equal(virtualTimelineSource.includes('wheelTargetRef'), false, 'virtual history cannot accumulate a delayed synthetic wheel target')
assert.equal(virtualTimelineSource.includes('key={props.windowKey}'), false, 'switching chats reuses the measured list surface while the explicit startup alignment establishes the new window')
assert.match(virtualTimelineSource, /resolveAssistantHistoryStreamPlan\(\{[\s\S]{0,160}startupSettled,[\s\S]{0,160}upwardIntent:/, 'ordinary older-history streaming requires measured startup plus current upward intent')
assert.equal(virtualTimelineSource.includes('resolveAssistantInitialHistoryBackfill'), true, 'an underfilled reopened transcript may backfill a bounded screen of local context without waiting for a fake scroll gesture')
assert.equal(virtualTimelineSource.includes('hasLoadError: Boolean(props.loadOlderError)'), true, 'a failed older page cannot enter an automatic retry loop')
assert.equal(virtualTimelineSource.includes('olderLoadRequestPendingRef.current = true'), true, 'only one cursor page can be in flight')
assert.equal(virtualTimelineSource.includes("event.deltaY < 0"), true, 'upward wheel intent arms automatic older-page loading')
assert.equal(virtualTimelineSource.includes('contentInsetEndAdjustment={props.contentInsetEndAdjustment}'), true, 'LegendList receives the real composer inset for its own measured scroll range')
assert.equal(virtualTimelineSource.includes('previousContentInsetEndRef'), false, 'composer resizing has no second viewport controller')

const residentFixtureThread = createAssistantLongHistoryFixture(500, 100).sessions[0]!.threads[0]!
const oversizedResidentHistory = {
    threadId: residentFixtureThread.id,
    messages: residentFixtureThread.messages,
    activities: residentFixtureThread.activities,
    proposedPlans: residentFixtureThread.proposedPlans,
    pageInfo: { oldestCursor: 'old-edge', newestCursor: null, hasOlder: true, hasNewer: false, turnCount: 500 },
    initialLoading: false,
    loadingOlder: false,
    loadingNewer: false,
    loadOlderError: null,
    loadNewerError: null,
    fullyLoaded: false,
    lastUsedAt: Date.now(),
    shellRevision: 'resident-fixture'
}
for (const direction of ['older', 'newer'] as const) {
    const visible = oversizedResidentHistory.messages.at(direction === 'older' ? -1 : 0)!
    const protectedWindow = boundAssistantActiveHistoryWindow(oversizedResidentHistory, direction, {
        startAt: visible.createdAt, endAt: visible.createdAt
    })
    assert.ok(protectedWindow.messages.includes(visible), direction + ' paging preserves the reader even under eviction pressure')
    assert.ok(boundAssistantActiveHistoryWindow(protectedWindow, direction).messages.length < protectedWindow.messages.length, 'release the excess when the reader moves on')
}
const olderBoundedWindow = boundAssistantActiveHistoryWindow(oversizedResidentHistory, 'older')
assert.ok(olderBoundedWindow.messages.length + olderBoundedWindow.activities.length + olderBoundedWindow.proposedPlans.length <= ACTIVE_ASSISTANT_HISTORY_MAX_RECORDS, 'older streaming evicts complete newest turns at the resident hard bound')
assert.equal(olderBoundedWindow.pageInfo.hasNewer, true)
assert.equal(typeof olderBoundedWindow.pageInfo.newestCursor, 'string')
const newerBoundedWindow = boundAssistantActiveHistoryWindow(oversizedResidentHistory, 'newer')
assert.ok(newerBoundedWindow.messages.length + newerBoundedWindow.activities.length + newerBoundedWindow.proposedPlans.length <= ACTIVE_ASSISTANT_HISTORY_MAX_RECORDS, 'newer streaming evicts complete oldest turns at the resident hard bound')
assert.equal(newerBoundedWindow.pageInfo.hasOlder, true)
assert.equal(typeof newerBoundedWindow.pageInfo.oldestCursor, 'string')
const detachedWindowSnapshot = replaceAssistantVisibleHistory(
    createAssistantLongHistoryFixture(500, 100),
    residentFixtureThread.id,
    olderBoundedWindow
)
const detachedWindowThread = detachedWindowSnapshot.sessions[0]!.threads[0]!
assert.deepEqual(detachedWindowThread.messages, olderBoundedWindow.messages, 'live-edge projection cannot inject a disjoint newest turn into an older detached window')

const developmentFixtureDb = new SQL.Database()
initializeAssistantPersistenceSchema(developmentFixtureDb)
const developmentFixtureSnapshot = createDefaultSnapshot()
const developmentFixtureSessions = createAssistantDevelopmentChatFixtures({
    cwd: 'C:/fixture-workspace',
    now: Date.parse('2026-09-04T12:00:00.000Z')
}).sessions
const heavyDevelopmentSession = developmentFixtureSessions.find((entry) => entry.id === ASSISTANT_DEVELOPMENT_HEAVY_SESSION_ID)!
developmentFixtureSnapshot.selectedSessionId = heavyDevelopmentSession.id
developmentFixtureSnapshot.sessions = developmentFixtureSessions
replaceAssistantSnapshot(developmentFixtureDb, developmentFixtureSnapshot)
const heavyDevelopmentThread = heavyDevelopmentSession.threads[0]!
const heavyDevelopmentFirstPage = readAssistantThreadDetail(developmentFixtureDb, heavyDevelopmentThread.id).history
assert.equal(heavyDevelopmentFirstPage.pageInfo.turnCount, 1, 'the heavy dev fixture deliberately opens on one short newest turn')
assert.equal(heavyDevelopmentFirstPage.pageInfo.hasOlder, true, 'the heavy dev fixture exposes older context for automatic backfill')
assert.deepEqual(
    heavyDevelopmentFirstPage.messages.filter((message) => message.role === 'user').map((message) => message.turnId),
    ['development-fixture:heavy:turn-220']
)
const heavyDevelopmentBackfill = readAssistantHistoryPage(developmentFixtureDb, {
    threadId: heavyDevelopmentThread.id,
    before: heavyDevelopmentFirstPage.pageInfo.oldestCursor,
    turnLimit: 1
})
assert.equal(heavyDevelopmentBackfill.activities.length, 132, 'the first fixture backfill carries the oversized penultimate Action batch intact')
assert.deepEqual(
    heavyDevelopmentBackfill.messages.filter((message) => message.role === 'user').map((message) => message.turnId),
    ['development-fixture:heavy:turn-219']
)
developmentFixtureDb.close()

db.close()
console.log('Assistant paged history contract: ok')
