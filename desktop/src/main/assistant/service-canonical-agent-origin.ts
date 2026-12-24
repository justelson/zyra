import type { AssistantThread } from '../../shared/assistant/contracts'
import type { CanonicalAgentChat } from './zyra-agent-server-worker'

/** Only sessions that used the legacy worker protocol have delegation
 * envelopes. Text pasted by a user in a new root chat stays user text. */
export function legacyAgentSender(chat: Pick<CanonicalAgentChat, 'agentCreatedBy' | 'agentConversationKind' | 'agentThread' | 'agentRunId'>, fallback?: string | null) {
    if (chat.agentConversationKind === 'thread' && !chat.agentRunId && !chat.agentThread) return null
    return chat.agentCreatedBy || fallback || null
}

/** A durable independent conversation is a root, while retaining its creator. */
export function projectCanonicalAgentOrigin(chat: Pick<CanonicalAgentChat, 'agentCreatedBy' | 'agentLabel' | 'agentConversationKind'>): Pick<AssistantThread, 'source' | 'providerParentThreadId' | 'agentNickname'> | undefined {
    if (!chat.agentCreatedBy) return undefined
    return {
        source: chat.agentConversationKind === 'thread' ? 'root' : 'subagent',
        providerParentThreadId: chat.agentCreatedBy,
        agentNickname: chat.agentLabel || 'Agent'
    }
}
