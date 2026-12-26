import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createChatSettlementMenuItem } from '../src/renderer/src/pages/assistant/assistant-chat-actions-menu'
import {
    deriveAssistantRuntimeStatus,
    type AssistantStoreState
} from '../src/renderer/src/lib/assistant/assistant-store-runtime'
import { selectAssistantStoreSession, yieldForSelectedComposer } from '../src/renderer/src/lib/assistant/assistant-store-session-selection'
import {
    applyCachedSessionSelection,
    boundCachedHydratedThreadState,
    cacheHydratedThreads,
    estimateAssistantTimelineCollectionsCharacters,
    hasCachedSessionSelection,
    HYDRATED_THREAD_CACHE_MAX_TIMELINE_CHARACTERS,
    HYDRATED_THREAD_CACHE_MAX_TIMELINE_RECORDS,
    type CachedHydratedThreadState
} from '../src/renderer/src/lib/assistant/session-hydration-cache'
import { resolveAssistantThreadStatusPill } from '../src/renderer/src/pages/assistant/assistant-sessions-rail-utils'
import {
    mergeAssistantShellSnapshot,
    shouldHideAssistantRowsForSelection
} from '../src/renderer/src/lib/assistant/assistant-history-state'
import { getAssistantThreadHydrationRevision } from '../src/renderer/src/lib/assistant/assistant-thread-hydration-revision'
import {
    applyAssistantWarmSelection,
    hasAssistantWarmSelection,
    prepareAssistantWarmSelection
} from '../src/renderer/src/lib/assistant/assistant-warm-selection'
import { AssistantStore } from '../src/renderer/src/lib/assistant/assistant-store-core'
import {
    ASSISTANT_DEVELOPMENT_HEAVY_SESSION_ID,
    ASSISTANT_DEVELOPMENT_LIGHT_SESSION_ID,
    createAssistantDevelopmentChatFixtures,
    isAssistantDevelopmentChatFixtureSessionId
} from '../src/main/assistant/development-chat-fixtures'

function thread(id: string, messageText: string) {
    return {
        id,
        providerThreadId: null,
        source: 'main',
        parentThreadId: null,
        providerParentThreadId: null,
        subagentDepth: 0,
        agentNickname: null,
        agentRole: null,
        model: 'test-model',
        cwd: null,
        messageCount: 1,
        activityCount: 0,
        proposedPlanCount: 0,
        hasActivePlan: false,
        hasPendingApprovals: false,
        hasPendingUserInputs: false,
        lastSeenCompletedTurnId: null,
        runtimeMode: 'approval-required',
        interactionMode: 'default',
        state: 'idle',
        lastError: null,
        createdAt: '2026-07-24T10:00:00.000Z',
        updatedAt: '2026-07-24T10:00:00.000Z',
        latestTurn: null,
        activePlan: null,
        messages: [{
            id: `message-${id}`,
            threadId: id,
            turnId: null,
            role: 'user',
            text: messageText,
            createdAt: '2026-07-24T10:00:00.000Z',
            updatedAt: '2026-07-24T10:00:00.000Z',
            streaming: false
        }],
        proposedPlans: [],
        activities: [],
        pendingApprovals: [],
        pendingUserInputs: []
    }
}

function session(id: string) {
    const activeThread = thread(`thread-${id}`, `content-${id}`)
    return {
        id,
        title: `Chat ${id}`,
        mode: 'work',
        projectPath: null,
        playgroundLabId: null,
        pendingLabRequest: null,
        archived: false,
        createdAt: '2026-07-24T10:00:00.000Z',
        updatedAt: '2026-07-24T10:00:00.000Z',
        activeThreadId: activeThread.id,
        threads: [activeThread]
    }
}

const developmentFixtures = createAssistantDevelopmentChatFixtures({
    cwd: 'C:/fixture-workspace',
    now: Date.parse('2026-09-04T12:00:00.000Z')
})
const lightDevelopmentFixture = developmentFixtures.sessions.find((entry) => entry.id === ASSISTANT_DEVELOPMENT_LIGHT_SESSION_ID)!
const heavyDevelopmentFixture = developmentFixtures.sessions.find((entry) => entry.id === ASSISTANT_DEVELOPMENT_HEAVY_SESSION_ID)!
const heavyDevelopmentThread = heavyDevelopmentFixture.threads[0]!
const heavyLatestTurnId = 'development-fixture:heavy:turn-220'
const heavyStressTurnId = 'development-fixture:heavy:turn-219'
assert.match(lightDevelopmentFixture.title, /^TEST — LIGHT CHAT —/, 'the small fixture is unmistakable in the live Chat rail')
assert.match(heavyDevelopmentFixture.title, /^TEST — HEAVY CHAT —/, 'the long fixture is unmistakable in the live Chat rail')
assert.equal(lightDevelopmentFixture.threads[0]?.providerThreadId, null, 'development fixtures never create provider conversations')
assert.equal(isAssistantDevelopmentChatFixtureSessionId(lightDevelopmentFixture.id), true)
assert.equal(isAssistantDevelopmentChatFixtureSessionId('assistant-session:real-chat'), false, 'ordinary Chats never inherit fixture-only behavior')
assert.equal(heavyDevelopmentThread.messages.filter((message) => message.role === 'user').length, 220)
assert.equal(heavyDevelopmentThread.activities.filter((activity) => activity.turnId === heavyStressTurnId).length, 132, 'the penultimate turn exceeds the first-page record budget')
assert.equal(heavyDevelopmentThread.activities.filter((activity) => activity.turnId === heavyLatestTurnId).length, 1, 'the newest turn stays short so underfilled-history backfill is exercised')
assert.ok(developmentFixtures.summaries.find((entry) => entry.sessionId === ASSISTANT_DEVELOPMENT_HEAVY_SESSION_ID)!.characters > 100_000, 'the heavy fixture includes meaningful long-text pressure')

const sessions = [session('a'), session('b'), session('c')]
let state = {
    snapshot: {
        selectedSessionId: 'a',
        sessions,
        knownModels: [],
        playground: { rootPath: null, labs: [] }
    },
    historyByThreadId: {},
    status: {
        available: true,
        connected: true,
        selectedSessionId: 'a',
        activeThreadId: 'thread-a',
        state: 'idle',
        reason: null
    },
    hydrating: false,
    hydrated: true,
    modelsLoading: false,
    commandPending: false,
    pendingCreateSessionInput: null,
    selectionHydrationKey: null,
    selectionTransitionKey: null,
    selectionRequestId: 0,
    selectionRequestSessionId: null,
    error: null
} as unknown as AssistantStoreState

const liveShell = {
    ...state.snapshot,
    selectedSessionId: 'b',
    sessions: state.snapshot.sessions.map((entry) => ({
        ...entry,
        threads: entry.threads.map(({ activePlan: _activePlan, messages: _messages, proposedPlans: _proposedPlans, activities: _activities, pendingApprovals: _pendingApprovals, pendingUserInputs: _pendingUserInputs, ...shell }) => (
            entry.id === 'b' ? { ...shell, model: 'live-model' } : shell
        ))
    }))
}
const mergedLiveShell = mergeAssistantShellSnapshot(state.snapshot, liveShell as any)
assert.equal(mergedLiveShell.sessions.find((entry) => entry.id === 'b')?.threads[0]?.model, 'live-model', 'fresh shell metadata replaces cached selected-thread configuration')
assert.equal(mergedLiveShell.sessions.find((entry) => entry.id === 'b')?.threads[0]?.messages[0]?.text, 'content-b', 'selected-thread rows remain available while canonical detail refreshes their overlapping newest range')
assert.equal(mergedLiveShell.sessions.find((entry) => entry.id === 'a')?.threads[0]?.messages[0]?.text, 'content-a', 'unselected hydrated rows remain available in the bounded cache')

