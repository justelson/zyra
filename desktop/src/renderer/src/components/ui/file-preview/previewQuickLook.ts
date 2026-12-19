import type { KeyboardEvent } from 'react'
import type { DevScopeFileTreeNode } from '@shared/contracts/devscope-project-contracts'
import { getFileExtension } from '@/lib/utils'
import { resolvePreviewType } from './utils'

export function quickLookTarget(node: DevScopeFileTreeNode) {
    return node.type === 'file' ? resolvePreviewType(node.name, getFileExtension(node.name)) : null
}

// Keep the Explorer's order (including non-visible virtual rows), not a separate sort.
export function quickLookPosition(nodes: DevScopeFileTreeNode[], path: string) {
    const index = nodes.findIndex(node => node.path === path)
    const node = nodes[index]
    const target = node && quickLookTarget(node)
    if (!target) return null
    function sibling(step: -1 | 1) {
        for (let i = index + step; i >= 0 && i < nodes.length; i += step) {
            if (quickLookTarget(nodes[i])) return nodes[i].path
        }
        return null
    }
    return { node, target, previous: sibling(-1), next: sibling(1) }
}

export type QuickLookPosition = NonNullable<ReturnType<typeof quickLookPosition>>

export function handleQuickLookKey(
    event: KeyboardEvent<HTMLDialogElement>,
    position: QuickLookPosition,
    navigate: (path: string | null) => void,
    promote: () => void
) {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
    if (event.key === 'Escape' || event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        if (event.repeat) return
        if (event.key === 'Enter') promote()
        else navigate(null)
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault()
        const path = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? position.previous : position.next
        if (path) navigate(path)
    }
}
