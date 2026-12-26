import type { CachedHydratedThreadState } from './session-hydration-cache'
import {
    deriveAssistantRuntimeStatus,
    type AssistantStoreState
} from './assistant-store-runtime'
import { reconcileAssistantShellSnapshot } from './assistant-history-state'
import { applyAssistantDomainEvents } from '@shared/assistant/projector'
import { hasAssistantWarmSelection, prepareAssistantWarmSelection } from './assistant-warm-selection'

type SetAssistantStoreState = (
    nextState:
        | Partial<AssistantStoreState>
        | ((current: AssistantStoreState) => Partial<AssistantStoreState>)
) => void

type AssistantStoreSessionSelectionContext = {
    state: AssistantStoreState
    hydratedThreadCache: Map<string, CachedHydratedThreadState>
    getState: () => AssistantStoreState
    setState: SetAssistantStoreState
    primeSelectedConfiguration?: (sessionId: string, threadId: string, requestId: number) => void
    requestSessionHydration: (sessionId: string, threadId: string | null, options?: { force?: boolean; resetLoadedRange?: boolean }) => Promise<void>
}

type ComposerPaintHost = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame' | 'setTimeout' | 'clearTimeout'> & {
    scheduler?: { postTask(callback: () => void): Promise<unknown> }
}

// React can have the selected controls ready just as a fast history read
// returns. Applying the transcript synchronously steals that entire frame.
// Continue in a task after the frame, with a cap if the window stops drawing.
export function yieldForSelectedComposer(host: ComposerPaintHost): Promise<void> {
    return new Promise(resolve => {
        const finish = () => {
            host.clearTimeout(limit)
            resolve()
        }
        const frame = host.requestAnimationFrame(() => {
            if (host.scheduler?.postTask) void host.scheduler.postTask(finish).catch(finish)
            else host.setTimeout(finish, 0)
        })
        const limit = host.setTimeout(() => {
            host.cancelAnimationFrame(frame)
            resolve()
        }, 28)
    })
}

export async function selectAssistantStoreSession(
    context: AssistantStoreSessionSelectionContext,
    sessionId: string,
    options?: { force?: boolean }
) {
    const force = options?.force === true
    if (!force && context.state.snapshot.selectedSessionId === sessionId && !context.state.selectionRequestSessionId) {
        return { success: true as const, snapshot: context.state.snapshot }
    }

    const selectedSession = context.state.snapshot.sessions.find((session) => session.id === sessionId) || null
    if (!selectedSession) return { success: false as const, error: 'Assistant session not found.' }

    const previousSessionId = context.state.snapshot.selectedSessionId
    const targetThreadId = selectedSession.activeThreadId || null
    const targetThread = selectedSession.threads.find((thread) => thread.id === targetThreadId) || null
    const transitionKey = `${sessionId}:${targetThreadId || ''}`
    let selectionRequestId = 0
    let prepared: ReturnType<typeof prepareAssistantWarmSelection> | undefined
    // Queue the IPC before notifying React. The microtask still coalesces
    // same-tick clicks, but a warm timeline cannot postpone the host lookup.
    const authoritativeSelection = Promise.resolve().then(() => {
        const current = context.getState()
        if (!selectionRequestId || current.selectionRequestId !== selectionRequestId) return null
        return window.devscope.assistant.selectSession(sessionId, current.snapshot.snapshotSequence)
    })

    context.setState((current) => {
        selectionRequestId = current.selectionRequestId + 1
        const warmSelection = prepareAssistantWarmSelection({
            snapshot: current.snapshot,
            sessionId,
            threadId: targetThreadId,
            hydratedThreadCache: context.hydratedThreadCache,
            historyByThreadId: current.historyByThreadId
        })
        prepared = warmSelection
        const snapshot = warmSelection.snapshot
        return {
            error: null,
            selectionRequestId,
            selectionRequestSessionId: sessionId,
            selectionTransitionKey: transitionKey,
            snapshot,
            historyByThreadId: warmSelection.historyByThreadId,
            status: deriveAssistantRuntimeStatus(snapshot, current.status)
        }
    })

    const restorePreviousSelection = (message: string) => {
        context.setState((current) => {
            if (current.selectionRequestId !== selectionRequestId) return {}
            const canRestore = Boolean(
                previousSessionId
                && current.snapshot.sessions.some((session) => session.id === previousSessionId)
            )
            const snapshot = canRestore && current.snapshot.selectedSessionId === sessionId
                ? { ...current.snapshot, selectedSessionId: previousSessionId }
                : current.snapshot
            return {
                error: message,
                selectionTransitionKey: null,
                selectionRequestSessionId: null,
                snapshot,
                status: deriveAssistantRuntimeStatus(snapshot, current.status)
            }
        })
    }

    try {
        const result = await authoritativeSelection
        if (!result) return { success: true as const, snapshot: context.getState().snapshot }
        if (context.getState().selectionRequestId !== selectionRequestId) return result
        if (!result.success) {
            restorePreviousSelection(result.error)
            return result
        }
        const shellSnapshot = result.snapshot
        if (shellSnapshot || result.selectionEvents) {
            if (targetThreadId && targetThread?.providerThreadId) context.primeSelectedConfiguration?.(sessionId, targetThreadId, selectionRequestId)
            context.setState((current) => {
                if (current.selectionRequestId !== selectionRequestId) return {}
                const shell = shellSnapshot ? reconcileAssistantShellSnapshot(current.snapshot, shellSnapshot)
                    : applyAssistantDomainEvents(current.snapshot, result.selectionEvents || [])
                // An exact route acknowledgement advances the sequence but
                // leaves the click's materialized timeline intact. Replaying
                // the short preview here would replace the same window twice.
                const event = !shellSnapshot && result.selectionEvents?.length === 1 ? result.selectionEvents[0] : undefined
                const unchanged = event?.type === 'session.selected' && event.sessionId === sessionId
                    && event.sequence === current.snapshot.snapshotSequence + 1 && shell.selectedSessionId === sessionId
                    && prepared?.snapshot === current.snapshot && prepared.historyByThreadId === current.historyByThreadId
                const warmSelection = unchanged ? { snapshot: shell, historyByThreadId: current.historyByThreadId } : prepareAssistantWarmSelection({
                    snapshot: shell,
                    sessionId,
                    threadId: targetThreadId,
                    hydratedThreadCache: context.hydratedThreadCache,
                    historyByThreadId: current.historyByThreadId
                })
                const snapshot = warmSelection.snapshot
                return {
                    selectionShellRequestId: selectionRequestId,
                    snapshot,
                    historyByThreadId: warmSelection.historyByThreadId,
                    status: result.status || deriveAssistantRuntimeStatus(snapshot, current.status)
                }
            })
        }
        if (context.getState().selectionRequestId === selectionRequestId) {
            const current = context.getState()
            const warmSelectionMatchesLatestShell = hasAssistantWarmSelection({
                snapshot: current.snapshot,
                sessionId,
                threadId: targetThreadId,
                hydratedThreadCache: context.hydratedThreadCache,
                historyByThreadId: current.historyByThreadId
            })
            await context.requestSessionHydration(sessionId, targetThreadId, {
                force: !warmSelectionMatchesLatestShell,
                resetLoadedRange: !warmSelectionMatchesLatestShell
            })
        }

        return result
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Assistant command failed.'
        restorePreviousSelection(message)
        return { success: false as const, error: message }
    } finally {
        context.setState((current) => (
            current.selectionRequestId === selectionRequestId
                ? {
                    selectionTransitionKey: null,
                    selectionRequestSessionId: null
                }
                : {}
        ))
    }
}
