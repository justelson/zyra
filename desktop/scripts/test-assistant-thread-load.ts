import assert from 'node:assert/strict'
import { createAssistantDevelopmentChatFixtures } from '../src/main/assistant/development-chat-fixtures'
import { legacyAgentSender } from '../src/main/assistant/service-canonical-agent-origin'
import { readCanonicalImportWindow } from '../src/main/assistant/canonical-history-import'
import { selectionEventsSince, toAssistantShellSnapshot } from '../src/main/assistant/persistence-snapshot'
import { AssistantStore } from '../src/renderer/src/lib/assistant/assistant-store-core'
import { ACTIVE_ASSISTANT_HISTORY_MAX_RECORDS } from '../src/renderer/src/lib/assistant/assistant-history-state'
import { applyAssistantDomainEvent, createDefaultAssistantSnapshot } from '../src/shared/assistant/projector'
import type { AssistantDomainEvent } from '../src/shared/assistant/contracts'

const fixture = createAssistantDevelopmentChatFixtures({ cwd: 'C:/fixture', now: 1_800_000_000_000 })
const from = fixture.sessions[0]!
const target = fixture.sessions[1]!
const threadId = target.activeThreadId!
target.threads.find(thread => thread.id === threadId)!.providerThreadId = 'saved-chat'
const initial = { ...createDefaultAssistantSnapshot(), sessions: [from, target], selectedSessionId: from.id, snapshotSequence: 50 }
const selected: AssistantDomainEvent = {
    eventId: 'selected', type: 'session.selected', sessionId: target.id, payload: { sessionId: target.id },
    sequence: 51, occurredAt: target.updatedAt
}
const updated: AssistantDomainEvent = {
    ...selected, type: 'session.updated', threadId, eventId: 'active', payload: { sessionId: target.id, patch: { activeThreadId: threadId } }
}
const state = { snapshot: applyAssistantDomainEvent(initial, selected), events: [selected] }
assert.deepEqual(selectionEventsSince(state, 50, target.id), [selected])
assert.equal(selectionEventsSince(state, undefined, target.id), undefined)
assert.equal(selectionEventsSince(state, 49, target.id), undefined)
assert.equal(selectionEventsSince(state, 50, from.id), undefined)
assert.equal(selectionEventsSince({ ...state, events: [{ ...selected, type: 'models.updated' }] }, 50, target.id), undefined)
assert.equal(selectionEventsSince({ ...state, events: [{ ...updated, payload: { ...updated.payload, patch: { activeThreadId: threadId, title: 'changed' } } }] }, 50, target.id, threadId), undefined)
const change = { ...selected, sequence: 52 }
const two = { events: [updated, change], snapshot: applyAssistantDomainEvent(applyAssistantDomainEvent(initial, updated), change) }
assert.deepEqual(selectionEventsSince(two, 50, target.id, threadId), [updated, change])
assert.equal(selectionEventsSince(two, 50, target.id, 'a different thread'), undefined)
assert.equal(selectionEventsSince(two, 50, target.id), undefined)

const rootChat = { agentCreatedBy: 'parent', agentConversationKind: 'thread' as const }
assert.equal(legacyAgentSender(rootChat, 'parent'), null, 'direct user text must never be relabeled as a delegation')
assert.equal(legacyAgentSender({ ...rootChat, agentRunId: 'old' }), 'parent')
assert.equal(legacyAgentSender({ agentThread: true }, 'parent'), 'parent')

const store = new AssistantStore()
const internal = store as any
internal.state = { ...store.getState(), snapshot: initial, loading: false }
internal.requestSessionHydration = async () => undefined
const patch: AssistantDomainEvent = { ...change, type: 'thread.updated', threadId, eventId: 'config',
    payload: { threadId, patch: { model: 'fixture-speed', runtimeMode: 'edits-only', codexServiceTier: 'ultrafast' } } }
