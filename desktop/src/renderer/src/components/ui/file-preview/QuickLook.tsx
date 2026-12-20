import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import type { DevScopeFileTreeNode } from '@shared/contracts/devscope-project-contracts'
import { handleQuickLookKey, quickLookPosition, type QuickLookPosition as Position } from './previewQuickLook'
import { loadPreviewContentSnapshot } from './useFilePreview'
import { getFileUrl } from './utils'
import { acquireOfficeDocument } from './documentPreviewStartup'
import { createOfficePreviewViewer, type OfficePreviewViewer, type OfficePreviewType } from './officePreviewViewer'

export function useQuickLook(nodes: DevScopeFileTreeNode[], onOpen: (node: DevScopeFileTreeNode) => void) {
    const [path, setPath] = useState<string | null>(null)
    const position = path ? quickLookPosition(nodes, path) : null
    // A removal or folder change must not reopen the overlay when the path returns.
    useLayoutEffect(() => {
        if (path && !position) setPath(null)
    }, [path, position])
    return {
        show: setPath,
        overlay: position && <QuickLookDialog position={position} navigate={setPath} onOpen={onOpen} />
    }
}

const buttonStyle = 'flex size-7 items-center justify-center rounded-md hover:bg-[var(--surface-hover)] disabled:opacity-30 disabled:hover:bg-transparent'

function QuickLookDialog({ position, navigate, onOpen }: {
    position: Position
    navigate: (path: string | null) => void
    onOpen: (node: DevScopeFileTreeNode) => void
}) {
    const { node, previous, next } = position
    const dialogRef = useRef<HTMLDialogElement>(null)
    useLayoutEffect(() => {
        const dialog = dialogRef.current!
        const origin = dialog.ownerDocument.activeElement as HTMLElement | null
        const fallback = origin?.closest<HTMLElement>('[role="grid"], [role="table"]')
        dialog.showModal()
        dialog.focus({ preventScroll: true })
        return () => {
            dialog.close()
            const restore = origin?.isConnected ? origin : fallback
            restore?.focus({ preventScroll: true })
        }
    }, [])

    const dismiss = () => navigate(null)
    const promote = () => {
        dismiss()
        onOpen(node)
    }
    const move = (path: string | null) => {
        // A navigation button can become disabled at the boundary.
        dialogRef.current?.focus({ preventScroll: true })
        navigate(path)
    }
    return (
        <dialog ref={dialogRef} aria-label={`Quick Look: ${node.name}`}
            className="fixed inset-0 m-auto h-[76vh] w-[min(90vw,900px)] overflow-hidden rounded-xl border border-[var(--surface-divider)] bg-sparkle-bg p-0 text-sparkle-text shadow-2xl outline-none backdrop:bg-black/40"
            onKeyDown={event => handleQuickLookKey(event, position, move, promote)}
            onCancel={event => { event.preventDefault(); dismiss() }}
            onClick={event => { event.stopPropagation(); if (event.target === event.currentTarget) dismiss() }}
        >
            <div className="flex h-full flex-col">
                <header className="flex shrink-0 items-center gap-1 border-b border-[var(--surface-divider)] bg-sparkle-card px-3 py-2 text-xs">
                    <button type="button" className={buttonStyle} disabled={!previous} onClick={() => move(previous)} aria-label="Previous file" title="Previous file (←)"><ChevronLeft size={16} /></button>
                    <button type="button" className={buttonStyle} disabled={!next} onClick={() => move(next)} aria-label="Next file" title="Next file (→)"><ChevronRight size={16} /></button>
                    <span aria-live="polite" className="min-w-0 flex-1 truncate px-2 font-medium" title={node.path}>{node.name}</span>
                    <button type="button" className="h-7 rounded-md bg-[var(--surface-active)] px-3 hover:bg-[var(--surface-hover)]" title="Open (Enter)" onClick={promote}>Open</button>
                    <button type="button" className={buttonStyle} onClick={dismiss} aria-label="Close Quick Look" title="Close (Esc or Space)"><X size={15} /></button>
                </header>
                <div className="flex min-h-0 flex-1 items-center justify-center text-xs text-sparkle-text-secondary">
                    <QuickLookBody key={JSON.stringify([node.path, node.modifiedAt, node.size])} position={position} />
                </div>
            </div>
        </dialog>
    )
}

const textLimit = 64 * 1024

function QuickLookBody({ position: { node, target } }: { position: Position }) {
    const [text, setText] = useState<{ content: string; truncated: boolean } | null>(null)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
        if (!target.needsContent) return
        let disposed = false
        void loadPreviewContentSnapshot(node.path).then(snapshot => {
            if (!disposed) setText({
                content: snapshot.content.slice(0, textLimit),
                truncated: snapshot.truncated || snapshot.content.length > textLimit
            })
        }, () => { if (!disposed) setFailed(true) })
        return () => { disposed = true }
    }, [node.path, target.needsContent])

    if (failed) return <span role="alert">Could not preview this file.</span>
    if (target.needsContent) {
        if (!text) return <span role="status">Loading…</span>
        if (!text.content) return <span>Empty file</span>
        return (
            <div className="project-surface-scrollbar h-full w-full select-text overflow-auto p-5">
                <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-sparkle-text">{text.content}</pre>
                {text.truncated && <p className="mt-4">Preview truncated</p>}
            </div>
        )
    }
    const src = getFileUrl(node.path)
    const onError = () => setFailed(true)
    if (target.type === 'image') return <img src={src} alt={node.name} decoding="async" className="max-h-full max-w-full object-contain" onError={onError} />
    if (target.type === 'video') return <video src={src} controls preload="metadata" className="max-h-full max-w-full" onError={onError} />
    if (target.type === 'audio') return <audio src={src} controls preload="metadata" onError={onError} />
    if (target.type === 'pdf') return <iframe title={node.name} src={src} tabIndex={-1} className="pointer-events-none size-full border-0" />
    if (target.type === 'docx' || target.type === 'xlsx' || target.type === 'pptx') {
        return <OfficeQuickLook path={node.path} type={target.type} />
    }
    return null
}

// Delay worker startup while stepping through documents. No toolbar or edit session.
function OfficeQuickLook({ path, type }: { path: string; type: OfficePreviewType }) {
    const container = useRef<HTMLDivElement>(null)
    const [status, setStatus] = useState('Loading…')
    useEffect(() => {
        const element = container.current
        if (!element) return
        let disposed = false
        let reusable = true
        let viewer: OfficePreviewViewer | undefined
        let lease: Awaited<ReturnType<typeof acquireOfficeDocument>> | undefined
        const fail = () => {
            reusable = false
            if (!disposed) setStatus('Could not preview this file.')
        }
        setStatus('Loading…')
        const timer = window.setTimeout(async () => {
            try {
                lease = await acquireOfficeDocument(type, path)
                if (disposed) return lease.release(false)
                viewer = createOfficePreviewViewer(lease.source, element, {
                    onPositionChange: () => {}, onScaleChange: () => {}, onRenderError: fail
                })
                if (reusable) setStatus('')
            } catch { fail() }
        }, 250)
        return () => {
            disposed = true
            window.clearTimeout(timer)
            viewer?.destroy()
            lease?.release(reusable)
            element.replaceChildren()
        }
    }, [path, type])
    return (
        <div className="relative size-full">
            <div ref={container} className="size-full overflow-hidden" />
            {status && <div role="status" className="absolute inset-0 grid place-items-center bg-sparkle-bg">{status}</div>}
        </div>
    )
}
