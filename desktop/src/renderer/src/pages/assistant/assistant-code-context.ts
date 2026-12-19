import type { ComposerContextFile } from './assistant-composer-types'
import type { PreviewFocusSelection } from '../../components/ui/file-preview/types'

export type CodeSelectionSnapshot = PreviewFocusSelection & {
    filePath: string
    workspaceRoot?: string
    side?: 'file' | 'before' | 'after'
}

export function codeRevision(content: string): string {
    let hash = 2166136261
    for (let index = 0; index < content.length; index++) hash = Math.imul(hash ^ content.charCodeAt(index), 16777619)
    return `${content.length}:${(hash >>> 0).toString(16)}`
}

export function selectionContextFile(selection: CodeSelectionSnapshot): ComposerContextFile {
    if (!selection.filePath || !selection.text.trim() || selection.text.length > 64_000 || selection.startLine < 1 || selection.endLine < selection.startLine) throw new Error('Select up to 64,000 characters of code first.')
    const name = selection.filePath.replace(/\\/g, '/').split('/').pop() || 'Code'
    return {
        id: `selection-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        path: selection.filePath,
        name: `${name}:${selection.startLine}${selection.endLine !== selection.startLine ? `–${selection.endLine}` : ''}`,
        kind: 'code', mimeType: 'text/plain', source: 'manual', animateIn: true,
        content: `Selected code snapshot\nFile: ${selection.filePath}\nLines: ${selection.startLine}–${selection.endLine}\nSide: ${selection.side || 'file'}\n${selection.startColumn && selection.endColumn ? `Columns: ${selection.startColumn}–${selection.endColumn}\n` : ''}Source revision: ${selection.sourceRevision}\n${selection.workspaceRoot ? `Working folder: ${selection.workspaceRoot}\n` : ''}${selection.stale ? 'Source changed since selection; use this preserved snapshot.\n' : ''}\n${selection.text}`,
        previewText: selection.text.slice(0, 180), selection
    }
}

type Request = { sessionId: string; file: ComposerContextFile; draft?: string }
export function appendContextDraft(current: string, draft: string): string {
    return current ? `${current}\n\n${draft}` : draft
}
const pending = new Map<string, Request[]>()
const listeners = new Set<(request: Request) => boolean>()

export async function requestCodeContext(selection: CodeSelectionSnapshot): Promise<void> {
    const { assistantStore } = await import('@/lib/assistant/assistant-store-core')
    const sessionId = assistantStore.getState().snapshot.selectedSessionId
    if (!sessionId) throw new Error('Select a chat before asking Zyra about this code.')
    if (selection.side === 'file') {
        const current = await window.devscope.readFileContent(selection.filePath).catch(() => null)
        if (current?.success && !current.truncated && typeof current.content === 'string') selection = { ...selection, stale: codeRevision(current.content) !== selection.sourceRevision }
    }
    await requestAssistantContextFile(selectionContextFile(selection), sessionId)
}

export async function requestAssistantContextFile(file: ComposerContextFile, targetSessionId?: string, options?: {
    draft?: string
    validate: () => boolean
    onAttached: (sessionId: string) => void
}): Promise<void> {
    const { assistantStore } = await import('@/lib/assistant/assistant-store-core')
    const sessionId = targetSessionId || assistantStore.getState().snapshot.selectedSessionId
    if (!sessionId) throw new Error('Select a chat before attaching context.')
    if (options && (sessionId !== assistantStore.getState().snapshot.selectedSessionId || !options.validate())) {
        throw new Error('The file or chat changed. Select the text again.')
    }
    const request = { sessionId, file, draft: options?.draft }
    if (![...listeners].some(listener => listener(request))) pending.set(sessionId, [...(pending.get(sessionId) || []), request].slice(-20))
    while (pending.size > 20) pending.delete(pending.keys().next().value!)
    options?.onAttached(sessionId)
    window.dispatchEvent(new CustomEvent('zyra:show-code-context', { detail: sessionId }))
    const { requestAssistantComposerFocus } = await import('./assistant-composer-focus')
    if (options) {
        // Let the viewer dock and React commit any appended text before focusing.
        window.requestAnimationFrame(() => {
            if (assistantStore.getState().snapshot.selectedSessionId === sessionId) requestAssistantComposerFocus(sessionId, options.draft ? 'end' : undefined)
        })
    } else requestAssistantComposerFocus(sessionId, file.id.startsWith('visualization:') ? 'end' : undefined)
}

export function subscribeCodeContext(sessionId: string, receive: (file: ComposerContextFile, draft?: string) => void): () => void {
    const listener = (request: Request) => {
        if (request.sessionId !== sessionId) return false
        receive(request.file, request.draft)
        return true
    }
    listeners.add(listener)
    const waiting = pending.get(sessionId) || []
    pending.delete(sessionId)
    waiting.forEach(listener)
    return () => { listeners.delete(listener) }
}