let reads = 0
let confirmations = 0
const host = {
    selectSession: async (id: string, revision?: number) => {
        assert.equal(revision, 50)
        reads++
        return { success: true, sessionId: id, selectionEvents: selectionEventsSince(state, revision, id) }
    },
    selectedConfigurationSequence: async () => {
        confirmations++
        internal.queueAssistantEvent(selected) // duplicated broadcast of the same ordered event
        internal.queueAssistantEvent(patch)
        return patch.sequence
    }
}
Object.assign(globalThis, { window: {
    devscope: { assistant: host }, requestAnimationFrame: () => 1, cancelAnimationFrame: () => undefined, clearTimeout
} })
internal.requestSessionHydration = async () => {
    assert.equal(confirmations, reads, 'confirm settings before the history read can delay the toolbar')
    if (reads === 1) assert.equal(store.getState().snapshot.snapshotSequence, 51, 'the selection event precedes confirmation')
}
const frames: Array<[number, number | undefined]> = []
const unsubscribe = store.subscribe(() => {
    const { snapshot, selectionConfiguration } = store.getState()
    frames.push([snapshot.snapshotSequence, selectionConfiguration?.sequence])
})
await store.selectSession(target.id)
unsubscribe()
assert.equal(reads, 1)
assert.equal(confirmations, 1)
assert.equal(store.getState().snapshot.selectedSessionId, target.id)
assert.deepEqual(frames.find(([, acknowledgement]) => acknowledgement !== undefined), [52, 52],
    'the first store notification with confirmed settings also unlocks the composer before mount')
assert.equal(store.getState().selectionShellRequestId, store.getState().selectionRequestId)
assert.equal(await store.confirmSelectedConfiguration(target.id, threadId), 52)
assert.equal(confirmations, 1, 'the mounted composer reuses the selection request')
const current = () => store.getState().snapshot.sessions.find(s => s.id === target.id)!.threads.find(t => t.id === threadId)!
assert.equal(current().runtimeMode, 'edits-only', 'settings do not wait for a throttled animation frame')
assert.equal(current().model, 'fixture-speed')
assert.equal(current().codexServiceTier, 'ultrafast')
Object.assign(host, { selectSession: async () => { reads++; return { success: true, sessionId: target.id, snapshot: toAssistantShellSnapshot(state.snapshot) } } })
await store.selectSession(target.id, { force: true })
assert.equal(current().runtimeMode, 'edits-only', 'a late shell cannot replace a newer permission')
assert.equal(store.getState().snapshot.snapshotSequence, 52)

// An A → A re-selection can have two replies for exactly the same IDs.
// The confirmation and a batch of newer host settings can arrive in either order.
for (const order of ['event-first', 'ack-first', 'offline']) {
    const delayed = new AssistantStore()
    const impl = delayed as any
    impl.state = { ...delayed.getState(), snapshot: initial, loading: false }
    impl.requestSessionHydration = async () => undefined
    const old = Promise.withResolvers<number>()
    const latest = Promise.withResolvers<number>()
    const requests = [old, latest]
    let receive!: (payload: { events: AssistantDomainEvent[] }) => void
    Object.assign(host, {
        selectedConfigurationSequence: () => requests.shift()!.promise,
        onEvent: (callback: typeof receive) => { receive = callback; return () => undefined }
    })
    impl.ensureEventStream()
    await delayed.selectSession(target.id)
    await delayed.selectSession(target.id, { force: true })
    old.resolve(51)
    await old.promise
    await Promise.resolve()
    assert.equal(delayed.getState().selectionConfiguration, undefined, 'an earlier request cannot unlock a return visit')
    const confirmation = delayed.confirmSelectedConfiguration(target.id, threadId)
    const visible: number[] = []
    delayed.subscribe(() => {
        const { snapshot, selectionConfiguration } = delayed.getState()
        if (selectionConfiguration && snapshot.snapshotSequence >= selectionConfiguration.sequence) visible.push(snapshot.snapshotSequence)
    })
    const batch = [patch, { ...patch, eventId: 'newer', sequence: 53, payload: { threadId, patch: { runtimeMode: 'approval-required' } } }]
    if (order !== 'ack-first') receive({ events: batch })
    if (order === 'offline') {
        latest.reject(new Error('host disconnected'))
        assert.equal(await confirmation, null)
        assert.equal(delayed.getState().snapshot.snapshotSequence, 53, 'offline fallback uses already delivered settings')
        assert.equal(delayed.getState().selectionConfiguration, undefined, 'offline fallback must not invent an acknowledgement')
        delayed.release()
        continue
    }
    const sequence = order === 'event-first' ? 51 : 52
    latest.resolve(sequence)
    assert.equal(await confirmation, sequence)
    if (order === 'ack-first') {
        assert.equal(delayed.getState().snapshot.snapshotSequence, 51, 'acknowledgement does not advance the snapshot')
        receive({ events: batch })
    }
    assert.deepEqual(delayed.getState().selectionConfiguration,
        { sessionId: target.id, threadId, requestId: delayed.getState().selectionRequestId, sequence })
    assert.deepEqual(visible, [53], 'the first exposed snapshot must include newer permissions in the same event batch')
    assert.equal(delayed.getState().snapshot.sessions.find(s => s.id === target.id)!.threads.find(t => t.id === threadId)!.runtimeMode, 'approval-required')
    delayed.release()
    assert.equal(delayed.getState().selectionConfiguration, undefined, 'closing the workspace drops the acknowledgement')
}

