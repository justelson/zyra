import { useLayoutEffect, useState } from 'react'

// A cached shell can look complete, including a perfectly valid but stale
// permission mode. Acknowledge this navigation, not just this thread ID.
export function useComposerConfigurationSequence(
    sessionId: string | null,
    threadId: string | null,
    requestId: number,
    selecting: boolean,
    confirm: ((sessionId: string, threadId: string) => Promise<number | null>) | undefined,
    acknowledgedSequence?: number
): number | null {
    const [ready, setReady] = useState<{ sessionId: string; threadId: string; requestId: number; sequence: number }>()
    useLayoutEffect(() => {
        if (!sessionId || !threadId || selecting || !confirm || acknowledgedSequence !== undefined) return
        let current = true
        const settle = (sequence: number | null) => {
            if (current) setReady({ sessionId, threadId, requestId, sequence: sequence ?? 0 })
        }
        // Older/offline hosts can still use the saved thread after selection.
        void confirm(sessionId, threadId).then(settle, () => settle(null))
        return () => { current = false }
    }, [sessionId, threadId, requestId, selecting, confirm, acknowledgedSequence])
    if (!sessionId) return 0
    if (selecting) return null
    if (!threadId || !confirm) return 0
    if (acknowledgedSequence !== undefined) return acknowledgedSequence
    return ready?.requestId === requestId && ready.sessionId === sessionId && ready.threadId === threadId ? ready.sequence : null
}
