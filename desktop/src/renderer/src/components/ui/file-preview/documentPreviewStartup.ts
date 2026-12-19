import { loadOfficeRenderer, type OfficeDocument, type OfficePreviewType } from './officePreviewViewer'
import type { PreviewFile } from './types'
import { getFileUrl } from './utils'

// A click can precede the viewer mount by an entire lazy import and React commit.
// Hand work to one mount only: the WASM model must outlive its borrowed viewer.
const HANDOFF_MS = 2000
const IDLE_MS = 90000
const MAX_IDLE_DOCUMENTS = 3
const MAX_IDLE_SOURCE = 8 * 1024 * 1024

type OfficeLease = { source: OfficeDocument; release: (reusable?: boolean) => void }
type Timer = ReturnType<typeof setTimeout>
// An entry belongs either to a mounted viewer or to the idle pool, never both.
const idle = new Map<string, { source: OfficeDocument; size: number; modifiedAt: number; timer: Timer }>()
let opening: { type: OfficePreviewType; filePath: string; result: Promise<OfficeLease>; cancel: () => void; timer: Timer } | undefined
let pdf: { filePath: string; frame: HTMLIFrameElement; timer: Timer } | undefined

function takeIdle(filePath: string) {
    const item = idle.get(filePath)
    if (item) {
        idle.delete(filePath)
        clearTimeout(item.timer)
    }
    return item
}

function retire(filePath: string) {
    takeIdle(filePath)?.source.model.destroy()
}

async function openOffice(type: OfficePreviewType, filePath: string, signal?: AbortSignal): Promise<OfficeLease> {
    const [parse, fileResult] = await Promise.all([loadOfficeRenderer(type), window.devscope.readBinaryFile(filePath)])
    signal?.throwIfAborted()
    if (!fileResult.success) throw new Error(fileResult.error || 'The Office file could not be read.')
    const { size, modifiedAt } = fileResult
    let source: OfficeDocument
    const cached = takeIdle(filePath)
    if (cached && cached.source.type === type && cached.size === size && cached.modifiedAt === modifiedAt) {
        source = cached.source
    } else {
        cached?.source.model.destroy()
        source = await parse(fileResult.data)
    }
    let released = false
    return { source, release(reusable = true) {
        if (released) return
        released = true
        if (!reusable || !(size <= MAX_IDLE_SOURCE) || !Number.isFinite(modifiedAt)) {
            source.model.destroy()
            return
        }
        retire(filePath)
        let total = size
        for (const item of idle.values()) total += item.size
        for (const [path, item] of idle) {
            if (idle.size < MAX_IDLE_DOCUMENTS && total <= MAX_IDLE_SOURCE) break
            total -= item.size
            retire(path)
        }
        idle.set(filePath, { source, size, modifiedAt, timer: setTimeout(() => retire(filePath), IDLE_MS) })
    } }
}

export function acquireOfficeDocument(type: OfficePreviewType, filePath: string): Promise<OfficeLease> {
    if (opening?.type !== type || opening.filePath !== filePath) return openOffice(type, filePath)
    const request = opening
    opening = undefined
    clearTimeout(request.timer)
    return request.result
}

export function takePdfFrame(filePath: string): HTMLIFrameElement | null {
    if (!pdf || pdf.filePath !== filePath) return null
    const { frame, timer } = pdf
    clearTimeout(timer)
    pdf = undefined
    return frame
}

function cancelPending() {
    if (opening) {
        clearTimeout(opening.timer)
        opening.cancel()
        void opening.result.then(lease => lease.release(false), () => {})
        opening = undefined
    }
    if (pdf) {
        clearTimeout(pdf.timer)
        pdf.frame.remove()
        pdf = undefined
    }
}

// Only explicit opens may navigate or read a document. Hover warms code only.
export function startDocumentPreview(type: PreviewFile['type'], filePath: string) {
    cancelPending()
    if (type === 'pdf') {
        if (typeof document === 'undefined' || !document.body || !('moveBefore' in document.body)) return
        const frame = document.createElement('iframe')
        frame.inert = true
        // Chromium can leave a PDF plugin blank after moving a visibility:hidden frame.
        // Keep it paintable but invisible and inert until the viewer takes ownership.
        frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;opacity:0;pointer-events:none'
        frame.src = getFileUrl(filePath)
        document.body.append(frame)
        pdf = { filePath, frame, timer: setTimeout(cancelPending, HANDOFF_MS) }
    } else if (type === 'docx' || type === 'pptx' || type === 'xlsx') {
        const controller = new AbortController()
        const result = openOffice(type, filePath, controller.signal)
        // Keep rejection for the viewer's error UI even if it hasn't mounted yet.
        void result.catch(() => {})
        opening = { type, filePath, result, cancel: () => controller.abort(), timer: setTimeout(cancelPending, HANDOFF_MS) }
    }
}