// Chat and Plugins share a store. Leaving only the composer must still
// invalidate its receipt and any unconsumed promise for the next visit.
{
    const shared = new AssistantStore()
    const impl = shared as any
    impl.state = { ...shared.getState(), snapshot: initial, loading: false }
    impl.requestSessionHydration = async () => undefined
    let lookups = 0
    Object.assign(host, { selectedConfigurationSequence: async () => { lookups++; return 51 } })
    await shared.selectSession(target.id)
    const first = shared.getState().selectionRequestId
    assert.equal(shared.getState().selectionConfiguration?.requestId, first)
    shared.releaseSelectedConfiguration(target.id, threadId, first)
    assert.equal(shared.getState().selectionConfiguration, undefined)
    await shared.confirmSelectedConfiguration(target.id, threadId)
    assert.equal(lookups, 2, 'remounting after Plugins rechecks the host even without workspace release')
    await shared.selectSession(target.id, { force: true })
    const next = shared.getState().selectionConfiguration
    assert.equal(next?.requestId, first + 1)
    shared.releaseSelectedConfiguration(target.id, threadId, first)
    assert.equal(shared.getState().selectionConfiguration, next, 'late cleanup cannot invalidate the replacement visit')
    await shared.confirmSelectedConfiguration(target.id, threadId)
    assert.equal(lookups, 3, 'late cleanup preserves the replacement confirmation in flight')

    // A host can change the active thread without a local selection request,
    // even when no composer is mounted to clear the stale confirmation.
    await shared.selectSession(target.id, { force: true })
    const previous = shared.getState()
    assert.ok(previous.selectionConfiguration)
    const other = { ...target.threads.find(t => t.id === threadId)!, id: 'host-selected' }
    const sessions = previous.snapshot.sessions.map(s => s.id === target.id
        ? { ...s, activeThreadId: other.id, threads: [...s.threads, other] } : s)
    impl.setState({ snapshot: { ...previous.snapshot, sessions } })
    impl.setState({ snapshot: previous.snapshot })
    assert.equal(shared.getState().selectionConfiguration, undefined, 'a host-only visit invalidates the earlier selection')
    await shared.confirmSelectedConfiguration(target.id, threadId)
    assert.equal(lookups, 5, 'the return visit must not reuse a pending acknowledgement')
}

const connections: Array<{ sessionId: string; voicePreparation?: { serviceTier?: string } }> = []
internal.state.status.available = true
const hold = Promise.withResolvers<{ success: false; error: string }>()
Object.assign(host, { connect: (options: typeof connections[number]) => { connections.push(options); return hold.promise } })
const prepare = { model: 'openai-codex/fixture-sol', effort: 'high', runtimeMode: 'edits-only', interactionMode: 'default', profile: 'default' } as const
store.warmSelectedSessionConnection()
store.warmSelectedSessionConnection(prepare)
store.warmSelectedSessionConnection({ ...prepare, serviceTier: 'fast' })
store.warmSelectedSessionConnection({ ...prepare, serviceTier: 'ultrafast' })
store.warmSelectedSessionConnection({ ...prepare, serviceTier: 'ultrafast' })
assert.deepEqual(connections.map(item => item.voicePreparation ? item.voicePreparation.serviceTier || 'default' : 'canonical'),
    ['canonical', 'default', 'fast', 'ultrafast'], 'only identical settings may share in-flight voice preparation')
hold.resolve({ success: false, error: 'end of isolated preparation' })