const hydratedThreadCache = new Map<string, CachedHydratedThreadState>()
for (const selectedSession of sessions) {
    const activeThread = selectedSession.threads[0]
    hydratedThreadCache.set(activeThread.id, {
        sessionId: selectedSession.id,
        threadId: activeThread.id,
        revision: getAssistantThreadHydrationRevision(activeThread),
        activePlan: activeThread.activePlan,
        messages: activeThread.messages,
        proposedPlans: activeThread.proposedPlans,
        activities: activeThread.activities,
        pendingApprovals: activeThread.pendingApprovals,
        pendingUserInputs: activeThread.pendingUserInputs
    })
}

const retainedOnlyThread = sessions[1]!.threads[0]!
const retainedOnlyShell = {
    ...state.snapshot,
    sessions: state.snapshot.sessions.map((entry) => entry.id !== 'b' ? entry : {
        ...entry,
        threads: entry.threads.map((entryThread) => ({
            ...entryThread,
            messages: [],
            activities: [],
            proposedPlans: []
        }))
    })
}
const retainedOnlySelection = applyAssistantWarmSelection({
    snapshot: retainedOnlyShell,
    sessionId: 'b',
    threadId: retainedOnlyThread.id,
    hydratedThreadCache: new Map(),
    historyByThreadId: {
        [retainedOnlyThread.id]: {
            threadId: retainedOnlyThread.id,
            messages: retainedOnlyThread.messages,
            activities: retainedOnlyThread.activities,
            proposedPlans: retainedOnlyThread.proposedPlans,
            pageInfo: {
                oldestCursor: null,
                newestCursor: null,
                hasOlder: true,
                hasNewer: false,
                turnCount: 1
            },
            initialLoading: false,
            loadingOlder: false,
            loadingNewer: false,
            loadOlderError: null,
            loadNewerError: null,
            fullyLoaded: false,
            lastUsedAt: Date.now(),
            shellRevision: getAssistantThreadHydrationRevision(retainedOnlyThread)
        }
    }
})
assert.equal(
    retainedOnlySelection.sessions.find((entry) => entry.id === 'b')?.threads[0]?.messages[0]?.text,
    'content-b',
    'a revision-matched retained window is restored in the click task when the duplicate hydrated cache omitted the active chat'
)

const selectionCalls: string[] = []
const olderRetainedInput = {
    snapshot: retainedOnlyShell,
    sessionId: 'b', threadId: retainedOnlyThread.id,
    hydratedThreadCache: new Map<string, CachedHydratedThreadState>(),
    historyByThreadId: {
        [retainedOnlyThread.id]: {
            threadId: retainedOnlyThread.id, messages: retainedOnlyThread.messages, activities: [], proposedPlans: [],
            pageInfo: { oldestCursor: 'oldest', newestCursor: 'older-page', hasOlder: true, hasNewer: true, turnCount: 1 },
            initialLoading: false, loadingOlder: false, loadingNewer: false, loadOlderError: null, loadNewerError: null,
            fullyLoaded: false, lastUsedAt: Date.now(), shellRevision: getAssistantThreadHydrationRevision(retainedOnlyThread)
        }
    }
}
assert.equal(hasAssistantWarmSelection(olderRetainedInput), false, 'An older retained page cannot satisfy latest-chat navigation even when its revision matches')
const olderPreview = prepareAssistantWarmSelection(olderRetainedInput)
assert.equal(olderPreview.snapshot.sessions.find(entry => entry.id === 'b')!.threads[0]!.messages.length, 0,
    'Navigation cannot show a previously paged older window as the latest chat')
const connectionCalls: string[] = []
const hydrationCalls: Array<{ sessionId: string; threadId: string | null; force: boolean; resetLoadedRange: boolean }> = []
const originalWindow = (globalThis as { window?: unknown }).window
;(globalThis as any).window = {
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (callback: (time: number) => void) => setTimeout(() => callback(Date.now()), 0),
    devscope: {
        assistant: {
            selectSession: async (sessionId: string) => {
                selectionCalls.push(sessionId)
                return {
                    success: true as const,
                    sessionId,
                    snapshot: state.snapshot,
                    status: {
                        available: true,
                        connected: true,
                        selectedSessionId: sessionId,
                        activeThreadId: `thread-${sessionId}`,
                        state: 'ready' as const,
                        reason: null
                    }
                }
            },
            connect: async ({ sessionId }: { sessionId: string }) => {
                connectionCalls.push(sessionId)
                return { success: true as const, threadId: `thread-${sessionId}` }
            },
            getStatus: async () => ({
                available: true,
                connected: true,
                selectedSessionId: state.snapshot.selectedSessionId,
                activeThreadId: `thread-${state.snapshot.selectedSessionId}`,
                state: 'idle',
                reason: null
            })
        }
    }
}

function createContext() {
    return {
        state,
        hydratedThreadCache,
        getState: () => state,
        setState: (nextState: Partial<AssistantStoreState> | ((current: AssistantStoreState) => Partial<AssistantStoreState>)) => {
            const partial = typeof nextState === 'function' ? nextState(state) : nextState
            state = { ...state, ...partial }
        },
        requestSessionHydration: async (sessionId: string, threadId: string | null, options?: { force?: boolean; resetLoadedRange?: boolean }) => {
            hydrationCalls.push({ sessionId, threadId, force: options?.force === true, resetLoadedRange: options?.resetLoadedRange === true })
        },
        warmSessionConnection: (sessionId: string, threadId: string) => {
            connectionCalls.push(sessionId)
            state = {
                ...state,
                status: {
                    available: true,
                    connected: true,
                    selectedSessionId: sessionId,
                    activeThreadId: threadId,
                    state: 'idle',
                    reason: null
                }
            }
        }
    }
}

