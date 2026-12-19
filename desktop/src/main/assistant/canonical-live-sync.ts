import type { AssistantThread } from '../../shared/assistant/contracts'
import { isAssistantRuntimeMode } from '../../shared/assistant/contracts/runtime'
import { isAssistantReasoningEffort } from '../../shared/assistant/reasoning-efforts'

// Preserve explicit standard speed separately from an older host omitting the field.
type CanonicalTier = 'priority' | 'ultrafast' | 'flex' | 'default' | 'auto'
export function canonicalServiceTier(value: unknown): CanonicalTier | undefined {
    switch (value) {
        case 'fast': return 'priority'
        case 'priority': case 'ultrafast': case 'flex': case 'default': case 'auto': return value
        default: return undefined
    }
}

// A composer launch is an explicit speed choice. Omitted speed means Standard
// on Codex, while other providers encode speed in their model route.
export function composerCodexTier(model: string, speed?: 'fast' | 'ultrafast'): 'default' | 'priority' | 'ultrafast' | undefined {
    if (!model.startsWith('openai-codex/')) return undefined
    return speed === 'fast' ? 'priority' : speed ?? 'default'
}

export function voiceSpeedFromThread(thread: Pick<AssistantThread, 'model' | 'codexServiceTier' | 'latestTurn'>): 'fast' | 'ultrafast' | undefined {
    if (!thread.model.startsWith('openai-codex/')) return undefined
    const tier = canonicalServiceTier(thread.codexServiceTier ?? thread.latestTurn?.serviceTier)
    return tier === 'priority' ? 'fast' : tier === 'ultrafast' ? tier : undefined
}

export function canonicalSpeedPatch(value: unknown): { codexServiceTier?: CanonicalTier; serviceTier?: 'fast' | 'ultrafast' | 'flex' | null } {
    const codexServiceTier = canonicalServiceTier(value)
    if (!codexServiceTier) return {}
    const serviceTier = codexServiceTier === 'priority' ? 'fast' as const
        : codexServiceTier === 'default' || codexServiceTier === 'auto' ? null : codexServiceTier
    return { codexServiceTier, serviceTier }
}

export function canonicalCatalogConfigPatch(
    thread: Pick<AssistantThread, 'model' | 'thinking' | 'runtimeMode'> & { codexServiceTier?: string | null },
    chat: { model?: string | null; config?: Record<string, unknown> | null },
    liveAttachment: boolean
) {
    // An in-flight catalog response may precede a session_config already consumed
    // by the attached worker. Only fill a missing model on that path.
    const config = liveAttachment ? null : chat.config
    const model = typeof config?.model === 'string' ? config.model.trim() : typeof chat.model === 'string' ? chat.model.trim() : ''
    const tier = canonicalServiceTier(config?.codexServiceTier)
    return {
        ...(model && (!liveAttachment || !thread.model) && model !== thread.model ? { model } : {}),
        ...(isAssistantReasoningEffort(config?.thinking) && config.thinking !== thread.thinking ? { thinking: config.thinking } : {}),
        ...(isAssistantRuntimeMode(config?.runtimeMode) && config.runtimeMode !== thread.runtimeMode ? { runtimeMode: config.runtimeMode } : {}),
        ...(tier && tier !== thread.codexServiceTier ? canonicalSpeedPatch(tier) : {})
    }
}

export function isExternalUserMessage(localThreadId: string, origin: string | undefined, turnId: string, pendingTurnId?: string) {
    // A server-generated request context can carry only a turn ID. Desktop
    // submissions have their own pending turn and already render optimistically.
    return origin ? origin !== localThreadId : pendingTurnId !== turnId
}
