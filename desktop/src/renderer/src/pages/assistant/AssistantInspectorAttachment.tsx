import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { openDesktopLink } from '@/lib/desktop-links'
import { AssistantPreviewSource } from './AssistantAttachmentOpener'
import { AssistantCapturedReadPreview } from './AssistantTimelineReadAction'
import { AssistantPreviewResourceNavigator } from './AssistantPreviewResourceNavigator'
import { buildAssistantChatResourceTurns, buildAssistantPreviewResources } from './assistant-chat-resources'
import { assistantResourceForPath } from './assistant-resource-labels'
import { ArrowLeft, Copy } from 'lucide-react'
import FilePreviewModal from '@/components/ui/FilePreviewModal'
import { useFilePreview } from '@/components/ui/file-preview/useFilePreview'
import type { FilePreviewModalProps } from '@/components/ui/file-preview/modalTypes'
import { resolvePreviewType } from '@/components/ui/file-preview/utils'
import { previewAskRoot } from '@/components/ui/file-preview/previewAskPolicy'
import { useAssistantStoreSelector } from '@/lib/assistant/assistant-store-hooks'
import { getSelectedAssistantSession } from '@/lib/assistant/selectors'
import { useAttachmentPath } from './assistant-attachment-media'
import { isPastedTextAttachment, MAX_ATTACHMENT_CONTENT_CHARS, summarizeTextPreview } from './assistant-composer-utils'
import { attachmentFileTarget, attachmentSelection, type InspectorAttachment } from './assistant-attachment-navigation'

/** Separate from the Files navigation state: no private paths, clipboard data or
 * selection text go into a transferable/persisted Explorer capsule. */
