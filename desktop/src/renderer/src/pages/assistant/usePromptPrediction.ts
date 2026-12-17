import { useEffect, useRef, useState } from 'react'
import type { AssistantComposerProps } from './assistant-composer-types'

type Input = {
    enabled: boolean
    sessionId?: string | null
    threadId?: string | null
    turn: AssistantComposerProps['predictionTurn']
    empty: boolean
    available: boolean
}

// Only a live running -> completed transition arms a request. Opening history,
// toggling Beta or deleting a draft must never spend tokens or revive a hint.
export function usePromptPrediction({ enabled, sessionId, threadId, turn, empty, available }: Input) {
    const turnId = turn?.id
    const state = turn?.state
    const key = enabled && sessionId && threadId && turnId ? JSON.stringify([sessionId, threadId, turnId]) : null
    const armed = useRef<string | null>(null)
    const [hint, setHint] = useState<{ key: string; text: string } | null>(null)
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
                if (current && result.success && result.suggestion) setHint({ key, text: result.suggestion })
            }).catch(() => { /* An optional prediction never interrupts editing. */ })
        }, 160)
        return () => { current = false; window.clearTimeout(timer) }
    }, [key, state, empty, available, dismissed, sessionId, threadId, turnId])
    const text = key && key !== dismissed && state === 'completed' && empty && available && hint?.key === key ? hint.text : null
    return { text, dismiss: () => setDismissed(key) }
}
