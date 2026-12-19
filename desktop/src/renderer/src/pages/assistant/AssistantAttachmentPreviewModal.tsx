import { addOverlayEventListener } from '@/components/ui/native-overlay-portal'
import { lazy, Suspense, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { assistantCitationSourceHref, updateCitationComment } from './assistant-citations'
import { isAudioAttachment, isOfficeAttachment } from './assistant-composer-utils'
import { parseAssistantBrowserAnnotation } from './assistant-browser-annotation-composer'
import { useAttachmentPath } from './assistant-attachment-media'
import PdfPreviewContent from '@/components/ui/file-preview/PdfPreviewContent'
import { createOverlayPortal as createPortal } from '@/components/ui/native-overlay-portal'
import { Check, Copy, X } from 'lucide-react'
import ImagePreviewContent from '@/components/ui/file-preview/ImagePreviewContent'
import SyntaxPreview from '@/components/ui/file-preview/SyntaxPreview'
import { FileEntryIcon } from '@/components/ui/FileEntryIcon'
import { detectCodeLanguage, getFileUrl } from '@/components/ui/file-preview/utils'
import { useSettings } from '@/lib/settings'
import type { ComposerContextFile } from './assistant-composer-types'
import { OfficeToolbarSlot } from '@/components/ui/file-preview/officeToolbarSlot'

const OfficePreviewContent = lazy(() => import('@/components/ui/file-preview/OfficePreviewContent'))

type AttachmentMeta = {
    name: string
    ext: string
    category: 'image' | 'video' | 'code' | 'doc'
}

interface AssistantAttachmentPreviewModalProps {
    file: ComposerContextFile | null
    meta: AttachmentMeta | null
    contentType: string
    sizeLabel: string
    showFormattingWarning: boolean
    readOnly?: boolean
    onUpdatePastedText?: (fileId: string, nextText: string) => void
    onUpdate?: (file: ComposerContextFile) => void
    onClose: () => void
}

function inferLanguageFromContent(content: string): string {
    const sample = String(content || '').trim().slice(0, 4000)
    if (!sample) return 'text'

    if ((sample.startsWith('{') && sample.endsWith('}')) || (sample.startsWith('[') && sample.endsWith(']'))) {
        try {
            JSON.parse(sample)
            return 'json'
        } catch {
            // fall through
        }
    }

    if (/^\s*#!/m.test(sample) || /\b(echo|fi|done|esac|export)\b/.test(sample)) return 'bash'
    if (/\b(import\s+[\w*{},\s]+\s+from\s+['"]|export\s+(default|const|function|class)\b|interface\s+\w+\s*[{<])/m.test(sample)) return 'typescript'
    if (/\b(function\s+\w+\s*\(|const\s+\w+\s*=|let\s+\w+\s*=|=>)\b/m.test(sample)) return 'javascript'
    if (/\b(def\s+\w+\s*\(|import\s+\w+|from\s+\w+\s+import\s+|if __name__ == ['"]__main__['"])/m.test(sample)) return 'python'
    if (/<[a-z][\s\S]*>/i.test(sample) && /<\/[a-z]+>/i.test(sample)) return 'html'
    if (/[.#][\w-]+\s*\{[\s\S]*\}/m.test(sample)) return 'css'
    if (/^\s*---\s*$[\s\S]*?:\s*.+$/m.test(sample) || /^\s*\w+:\s*.+$/m.test(sample)) return 'yaml'
    if (/^\s*#+\s+.+$/m.test(sample) || /\[[^\]]+\]\([^)]+\)/.test(sample)) return 'markdown'
    if (/\b(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/i.test(sample)) return 'sql'

    return 'text'
}

function resolvePreviewLanguage(file: ComposerContextFile, meta: AttachmentMeta): string {
    const ext = String(meta.ext || '').toLowerCase()
    const mime = String(file.mimeType || '').toLowerCase()

    if (mime.includes('json') || ext === 'json') return 'json'
    if (mime.includes('markdown') || ext === 'md' || ext === 'mdx') return 'markdown'
    if (mime.includes('xml') || ext === 'xml') return 'xml'
    if (mime.includes('yaml') || ext === 'yml' || ext === 'yaml') return 'yaml'
    if (mime.includes('csv') || ext === 'csv') return 'csv'

    if (meta.category === 'code') {
        const detected = detectCodeLanguage(ext, meta.name)
        return detected || ext || inferLanguageFromContent(file.content || '')
    }

    const detectedFromExt = detectCodeLanguage(ext, meta.name)
    if (detectedFromExt) return detectedFromExt
    return inferLanguageFromContent(file.content || '')
}

export default function AssistantAttachmentPreviewModal({
    file,
    meta,
    contentType,
    sizeLabel,
    showFormattingWarning,
    readOnly = false,
    onUpdatePastedText,
    onUpdate,
    onClose
}: AssistantAttachmentPreviewModalProps) {
    const { settings } = useSettings()
    const iconTheme = settings.appearanceResolvedMode
    const [officeSlot, setOfficeSlot] = useState<HTMLDivElement | null>(null)
    const [copied, setCopied] = useState(false)
    const [videoError, setVideoError] = useState(false)
    const audio = file && isAudioAttachment(file)
    const annotation = parseAssistantBrowserAnnotation(file?.content)
    const citation = file?.citation
    const binary = file && (audio || isOfficeAttachment(file) || meta?.category === 'image' || meta?.category === 'video')
    const originalPath = useAttachmentPath(binary && file ? file.path : '')
    useEffect(() => setVideoError(false), [file?.id, file?.path])

    useEffect(() => {
        if (!file) return

        const onEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose()
        }

        const originalOverflow = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        const removeOverlayListener1 = addOverlayEventListener('keydown', onEscape)

        return () => {
            removeOverlayListener1()
            document.body.style.overflow = originalOverflow
        }
    }, [file, onClose])

    if (!file || !meta) return null

    const previewText = String(file.selection?.text || file.content || file.previewText || '')
    const previewLanguage = resolvePreviewLanguage(file, meta)
    const isPastedTextPreview = !binary && file.source === 'paste' && Boolean(file.content)
    const isImagePreview = meta.category === 'image'
    const isVideoPreview = meta.category === 'video'
    const officeType = meta.ext === 'docx' || meta.ext === 'xlsx' || meta.ext === 'pptx' ? meta.ext : null
    const shouldShowFormattingWarning = showFormattingWarning && !isPastedTextPreview
    const copyValue = citation ? citation.text : isPastedTextPreview ? previewText : (file.path || previewText || meta.name)
    const copyTitle = citation ? 'Copy cited text' : isPastedTextPreview ? 'Copy pasted text' : `Copy path: ${file.path || meta.name}`
    const attachmentDetails = [contentType, meta.ext || 'file', sizeLabel].filter(Boolean).join(' • ')

    const handleCopyPreviewValue = () => {
        if (!copyValue) return
        void navigator.clipboard.writeText(copyValue).then(() => {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1500)
        })
    }

    const modal = (
        <div
            className="pointer-events-auto fixed inset-0 z-[2147482000] flex items-center justify-center bg-black/70 backdrop-blur-md"
            onClick={onClose}
            onWheel={(event) => event.stopPropagation()}
            style={{ animation: 'fadeIn 0.15s ease-out' }}
        >
            <div
                role="dialog" aria-modal="true" aria-label={meta.name}
                className={
                    citation || audio
                        ? 'pointer-events-auto m-4 flex max-h-[80vh] w-[min(90vw,560px)] flex-col overflow-hidden rounded-2xl border border-white/10 bg-sparkle-card shadow-2xl'
                        : isImagePreview
                        ? 'pointer-events-auto m-4 flex h-[min(82vh,840px)] w-[min(88vw,1180px)] flex-col overflow-hidden rounded-2xl border border-white/10 bg-sparkle-card shadow-2xl'
                        : 'pointer-events-auto m-4 flex h-[min(920px,90vh)] w-[min(1400px,95vw)] max-h-[90vh] max-w-[1400px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-sparkle-card shadow-2xl'
                }
                onClick={(event) => event.stopPropagation()}
                onWheel={(event) => event.stopPropagation()}
                style={{ animation: 'scaleIn 0.15s ease-out', container: officeType ? 'viewer / inline-size' : undefined }}
            >
                <div className="relative z-10 flex shrink-0 items-stretch justify-between gap-2 border-b border-white/5 bg-white/[0.02] py-1 pl-3.5 pr-0">
                    <div className="flex min-w-0 items-center gap-2">
                        <FileEntryIcon
                            pathValue={file.path || meta.name}
                            kind="file"
                            theme={iconTheme}
                            className="size-4 shrink-0"
                        />
                        <div className="flex min-w-0 items-center gap-1.5">
                            <h3
                                className="truncate text-[13px] font-semibold text-white"
                                title={attachmentDetails ? `${meta.name} (${attachmentDetails})` : meta.name}
                            >
                                {meta.name}
                            </h3>
                            <button
                                type="button"
                                onClick={handleCopyPreviewValue}
                                className={
                                    copied
                                        ? 'shrink-0 rounded p-1 text-emerald-400 bg-emerald-400/10 transition-colors'
                                        : 'shrink-0 rounded p-1 text-white/40 transition-colors hover:bg-white/10 hover:text-white'
                                }
                                title={copied ? 'Copied!' : copyTitle}
                                disabled={!copyValue}
                            >
                                {copied ? <Check size={14} /> : <Copy size={14} />}
                            </button>
                        </div>
                    </div>
                    {officeType && <div ref={setOfficeSlot} className="office-controls-slot ml-auto shrink-0 self-center" />}
                    <button
                        type="button"
                        onClick={onClose}
                        className="inline-flex -my-1 shrink-0 items-center justify-center self-stretch border-l border-white/5 px-3.5 text-white/42 transition-colors hover:border-red-400/25 hover:bg-red-500/[0.22] hover:text-red-100"
                        title="Close preview"
                    >
                        <X size={16} />
                    </button>
                </div>

                <div
                    className={isImagePreview ? 'min-h-0 flex-1 overflow-hidden bg-black/35 p-0' : 'min-h-0 flex-1 overflow-hidden bg-sparkle-bg p-4'}
                    style={{ overscrollBehavior: 'contain' }}
                >
                    {citation ? (
                        <div className="max-h-[65vh] space-y-4 overflow-y-auto text-sm text-sparkle-text">
                            <blockquote className="whitespace-pre-wrap break-words border-l-2 border-[var(--accent-primary)] pl-3">{citation.text}</blockquote>
                            {!readOnly && onUpdate ? <textarea aria-label="Citation comment" placeholder="Add a comment about this passage…" className="min-h-20 w-full rounded-lg border border-[var(--surface-divider)] bg-transparent p-2" maxLength={8000} value={citation.comment} onChange={event => onUpdate(updateCitationComment(file, event.target.value))} /> : citation.comment && <p>{citation.comment}</p>}
                            <Link className="inline-block underline underline-offset-2" to={assistantCitationSourceHref(citation)} state={{ assistantCitation: citation }} onClick={onClose}>View source response</Link>
                        </div>
                    ) : binary && !originalPath && !(isImagePreview && file.previewDataUrl) ? (
                        <p role="status" className="p-3 text-sm text-sparkle-text-secondary">{originalPath === undefined ? 'Loading preview…' : 'File unavailable.'}</p>
                    ) : audio ? (
                        videoError ? <p role="alert">Audio unavailable. The original file is still attached.</p> : <audio controls preload="metadata" aria-label={meta.name} className="w-full" src={getFileUrl(originalPath!)} onError={() => setVideoError(true)} />
                    ) : meta.ext === 'pdf' ? (
                        <PdfPreviewContent filePath={originalPath!} fileName={meta.name} />
                    ) : officeType ? (
                        <OfficeToolbarSlot.Provider value={officeSlot}>
                            <Suspense fallback="Loading document…"><OfficePreviewContent filePath={originalPath!} fileName={meta.name} type={officeType} /></Suspense>
                        </OfficeToolbarSlot.Provider>
                    ) : isImagePreview ? (
                        <div className="flex h-full flex-col">
                            <div className="min-h-0 flex-1"><ImagePreviewContent filePath={(file.path.startsWith('clipboard://') && originalPath) || file.previewDataUrl || originalPath || ''} fileName={meta.name} isExpanded /></div>
                            {annotation?.comment && <p className="max-h-32 overflow-auto px-4 py-3 text-sm text-sparkle-text">{annotation.comment}</p>}
                        </div>
                    ) : isVideoPreview ? (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-black/35">
                            {videoError ? <p role="alert" className="px-4 text-center text-sm text-sparkle-text-muted">Video unavailable or this format is not supported. The original file is still attached.</p> : <video
                                key={file.path}
                                src={originalPath ? getFileUrl(originalPath) : undefined}
                                aria-label={meta.name}
                                controls
                                playsInline
                                preload="auto"
                                autoPlay={false}
                                onError={() => setVideoError(true)}
                                className="h-full min-h-0 w-full max-h-full max-w-full object-contain"
                            />}
                        </div>
                    ) : isPastedTextPreview ? (
                        <div className="flex h-full w-full flex-col overflow-hidden rounded-xl border border-white/5 bg-sparkle-card">
                            <textarea
                                value={previewText}
                                onChange={(event) => {
                                    if (readOnly || !file?.id || !onUpdatePastedText) return
                                    onUpdatePastedText(file.id, event.target.value)
                                }}
                                readOnly={readOnly}
                                spellCheck={false}
                                className="custom-scrollbar min-h-0 w-full flex-1 resize-none overflow-auto bg-transparent px-4 py-4 text-[13px] leading-6 text-sparkle-text outline-none selection:bg-sky-400/25"
                            />
                        </div>
                    ) : previewText ? (
                        <div className="h-full w-full overflow-hidden rounded-xl border border-white/5 bg-sparkle-card">
                            <SyntaxPreview
                                content={previewText}
                                language={previewLanguage}
                                filePath={file.path || meta.name}
                            />
                        </div>
                    ) : (
                        <div className="rounded-lg border border-white/10 bg-sparkle-card p-3 text-xs text-sparkle-text-muted">
                            No inline preview for this attachment.
                        </div>
                    )}

                    {shouldShowFormattingWarning && (
                        <div className="mt-3 rounded-md border border-amber-400/30 bg-amber-500/10 p-2 text-[11px] text-amber-300/90">
                            Text might have not been properly formatted.
                        </div>
                    )}
                </div>
            </div>
        </div>
    )

    return createPortal(modal, document.body)
}
