import { useCallback, useEffect, useRef, useState } from 'react'
import type { AssistantComposerProps } from './assistant-composer-types'

type Input = {
    enabled: boolean
    sessionId?: string | null
    threadId?: string | null
    turn: AssistantComposerProps['predictionTurn']
    empty: boolean
    available: boolean
}

// Only a live running -> completed transition arms a request. History and
// deleted drafts must never resurrect a suggestion.
export function usePromptPrediction({ enabled, sessionId, threadId, turn, empty, available }: Input) {
    const turnId = turn?.id
    const state = turn?.state
    const key = enabled && sessionId && threadId && turnId ? JSON.stringify([sessionId, threadId, turnId]) : null
    const armed = useRef<string | null>(null)
    const [hint, setHint] = useState<{ key: string; items: string[]; index: number } | null>(null)
    const report = useCallback((feedback: import('@shared/assistant/prediction-usage').PredictionFeedback) => {
        if (sessionId && threadId && turnId) {
            void window.devscope.assistant.predictNextPrompt?.(sessionId, threadId, turnId, feedback).catch(() => {})
        }
    }, [sessionId, threadId, turnId])
    const [dismissed, setDismissed] = useState<string | null>(null)
    useEffect(() => {
        if (!key || state !== 'completed' || !empty || dismissed === key) {
            armed.current = state === 'running' ? key : null
            setHint(null)
            return
        }
        if (!available || key !== armed.current || !sessionId || !threadId || !turnId) return
        let current = true
        const timer = window.setTimeout(() => {
            armed.current = null
            const request = window.devscope.assistant.predictNextPrompt
            if (!request) return
            void request(sessionId, threadId, turnId).then(result => {
                if (current && result.success && result.suggestions?.length) {
                    setHint({ key, items: result.suggestions, index: 0 })
                }
            }).catch(() => { /* An optional prediction never interrupts editing. */ })
        }, 40)
        return () => { current = false; window.clearTimeout(timer) }
    }, [key, state, empty, available, dismissed, sessionId, threadId, turnId])
    const visible = key && key !== dismissed && state === 'completed' && empty && available && hint?.key === key ? hint : null
    const shown = Boolean(visible)
    useEffect(() => { if (shown) report('shown') }, [shown, report])
    if (!visible) return null
    return {
        items: visible.items,
        index: visible.index,
        select(index: number) {
            setHint({ ...visible, index: (index + visible.items.length) % visible.items.length })
        },
        finish(index?: number) {
            report(index === undefined ? 'dismissed' : index + 1)
            setDismissed(key)
        }
    }
}

export type VisiblePrediction = NonNullable<ReturnType<typeof usePromptPrediction>>
