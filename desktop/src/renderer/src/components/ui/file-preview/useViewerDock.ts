import { useLayoutEffect, useRef, type RefObject } from 'react'

// A stable portal keeps the same editor, selection, media and scroll surface alive
// in the Files pane and in focus mode. Observe just the pane, not the file content.
export function useViewerDock(anchor: RefObject<HTMLElement | null> | undefined, expanded: boolean) {
    const frame = useRef<HTMLDivElement>(null)
    const previousFocus = useRef(expanded)
    useLayoutEffect(() => {
        const host = anchor?.current
        const node = frame.current
        if (!host || !node || host.contains(node)) return
        const origin = host.ownerDocument.activeElement as HTMLElement | null
        const wasInert = host.inert
        host.inert = true
        node.focus({ preventScroll: true })
        return () => {
            host.inert = wasInert
            if (origin?.isConnected && host.contains(origin) && (node.contains(node.ownerDocument.activeElement) || node.ownerDocument.activeElement === node.ownerDocument.body)) {
                origin.focus({ preventScroll: true })
            }
        }
    }, [anchor])
    useLayoutEffect(() => {
        const host = anchor?.current
        const node = frame.current
        if (!host || !node) return
        const changed = previousFocus.current !== expanded
        previousFocus.current = expanded
        const sync = () => {
            const rect = host.getBoundingClientRect()
            node.style.setProperty('--viewer-x', `${rect.left}px`)
            node.style.setProperty('--viewer-y', `${rect.top}px`)
            node.style.setProperty('--viewer-width', `${rect.width}px`)
            node.style.setProperty('--viewer-height', `${rect.height}px`)
        }
        sync()
        let transition: Animation | undefined
        if (changed && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            const pane = host.getBoundingClientRect()
            const fullscreen = { left: '0px', top: '34px', width: '100vw', height: 'calc(100vh - 34px)' }
            const dock = { left: `${pane.left}px`, top: `${pane.top}px`, width: `${pane.width}px`, height: `${pane.height}px` }
            // Interpolate the frame, not its scale: text stays sharp and the right edge stays anchored.
            transition = node.animate(expanded ? [dock, fullscreen] : [fullscreen, dock], {
                duration: 220, easing: 'cubic-bezier(0.22,1,0.36,1)'
            })
        }
        if (expanded) return () => transition?.cancel()
        let pending = 0
        const scheduleSync = () => {
            cancelAnimationFrame(pending)
            pending = requestAnimationFrame(sync)
        }
        const resize = new ResizeObserver(scheduleSync)
        resize.observe(host)
        // Adjacent panes can also move the anchor without changing its size.
        if (host.parentElement) resize.observe(host.parentElement)
        window.addEventListener('resize', sync)
        document.addEventListener('transitionend', sync)
        return () => {
            transition?.cancel()
            cancelAnimationFrame(pending)
            resize.disconnect()
            window.removeEventListener('resize', sync)
            document.removeEventListener('transitionend', sync)
        }
    }, [anchor, expanded])
    return frame
}