try {
    // A fast disk response yields a frame to the controls. A hidden or stalled
    // renderer cannot leave the history read pending indefinitely.
    for (const delivery of ['task', 'timer', 'stalled'] as const) {
        let frame!: FrameRequestCallback
        let task!: () => void
        let cap!: () => void
        let cleared = false
        let cancelled = false
        let applied = false
        const host = {
            requestAnimationFrame(callback: FrameRequestCallback) { frame = callback; return 9 },
            cancelAnimationFrame(id: number) { assert.equal(id, 9); cancelled = true },
            setTimeout(callback: () => void, delay = 0) {
                if (delay > 0) { cap = callback; return 4 }
                task = callback
                return 5
            },
            clearTimeout(id: number) { assert.equal(id, 4); cleared = true },
            scheduler: delivery === 'task' ? { postTask: async (callback: () => void) => { task = callback } } : undefined
        }
        const ready = yieldForSelectedComposer(host as Parameters<typeof yieldForSelectedComposer>[0]).then(() => { applied = true })
        if (delivery === 'stalled') cap()
        else {
            frame(1)
            await Promise.resolve()
            assert.equal(applied, false, 'applying inside the frame would still block the control paint')
            task()
        }
        await ready
        assert.equal(applied, true)
        assert.equal(cancelled, delivery === 'stalled')
        assert.equal(cleared, delivery !== 'stalled')
    }

    const mismatchedStatus = deriveAssistantRuntimeStatus(
        { ...state.snapshot, selectedSessionId: 'b' },
        { ...state.status, connected: true, selectedSessionId: 'a', activeThreadId: 'thread-a' }
    )
    assert.equal(mismatchedStatus.connected, false, 'connection state from the previous chat cannot leak into a newly selected chat')

    const originalSessions = state.snapshot.sessions
    const firstSelection = createContext()
    const hydrate = firstSelection.requestSessionHydration
    firstSelection.requestSessionHydration = async (...args) => {
        assert.equal(state.selectionShellRequestId, state.selectionRequestId, 'settings can confirm before the first history page resolves')
        assert.equal(state.selectionRequestSessionId, 'b', 'history still owns its pending selection')
        await hydrate(...args)
    }
    const selectB = selectAssistantStoreSession(firstSelection, 'b')
    assert.notEqual(state.selectionShellRequestId, state.selectionRequestId, 'an optimistic route is not an acknowledged settings source')
    assert.equal(state.snapshot.selectedSessionId, 'b', 'the target chat becomes selected in the click task')
    assert.equal(state.snapshot.sessions, originalSessions, 'the immediate shell switch does not clone or scan timeline collections')
    assert.equal(state.selectionTransitionKey, 'b:thread-b', 'a cached target stays in transition until canonical state and detail hydration converge')
    const switchingThread = state.snapshot.sessions.find((entry) => entry.id === 'b')!.threads[0]
    assert.equal(switchingThread.messages[0]?.text, 'content-b', 'cached target rows are available in the click task')
    assert.equal(shouldHideAssistantRowsForSelection({
        selectionTransitioning: true,
        selectionHydrating: false,
        thread: switchingThread
    }), false, 'a revision-matched cached chat is visible in the first switching frame')
    assert.equal(shouldHideAssistantRowsForSelection({
        selectionTransitioning: true,
        selectionHydrating: false,
        thread: { ...switchingThread, messages: [], activities: [], proposedPlans: [] }
    }), true, 'an uncached chat keeps the loading state until detail hydration supplies real rows')
    const switchingPill = resolveAssistantThreadStatusPill(switchingThread, true, undefined, {
        connecting: Boolean(state.commandPending && !['starting', 'running', 'waiting'].includes(switchingThread.state))
    })
    assert.notEqual(switchingPill?.label, 'Connecting', 'selecting an idle chat must not classify it as active work')
    assert.deepEqual(selectionCalls, [], 'authoritative selection waits one microtask so a same-task newer click can supersede it')
    await selectB
    assert.deepEqual(selectionCalls, ['b'], 'the selected chat is persisted after the shell transition')
    assert.deepEqual(connectionCalls, [], 'renderer selection does not start a second provider attachment outside the authoritative main-process handoff')
    assert.equal(state.status.connected, true, 'selection installs the authoritative status returned with the live shell instead of scheduling a duplicate reconnect')
    assert.deepEqual(hydrationCalls, [{ sessionId: 'b', threadId: 'thread-b', force: false, resetLoadedRange: false }], 'a revision-matched visible cache skips forced detail replacement')
    assert.equal(state.selectionTransitionKey, null, 'the shell transition clears only after canonical detail hydration finishes')

    selectionCalls.length = 0
    connectionCalls.length = 0
    hydrationCalls.length = 0
    state = {
        ...state,
        snapshot: { ...state.snapshot, selectedSessionId: 'a' },
        status: { ...state.status, selectedSessionId: 'a', activeThreadId: 'thread-a' }
    }
    const supersededB = selectAssistantStoreSession(createContext(), 'b')
    const latestC = selectAssistantStoreSession(createContext(), 'c')
    assert.equal(state.snapshot.selectedSessionId, 'c', 'a second click replaces the first selection immediately')
    await Promise.all([supersededB, latestC])
    assert.deepEqual(selectionCalls, ['c'], 'a superseded chat never reaches the authoritative selection IPC')
    assert.deepEqual(connectionCalls, [], 'rapid history navigation never starts renderer-owned provider sessions')
    assert.deepEqual(hydrationCalls, [{ sessionId: 'c', threadId: 'thread-c', force: false, resetLoadedRange: false }], 'only the newest chat validates its revision-matched visible cache')
    assert.equal(state.selectionRequestSessionId, null, 'the current selection request releases its event guard after completion')

    selectionCalls.length = 0
    hydrationCalls.length = 0
    state = {
        ...state,
        snapshot: { ...state.snapshot, selectedSessionId: 'a' },
        status: { ...state.status, selectedSessionId: 'a', activeThreadId: 'thread-a' },
        selectionRequestId: 0,
        selectionRequestSessionId: null,
        selectionTransitionKey: null
    }
    const delayedSelectionResolvers = new Map<string, (value: any) => void>()
    const immediateSelectSession = (globalThis as any).window.devscope.assistant.selectSession
    ;(globalThis as any).window.devscope.assistant.selectSession = (sessionId: string) => {
        selectionCalls.push(sessionId)
        return new Promise((resolve) => delayedSelectionResolvers.set(sessionId, resolve))
    }
    const delayedSelectionResult = (sessionId: string) => ({
        success: true as const,
        sessionId,
        snapshot: { ...state.snapshot, selectedSessionId: sessionId },
        status: {
            available: true,
            connected: true,
            selectedSessionId: sessionId,
            activeThreadId: `thread-${sessionId}`,
            state: 'ready' as const,
            reason: null
        }
    })
    try {
        const delayedB = selectAssistantStoreSession(createContext(), 'b')
        await Promise.resolve()
        assert.deepEqual(selectionCalls, ['b'], 'the first delayed selection reaches IPC before the next click')
        const delayedC = selectAssistantStoreSession(createContext(), 'c')
        await Promise.resolve()
        assert.deepEqual(selectionCalls, ['b', 'c'])
        delayedSelectionResolvers.get('b')!(delayedSelectionResult('b'))
        await delayedB
        assert.equal(state.snapshot.selectedSessionId, 'c', 'an older IPC response cannot repaint the Chat selected by a newer click')
        delayedSelectionResolvers.get('c')!(delayedSelectionResult('c'))
        await delayedC
        assert.equal(state.snapshot.selectedSessionId, 'c')
        assert.deepEqual(hydrationCalls, [{ sessionId: 'c', threadId: 'thread-c', force: false, resetLoadedRange: false }], 'only the latest in-flight selection may hydrate visible history')
    } finally {
        ;(globalThis as any).window.devscope.assistant.selectSession = immediateSelectSession
    }

    const raceSession = session('race')
    const raceThread = raceSession.threads[0]!
    let olderPageCalls = 0
    const olderPageTurnLimits: number[] = []
    let newerPageCalls = 0
    ;(globalThis as any).window.devscope.assistant.getHistoryPage = async (input: { before?: string; after?: string; turnLimit?: number }) => {
        if (input.after) newerPageCalls += 1
        else {
            olderPageCalls += 1
            olderPageTurnLimits.push(input.turnLimit || 0)
        }
        return {
            success: true as const,
            page: {
                threadId: raceThread.id,
                messages: [],
                activities: [],
                proposedPlans: [],
                pageInfo: {
                    oldestCursor: input.after || 'fixture-older-cursor',
                    newestCursor: input.after ? null : 'fixture-cursor',
                    hasOlder: true,
                    hasNewer: !input.after,
                    turnCount: 0
                }
            }
        }
    }
    const raceStore = new AssistantStore()
    const raceHydrationKey = `${raceSession.id}:${raceThread.id}`
    ;(raceStore as any).state = {
        ...state,
        snapshot: {
            ...state.snapshot,
            selectedSessionId: raceSession.id,
            sessions: [raceSession]
        },
        historyByThreadId: {
            [raceThread.id]: {
                threadId: raceThread.id,
                messages: raceThread.messages,
                activities: [],
                proposedPlans: [],
                pageInfo: { oldestCursor: 'fixture-cursor', newestCursor: null, hasOlder: true, hasNewer: false, turnCount: 1 },
                initialLoading: false,
                loadingOlder: false,
                loadingNewer: false,
                loadOlderError: null,
                loadNewerError: null,
                fullyLoaded: false,
                lastUsedAt: Date.now(),
                shellRevision: getAssistantThreadHydrationRevision(raceThread)
            }
        },
        selectionTransitionKey: raceHydrationKey,
        selectionHydrationKey: null
    }
    await raceStore.loadOlderHistory(raceThread.id)
    assert.equal(olderPageCalls, 0, 'a pending selection transition blocks an already-scheduled history prefetch')
    ;(raceStore as any).state = { ...(raceStore as any).state, selectionTransitionKey: null, selectionHydrationKey: raceHydrationKey }
    await raceStore.loadOlderHistory(raceThread.id)
    assert.equal(olderPageCalls, 0, 'newest-page hydration blocks an overlapping older-page request')
    ;(raceStore as any).state = { ...(raceStore as any).state, selectionHydrationKey: null }
    await raceStore.loadOlderHistory(raceThread.id, 2)
    assert.equal(olderPageCalls, 1, 'older history remains available after selection and newest-page hydration settle')
    assert.deepEqual(olderPageTurnLimits, [2], 'the scroll policy controls a bounded page size')
    await raceStore.loadOlderHistory(raceThread.id, 99)
    assert.equal(olderPageCalls, 2, 'fresh upward demand can continue immediately after the prior serial page settles')
    assert.deepEqual(olderPageTurnLimits, [2, 3], 'renderer requests are defensively capped at three turns')
    const newerHistory = (raceStore as any).state.historyByThreadId[raceThread.id]
    ;(raceStore as any).state = {
        ...(raceStore as any).state,
        historyByThreadId: {
            ...(raceStore as any).state.historyByThreadId,
            [raceThread.id]: {
                ...newerHistory,
                pageInfo: { ...newerHistory.pageInfo, newestCursor: 'fixture-newer-cursor', hasNewer: true }
            }
        }
    }
    await raceStore.loadNewerHistory(raceThread.id, 2)
    assert.equal(newerPageCalls, 1, 'a bounded older window can page back toward the latest turn')

    let releaseConcurrentPage!: () => void
    let concurrentPageCalls = 0
    ;(globalThis as any).window.devscope.assistant.getHistoryPage = async (input: { before?: string; after?: string }) => {
        concurrentPageCalls += 1
        await new Promise<void>((resolve) => { releaseConcurrentPage = resolve })
        return {
            success: true as const,
            page: {
                threadId: raceThread.id,
                messages: [], activities: [], proposedPlans: [],
                pageInfo: {
                    oldestCursor: input.before || 'fixture-oldest',
                    newestCursor: input.after || 'fixture-newest',
                    hasOlder: true, hasNewer: true, turnCount: 0
                }
            }
        }
    }
    const concurrentHistory = (raceStore as any).state.historyByThreadId[raceThread.id]
    ;(raceStore as any).state = {
        ...(raceStore as any).state,
        historyByThreadId: {
            ...(raceStore as any).state.historyByThreadId,
            [raceThread.id]: {
                ...concurrentHistory,
                pageInfo: {
                    ...concurrentHistory.pageInfo,
                    oldestCursor: 'fixture-concurrent-oldest',
                    newestCursor: 'fixture-concurrent-newest',
                    hasOlder: true,
                    hasNewer: true
                }
            }
        }
    }
    const concurrentOlder = raceStore.loadOlderHistory(raceThread.id, 1)
    const concurrentNewer = raceStore.loadNewerHistory(raceThread.id, 1)
    await Promise.resolve()
    assert.equal(concurrentPageCalls, 1, 'opposite directions share one cursor owner per thread')
    releaseConcurrentPage()
    await Promise.all([concurrentOlder, concurrentNewer])

    const hookSource = readFileSync(new URL('../src/renderer/src/lib/assistant/assistant-store-hooks.ts', import.meta.url), 'utf8')
    const pageSource = readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantPage.tsx', import.meta.url), 'utf8')
    const coreSource = readFileSync(new URL('../src/renderer/src/lib/assistant/assistant-store-core.ts', import.meta.url), 'utf8')
    const sessionSelectionSource = readFileSync(new URL('../src/renderer/src/lib/assistant/assistant-store-session-selection.ts', import.meta.url), 'utf8')
    const hydrationCacheSource = readFileSync(new URL('../src/renderer/src/lib/assistant/session-hydration-cache.ts', import.meta.url), 'utf8')
    const agentInboxSource = readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantAgentInboxSidebar.tsx', import.meta.url), 'utf8')
    const legacyRailSource = readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantChatSessionsRail.tsx', import.meta.url), 'utf8')
    const serviceSource = readFileSync(new URL('../src/main/assistant/service.ts', import.meta.url), 'utf8')
    const canonicalSyncSource = serviceSource.split('private async synchronizeSelectedCanonicalSession')[1]?.split('private async refreshSelectedCanonicalPresence')[0] || ''
    const canonicalSyncScheduleSource = serviceSource.split('private scheduleSelectedCanonicalSessionSynchronization')[1]?.split('private async synchronizeSelectedCanonicalSession')[0] || ''
    assert.equal(hookSource.includes('shouldHideAssistantRowsForSelection'), true, 'conversation switching distinguishes a safe materialized cache from an empty shell')
    assert.equal(pageSource.includes('shouldHideAssistantRowsForSelection'), true, 'Inspector projections share the same immediate cached-frame policy')
    assert.equal(coreSource.includes('current.selectionRequestSessionId'), true, 'delayed domain events preserve the newest local chat selection')
    assert.equal(coreSource.includes('previousState.snapshot.sessions !== mergedState.snapshot.sessions'), true, 'selection-only snapshots skip full hydrated-thread cache scans')
    assert.equal(coreSource.includes('resetLoadedRange ? undefined : current.historyByThreadId[threadId]'), true, 'authoritative refresh can preserve a validated loaded range while still replacing uncached shells')
    assert.equal(sessionSelectionSource.includes('force: !warmSelectionMatchesLatestShell'), true, 'session switching trusts revision-matched retained history as well as the fallback preview cache')
    assert.equal(sessionSelectionSource.includes('resetLoadedRange: !warmSelectionMatchesLatestShell'), true, 'session switching resets the visible range only when neither retained history nor the fallback preview matches')
    assert.equal(coreSource.includes('dematerializeAssistantHistories(applied.snapshot, runningThreadIds)'), true, 'inactive cached chats do not remain materialized in the live renderer snapshot')
    assert.equal(hydrationCacheSource.includes('if (remainsMaterialized) continue'), true, 'the active long thread is not rescanned into a duplicate cache on every timeline event')
    const threadSelectionSource = coreSource.split('async selectThread')[1]?.split('async deletePlaygroundLab')[0] || ''
    assert.match(threadSelectionSource, /selectionRequestId[\s\S]{0,6000}restorePreviousSelection/, 'sub-thread selection uses a latest-intent transaction with rollback')
    assert.match(serviceSource, /async selectSession[\s\S]{0,180}await this\.ensureReady\(\)[\s\S]{0,500}generation !== this\.navigationSelectionGeneration/, 'main-process selection establishes latest intent only after shared startup work has settled')
    assert.match(serviceSource, /selectAssistantSessionAction[\s\S]{0,180}generation !== this\.navigationSelectionGeneration/, 'main-process navigation rechecks latest intent after authoritative selection mutation')
    assert.match(canonicalSyncScheduleSource, /setImmediate[\s\S]{0,300}synchronizeSelectedCanonicalSession/, 'canonical attachment begins after the selection response can return to the renderer')
    assert.match(canonicalSyncSource, /await this\.connectSessionRuntime/, 'background synchronization still attaches the selected canonical chat')
    assert.match(canonicalSyncSource, /await this\.refreshSelectedCanonicalPresence\(sessionId\)/, 'the live attachment converges through an ordered presence event without rebuilding the entire unused shell')
    assert.match(serviceSource, /const snapshot = selectionEvents \? undefined : toAssistantShellSnapshot\(this\.state\.snapshot\)[\s\S]{0,180}scheduleSelectedCanonicalSessionSynchronization/, 'the selection handoff carries an immediate authoritative shell and defers live attachment')
    assert.match(canonicalSyncSource, /currentThread\?\.id !== thread\.id\) \{[\s\S]{0,200}leaveAssistantThreadForNavigation/, 'a superseded canonical attachment follows the same active-turn navigation policy')
    assert.match(serviceSource, /async getThreadDetailBootstrap[\s\S]{0,500}await this\.ensureCanonicalHistoryLoaded[\s\S]{0,300}readThreadDetail/, 'detail bootstrap refreshes canonical history before reading persisted rows')
    assert.equal(agentInboxSource.includes('props.commandPending && !isThreadBusy'), false, 'Agent Inbox selection pending cannot masquerade as active work')
    assert.equal(agentInboxSource.includes('if (item.active || item.status !== \'ready\') return false'), false, 'opening a settled chat cannot remove it from Settled without new activity')
    assert.match(agentInboxSource, /createChatSettlementMenuItem\(\{ pinned: item.pinned, settled: item.settled, settlementDisabled: isPriorityItem\(item\)/, 'Agent Inbox delegates settlement to the shared menu with its Priority guard')
    for (const settled of [false, true]) {
        const action = createChatSettlementMenuItem({ settled, onToggleSettlement: () => {} })
        assert.equal(action.id, settled ? 'unsettle' : 'settle')
        assert.equal(action.label, settled ? 'Un-settle chat' : 'Settle chat')
    }
    assert.equal(createChatSettlementMenuItem({ pinned: true, settlementDisabled: true, onToggleSettlement: () => {} }).disabled, true, 'Priority and pinned chats retain the settlement guard')
    assert.match(agentInboxSource, /const actions = props\.getSessionMenuItems\(item\.session\)[\s\S]{0,300}actions\.map\([\s\S]{0,200}: \[settlement, \.\.\.actions\]/, 'Agent Inbox retains the shared actions when replacing or adding its settlement action')
    assert.equal(createChatSettlementMenuItem({ settlementDisabled: true, onToggleSettlement: () => undefined }).disabled, true, 'working chats cannot be settled')
    assert.equal(agentInboxSource.includes('<FileActionsMenu'), true, 'Agent Inbox rows expose their complete action set from a visible dropdown')
    assert.equal(legacyRailSource.includes('getSessionMenuItems(session, !agentInboxEnabled)'), false, 'Agent Inbox no longer strips pinning from the shared action menu')
    assert.equal(legacyRailSource.includes('commandPending && !isThreadBusy'), false, 'legacy sidebar selection pending cannot masquerade as active work')

    const manySessions = Array.from({ length: 16 }, (_, index) => session(`cache-${index}`))
    const boundedCache = new Map<string, CachedHydratedThreadState>()
    cacheHydratedThreads(boundedCache, {
        ...state.snapshot,
        selectedSessionId: manySessions[15]!.id,
        sessions: manySessions
    })
    assert.equal(boundedCache.size, 12, 'hydrated renderer history uses a bounded recent-chat cache')
    assert.equal(boundedCache.has(manySessions[15]!.activeThreadId), false, 'the selected chat stays materialized without duplicating its timeline in the switching cache')

    const oversizedSession = session('oversized')
    const oversizedThread = oversizedSession.threads[0]!
    oversizedThread.messages = Array.from({ length: 420 }, (_, index) => ({
        id: `oversized-message-${index}`,
        threadId: oversizedThread.id,
        turnId: `oversized-turn-${Math.floor(index / 3)}`,
        role: index % 3 === 0 ? 'user' as const : 'assistant' as const,
        text: `${index}:${'message '.repeat(180)}`,
        timelineSequence: index * 2,
        createdAt: new Date(Date.UTC(2026, 6, 24, 10, 0, index)).toISOString(),
        updatedAt: new Date(Date.UTC(2026, 6, 24, 10, 0, index)).toISOString(),
        streaming: false
    }))
    oversizedThread.activities = Array.from({ length: 640 }, (_, index) => ({
        id: `oversized-activity-${index}`,
        kind: 'tool',
        tone: 'info' as const,
        summary: `Tool ${index}`,
        detail: 'detail '.repeat(80),
        payload: { output: 'payload '.repeat(240) },
        turnId: `oversized-turn-${Math.floor(index / 5)}`,
        timelineSequence: index * 2 + 1,
        createdAt: new Date(Date.UTC(2026, 6, 24, 10, 0, index)).toISOString()
    }))
    oversizedThread.messageCount = oversizedThread.messages.length
    oversizedThread.activityCount = oversizedThread.activities.length
    const oversizedSnapshot = {
        ...state.snapshot,
        sessions: [...state.snapshot.sessions, oversizedSession]
    }
    const oversizedCache = new Map<string, CachedHydratedThreadState>()
    cacheHydratedThreads(oversizedCache, oversizedSnapshot)
    const cachedOversizedThread = oversizedCache.get(oversizedThread.id)!
    assert.ok(cachedOversizedThread, 'the newest bounded shell remains available for an oversized chat')
    const smallPreview = {
        ...cachedOversizedThread,
        messages: oversizedThread.messages.slice(2, 5),
        activities: [],
        proposedPlans: []
    }
    assert.ok(boundCachedHydratedThreadState(smallPreview) === smallPreview, 'a preview within both budgets keeps its references')
    const shortButHeavy = { ...smallPreview, messages: [
        { ...smallPreview.messages[0]!, text: 'x'.repeat(HYDRATED_THREAD_CACHE_MAX_TIMELINE_CHARACTERS) },
        ...smallPreview.messages.slice(1)
    ] }
    assert.deepEqual(boundCachedHydratedThreadState(shortButHeavy).messages, smallPreview.messages.slice(1),
        'few rows cannot bypass the content budget')
    assert.equal(
        cachedOversizedThread.messages.length + cachedOversizedThread.activities.length + cachedOversizedThread.proposedPlans.length <= HYDRATED_THREAD_CACHE_MAX_TIMELINE_RECORDS + 2,
        true,
        'switching away from a long chat cannot retain its complete timeline in the immediate-selection cache'
    )
    assert.equal(
        estimateAssistantTimelineCollectionsCharacters(cachedOversizedThread) <= HYDRATED_THREAD_CACHE_MAX_TIMELINE_CHARACTERS + cachedOversizedThread.messages.findLast((message) => message.role === 'user')!.text.length,
        true,
        'the immediate-selection cache has a per-thread content budget'
    )
    assert.equal(cachedOversizedThread.messages.some((message) => message.id === oversizedThread.messages.at(-1)!.id), true, 'the bounded cache keeps the newest message')
    assert.equal(cachedOversizedThread.messages.some((message) => message.role === 'user'), true, 'the bounded cache keeps a prompt boundary for the newest response')
    const rematerializedOversized = applyCachedSessionSelection(oversizedSnapshot, oversizedSession.id, oversizedThread.id, oversizedCache)
    const selectedOversizedThread = rematerializedOversized.sessions.find((entry) => entry.id === oversizedSession.id)!.threads[0]!
    assert.equal(selectedOversizedThread.messages.length, cachedOversizedThread.messages.length, 'reopening a long chat paints only the bounded newest cache before authoritative hydration')

    const oversizedShell = {
        ...oversizedSnapshot,
        sessions: oversizedSnapshot.sessions.map((entry) => entry.id !== oversizedSession.id ? entry : {
            ...entry,
            threads: entry.threads.map((entryThread) => ({
                ...entryThread,
                messages: [],
                activities: [],
                proposedPlans: []
            }))
        })
    }
    const oversizedRetainedHistory = {
        threadId: oversizedThread.id,
        messages: oversizedThread.messages,
        activities: oversizedThread.activities,
        proposedPlans: oversizedThread.proposedPlans,
        pageInfo: {
            oldestCursor: 'retained-oldest-cursor',
            newestCursor: null,
            hasOlder: true,
            hasNewer: false,
            turnCount: oversizedThread.messages.filter((message) => message.role === 'user').length
        },
        initialLoading: false,
        loadingOlder: false,
        loadingNewer: false,
        loadOlderError: null,
        loadNewerError: null,
        fullyLoaded: false,
        lastUsedAt: Date.now() - 60_000,
        shellRevision: getAssistantThreadHydrationRevision(oversizedThread)
    }
    const backgroundHistoryStore = new AssistantStore()
    ;(backgroundHistoryStore as any).state = {
        ...state, snapshot: {...oversizedShell, selectedSessionId: 'a'},
        historyByThreadId: {[oversizedThread.id]: oversizedRetainedHistory}
    }
    ;(backgroundHistoryStore as any).pendingAssistantEvents = [{
        id: 'background-presence', sequence: state.snapshot.lastSequence + 1,
        type: 'thread.updated', occurredAt: '2026-07-24T12:00:00.000Z',
        payload: {threadId: 'thread-a', patch: {state: 'idle'}}
    }]
    ;(backgroundHistoryStore as any).flushPendingAssistantEvents()
    let backgroundHistoryState = backgroundHistoryStore.getState()
    assert.equal(backgroundHistoryState.historyByThreadId[oversizedThread.id]!.messages.length, oversizedThread.messages.length,
        'a background event must not copy an empty idle shell over the long chat retained history')
    assert.equal(backgroundHistoryState.historyByThreadId[oversizedThread.id]!.activities.length, 640)
    assert.equal(backgroundHistoryState.snapshot.sessions.find(s => s.id === oversizedSession.id)!.threads[0]!.messages.length, 0,
        'inactive chats stay dematerialized after events')
    ;(backgroundHistoryStore as any).pendingAssistantEvents = [{
        id: 'background-deletion', sequence: backgroundHistoryState.snapshot.lastSequence + 1,
        type: 'thread.updated', occurredAt: '2026-07-24T12:00:01.000Z',
        payload: {threadId: oversizedThread.id, patch: {}, removedMessageIds: [oversizedThread.messages[0]!.id]}
    }]
    ;(backgroundHistoryStore as any).flushPendingAssistantEvents()
    backgroundHistoryState = backgroundHistoryStore.getState()
    assert.equal(backgroundHistoryState.historyByThreadId[oversizedThread.id]!.messages.length, oversizedThread.messages.length - 1,
        'deletions received while away still update retained history')
    const restoredAfterBackgroundEvent = prepareAssistantWarmSelection({
        snapshot: backgroundHistoryState.snapshot, sessionId: oversizedSession.id, threadId: oversizedThread.id,
        hydratedThreadCache: new Map(), historyByThreadId: backgroundHistoryState.historyByThreadId
    })
    assert.equal(restoredAfterBackgroundEvent.snapshot.sessions.find(s => s.id === oversizedSession.id)!.threads[0]!.messages.length, oversizedThread.messages.length - 1,
        'reopening after background events restores the loaded window with deletions applied')
    const oversizedWarmSelection = prepareAssistantWarmSelection({
        snapshot: oversizedShell,
        sessionId: oversizedSession.id,
        threadId: oversizedThread.id,
        hydratedThreadCache: new Map(),
        historyByThreadId: { [oversizedThread.id]: oversizedRetainedHistory }
    })
    const warmOversizedThread = oversizedWarmSelection.snapshot.sessions
        .find((entry) => entry.id === oversizedSession.id)!.threads[0]!
    const warmOversizedHistory = oversizedWarmSelection.historyByThreadId[oversizedThread.id]!
    assert.equal(warmOversizedThread.messages, oversizedRetainedHistory.messages, 'switching back restores every message already loaded for that chat')
    assert.equal(warmOversizedThread.activities, oversizedRetainedHistory.activities, 'switching back restores every activity already loaded for that chat')
    assert.equal(warmOversizedHistory.messages, oversizedRetainedHistory.messages, 'chat switching cannot replace the retained paging window with a preview-sized copy')
    assert.equal(warmOversizedHistory.activities, oversizedRetainedHistory.activities)
    assert.equal(warmOversizedHistory.pageInfo, oversizedRetainedHistory.pageInfo, 'chat switching preserves the complete paging boundary')
    assert.ok(warmOversizedHistory.lastUsedAt > oversizedRetainedHistory.lastUsedAt, 'reopening a retained chat refreshes its cache age')
    const revisionChangedShell = { ...oversizedShell, sessions: oversizedShell.sessions.map(session => ({ ...session,
        threads: session.threads.map(thread => ({ ...thread, canonicalHistoryModifiedAt: '2026-10-01T15:00:00.000Z', canonicalHistoryEntryCount: (thread.canonicalHistoryEntryCount || 0) + 1 }))
    })) }
    const changedSelection = { snapshot: revisionChangedShell, sessionId: oversizedSession.id, threadId: oversizedThread.id,
        hydratedThreadCache: new Map(), historyByThreadId: { [oversizedThread.id]: oversizedRetainedHistory } }
    assert.equal(hasAssistantWarmSelection(changedSelection), false, 'A changed history revision still requires authoritative refresh')
    const retainedPreview = prepareAssistantWarmSelection(changedSelection)
    assert.equal(retainedPreview.snapshot.sessions.find(session => session.id === oversizedSession.id)!.threads[0]!.messages,
        oversizedRetainedHistory.messages, 'A recent loaded timeline remains visible while its changed revision refreshes')

    let retainedSwitchState = {
        ...state,
        snapshot: { ...oversizedShell, selectedSessionId: 'a' },
        historyByThreadId: { [oversizedThread.id]: oversizedRetainedHistory },
        selectionTransitionKey: null,
        selectionHydrationKey: null,
        selectionRequestId: 0,
        selectionRequestSessionId: null
    } as unknown as AssistantStoreState
    const retainedSwitchHydrationCalls: Array<{ force: boolean; resetLoadedRange: boolean }> = []
    const originalSelectSession = (globalThis as any).window.devscope.assistant.selectSession
    ;(globalThis as any).window.devscope.assistant.selectSession = async (sessionId: string) => ({
        success: true as const,
        sessionId,
        snapshot: { ...oversizedShell, selectedSessionId: sessionId },
        status: {
            available: true,
            connected: true,
            selectedSessionId: sessionId,
            activeThreadId: oversizedThread.id,
            state: 'ready' as const,
            reason: null
        }
    })
    try {
        const retainedContext = (): Parameters<typeof selectAssistantStoreSession>[0] => ({
            state: retainedSwitchState,
            hydratedThreadCache: new Map(),
            getState: () => retainedSwitchState,
            setState: (nextState) => {
                const partial = typeof nextState === 'function' ? nextState(retainedSwitchState) : nextState
                retainedSwitchState = { ...retainedSwitchState, ...partial }
            },
            requestSessionHydration: async (_sessionId, _threadId, options) => {
                retainedSwitchHydrationCalls.push({
                    force: options?.force === true,
                    resetLoadedRange: options?.resetLoadedRange === true
                })
            }
        })
        const retainedSwitch = selectAssistantStoreSession(retainedContext(), oversizedSession.id)
        const immediateRetainedThread = retainedSwitchState.snapshot.sessions
            .find((entry) => entry.id === oversizedSession.id)!.threads[0]!
        assert.equal(immediateRetainedThread.messages, oversizedRetainedHistory.messages, 'the click task paints the retained timeline without shrinking it first')
        await retainedSwitch
        assert.deepEqual(
            retainedSwitchHydrationCalls,
            [{ force: false, resetLoadedRange: false }],
            'a revision-matched retained timeline cannot trigger a forced newest-page replacement'
        )
        const host = (globalThis as any).window.devscope.assistant
        host.selectSession = async (sessionId: string, sequence: number) => ({
            success: true, sessionId, selectionEvents: [{
                type: 'session.selected', sessionId, payload: { sessionId },
                sequence: sequence + 1, occurredAt: '2026-10-02T10:00:00.000Z'
            }]
        })
        for (const change of ['unchanged', 'history', 'revision'] as const) {
            retainedSwitchState = {
                ...retainedSwitchState, snapshot: { ...oversizedShell, selectedSessionId: 'a', snapshotSequence: 50 },
                historyByThreadId: { [oversizedThread.id]: oversizedRetainedHistory }
            }
            const context = retainedContext()
            context.hydratedThreadCache = new Map(oversizedCache)
            const pending = selectAssistantStoreSession(context, oversizedSession.id)
            const prepared = retainedSwitchState
            await Promise.resolve()
            if (change === 'history') {
                const older = { ...oversizedRetainedHistory, pageInfo: { ...oversizedRetainedHistory.pageInfo, hasNewer: true } }
                context.setState({ historyByThreadId: { [oversizedThread.id]: older } })
            } else if (change === 'revision') {
                context.setState({ snapshot: { ...revisionChangedShell, selectedSessionId: oversizedSession.id, snapshotSequence: 50 } })
            }
            assert.equal((await pending).success, true)
            const after = context.getState()
            assert.equal(after.snapshot.snapshotSequence, 51, 'the compact acknowledgement still advances the ordered snapshot')
            assert.equal(after.selectionShellRequestId, after.selectionRequestId)
            assert.equal(retainedSwitchHydrationCalls.at(-1)?.force, change !== 'unchanged')
            if (change === 'unchanged') {
                assert.ok(after.snapshot.sessions === prepared.snapshot.sessions, 'a compact acknowledgement preserves the prepared timeline')
                assert.ok(after.historyByThreadId === prepared.historyByThreadId, 'no second warm-up of a retained window')
            } else if (change === 'history') {
                const active = after.snapshot.sessions.find(entry => entry.id === oversizedSession.id)!
                assert.equal(active.threads[0]!.messages.length, 0, 'an older page that arrived during navigation must not replace the newest page')
            }
        }
    } finally {
        ;(globalThis as any).window.devscope.assistant.selectSession = originalSelectSession
    }

    const partiallyVisibleThread = {
        ...oversizedThread,
        messages: oversizedThread.messages.slice(-1),
        activities: oversizedThread.activities.slice(-1),
        proposedPlans: []
    }
    const partiallyVisibleSession = {
        ...oversizedSession,
        threads: [partiallyVisibleThread]
    }
    const partialHistoryStore = new AssistantStore()
    ;(partialHistoryStore as any).state = {
        ...state,
        snapshot: {
            ...oversizedShell,
            selectedSessionId: partiallyVisibleSession.id,
            sessions: [partiallyVisibleSession]
        },
        historyByThreadId: { [oversizedThread.id]: oversizedRetainedHistory },
        selectionTransitionKey: null,
        selectionHydrationKey: null
    }
    await (partialHistoryStore as any).requestSessionHydration(partiallyVisibleSession.id, oversizedThread.id)
    const restoredPartialThread = (partialHistoryStore as any).state.snapshot.sessions[0]!.threads[0]!
    assert.equal(
        restoredPartialThread.messages.length,
        oversizedRetainedHistory.messages.length,
        'a fresh retained Chat restores every loaded message when the visible snapshot contains only its latest preview'
    )
    assert.equal(
        restoredPartialThread.activities.length,
        oversizedRetainedHistory.activities.length,
        'a latest-only preview cannot make detail hydration skip the rest of fresh retained activity history'
    )

    const completeHistoryStore = new AssistantStore()
    ;(completeHistoryStore as any).state = {
        ...state,
        snapshot: {
            ...oversizedShell,
            selectedSessionId: oversizedSession.id,
            sessions: [oversizedSession]
        },
        historyByThreadId: { [oversizedThread.id]: oversizedRetainedHistory },
        selectionTransitionKey: null,
        selectionHydrationKey: null
    }
    const completeSnapshotBeforeHydration = (completeHistoryStore as any).state.snapshot
    await (completeHistoryStore as any).requestSessionHydration(oversizedSession.id, oversizedThread.id)
    assert.equal((completeHistoryStore as any).state.snapshot, completeSnapshotBeforeHydration, 'an already complete warm Chat keeps the O(1) selection path')

    const livePreviewMessage = {
        ...oversizedThread.messages.at(-1)!,
        id: 'oversized-preview-live-message',
        turnId: 'oversized-preview-live-turn',
        text: 'Live preview row that has not reached retained history yet.',
        timelineSequence: (oversizedThread.messages.at(-1)!.timelineSequence || 0) + 10_000,
        createdAt: '2026-07-24T11:00:00.000Z',
        updatedAt: '2026-07-24T11:00:00.000Z'
    }
    const livePreviewThread = {
        ...partiallyVisibleThread,
        messages: [...partiallyVisibleThread.messages, livePreviewMessage]
    }
    const livePreviewStore = new AssistantStore()
    ;(livePreviewStore as any).state = {
        ...state,
        snapshot: {
            ...oversizedShell,
            selectedSessionId: oversizedSession.id,
            sessions: [{ ...oversizedSession, threads: [livePreviewThread] }]
        },
        historyByThreadId: { [oversizedThread.id]: oversizedRetainedHistory },
        selectionTransitionKey: null,
        selectionHydrationKey: null
    }
    await (livePreviewStore as any).requestSessionHydration(oversizedSession.id, oversizedThread.id)
    assert.equal(
        (livePreviewStore as any).state.snapshot.sessions[0]!.threads[0]!.messages.some((message: any) => message.id === livePreviewMessage.id),
        true,
        'restoring older retained rows preserves a newer live preview row'
    )
    assert.equal(
        (livePreviewStore as any).state.historyByThreadId[oversizedThread.id].messages.some((message: any) => message.id === livePreviewMessage.id),
        true,
        'a newer live preview row joins retained state so the next Chat switch cannot drop it'
    )

    const emptyRetainedSession = session('empty-retained')
    const emptyRetainedThread = emptyRetainedSession.threads[0]!
    const emptyRetainedShellThread = {
        ...emptyRetainedThread,
        messages: [],
        activities: [],
        proposedPlans: []
    }
    let emptyRetainedBootstrapCalls = 0
    const originalGetThreadDetailBootstrap = (globalThis as any).window.devscope.assistant.getThreadDetailBootstrap
    ;(globalThis as any).window.devscope.assistant.getThreadDetailBootstrap = async (threadId: string) => {
        emptyRetainedBootstrapCalls += 1
        return {
            success: true as const,
            detail: {
                threadId,
                activePlan: null,
                pendingApprovals: [],
                pendingUserInputs: [],
                history: {
                    threadId,
                    messages: emptyRetainedThread.messages,
                    activities: [],
                    proposedPlans: [],
                    pageInfo: { oldestCursor: 'empty-retained-oldest', newestCursor: null, hasOlder: false, hasNewer: false, turnCount: 1 },
                    initialLoading: false,
                    loadingOlder: false,
                    loadingNewer: false,
                    loadOlderError: null,
                    loadNewerError: null,
                    fullyLoaded: true
                }
            }
        }
    }
    try {
        const emptyRetainedStore = new AssistantStore()
        ;(emptyRetainedStore as any).state = {
            ...state,
            snapshot: {
                ...state.snapshot,
                selectedSessionId: emptyRetainedSession.id,
                sessions: [{ ...emptyRetainedSession, threads: [emptyRetainedShellThread] }]
            },
            historyByThreadId: {
                [emptyRetainedThread.id]: {
                    threadId: emptyRetainedThread.id,
                    messages: [],
                    activities: [],
                    proposedPlans: [],
                    pageInfo: { oldestCursor: null, newestCursor: null, hasOlder: false, hasNewer: false, turnCount: 0 },
                    initialLoading: false,
                    loadingOlder: false,
                    loadingNewer: false,
                    loadOlderError: null,
                    loadNewerError: null,
                    fullyLoaded: true,
                    lastUsedAt: Date.now(),
                    shellRevision: getAssistantThreadHydrationRevision(emptyRetainedShellThread)
                }
            },
            selectionTransitionKey: null,
            selectionHydrationKey: null
        }
        await (emptyRetainedStore as any).requestSessionHydration(emptyRetainedSession.id, emptyRetainedThread.id)
        assert.equal(emptyRetainedBootstrapCalls, 1, 'an empty retained entry cannot suppress hydration when shell counters prove that the Chat has history')
        assert.equal((emptyRetainedStore as any).state.snapshot.sessions[0]!.threads[0]!.messages[0]?.text, 'content-empty-retained')

        // A tool event can arrive while rapid navigation has only a shell.
        // Its nonempty activity list is not evidence that conversation loaded.
        const workOnlyActivity = { id: 'work-without-conversation', kind: 'command', tone: 'tool' as const, summary: 'Inspecting chat ordering', turnId: 'running-turn', createdAt: emptyRetainedThread.createdAt, payload: { status: 'running' } }
        const workOnlyThread = { ...emptyRetainedShellThread, state: 'running' as const, activityCount: 1, activities: [workOnlyActivity] }
        const workOnlyHistory = { ...(emptyRetainedStore as any).state.historyByThreadId[emptyRetainedThread.id], messages: [], activities: [workOnlyActivity], shellRevision: getAssistantThreadHydrationRevision(workOnlyThread) }
        const workOnlyStore = new AssistantStore()
        ;(workOnlyStore as any).state = { ...state, snapshot: { ...state.snapshot, selectedSessionId: emptyRetainedSession.id, sessions: [{ ...emptyRetainedSession, threads: [workOnlyThread] }] }, historyByThreadId: { [workOnlyThread.id]: workOnlyHistory }, selectionTransitionKey: null, selectionHydrationKey: null }
        await (workOnlyStore as any).requestSessionHydration(emptyRetainedSession.id, workOnlyThread.id)
        assert.equal(emptyRetainedBootstrapCalls, 2, 'a fresh work-only cache must load its missing conversation rather than leave only Working and an Action header')
        assert.equal(workOnlyStore.getState().snapshot.sessions[0]!.threads[0]!.messages[0]?.text, 'content-empty-retained')
        const workOnlyCache = new Map<string, CachedHydratedThreadState>([[workOnlyThread.id, { ...workOnlyThread, sessionId: emptyRetainedSession.id, threadId: workOnlyThread.id, revision: getAssistantThreadHydrationRevision(workOnlyThread) } as CachedHydratedThreadState]])
        const workOnlySelection = { snapshot: { ...state.snapshot, sessions: [{ ...emptyRetainedSession, threads: [workOnlyThread] }] } as any, sessionId: emptyRetainedSession.id, threadId: workOnlyThread.id, hydratedThreadCache: workOnlyCache, historyByThreadId: { [workOnlyThread.id]: workOnlyHistory } }
        assert.equal(hasAssistantWarmSelection(workOnlySelection), false, 'neither retained history nor a synchronous preview can call a missing conversation warm')
        assert.equal(hasAssistantWarmSelection({ ...workOnlySelection, hydratedThreadCache: new Map() }), false, 'retained activity alone cannot suppress bootstrap')
        assert.equal(hasAssistantWarmSelection({ ...workOnlySelection, historyByThreadId: {} }), false, 'a preview cache with no conversation cannot suppress bootstrap')
        const toolOnlySession = { ...emptyRetainedSession, threads: [{ ...workOnlyThread, messageCount: 0 }] }
        const toolOnlySnapshot = { ...workOnlySelection.snapshot, sessions: [toolOnlySession] }
        const toolOnlyCache = new Map(workOnlyCache)
        toolOnlyCache.set(workOnlyThread.id, { ...workOnlyCache.get(workOnlyThread.id)!, revision: getAssistantThreadHydrationRevision(toolOnlySession.threads[0]!) })
        assert.equal(hasCachedSessionSelection(toolOnlySnapshot, toolOnlySession.id, workOnlyThread.id, toolOnlyCache), true, 'genuine tool-only history remains reusable when no saved messages are missing')
    } finally {
        ;(globalThis as any).window.devscope.assistant.getThreadDetailBootstrap = originalGetThreadDetailBootstrap
    }

    const previewStore = new AssistantStore()
    ;(previewStore as any).state = {
        ...state,
        snapshot: {...oversizedShell, selectedSessionId: oversizedSession.id, sessions: [oversizedSession]},
        historyByThreadId: {}, selectionTransitionKey: null, selectionHydrationKey: null
    }
    ;(previewStore as any).hydratedThreadCache.set(oversizedThread.id, {
        ...oversizedThread, sessionId: oversizedSession.id, threadId: oversizedThread.id,
        revision: getAssistantThreadHydrationRevision(oversizedThread)
    })
    ;(globalThis as any).window.devscope.assistant.getThreadDetailBootstrap = async () => ({
        success: true,
        detail: {
            threadId: oversizedThread.id, activePlan: null, pendingApprovals: [], pendingUserInputs: [],
            history: {...oversizedRetainedHistory, messages: oversizedThread.messages.slice(-2), activities: [], proposedPlans: []}
        }
    })
    try {
        await (previewStore as any).requestSessionHydration(oversizedSession.id, oversizedThread.id)
        assert.equal((previewStore as any).state.historyByThreadId[oversizedThread.id].messages.length, oversizedThread.messages.length,
            'bootstrap cannot retract a validated visible preview when its paging cache was evicted')
    } finally {
        ;(globalThis as any).window.devscope.assistant.getThreadDetailBootstrap = originalGetThreadDetailBootstrap
    }
    const staleCache = new Map(hydratedThreadCache)
    const staleSessionB = state.snapshot.sessions.find((entry) => entry.id === 'b')!
    const staleThreadB = {
        ...staleSessionB.threads[0]!,
        updatedAt: '2026-07-24T10:01:00.000Z',
        messageCount: 0,
        messages: []
    }
    const staleSnapshot = {
        ...state.snapshot,
        sessions: state.snapshot.sessions.map((entry) => entry.id === 'b'
            ? { ...entry, threads: [staleThreadB] }
            : entry)
    }
    cacheHydratedThreads(staleCache, staleSnapshot)
    assert.equal(hasCachedSessionSelection(staleSnapshot, 'b', staleThreadB.id, staleCache), false, 'newer shell metadata invalidates stale hydrated rows')

    const canonicalThread = {
        ...thread('canonical-cache', 'cached content'),
        canonicalHistoryModifiedAt: '2026-07-24T10:00:00.000Z',
        canonicalHistoryEntryCount: 1,
        canonicalPresence: { state: 'ready', latestSequence: 10, observedSequence: 10 },
        latestTurn: {
            id: 'turn-canonical-cache',
            state: 'completed',
            requestedAt: '2026-07-24T09:59:00.000Z',
            startedAt: '2026-07-24T09:59:01.000Z',
            completedAt: '2026-07-24T10:00:01.000Z',
            assistantMessageId: 'message-canonical-cache',
            usage: { totalTokens: 100, modelContextWindow: 1_000 }
        }
    }
    const runtimeOnlyUpdate = {
        ...canonicalThread,
        updatedAt: '2026-07-24T10:01:00.000Z',
        model: 'new-runtime-model',
        runtimeMode: 'full-access',
        canonicalPresence: { ...canonicalThread.canonicalPresence, latestSequence: 99, observedSequence: 100 },
        latestTurn: {
            ...canonicalThread.latestTurn,
            completedAt: '2026-07-24T10:00:05.000Z',
            usage: { totalTokens: 200, modelContextWindow: 2_000 }
        }
    }
    assert.equal(
        getAssistantThreadHydrationRevision(runtimeOnlyUpdate as any),
        getAssistantThreadHydrationRevision(canonicalThread as any),
        'runtime presence and usage updates cannot evict unchanged canonical chat rows'
    )
    assert.notEqual(
        getAssistantThreadHydrationRevision({ ...runtimeOnlyUpdate, canonicalHistoryModifiedAt: '2026-07-24T10:02:00.000Z' } as any),
        getAssistantThreadHydrationRevision(canonicalThread as any),
        'a canonical history revision change still invalidates cached rows'
    )

    console.log('Assistant immediate session switching contract: ok')
} finally {
    if (originalWindow === undefined) delete (globalThis as any).window
    else (globalThis as any).window = originalWindow
}