// A pending detail read can use the same paint opportunity as its confirmed
// composer. Losing the visit or falling back offline still needs the old wait.
{
    const previous = { window, document: globalThis.document }
    const tick = () => new Promise<void>(resolve => setImmediate(resolve))
    try {
        for (const order of ['history-last', 'history-first', 'offline', 'revisit', 'retry', 'hidden'] as const) {
            const selection = new AssistantStore()
            const impl = selection as any
            const frames: FrameRequestCallback[] = []
            const detail = Promise.withResolvers<void>()
            const history = { threadId, snapshotSequence: 52, messages: [
                { id: 'saved', text: 'Saved', role: 'user', createdAt: target.updatedAt }
            ], activities: [], proposedPlans: [], pageInfo: { hasOlder: false, hasNewer: false, turnCount: 1 } }
            Object.assign(globalThis, { document: { hidden: order === 'hidden' }, window: {
                requestAnimationFrame: (fn: FrameRequestCallback) => frames.push(fn),
                setTimeout: () => 1, clearTimeout: () => {}, scheduler: { postTask: async (fn: () => void) => fn() },
                devscope: { assistant: { getThreadDetailBootstrap: async () => {
                    await detail.promise
                    return { success: true, detail: { threadId, activePlan: null, pendingApprovals: [], pendingUserInputs: [], history } }
                } } }
            } })
            impl.state = { ...selection.getState(), snapshot: state.snapshot, selectionRequestId: 1,
                selectionRequestSessionId: target.id, selectionShellRequestId: 1 }
            const read = impl.requestSessionHydration(target.id, threadId, order === 'retry' ? 1 : 0, true, true)
            const confirmation = { sessionId: target.id, threadId, requestId: 1, sequence: 52 }
            if (order !== 'offline') impl.setState({ selectionConfiguration: confirmation })
            assert.equal(frames.length, 0, 'the host acknowledgement alone cannot start a composer frame')
            if (order !== 'history-first') impl.setState({ snapshot: applyAssistantDomainEvent(state.snapshot, patch) })
            const overlap = order === 'history-last' || order === 'revisit'
            assert.equal(frames.length, overlap ? 1 : 0, order + ': only the confirmed visit can overlap its paint')
            if (overlap) {
                frames.shift()!(1)
                await tick()
                assert.equal(selection.getState().historyByThreadId[threadId], undefined)
            }
            if (order === 'revisit') impl.setState({ selectionRequestId: 2, selectionShellRequestId: 2,
                selectionConfiguration: { ...confirmation, requestId: 2 } })
            detail.resolve()
            await tick()
            const fallback = order === 'offline' || order === 'revisit' || order === 'history-first'
            assert.equal(frames.length, fallback ? 1 : 0, order + ': do not wait twice or reuse a stale frame')
            if (fallback) {
                assert.equal(selection.getState().historyByThreadId[threadId], undefined)
                if (order === 'history-first') {
                    impl.setState({ snapshot: applyAssistantDomainEvent(state.snapshot, patch) })
                    assert.equal(frames.length, 1, 'late confirmation cannot queue another frame during the fallback')
                }
                frames.shift()!(2)
            }
            await read
            assert.equal(selection.getState().historyByThreadId[threadId]?.messages[0]?.id, 'saved', order)
            assert.equal(impl.listeners.size, 0)
        }
    } finally {
        Object.assign(globalThis, previous)
    }
}

// Cold restores used to wait for the conversation component to mount, even
// though bootstrap had already identified the active chat.
for (const hash of ['#/assistant', '#/plugins', '#/settings']) {
    const restored = new AssistantStore()
    const events: string[] = []
    const confirmation = Promise.withResolvers<number>()
    Object.assign(window, { location: { hash } })
    Object.assign(host, {
        bootstrap: async () => ({
            snapshot: { ...initial, selectedSessionId: target.id },
            status: { available: true, connected: true, selectedSessionId: target.id, activeThreadId: threadId }
        }),
        onEvent: () => () => undefined,
        selectedConfigurationSequence: (session: string, thread: string) => {
            assert.equal(session, target.id)
            assert.equal(thread, threadId)
            events.push('settings')
            return confirmation.promise
        }
    })
    Object.assign(restored, { requestSessionHydration: async () => { events.push('history') } })
    restored.retain()
    await restored.hydrate()
    assert.equal(restored.getState().hydrated, true, 'settings never block the first history load')
    assert.deepEqual(events, hash === '#/assistant' ? ['settings', 'history'] : ['history'], hash)
    confirmation.resolve(50)
    if (hash === '#/assistant') {
        assert.equal(await restored.confirmSelectedConfiguration(target.id, threadId), 50)
        assert.deepEqual(events, ['settings', 'history'], 'the mounted composer reuses the launch read')
        await restored.hydrate()
        assert.deepEqual(events, ['settings', 'history', 'history'], 'recovery does not start a second confirmation')
    }
    restored.release()
}

