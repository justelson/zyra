import { useCallback, useEffect, useState } from 'react'
import type { AssistantComposerProps } from './assistant-composer-types'

type Input = {
    enabled: boolean
    sessionId?: string | null
    threadId?: string | null
    turn: AssistantComposerProps['predictionTurn']
    empty: boolean
    available: boolean
}

// This only reads the saved reply. Navigation and clearing a draft never run inference.
export function usePromptPrediction({ enabled, sessionId, threadId, turn, empty, available }: Input) {
    const turnId = turn?.id
    const state = turn?.state
    const key = enabled && sessionId && threadId && turnId ? JSON.stringify([sessionId, threadId, turnId]) : null
    const [hint, setHint] = useState<{ key: string; items: string[]; index: number; dismissed: boolean } | null>(null)
    const report = useCallback((feedback: import('@shared/assistant/prediction-usage').PredictionFeedback) => {
        if (sessionId && threadId && turnId) {
            void window.devscope.assistant.predictNextPrompt?.(sessionId, threadId, turnId, feedback).catch(() => {})
        }
    }, [sessionId, threadId, turnId])
    useEffect(() => {
        setHint(null)
        if (!key || state !== 'completed' || !available || !sessionId || !threadId || !turnId) return
        let current = true
        const request = window.devscope.assistant.predictNextPrompt
        if (!request) return
        void request(sessionId, threadId, turnId).then(result => {
            if (current && result.success && result.suggestions?.length) {
                setHint({ key, items: result.suggestions, index: result.index, dismissed: result.dismissed })
            }
        }).catch(() => { /* Never block the composer on a missing preview. */ })
        return () => { current = false }
    }, [key, state, available, sessionId, threadId, turnId])
    const active = key && state === 'completed' && empty && available && hint?.key === key ? hint : null
    const shown = !!active && !active.dismissed
    useEffect(() => { if (shown) report('shown') }, [shown, report])
    if (!active) return null
    return {
        items: active.items,
        index: active.index,
        dismissed: active.dismissed,
        select(index: number) {
            const preview = (index + active.items.length) % active.items.length
            setHint({ ...active, index: preview, dismissed: false })
            report({ preview })
        },
        restore() {
            setHint({ ...active, dismissed: false })
            report('restored')
        },
        finish(index?: number) {
            if (index === undefined) setHint({ ...active, dismissed: true })
            report(index === undefined ? 'dismissed' : index + 1)
        }
    }
}

export type VisiblePrediction = NonNullable<ReturnType<typeof usePromptPrediction>>
