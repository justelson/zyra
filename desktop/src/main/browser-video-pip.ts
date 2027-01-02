import { session, type WebContents } from 'electron'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Maximize2, PictureInPicture2 } from 'lucide-react'
import { installVideoPip } from './browser-video-pip-page'

const VIDEO_PIP_WORLD = 993
const icons = [PictureInPicture2, Maximize2].map(icon =>
    renderToStaticMarkup(createElement(icon, { size: 18, strokeWidth: 2, 'aria-hidden': true })))
const install = `(${installVideoPip.toString()})(${JSON.stringify(icons)})`

/** Only managed Browser page views opt in. No session preload, page messages or gesture elevation. */
export function bindBrowserVideoPip(page: WebContents, interactive: () => boolean): () => void {
    if (page.session === session.defaultSession) return () => {}
    let installed = false
    const sync = () => {
        if (page.isDestroyed() || !/^https?:\/\//i.test(page.getURL())) return
        const active = interactive()
        if (installed === active) return
        installed = active
        const code = active ? install : 'globalThis.__zyraVideoPip?.dispose()'
        // A navigation or close can destroy the target world before execution.
        void page.executeJavaScriptInIsolatedWorld(VIDEO_PIP_WORLD, [{ code }], false).catch(() => {})
    }
    page.on('dom-ready', () => { installed = false; sync() })
    return sync
}
