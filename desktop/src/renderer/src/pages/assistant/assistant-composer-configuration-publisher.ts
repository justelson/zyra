import type { AssistantUpdateSessionConfigurationInput } from '@shared/assistant/contracts'
import type { AssistantSpeedPreference } from './assistant-model-groups'

type Patch = Pick<AssistantUpdateSessionConfigurationInput, 'model' | 'runtimeMode' | 'effort' | 'codexServiceTier'>
type Publisher = ((input: AssistantUpdateSessionConfigurationInput) => Promise<void>) & {
    pending: (sessionId: string, threadId: string) => Patch
    observeSpeed: (sessionId: string | null, threadId?: string | null, speed?: AssistantSpeedPreference) => void
}
const fields = ['model', 'runtimeMode', 'effort', 'codexServiceTier'] as const

/** Preserve edit order and expose only unacknowledged fields for optimistic reconciliation. */
export function createAssistantComposerConfigurationPublisher(
    transport: (input: AssistantUpdateSessionConfigurationInput) => Promise<{ success: boolean; error?: string }>,
    restoreSpeed?: (update: (current: AssistantSpeedPreference) => AssistantSpeedPreference) => void
): Publisher {
    let tail = Promise.resolve()
    let revision = 0
    const pending = new Map<string, Map<string, { revision: number; value: unknown }>>()
    const keyFor = (sessionId: string, threadId: string) => JSON.stringify([sessionId, threadId])
    let observed: { key: string; speed: AssistantSpeedPreference; lastEdit?: number } | undefined
    const publish = (input: AssistantUpdateSessionConfigurationInput): Promise<void> => {
        const key = keyFor(input.sessionId, input.threadId)
        const id = ++revision
        const tier = input.codexServiceTier
        const speed = tier === 'ultrafast' ? tier : tier === 'priority'
        if (tier && observed?.key === key) observed.lastEdit = id
        const values = pending.get(key) || new Map()
        for (const field of fields) if (input[field] !== undefined) values.set(field, { revision: id, value: input[field] })
        pending.set(key, values)
        const next = tail.catch(() => undefined).then(async () => {
            // An earlier write can broadcast while this one is still queued.
            // Only host observations after transport starts supersede its reply.
            const baseline = observed
            try {
                const result = await transport(input)
                if (!result.success) throw new Error(result.error || 'Could not update this chat. Please try again.')
                // A second write can fail before the first one's broadcast.
                // Never overwrite a newer host observation or another chat.
                if (tier && baseline?.key === key && baseline === observed) baseline.speed = speed
            } catch (error) {
                if (tier && observed?.key === key && values.get('codexServiceTier')?.revision === id) {
                    // React may defer the updater until another visit or edit.
                    const owner = observed
                    const { speed: confirmed, lastEdit } = owner
                    restoreSpeed?.(current => observed === owner && owner.lastEdit === lastEdit && current === speed
                        ? confirmed : current)
                }
                throw error
            } finally {
                const current = pending.get(key)
                for (const field of fields) if (current?.get(field)?.revision === id) current.delete(field)
                if (!current?.size) pending.delete(key)
            }
        })
        tail = next
        return next
    }
    return Object.assign(publish, {
        observeSpeed: (sessionId: string | null, threadId?: string | null, speed?: AssistantSpeedPreference) => {
            observed = sessionId && threadId && speed !== undefined ? { key: keyFor(sessionId, threadId), speed } : undefined
        },
        pending: (sessionId: string, threadId: string): Patch => {
            const patch: Patch = {}
            for (const [field, entry] of pending.get(keyFor(sessionId, threadId)) || []) Object.assign(patch, { [field]: entry.value })
            return patch
        }
    })
}
