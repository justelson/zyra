import { useCallback, useEffect, useRef, useState } from 'react'

type Fullscreen = { browser: string | null; player: string | null }
const empty: Fullscreen = { browser: null, player: null }

// F11 and the page's Fullscreen API are independent. Leaving a video should
// uncover the browser in exactly the mode it was in when the video started.
export function useBrowserFullscreen(active: boolean, activeTabId: string) {
    const [state, setState] = useState(empty)
    const current = useRef(empty)
    const commit = useCallback((next: Fullscreen) => {
        if (next.browser === current.current.browser && next.player === current.current.player) return
        current.current = next
        setState(next)
    }, [])

    const handleFullscreenChange = useCallback((tabId: string, enabled: boolean) => {
        const state = current.current
        if (enabled) commit({ ...state, player: tabId })
        else if (state.player === tabId) commit({ ...state, player: null })
    }, [commit])

    const leaveFullscreen = useCallback((tabId: string) => {
        const state = current.current
        if (state.player !== tabId && state.browser !== tabId) return
        commit(empty)
        if (state.browser === tabId) window.devscope.window.setFullScreen(false)
        // The native guest releases its own player fullscreen on hide or close.
    }, [commit])

    const toggleFullscreen = useCallback((tabId: string) => {
        const enabling = current.current.browser !== tabId && current.current.player !== tabId
        commit(enabling ? { browser: tabId, player: null } : empty)
        window.devscope.window.setFullScreen(enabling)
        return enabling
    }, [commit])

    const escapeFullscreen = useCallback((tabId: string) => {
        if (current.current.player === tabId) {
            void window.devscope.browserView.command({ tabId, type: 'exit-player-fullscreen' }).catch(() => undefined)
        } else if (current.current.browser === tabId) leaveFullscreen(tabId)
    }, [leaveFullscreen])

    useEffect(() => {
        const tabId = current.current.browser ?? current.current.player
        if (tabId && (!active || activeTabId !== tabId)) leaveFullscreen(tabId)
    }, [active, activeTabId, leaveFullscreen])

    useEffect(() => window.devscope.window.onFullScreenChange?.(fullscreen => {
        if (!fullscreen) commit(empty)
    }), [commit])

    return {
        browserFullscreen: active && (state.player === activeTabId || state.browser === activeTabId),
        handleFullscreenChange, leaveFullscreen, toggleFullscreen, escapeFullscreen
    }
}
