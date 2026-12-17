// Navigation can originate outside Resources (the inspector tab strip or a chat reference).
// Only a dirty editor registers, and only for the lifetime of its view.
type Leave = () => void
const guards = new Set<(leave: Leave) => void>()

export function guardVisualization(guard: (leave: Leave) => void) {
    guards.add(guard)
    return () => { guards.delete(guard) }
}

export function leaveVisualization(leave: Leave) {
    const guard = Array.from(guards).at(-1)
    if (guard) guard(leave)
    else leave()
}

export function hasUnsavedVisualization() { return guards.size > 0 }
