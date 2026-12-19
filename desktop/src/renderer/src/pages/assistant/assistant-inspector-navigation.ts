import type { UseFilePreviewReturn } from '../../components/ui/file-preview/useFilePreview'
import { leaveVisualization } from '../../components/ui/visualization-resource/visualization-leave'
import { attachmentBelongsToChat, type InspectorAttachment } from './assistant-attachment-navigation'

export type AssistantInspectorNavigationRequest =
    | { workspace: 'explorer'; toggle?: boolean; attachment?: InspectorAttachment }
    | { workspace: 'terminal' | 'review' | 'control'; toggle?: boolean }
    | { workspace: 'resources'; toggle?: boolean; threadId?: string; sessionId?: string; visualization?: { id: string; version: number } }
    | { workspace: 'browser'; toggle?: boolean; url?: string; sessionId?: string; threadId?: string }
    | { workspace: 'tabs'; action: 'next' | 'previous' | 'close' }
    | { workspace: 'agents'; agentRunId: string }
    | { workspace: 'agents'; workflowRunId: string }
    | { workspace: 'agents' }

let currentRequest: AssistantInspectorNavigationRequest | null = null
const listeners = new Set<(request: AssistantInspectorNavigationRequest) => void>()

export function isAssistantInspectorNavigationForChat(request: AssistantInspectorNavigationRequest, sessionId: string | null, threadId: string | null): boolean {
    if (request.workspace === 'explorer' && request.attachment) return attachmentBelongsToChat(request.attachment, sessionId, threadId)
    return (request.workspace !== 'browser' && request.workspace !== 'resources') || ((!request.sessionId || request.sessionId === sessionId) && (!request.threadId || request.threadId === threadId))
}

/** Capture the originating chat before resolving the link, not the chat selected when I/O finishes. */
export function assistantInspectorFileOpener(sessionId: string | null, threadId: string | null, inNewTab = false): UseFilePreviewReturn['openPreview'] {
    return async (file, ext, options = {}) => {
        const id = crypto.randomUUID()
        requestAssistantInspectorNavigation({ workspace: 'explorer', attachment: {
            id, sessionId, threadId, file: { ...file, id }, preview: { ext, options, inNewTab }
        } })
    }
}

export function requestAssistantInspectorNavigation(request: AssistantInspectorNavigationRequest): void {
    leaveVisualization(() => {
        currentRequest = request
        for (const listener of listeners) listener(request)
    })
}

export function acknowledgeAssistantInspectorNavigation(request: AssistantInspectorNavigationRequest): void {
    if (currentRequest === request) currentRequest = null
}

export function subscribeAssistantInspectorNavigation(
    listener: (request: AssistantInspectorNavigationRequest) => void,
    ready = true
): () => void {
    // Opening and restoring the panel happen before its target is consumed.
    // Keep the latest click pending while the destination is mounting.
    if (!ready) return () => undefined
    listeners.add(listener)
    if (currentRequest) listener(currentRequest)
    return () => listeners.delete(listener)
}
