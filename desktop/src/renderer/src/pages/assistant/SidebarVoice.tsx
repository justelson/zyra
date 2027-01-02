import { createContext, useContext, useMemo, type ReactNode } from 'react'
import type { VoiceWidgetState } from '@shared/assistant/voice-widget'
import type { AssistantThread } from '@shared/assistant/contracts'
import { threadModelSpeed } from './assistant-model-groups'
import { resolveAssistantInboxModelPresentation } from './assistant-model-labels'
import { RouteMark } from './RouteMark'

type Call = { sessionId: string; conversationId: string; model?: string; tier?: 'fast' | 'ultrafast'; active: boolean }
const SidebarVoice = createContext<Call | null>(null)

// Never invalidate inbox rows for a microphone level or a transcript delta.
export function SidebarVoiceProvider({ state, children }: { state: VoiceWidgetState; children: ReactNode }) {
    const launch = state.callId && state.status !== 'idle' && state.status !== 'error' ? state.launch : null
    const sessionId = launch?.sessionId, conversationId = launch?.conversationId
    const model = launch?.options.executionConfiguration?.model
    const tier = launch?.options.executionConfiguration?.serviceTier
    const active = state.status === 'active'
    const value = useMemo(() => sessionId && conversationId ? { sessionId, conversationId, model, tier, active } : null,
        [sessionId, conversationId, model, tier, active])
    return <SidebarVoice.Provider value={value}>{children}</SidebarVoice.Provider>
}

export function useSidebarCall(sessionId: string, threadId?: string) {
    const call = useContext(SidebarVoice)
    return call && call.sessionId === sessionId && call.conversationId === threadId ? call : null
}

export function inboxModel(thread: Pick<AssistantThread, 'model' | 'codexServiceTier' | 'latestTurn'> | null, call: Call | null) {
    const normal = thread?.model === 'zyra-realtime/realtime-foreground' ? undefined : thread?.model
    const model = normal || call?.model
    const launchSpeed = call?.model === model && (!normal || !thread?.codexServiceTier)
    const speed = model && call && launchSpeed
        ? threadModelSpeed({ model, codexServiceTier: call.tier === 'fast' ? 'priority' : call.tier, latestTurn: null })
        : thread && model ? threadModelSpeed(thread) : false
    return { model, speed, modelName: resolveAssistantInboxModelPresentation(model).modelName, active: call?.active }
}

export function InboxModelLabel({ info, compact = false }: { info: ReturnType<typeof inboxModel>; compact?: boolean }) {
    if (compact && info.model) return <span className="inline-flex shrink-0 items-center gap-1" title={info.modelName || info.model} aria-label={info.modelName || info.model}>
        <RouteMark id={info.model} speed={info.speed} />{info.active && <span data-voice-presence>In voice</span>}
    </span>
    return <>
        {info.model ? <RouteMark id={info.model} speed={info.speed} /> : null}
        <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
            <span data-model-name title={info.modelName || undefined} className="min-w-0 truncate">{info.modelName || 'Assistant'}</span>
            {info.active && <span className="shrink-0 text-[var(--accent-primary)]" data-voice-presence><span aria-hidden="true">· </span>In voice</span>}
        </span>
    </>
}
