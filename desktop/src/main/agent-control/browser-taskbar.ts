import type { BrowserWindow } from 'electron'

type TaskbarWindow = Pick<BrowserWindow, 'isDestroyed' | 'isFocused' | 'flashFrame'>

// Windows can signal attention on the taskbar even when a foreground request
// was denied. Never show, restore, blur or change keyboard ownership to clear it.
export function browserTaskbarGuard(resolve: () => TaskbarWindow | null) {
    const queued = new WeakSet<TaskbarWindow>()
    return () => {
        const window = resolve()
        if (!window || window.isDestroyed() || window.isFocused() || queued.has(window)) return
        queued.add(window)
        setImmediate(() => {
            queued.delete(window)
            if (!window.isDestroyed() && !window.isFocused() && window === resolve()) window.flashFrame(false)
        })
    }
}
