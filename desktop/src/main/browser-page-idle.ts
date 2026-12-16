import { freemem, totalmem } from 'node:os'
import type { WebContents } from 'electron'

type IdlePage = {
    timer?: NodeJS.Timeout
    transition?: Promise<void>
    suspended: boolean
}

const pages = new WeakMap<WebContents, IdlePage>()
const graceMs = 5 * 60_000

// Do not discard pages, serialize their DOM, reload them, or suspend forms,
// controlled sessions, script-driven applications, audio or recording.
function canPause(page: WebContents): boolean {
    return !page.isDestroyed() && page.backgroundThrottling && !page.isLoading()
        && !page.isCurrentlyAudible() && !page.isBeingCaptured() && !page.isDevToolsOpened()
        && !page.debugger.isAttached() && /^https?:/.test(page.getURL())
}

async function transition(page: WebContents, state: 'active' | 'frozen'): Promise<void> {
    const channel = page.debugger
    const owned = !channel.isAttached()
    if (owned) channel.attach('1.3')
    try {
        await channel.sendCommand('Page.setWebLifecycleState', { state })
    } finally {
        if (owned && !page.isDestroyed() && channel.isAttached()) channel.detach()
    }
}

export function observeHiddenPage(page: WebContents, delay = graceMs,
    underPressure = () => freemem() < Math.min(totalmem() * 0.1, 1536 * 1024 * 1024)): void {
    if (pages.has(page) || page.isDestroyed()) return
    const idle: IdlePage = { suspended:false }
    pages.set(page, idle)
    const schedule = () => {
        idle.timer = setTimeout(() => {
            if (page.isDestroyed() || pages.get(page) !== idle) return
            if (!underPressure()) { schedule(); return }
            void pause().catch(() => { /* Optional Chromium capability. Keep native throttling. */ })
        }, delay)
        idle.timer.unref()
    }
    const pause = async () => {
        if (!canPause(page)) return
        const url = page.getURL()
        const passive = await page.executeJavaScriptInIsolatedWorld(999, [{ code:
            'document.hidden && document.readyState === "complete" && document.designMode !== "on" && !document.querySelector("script,form,input,textarea,select,[contenteditable],[role=textbox],iframe,frame,object,embed,video,audio,canvas")'
        }])
        if (!passive || pages.get(page) !== idle || !canPause(page) || page.getURL() !== url) return
        idle.transition = transition(page, 'frozen').then(() => { idle.suspended = true })
        await idle.transition
    }
    schedule()
}

export async function wakeBrowserPage(page: WebContents): Promise<void> {
    const idle = pages.get(page)
    if (!idle) return
    clearTimeout(idle.timer)
    if (!idle.transition) { pages.delete(page); return }
    if (!idle.suspended) await idle.transition.catch(() => {})
    if (pages.get(page) !== idle) return
    if (idle.suspended && !page.isDestroyed()) {
        idle.suspended = false
        idle.transition = transition(page, 'active').catch(() => { idle.suspended = true })
        await idle.transition
    }
    if (!idle.suspended && pages.get(page) === idle) pages.delete(page)
}
