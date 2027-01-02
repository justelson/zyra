import type { AssistantReasoningEffort, AssistantRuntimeMode } from '@shared/assistant/contracts'
import { isAssistantReasoningEffort } from '@shared/assistant/reasoning-efforts'

export type AssistantRememberedChoices = { model: string; effort: AssistantReasoningEffort; runtimeMode: AssistantRuntimeMode }
export const ASSISTANT_REMEMBERED_CHOICES_KEY = 'zyra:composer:last-chosen:v1'
const modes = new Set(['approval-required', 'auto-review', 'edits-only', 'full-access'])
const MODEL_EFFORTS_KEY = 'zyra:composer:model-efforts:v1'
function readModelEfforts(): Array<[string, AssistantReasoningEffort]> {
    try {
        const values: unknown = JSON.parse(localStorage.getItem(MODEL_EFFORTS_KEY) || '[]')
        return Array.isArray(values) ? values.filter((value): value is [string, AssistantReasoningEffort] => Array.isArray(value)
            && typeof value[0] === 'string' && value[0].length <= 512 && isAssistantReasoningEffort(value[1])).slice(-100) : []
    } catch { return [] }
}
export function readRememberedModelEffort(model: string): AssistantReasoningEffort | undefined {
    return readModelEfforts().find(([id]) => id === model)?.[1]
}
export function rememberModelEffort(model: string, effort: AssistantReasoningEffort): void {
    if (!model || model.length > 512 || !isAssistantReasoningEffort(effort)) return
    localStorage.setItem(MODEL_EFFORTS_KEY, JSON.stringify([...readModelEfforts().filter(([id]) => id !== model), [model, effort]].slice(-100)))
}
export function normalizeRememberedChoices(value: unknown): AssistantRememberedChoices | null {
    if (!value || typeof value !== 'object') return null
    const entry = value as Partial<AssistantRememberedChoices>
    return typeof entry.model === 'string' && isAssistantReasoningEffort(entry.effort) && modes.has(String(entry.runtimeMode))
        ? { model: entry.model.trim(), effort: entry.effort, runtimeMode: entry.runtimeMode! } : null
}
// Settings mirrors every accepted snapshot to localStorage. An earlier write can
// finish while the latest picker change is still queued, even after navigation.
let pendingModel: Pick<AssistantRememberedChoices, 'model' | 'effort'> | undefined

/** Read once at chat creation. Existing drafts own their own copy. Legacy defaults seed only an absent record. */
export function readRememberedChoices(fallback?: AssistantRememberedChoices, options: { strict?: boolean } = {}): AssistantRememberedChoices {
    const stored = readStoredChoices(fallback, options)
    return pendingModel ? { ...stored, ...pendingModel } : stored
}

function readStoredChoices(fallback: AssistantRememberedChoices | undefined, options: { strict?: boolean }): AssistantRememberedChoices {
    try {
        const saved = normalizeRememberedChoices(JSON.parse(localStorage.getItem(ASSISTANT_REMEMBERED_CHOICES_KEY) || 'null'))
        if (saved) return saved
        const settings = JSON.parse(localStorage.getItem('devscope-settings') || '{}')
        const seeded = normalizeRememberedChoices({ model: settings.assistantDefaultModel ?? fallback?.model ?? '',
            effort: settings.assistantDefaultEffort ?? fallback?.effort ?? 'medium', runtimeMode: settings.assistantDefaultRuntimeMode ?? fallback?.runtimeMode ?? 'auto-review' })
            || fallback || { model: '', effort: 'medium', runtimeMode: 'approval-required' }
        localStorage.setItem(ASSISTANT_REMEMBERED_CHOICES_KEY, JSON.stringify(seeded))
        return seeded
    } catch (error) { if (options.strict) throw error; return fallback || { model: '', effort: 'medium', runtimeMode: 'approval-required' } }
}
/** Only explicit chooser handlers call this. Never call it on hydration/navigation. */
export function rememberComposerChoices(choice: AssistantRememberedChoices, options: { strict?: boolean; settingsWrite?: Promise<void> } = {}): void {
    const valid = normalizeRememberedChoices(choice)
    if (!valid) throw new Error('Invalid composer choices.')
    if (options.settingsWrite) {
        const selection = { model: valid.model, effort: valid.effort }
        pendingModel = selection
        const release = () => { if (pendingModel === selection) pendingModel = undefined }
        void options.settingsWrite.then(release, release)
    } else if (pendingModel && (valid.model !== pendingModel.model || valid.effort !== pendingModel.effort)) {
        // A direct explicit choice supersedes the pending pair; a permission-only edit does not.
        pendingModel = undefined
    }
    const serialized = JSON.stringify(valid)
    localStorage.setItem(ASSISTANT_REMEMBERED_CHOICES_KEY, serialized)
    rememberModelEffort(valid.model, valid.effort)
    if (options.strict && localStorage.getItem(ASSISTANT_REMEMBERED_CHOICES_KEY) !== serialized) throw new Error('Remembered choices were not saved.')
}
