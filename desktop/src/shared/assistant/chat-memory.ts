import type { AssistantUpdateChatMemoryInput } from './contracts/ipc'

export type ChatMemoryChoices = { memoryUse?: boolean; memoryContribute?: boolean }
export type MemorySource = { path: string; lineStart: number; lineEnd: number; note: string }

/** Missing choices retain legacy behavior. Never persist the master's effective value as a choice. */
export function effectiveChatMemory(memoryEnabled: boolean, choices: ChatMemoryChoices = {}) {
    return {
        memoryEnabled,
        memoryUse: memoryEnabled && choices.memoryUse !== false,
        memoryContribute: memoryEnabled && choices.memoryContribute !== false
    }
}

export function validateChatMemoryUpdate(input: AssistantUpdateChatMemoryInput): ChatMemoryChoices {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || typeof input.sessionId !== 'string' || !input.sessionId.trim()
        || typeof input.threadId !== 'string' || !input.threadId.trim()
        || Object.keys(input).some(key => !['sessionId', 'threadId', 'memoryUse', 'memoryContribute'].includes(key))) {
        throw new Error('Invalid chat memory request.')
    }
    const patch: ChatMemoryChoices = {}
    for (const key of ['memoryUse', 'memoryContribute'] as const) {
        if (!Object.hasOwn(input, key)) continue
        if (typeof input[key] !== 'boolean') throw new Error('Invalid chat memory choice.')
        patch[key] = input[key]
    }
    if (!Object.keys(patch).length) throw new Error('No chat memory choice was provided.')
    return patch
}

/** Only bounded, plain display metadata can cross the worker boundary. Never open these paths. */
export function readMemorySources(value: unknown): MemorySource[] {
    if (!Array.isArray(value)) return []
    const sources: MemorySource[] = []
    const seen = new Set<string>()
    for (const entry of value.slice(0, 128)) {
        if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string' || typeof entry.note !== 'string') continue
        const { lineStart, lineEnd } = entry
        const path: string = entry.path.trim().replaceAll('\\', '/')
        if (!path || path.length > 512 || /[:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(path)
            || path.split('/').some(part => ['', '.', '..', '~'].includes(part.trim()))
            || !Number.isSafeInteger(lineStart) || lineStart < 1 || !Number.isSafeInteger(lineEnd) || lineEnd < lineStart) continue
        const key = `${path}:${lineStart}:${lineEnd}`
        if (seen.has(key)) continue
        seen.add(key)
        sources.push({ path, lineStart, lineEnd, note: entry.note.slice(0, 512).replace(/\s+/g, ' ').trim() })
        if (sources.length === 32) break
    }
    return sources
}