const large = Array.from({ length: 5703 }, (_, index) => index)
const visited = new Set<number>()
const read = async (before: string | null, limit: number) => {
    const end = Number(before ?? large.length)
    const start = Math.max(0, end - limit)
    return { entries: large.slice(start, end), chat: { canonicalChatId: 'test' } as any,
        pageInfo: { startCursor: String(start), oldestCursor: start > 0 ? String(start) : null, hasOlder: start > 0, totalEntries: large.length } }
}
let cursor: string | null = null
const loaded: unknown[] = []
let pages = 0
do {
    const window = await readCanonicalImportWindow({ read, pageSize: 160, before: cursor,
        isTurnBoundary: (row, index) => { assert.equal(row, index); assert(!visited.has(index)); visited.add(index); return row === 0 } })
    assert(window && window.entries.length > 0 && window.entries.length <= 1280)
    if (++pages === 1) assert.equal(window.entries.at(-1), large.at(-1), 'the newest reply remains accessible')
    loaded.unshift(...window.entries)
    cursor = window.cursor
    assert(pages < 10, 'pagination advances')
} while (cursor)
assert.deepEqual(loaded, large, 'even an oversized turn is reachable exactly once')
let requests = 0
const one = await readCanonicalImportWindow({ read: (...args) => { requests++; return read(...args) }, pageSize: 160, before: null, isTurnBoundary: value => value === 5660 })
assert.equal(one?.entries.length, 160)
assert.equal(requests, 1, 'an ordinary page stops at the first visible user or delegation')
await assert.rejects(readCanonicalImportWindow({ read: () => read('400', 160), before: null, pageSize: 160, isTurnBoundary: () => false }), /cursor did not advance/)
const anchored = async (before: string | null, limit: number) => {
    requests++
    const page = await read(before, limit)
    return { ...page, pageInfo: { ...page.pageInfo, leadingTurn: Number(page.pageInfo.startCursor) > 0 ? { entryIndex: 0, sourceId: 'root' } : null } }
}
requests = 0
const slice = await readCanonicalImportWindow({ read: anchored, pageSize: 160, before: null, isTurnBoundary: value => value === 0 })
assert.equal(slice?.entries.length, 160)
assert.equal(slice?.leadingTurn?.sourceId, 'root')
assert.equal(requests, 1, 'one read opens the latest part of an oversized turn')
requests = 0
const complete = await readCanonicalImportWindow({ read: anchored, pageSize: 160, before: '1201', isTurnBoundary: value => value === 0 })
assert.equal(requests, 2, 'one more read reaches a known prompt within the import budget')
assert.equal(complete?.entries.length, 1201)
assert.equal(complete?.hasOlder, false)

