import { useLayoutEffect, useRef } from 'react'
import { takePdfFrame } from './documentPreviewStartup'
import { useThemeRevision } from '@/lib/use-theme-revision'
import { getFileUrl } from './utils'

export default function PdfPreviewContent({ filePath, fileName }: { filePath: string; fileName: string }) {
    useThemeRevision()
    const colorScheme = typeof document !== 'undefined' && document.body.classList.contains('light') ? 'light' : 'dark'

    const container = useRef<HTMLDivElement>(null)
    const canMove = typeof document !== 'undefined' && 'moveBefore' in document.body
    useLayoutEffect(() => {
        const host = container.current
        if (!canMove || !host) return
        // appendChild would restart Chromium's PDF plugin. A connected move
        // preserves the original navigation, including its in-flight requests.
        let frame = host.querySelector('iframe')
        if (!frame) {
            frame = takePdfFrame(filePath)
            if (frame) {
                const target = host as HTMLDivElement & { moveBefore(node: Node, before: Node | null): void }
                target.moveBefore(frame, null)
                frame.inert = false
                frame.style.cssText = ''
            } else {
                frame = document.createElement('iframe')
                frame.src = getFileUrl(filePath)
                host.append(frame)
            }
        }
        frame.title = `PDF preview: ${fileName}`
        frame.className = 'h-full w-full border-0 bg-[var(--document-preview-page)]'
        frame.style.colorScheme = colorScheme
    }, [canMove, fileName, filePath, colorScheme])

    return (
        <div key={filePath} ref={container} className="document-preview-root h-full min-h-0 w-full overflow-hidden bg-[var(--document-preview-desk)]">
            {!canMove && <iframe
                src={getFileUrl(filePath)}
                title={`PDF preview: ${fileName}`}
                className="h-full w-full border-0 bg-[var(--document-preview-page)]"
                style={{ colorScheme }}
            />}
        </div>
    )
}
