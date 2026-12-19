import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react'
import { assistantStore } from '@/lib/assistant/assistant-store-core'
import { useAssistantStoreSelector } from '@/lib/assistant/assistant-store-hooks'
import { getSelectedAssistantSession } from '@/lib/assistant/selectors'
import { codeRevision, requestAssistantContextFile, selectionContextFile, type CodeSelectionSnapshot } from '@/pages/assistant/assistant-code-context'
import type { FilePreviewModalProps } from './modalTypes'
import { markdownSelectionContext, previewAskRoot, type MarkdownSelectionAnchor } from './previewAskPolicy'

type Props = Pick<FilePreviewModalProps, 'file' | 'content' | 'projectPath' | 'onShowToast'> & {
    sessionId?: string | null
    active: boolean
    isDirty: boolean
    canEdit: boolean
    children: ReactNode
    onAttached: (sessionId: string) => void
}

type Actions = {
    active: boolean
    canAsk: boolean
    canEdit: boolean
    askFile: () => void
    askSelection: (selection: CodeSelectionSnapshot | string, edit?: boolean, anchor?: MarkdownSelectionAnchor) => Promise<void>
}

const PreviewAskContext = createContext<Actions | null>(null)
export function usePreviewAskActions() { return useContext(PreviewAskContext) }
export function usePreviewAskZyra() { return usePreviewAskActions() ?? { canAsk: false, askFile: () => {} } }

export function PreviewAskZyraProvider(props: Props) {
    const { file, content, sessionId, active, isDirty, onShowToast } = props
    // Never retarget a still-open preview when the selected conversation changes.
    const origin = useRef(sessionId)
    const enabled = active && !isDirty && sessionId === origin.current
    const access = useAssistantStoreSelector(state => enabled && previewAskRoot(getSelectedAssistantSession(state.snapshot), sessionId, file)?.access)
    const current = useRef<Props | null>(null)
    useLayoutEffect(() => {
        current.current = props
        return () => { current.current = null }
    })
    const canEdit = props.canEdit && access === 'read-write'
    async function attach(selection?: CodeSelectionSnapshot | string, edit = false, anchor?: MarkdownSelectionAnchor) {
        const root = () => previewAskRoot(getSelectedAssistantSession(assistantStore.getState().snapshot), sessionId, file)
        const validate = () => {
            const live = current.current
            const owner = root()
            return Boolean(enabled && live?.active && !live.isDirty && !live.file.readError && live.file.path === file.path && live.content === content && live.sessionId === sessionId &&
                owner && (!edit || (live.canEdit && owner.access === 'read-write')))
        }
        if (!sessionId || !validate()) throw new Error('The file or chat changed. Try again.')
        let context
        if (typeof selection === 'string') context = markdownSelectionContext(file, content, selection, anchor)
        else if (selection) {
            if (selection.filePath !== file.path) throw new Error('Select text in the active file.')
            const disk = await window.devscope.readFileContent(file.path).catch(() => null)
            const stale = disk?.success && !disk.truncated && typeof disk.content === 'string' && codeRevision(disk.content) !== selection.sourceRevision
            context = selectionContextFile({ ...selection, workspaceRoot: root()?.path, stale: Boolean(stale) })
        } else context = { id: `file:${file.path}`, path: file.path, name: file.name, source: 'manual' as const, animateIn: true }
        await requestAssistantContextFile(context, sessionId, {
            validate,
            draft: edit ? 'Edit the selected text in this file: ' : undefined,
            onAttached: id => current.current?.onAttached(id)
        })
    }
    const askFile = () => { void attach().catch(error => onShowToast?.(error instanceof Error ? error.message : 'Could not attach file.', 'error')) }
    return <PreviewAskContext.Provider value={{ active, canAsk: Boolean(access), canEdit, askFile, askSelection: attach }}>{props.children}</PreviewAskContext.Provider>
}
