import type { AssistantDomainEvent, AssistantShellSnapshot, AssistantSnapshot, AssistantThread, AssistantThreadShell } from '../../shared/assistant/contracts'
import { preserveAssistantMessagePhases } from '../../shared/assistant/message-phase'
import { latestAssistantMessageAt } from '../../shared/assistant/message-recency'

export type AssistantHydratedThreadData = Pick<
    AssistantThread,
    'messages' | 'proposedPlans' | 'activities' | 'pendingApprovals' | 'pendingUserInputs' | 'activePlan'
>

function shouldKeepHydrated(thread: AssistantThread): boolean {
    return thread.state === 'starting' || thread.state === 'running' || thread.state === 'waiting'
}

export function shouldKeepHydratedThread(thread: AssistantThread): boolean {
    return shouldKeepHydrated(thread)
}

export function toAssistantThreadShell(thread: AssistantThread): AssistantThreadShell {
    return {
        id: thread.id,
        providerThreadId: thread.providerThreadId,
        source: thread.source,
        parentThreadId: thread.parentThreadId,
        providerParentThreadId: thread.providerParentThreadId,
        subagentDepth: thread.subagentDepth,
        agentNickname: thread.agentNickname,
        agentRole: thread.agentRole,
        model: thread.model,
        thinking: thread.thinking,
        codexServiceTier: thread.codexServiceTier,
        memoryUse: thread.memoryUse,
        memoryContribute: thread.memoryContribute,
        cwd: thread.cwd,
        messageCount: thread.messageCount,
        lastMessageAt: latestAssistantMessageAt(thread.messages, thread.lastMessageAt),
        activityCount: thread.activityCount,
        proposedPlanCount: thread.proposedPlanCount,
        lastSeenCompletedTurnId: thread.lastSeenCompletedTurnId,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        webSearch: thread.webSearch ?? null,
        webFetch: thread.webFetch ?? null,
        state: thread.state,
        modelRequestProgress: thread.modelRequestProgress ? { ...thread.modelRequestProgress } : null,
        canonicalHistoryModifiedAt: thread.canonicalHistoryModifiedAt ?? null,
        canonicalHistoryEntryCount: thread.canonicalHistoryEntryCount ?? null,
        mobileVoice: thread.mobileVoice ? { ...thread.mobileVoice } : null,
        canonicalPresence: thread.canonicalPresence ? {
            ...thread.canonicalPresence,
            clients: thread.canonicalPresence.clients.map((client) => ({ ...client }))
        } : undefined,
        lastError: thread.lastError,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
        latestTurn: thread.latestTurn,
        hasPendingApprovals: thread.hasPendingApprovals || thread.pendingApprovals.some((entry) => entry.status === 'pending'),
        hasPendingUserInputs: thread.hasPendingUserInputs || thread.pendingUserInputs.some((entry) => entry.status === 'pending'),
        hasActivePlan: thread.hasActivePlan || Boolean(thread.activePlan)
    }
}

// A renderer that already holds the immediately preceding revision needs
// only the authoritative navigation events. Any gap or unrelated activity
// requires a full shell, including legacy clients with no revision.
export function selectionEventsSince(
    state: { events: AssistantDomainEvent[]; snapshot: AssistantSnapshot },
    knownSequence: number | undefined,
    sessionId: string,
    threadId?: string
): AssistantDomainEvent[] | undefined {
    if (knownSequence === undefined || !Number.isSafeInteger(knownSequence) || knownSequence < 0
        || state.snapshot.selectedSessionId !== sessionId) return
    const count = state.snapshot.snapshotSequence - knownSequence
    if (count < 1 || count > 2) return
    const events = state.events.slice(-count)
    if (events.length !== count) return
    for (const [index, event] of events.entries()) {
        if (event.sequence !== knownSequence + index + 1 || event.sessionId !== sessionId
            || event.payload['sessionId'] !== sessionId) return
        if (event.type === 'session.selected') continue
        if (!threadId || event.type !== 'session.updated' || event.threadId !== threadId) return
        const patch = event.payload['patch'] as Record<string, unknown> | undefined
        if (!patch || Object.keys(patch).length !== 1 || patch['activeThreadId'] !== threadId) return
    }
    return events
}

export function toAssistantShellSnapshot(snapshot: AssistantSnapshot): AssistantShellSnapshot {
    return {
        snapshotSequence: snapshot.snapshotSequence,
        updatedAt: snapshot.updatedAt,
        selectedSessionId: snapshot.selectedSessionId,
        playground: structuredClone(snapshot.playground),
        knownModels: structuredClone(snapshot.knownModels),
        fleetByThreadId: structuredClone(snapshot.fleetByThreadId || {}),
        sessions: snapshot.sessions.map((session) => ({
            ...session,
            threadIds: [...session.threadIds],
            threads: session.threads.map(toAssistantThreadShell)
        }))
    }
}

export function summarizeThread(thread: AssistantThread): AssistantThread {
    return {
        ...thread,
        lastMessageAt: latestAssistantMessageAt(thread.messages, thread.lastMessageAt),
        activePlan: null,
        messages: [],
        proposedPlans: [],
        activities: [],
        pendingApprovals: [],
        pendingUserInputs: []
    }
}

export function trimSnapshotToFocusedSession(snapshot: AssistantSnapshot, focusedSessionId: string | null): AssistantSnapshot {
    const next = structuredClone(snapshot)
    for (const session of next.sessions) {
        for (let index = 0; index < session.threads.length; index += 1) {
            const thread = session.threads[index]
            const shouldHydrate = (session.id === focusedSessionId && thread.id === session.activeThreadId) || shouldKeepHydrated(thread)
            if (!shouldHydrate) {
                session.threads[index] = summarizeThread(thread)
            }
        }
    }
    return next
}

export function hydrateFocusedSessionSnapshot(
    snapshot: AssistantSnapshot,
    sessionId: string,
    details: AssistantHydratedThreadData | null
): AssistantSnapshot {
    const detailsByThreadId = new Map<string, AssistantHydratedThreadData>()
    const session = snapshot.sessions.find((entry) => entry.id === sessionId)
    if (details && session?.activeThreadId) {
        detailsByThreadId.set(session.activeThreadId, details)
    }
    return hydrateSnapshotThreads(snapshot, sessionId, detailsByThreadId)
}

export function hydrateSnapshotThreads(
    snapshot: AssistantSnapshot,
    focusedSessionId: string | null,
    detailsByThreadId: Map<string, AssistantHydratedThreadData>
): AssistantSnapshot {
    const next = trimSnapshotToFocusedSession(snapshot, focusedSessionId)
    if (detailsByThreadId.size === 0) return next

    for (const session of next.sessions) {
        for (const thread of session.threads) {
            const details = detailsByThreadId.get(thread.id)
            if (!details) continue
            thread.activePlan = details.activePlan
            thread.messages = preserveAssistantMessagePhases(thread.messages, details.messages)
            // Catalog counts include canonical records represented as work rather
            // than message rows. Loading those rows must not change metadata.
            thread.proposedPlans = details.proposedPlans
            thread.activities = details.activities
            thread.pendingApprovals = details.pendingApprovals
            thread.pendingUserInputs = details.pendingUserInputs
        }
    }
    return next
}
