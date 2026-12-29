import type { AssistantModelInfo } from '@shared/assistant/contracts'

export const ASSISTANT_MODEL_CATALOG_REFRESH_INTERVAL_MS = 15 * 60_000
export const ASSISTANT_MODEL_CATALOG_RETRY_INTERVAL_MS = 60_000

// Only a partial, same-model attachment can borrow known speeds. Full discovery
// and explicit empty lists remain authoritative, including after account changes.
export function mergeAttachedModel(previous: AssistantModelInfo, attached: AssistantModelInfo): AssistantModelInfo {
    if (previous.id !== attached.id || attached.serviceTiers !== undefined || !previous.serviceTiers) return attached
    return { ...attached, serviceTiers: previous.serviceTiers }
}

export function isAssistantModelCatalogRefreshDue(lastAttemptAt: number, now = Date.now(), lastRefreshFailed = false): boolean {
    return !Number.isFinite(lastAttemptAt)
        || lastAttemptAt <= 0
        || now - lastAttemptAt >= (lastRefreshFailed ? ASSISTANT_MODEL_CATALOG_RETRY_INTERVAL_MS : ASSISTANT_MODEL_CATALOG_REFRESH_INTERVAL_MS)
}
