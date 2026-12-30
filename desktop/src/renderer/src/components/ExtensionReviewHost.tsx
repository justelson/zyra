import { useEffect, useRef, useState } from 'react'
import type { ExtensionPrompt } from '@shared/browser-extensions'
import { AnchoredNativeOverlay } from './ui/AnchoredNativeOverlay'
import { addOverlayEventListener } from './ui/native-overlay-events'
import { ExtensionReview } from './ExtensionReview'

export function ExtensionReviewHost({ tabId }: { tabId?: string }) {
    const [prompt, setPrompt] = useState<ExtensionPrompt>()
    const request = useRef<string | undefined>(undefined)
    function respond(approved: boolean) {
        const token = request.current
        if (!token) return
        request.current = undefined
        const api = window.devscope
        void (approved ? api.approveBrowserExtensionFromWebStore(token) : api.discardBrowserExtensionFromWebStore(token)).catch(() => undefined)
    }
    useEffect(() => {
        const unsubscribe = window.devscope.onBrowserExtensionReview(event => {
            if (event.tabId !== tabId) return
            if (event.closed) {
                if (request.current === event.request) request.current = undefined
                setPrompt(previous => previous?.request === event.request ? undefined : previous)
            } else {
                request.current = event.request
                setPrompt(event)
            }
        })
        const removeEscape = addOverlayEventListener('keydown', event => {
            if (request.current && event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                respond(false)
            }
        }, true)
        return () => { removeEscape(); unsubscribe(); respond(false) }
    }, [tabId])
    if (!prompt) return null
    return <AnchoredNativeOverlay focusOnPresent><ExtensionReview key={prompt.request} prompt={prompt} respond={respond} /></AnchoredNativeOverlay>
}