export function AssistantInspectorAttachment({ request, active, onClose, registerNavigationGuard }: {
    request: InspectorAttachment; active: boolean; onClose: () => void
    registerNavigationGuard?: FilePreviewModalProps['registerNavigationGuard']
}) {
    const { file, sessionId, update } = request
    const anchor = useRef<HTMLElement>(null)
    const pasted = isPastedTextAttachment(file)
    // Historical read evidence must never be replaced by today's contents on disk.
    const resolved = useAttachmentPath(pasted || request.read ? '' : file.path)
    const target = useMemo(() => {
        const attachment = attachmentFileTarget(file, resolved)
        if (!attachment || !request.preview) return attachment
        return { file: attachment.file, ext: request.preview.ext, options: request.preview.options }
    }, [file, resolved, request.preview])
    const supported = Boolean(target && (target.options.targetKind === 'directory' || resolvePreviewType(target.file.name, target.ext)))
    const preview = useFilePreview()
    const open = useRef(preview.openPreview)
    open.current = request.preview?.inNewTab ? preview.openPreviewInNewTab : preview.openPreview
    const [failed, setFailed] = useState(false)
    useEffect(() => {
        setFailed(false)
        if (!target || !supported) return
        let cancelled = false
        const load = async () => {
            // Binary renderers don't read through the text loader. Detect a missing
            // original here so any retained thumbnail can still be shown.
            if (!request.preview && !resolvePreviewType(target.file.name, target.ext)?.needsContent) {
                const info = await window.devscope.getPathInfo(target.file.path)
                if (cancelled) return
                if (!info.success || !info.exists || info.type === 'directory') { setFailed(true); return }
            }
            await open.current(target.file, target.ext, target.options)
        }
        void load().catch(() => { if (!cancelled) setFailed(true) })
        return () => { cancelled = true }
    }, [target, supported, request.preview])
    const current = supported && !failed ? preview.previewFile : null
    const source = useContext(AssistantPreviewSource)
    const imageSource = current?.type === 'image' && request.preview ? source : null
    const turns = useMemo(() => imageSource ? buildAssistantChatResourceTurns(imageSource) : [], [imageSource])
    const resources = useMemo(() => imageSource ? buildAssistantPreviewResources({
        turns, projectPath: imageSource.projectPath, activeFile: current
    }) : [], [imageSource, turns, current])
    const root = useAssistantStoreSelector(state => current && previewAskRoot(getSelectedAssistantSession(state.snapshot), sessionId, current))
    const [text, setText] = useState(() => attachmentSelection(file)?.text || file.content || file.previewText || '')
    const [copyLabel, setCopyLabel] = useState('Copy snapshot')
    const image = file.kind === 'image' ? [file.previewDataUrl, file.content, file.previewText, file.path].find(value => /^data:image\//i.test(value || '')) : undefined
    const loading = resolved === undefined || (supported && !current && !failed)
    const fallback = current?.path === resolved && current?.readError && (text || image)
    return <section ref={anchor} className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-sparkle-bg" aria-label="Attachment preview">
        {request.read ? <AssistantCapturedReadPreview {...request.read} workspaceAnchor={anchor} active={active} onClose={onClose}/>
        : current && !fallback ? <FilePreviewModal
            file={imageSource ? { ...current, displayName: assistantResourceForPath(resources, current.path)?.title || current.displayName } : current}
            content={preview.previewContent} loading={preview.loadingPreview} onShowToast={source?.showToast}
            truncated={preview.previewTruncated} size={preview.previewSize} previewBytes={preview.previewBytes} modifiedAt={preview.previewModifiedAt}
            previewTabs={preview.previewTabs} activePreviewTabId={preview.activePreviewTabId} mediaItems={preview.previewMediaItems}
            chromeContext="workspace" workspaceAnchor={anchor} active={active} publishNavigatorToAppTitleBar
            registerNavigationGuard={registerNavigationGuard}
            initialPresentation={{ mode: current.startInEditMode && root?.access === 'read-write' ? 'edit' : 'preview', expanded: false }}
            navigationSidebarInitiallyOpen={current.type === 'directory' || Boolean(imageSource && resources.length > 1)}
            navigationSidebar={imageSource ? <AssistantPreviewResourceNavigator
                turns={turns} resources={resources} projectPath={imageSource.projectPath} activeFilePath={current.path}
                onOpenPreview={preview.openPreview} onOpenUrl={url => { void openDesktopLink(url) }}
            /> : undefined}
            projectPath={root?.path} readOnly={root?.access !== 'read-write'} askSessionId={sessionId}
            onOpenLinkedPreview={preview.openPreview} onOpenLinkedPreviewInNewTab={preview.openPreviewInNewTab}
            onSelectPreviewTab={preview.setActivePreviewTab} onReorderPreviewTabs={preview.reorderPreviewTabs}
            onClosePreviewTab={id => preview.previewTabs.length === 1 ? onClose() : preview.closePreviewTab(id)} onClose={onClose}
        /> : <>
            <header className="flex items-center gap-2 border-b border-[var(--surface-divider)] p-2 text-xs text-sparkle-text">
                <button type="button" onClick={onClose} title="Back to files" aria-label="Back to files" className="rounded p-1 hover:bg-[var(--surface-hover)]"><ArrowLeft size={16}/></button>
                <span className="min-w-0 flex-1 truncate">{file.name || 'Attachment'}</span>
                {text && !image && <button type="button" className="inline-flex items-center gap-1 rounded px-2 py-1 hover:bg-[var(--surface-hover)]" onClick={() => {
                    void navigator.clipboard.writeText(text).then(() => setCopyLabel('Copied'), () => setCopyLabel('Copy failed'))
                }}><Copy size={14}/>{copyLabel}</button>}
            </header>
            {loading ? <p role="status" className="p-4 text-sm">Opening attachment…</p>
                : image ? <img src={image} alt={file.name || 'Attachment'} className="min-h-0 flex-1 object-contain"/>
                : text || pasted ? <>
                    {!pasted && <p role="status" className="px-4 pt-3 text-xs text-sparkle-text-secondary">Original unavailable. Showing the attached snapshot.</p>}
                    <textarea aria-label="Attached text" readOnly={!pasted || !update} value={text} spellCheck={false} className="min-h-0 flex-1 resize-none bg-transparent p-4 font-mono text-sm text-sparkle-text" onChange={event => {
                        const content = event.target.value.slice(0, MAX_ATTACHMENT_CONTENT_CHARS)
                        setText(content); setCopyLabel('Copy snapshot')
                        update?.({ ...file, content, previewText: summarizeTextPreview(content), sizeBytes: content.length })
                    }}/>
                </> : <p role="status" className="p-4 text-sm">Attachment unavailable.</p>}
        </>}
    </section>
}
