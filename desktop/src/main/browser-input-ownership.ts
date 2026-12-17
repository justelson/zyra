import type { BrowserWindow, WebContents } from 'electron'

// CDP input passes through the same Electron events as real mouse and key input.
// Track it per guest, including cleanup events after an aborted action.
const injecting = new WeakMap<WebContents, number>()

export async function dispatchPageInput<T>(guest: WebContents, send: () => Promise<T>): Promise<T> {
    injecting.set(guest, (injecting.get(guest) || 0) + 1)
    try { return await send() }
    finally {
        const depth = (injecting.get(guest) || 1) - 1
        if (depth) injecting.set(guest, depth)
        else injecting.delete(guest)
    }
}

export function mayActivateBrowserShell(owner: BrowserWindow, guest: WebContents): boolean {
    return !injecting.has(guest) && !owner.isDestroyed() && owner.isFocused() && owner.isVisible() && !owner.isMinimized()
}
