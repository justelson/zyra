import { useCallback, useLayoutEffect, useRef } from 'react'
import { addOverlayEventListener, getOverlayEventDocuments } from '@/components/ui/native-overlay-events'
import { hintsBlocked } from '@/lib/shortcut-hints'
import type { AssistantBrowserTabState } from './assistant-browser-workspace-state'

export function browserFocusBlocked() {
    return hintsBlocked(getOverlayEventDocuments())
}

function focusPage(tabId: string) {
    if (browserFocusBlocked()) return
    void window.devscope.browserView.command({ type: 'focus', tabId }).catch(() => undefined)
}

// Only a user action may request a handoff. A tab switch or first navigation
// needs the child's visible slot report first, never a load-complete callback.
export function useBrowserPageFocus(active: boolean, tab: AssistantBrowserTabState | undefined) {
    const pending = useRef<string | null>(null)
    const cancel = useCallback(() => { pending.current = null }, [])
    const ready = Boolean(tab?.url && tab.status !== 'error')
    const id = tab?.id
    useLayoutEffect(() => {
        if (!active) return
        const offPointer = addOverlayEventListener('pointerdown', cancel, true)
        const offKey = addOverlayEventListener('keydown', cancel, true)
        const offFocus = addOverlayEventListener('focusin', cancel, true)
        window.addEventListener('blur', cancel)
        return () => {
            cancel()
            offPointer(); offKey(); offFocus()
            window.removeEventListener('blur', cancel)
        }
    }, [active, cancel])
    useLayoutEffect(() => {
        if (!active || !id || pending.current !== id || tab?.status === 'error') return cancel()
        if (!ready) return
        cancel()
        focusPage(id)
    }, [active, cancel, id, ready, tab?.status])
    const request = useCallback((target: string, afterSlot = false) => {
        if (!active) return
        cancel()
        if (afterSlot) pending.current = target
        else focusPage(target)
    }, [active, cancel])
    return { request, cancel }
}