// Search jumps have their own visit, even when the selected chat and its
// confirmed settings never change. Exercise the actual detail and page merge.
{
    const jumps = new AssistantStore()
    const confirmation = { requestId: 3, sessionId: target.id, threadId, sequence: 51 }
    Object.assign(jumps, { state: { ...jumps.getState(), snapshot: state.snapshot,
        selectionRequestId: 3, selectionShellRequestId: 3, selectionConfiguration: confirmation } })
    const page = (id: string) => ({
        threadId, snapshotSequence: 51, messages: [{ id, text: id, role: 'user', createdAt: target.updatedAt }],
        activities: [], proposedPlans: [],
        pageInfo: { oldestCursor: id + '-old', newestCursor: id + '-new', hasOlder: true, hasNewer: id !== 'tail', turnCount: 1 }
    })
    const tail = { ...page('tail'), initialLoading: false, loadingOlder: false, loadingNewer: false,
        loadOlderError: null, loadNewerError: null, fullyLoaded: false }
    type Result = { success: true; page: ReturnType<typeof page> } | { success: false; error: string }
    const anchors: Array<{ id: string; reply: (result: Result) => void }> = []
    const ranges: Array<{ before?: string; after?: string; reply: (result: Result) => void }> = []
    let settingsReads = 0
    Object.assign(window, { setTimeout, devscope: { assistant: {
        selectedConfigurationSequence: async () => { settingsReads++; return 51 },
        getThreadDetailBootstrap: async () => ({ success: true, detail: {
            threadId, activePlan: null, pendingApprovals: [], pendingUserInputs: [], history: tail
        } }),
        getHistoryAroundMessage: ({ messageId }: { messageId: string }) =>
            new Promise<Result>(reply => anchors.push({ id: messageId, reply })),
        getHistoryPage: ({ before, after }: { before?: string; after?: string }) =>
            new Promise<Result>(reply => ranges.push({ before, after, reply }))
    } } })
    const tick = () => new Promise<void>(resolve => setImmediate(resolve))
    const history = () => jumps.getState().historyByThreadId[threadId]!
    const visible = () => jumps.getState().snapshot.sessions.find(s => s.id === target.id)!.threads.find(t => t.id === threadId)!.messages.map(m => m.id)
    const first = jumps.loadHistoryAroundMessage(threadId, 'A')
    const duplicate = jumps.loadHistoryAroundMessage(threadId, 'A')
    await tick()
    const middle = jumps.loadHistoryAroundMessage(threadId, 'B')
    await tick()
    const last = jumps.loadHistoryAroundMessage(threadId, 'A')
    await tick()
    assert.deepEqual(anchors.map(read => read.id), ['A', 'B', 'A'], 'same-visit reads coalesce, returning to A needs a fresh query')
    anchors[1]!.reply({ success: true, page: page('B') })
    anchors[0]!.reply({ success: false, error: 'stale A failure' })
    assert.deepEqual(await Promise.all([first, duplicate, middle]), [false, false, false])
    assert.deepEqual(visible(), ['tail'])
    assert.equal(history().loadOlderError, null, 'a superseded error cannot mark the new visit unavailable')
    const lastDuplicate = jumps.loadHistoryAroundMessage(threadId, 'A')
    await tick()
    assert.equal(anchors.length, 3, 'old completion cannot clear the current request')
    anchors[2]!.reply({ success: true, page: page('A') })
    assert.deepEqual(await Promise.all([last, lastDuplicate]), [true, true])
    assert.deepEqual(visible(), ['A'])
    assert.equal(history().pageInfo.oldestCursor, 'A-old')

    const oldRange = jumps.loadOlderHistory(threadId)
    await tick()
    const jumpB = jumps.loadHistoryAroundMessage(threadId, 'B')
    await tick()
    anchors[3]!.reply({ success: true, page: page('B') })
    assert.equal(await jumpB, true)
    const newRange = jumps.loadOlderHistory(threadId)
    await tick()
    assert.deepEqual(ranges.map(read => read.before), ['A-old', 'B-old'], 'pagination cannot reuse the previous search window')
    ranges[0]!.reply({ success: false, error: 'old range' })
    assert.equal(await oldRange, false)
    assert.equal(history().loadOlderError, null, 'no stale error flash before the replacement page arrives')
    assert.equal(history().loadingOlder, true, 'the new range still owns its loading state')
    ranges[1]!.reply({ success: true, page: page('prior') })
    assert.equal(await newRange, true)
    assert.equal(history().pageInfo.oldestCursor, 'prior-old')

    const visit = new AbortController()
    const departed = jumps.loadHistoryAroundMessage(threadId, 'C', visit.signal)
    await tick()
    visit.abort()
    const returned = jumps.loadHistoryAroundMessage(threadId, 'C', new AbortController().signal)
    await tick()
    assert.deepEqual(anchors.slice(4).map(read => read.id), ['C', 'C'])
    anchors[5]!.reply({ success: false, error: 'current result missing' })
    assert.equal(await returned, false)
    anchors[4]!.reply({ success: true, page: page('C') })
    assert.equal(await departed, false)
    assert.equal(history().loadOlderError, 'current result missing', 'stale success cannot clear a real error')
    assert.equal(visible().includes('C'), false)

    for (const direction of ['older', 'newer', 'latest'] as const) {
        const paging = direction === 'older' ? jumps.loadOlderHistory(threadId)
            : direction === 'newer' ? jumps.loadNewerHistory(threadId) : jumps.loadLatestHistory(threadId)
        await tick()
        const range = ranges.at(-1)!
        assert.equal(direction === 'older' ? history().loadingOlder : history().loadingNewer, true)
        const controller = new AbortController()
        const search = jumps.loadHistoryAroundMessage(threadId, 'missing-' + direction, controller.signal)
        assert.deepEqual([history().loadingOlder, history().loadingNewer], [false, false],
            `release the superseded ${direction} loader before the search bootstrap settles`)
        await tick()
        if (direction !== 'newer') controller.abort()
        anchors.at(-1)!.reply({ success: false, error: 'missing-' + direction })
        assert.equal(await search, false)
        range.reply({ success: false, error: 'retired-' + direction })
        assert.equal(await paging, false)
        assert.deepEqual([history().loadingOlder, history().loadingNewer], [false, false])
        assert.equal(history().loadOlderError, direction === 'newer' ? 'missing-newer' : null)
        assert.equal(history().loadNewerError, null)
    }

    // Hold only the delayed repair, then let a real bounded merge trim its target.
    let repair = Promise.withResolvers<void>()
    const clock = window.setTimeout
    Object.assign(window, { setTimeout: (callback: () => void, ms: number) =>
        ms === 180 ? repair.promise.then(callback) : clock(callback, ms) })
    try {
        const jump = jumps.loadHistoryAroundMessage(threadId, 'edge')
        await tick()
        anchors.at(-1)!.reply({ success: true, page: page('edge') })
        await tick()
        assert.deepEqual(visible(), ['edge'])
        const older = jumps.loadOlderHistory(threadId)
        await tick()
        const earlier = page('earlier')
        earlier.messages = Array.from({ length: ACTIVE_ASSISTANT_HISTORY_MAX_RECORDS }, (_, offset) => ({
            id: 'earlier-' + offset, role: offset === 0 ? 'user' : 'assistant', text: 'earlier',
            createdAt: new Date(Date.parse(target.updatedAt) - ACTIVE_ASSISTANT_HISTORY_MAX_RECORDS + offset).toISOString()
        }))
        ranges.at(-1)!.reply({ success: true, page: earlier })
        assert.equal(await older, true)
        assert.equal(visible().includes('edge'), false, 'the bounded page trimmed the search result')
        const reads = anchors.length
        repair.resolve()
        await tick()
        assert.equal(anchors.length, reads, 'paging away must not trigger a second search read')
        assert.equal(await jump, true, 'a successful search remains successful when the reader pages away')
        assert.equal(history().pageInfo.oldestCursor, 'earlier-old')
        assert.equal(visible()[0], 'earlier-0')

        // A detail reset still needs a repair. If paging wins while that second
        // IPC request is pending, neither its rows nor its error may take over.
        for (const outcome of ['repair', 'late page', 'late error']) {
            repair = Promise.withResolvers<void>()
            const start = anchors.length
            const visit = jumps.loadHistoryAroundMessage(threadId, 'reset')
            await tick()
            anchors[start]!.reply({ success: true, page: page('reset') })
            await tick()
            assert.deepEqual(visible(), ['reset'])
            await (jumps as any).requestSessionHydration(target.id, threadId, 0, true, true)
            assert.deepEqual(visible(), ['tail'])
            repair.resolve()
            await tick()
            assert.deepEqual(anchors.slice(start).map(read => read.id), ['reset', 'reset'])
            if (outcome !== 'repair') {
                const paging = jumps.loadOlderHistory(threadId)
                await tick()
                ranges.at(-1)!.reply({ success: true, page: page('advanced') })
                assert.equal(await paging, true)
            }
            anchors[start + 1]!.reply(outcome === 'late error'
                ? { success: false, error: 'retired repair' } : { success: true, page: page('reset') })
            assert.equal(await visit, true)
            assert.deepEqual(visible(), outcome === 'repair' ? ['reset'] : ['advanced', 'tail'])
            assert.equal(history().loadOlderError, null)
        }
    } finally {
        window.setTimeout = clock
    }
    assert.equal(settingsReads, 0)
    assert.equal(jumps.getState().selectionConfiguration, confirmation)
}
console.log('PASS selection events, deferred settings, search visits, race protection, page bounds, cursor continuity and one-pass lookup')
