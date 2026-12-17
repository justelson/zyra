// Absolute drawers overlap the composer by their negative bottom margin.
// Reserve only their visible height above it, without moving the dock itself.
function workShelfRef(property: string) {
    return (node: HTMLDivElement | null) => {
        const pane = node?.closest<HTMLElement>('[data-composer-pane]')
        if (!node || !pane || typeof ResizeObserver === 'undefined') return
        const overlap = parseFloat(getComputedStyle(node).marginBottom) || 0
        const observer = new ResizeObserver(([entry]) => {
            pane.style.setProperty(property, `${Math.max(0, entry.contentRect.height + overlap)}px`)
        })
        observer.observe(node)
        return () => {
            observer.disconnect()
            pane.style.removeProperty(property)
        }
    }
}

export const attentionShelfRef = workShelfRef('--work-attention')
export const inactivityShelfRef = workShelfRef('--work-inactivity')
