import { localExtensionOwner, promptExtension, replyExtension } from '../../browser-extension-prompt'
import { app, BrowserWindow, screen, type IpcMainInvokeEvent, type Session } from 'electron'
import { localBrowserDisplayName } from '../../browser-profile-store'
import { getBrowserExtensionManager } from '../../browser-extension-manager'

function ownerWindow(event: IpcMainInvokeEvent): BrowserWindow {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.isDestroyed()) throw new Error('The Zyra settings window is unavailable.')
    return window
}

export async function handleListBrowserExtensions(_event: IpcMainInvokeEvent) {
    try { return { success: true as const, extensions: await getBrowserExtensionManager().list() } }
    catch (error) { return { success: false as const, error: error instanceof Error ? error.message : 'Could not list Browser extensions.' } }
}

// Only trusted window UI needs the display name. Keep the agent list free of profile metadata.
export async function listBrowserExtensionsForWindow(event: IpcMainInvokeEvent, allowed: () => boolean) {
    const denied = { success: false as const, error: 'Open an active tab in the default Browser profile to use extensions.' }
    if (!allowed()) return denied
    const [result, profileName] = await Promise.all([handleListBrowserExtensions(event), localBrowserDisplayName(app.getPath('userData'))])
    if (!allowed()) return denied
    return result.success ? { ...result, profileName } : result
}

async function reviewInstall(event: IpcMainInvokeEvent, input?: { urlOrId?: string }) {
    const sender = event.sender
    const frame = event.senderFrame
    let cancelled = false
    const cancel = () => { cancelled = true }
    sender.once('did-start-navigation', cancel).once('render-process-gone', cancel)
    try {
        const owner = ownerWindow(event)
        const valid = () => !cancelled && localExtensionOwner(owner) && frame === sender.mainFrame
        if (!valid()) throw new Error('Open Extensions in Zyra Settings to review this installation.')
        const manager = getBrowserExtensionManager()
        const review = input ? await manager.inspectWebStore(input.urlOrId || '') : await manager.chooseAndInstall(owner)
        const token = review.reviewId!
        try {
            if (!await promptExtension(owner, { extension: review }, valid)) throw new Error('Extension installation cancelled.')
            return { success: true as const, extension: await manager.approveWebStore(token, valid) }
        } finally { await manager.discardWebStore(token) }
    } catch (error) {
        return { success: false as const, error: error instanceof Error ? error.message : 'Could not install the Browser extension.' }
    } finally { sender.off('did-start-navigation', cancel).off('render-process-gone', cancel) }
}

export const handleInstallBrowserExtension = (event: IpcMainInvokeEvent) => reviewInstall(event)
export const handleInspectBrowserExtensionFromWebStore = (event: IpcMainInvokeEvent, input: { urlOrId?: string }) =>
    reviewInstall(event, { urlOrId: typeof input?.urlOrId === 'string' ? input.urlOrId : '' })
export const handleApproveBrowserExtensionFromWebStore = (event: IpcMainInvokeEvent, request: string) => replyExtension(event, request, true)
export const handleDiscardBrowserExtensionFromWebStore = (event: IpcMainInvokeEvent, request: string) => replyExtension(event, request, false)

export async function handleSetBrowserExtensionEnabled(_event: IpcMainInvokeEvent, input: { id?: string; enabled?: boolean }) {
    try {
        if (typeof input?.id !== 'string' || typeof input?.enabled !== 'boolean') throw new Error('Invalid Browser extension selection.')
        return { success: true as const, extension: await getBrowserExtensionManager().setEnabled(input.id, input.enabled) }
    } catch (error) { return { success: false as const, error: error instanceof Error ? error.message : 'Could not update the Browser extension.' } }
}

export async function handleRemoveBrowserExtension(_event: IpcMainInvokeEvent, id: string) {
    try {
        if (typeof id !== 'string' || !id) throw new Error('Invalid Browser extension selection.')
        await getBrowserExtensionManager().remove(id)
        return { success: true as const, removed: true }
    } catch (error) { return { success: false as const, error: error instanceof Error ? error.message : 'Could not remove the Browser extension.' } }
}

export async function handleReloadBrowserExtension(_event: IpcMainInvokeEvent, id: string) {
    try {
        if (typeof id !== 'string' || !id) throw new Error('Invalid Browser extension selection.')
        return { success: true as const, extension: await getBrowserExtensionManager().reload(id) }
    } catch (error) { return { success: false as const, error: error instanceof Error ? error.message : 'Could not reload the Browser extension.' } }
}

export async function prepareBrowserExtensionPopup(owner: BrowserWindow, action: { url: URL; session: Session }): Promise<BrowserWindow> {
    const bounds = owner.getContentBounds()
    const work = screen.getDisplayMatching(bounds).workArea
    const right = Math.max(work.x + 1, Math.min(bounds.x + bounds.width, work.x + work.width))
    const top = Math.max(work.y, Math.min(bounds.y + 64, work.y + work.height - Math.min(120, work.height)))
    const maxWidth = Math.min(800, bounds.width, right - work.x)
    const maxHeight = Math.min(600, work.y + work.height - top)
    const fit = ({ width, height }: Electron.Size): Electron.Rectangle => {
        const w = Math.max(1, Math.min(maxWidth, Math.ceil(width)))
        const h = Math.max(1, Math.min(maxHeight, Math.ceil(height)))
        return { x: right - w, y: top, width: w, height: h }
    }
    const popup = new BrowserWindow({
        parent: owner, ...fit({ width: 380, height: 510 }),
        show: false, frame: false, skipTaskbar: true, fullscreenable: false, resizable: false,
        webPreferences: { session: action.session, sandbox: true, contextIsolation: true, nodeIntegration: false, enablePreferredSizeMode: true, backgroundThrottling: true }
    })
    try {
        popup.webContents.on('preferred-size-changed', (_event, size) => {
            if (!popup.isDestroyed() && size.width > 0 && size.height > 0) popup.setBounds(fit(size))
        })
        popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        const restrictNavigation = (e: Electron.Event, target: string) => {
            const url = URL.parse(target)
            if (!url || url.protocol !== action.url.protocol || url.host !== action.url.host) e.preventDefault()
        }
        popup.webContents.on('will-navigate', restrictNavigation)
        popup.webContents.on('will-redirect', restrictNavigation)
        await popup.loadURL(action.url.href)
        await popup.webContents.insertCSS('html { scrollbar-width: thin; }')
        return popup
    } catch (error) {
        if (!popup.isDestroyed()) popup.destroy()
        throw error
    }
}

export async function handleOpenBrowserExtensionPopup(event: IpcMainInvokeEvent, id: string, valid: () => boolean) {
    try {
        const owner = ownerWindow(event)
        if (!valid()) throw new Error('Open an active tab in the default Browser profile to use extensions.')
        const action = getBrowserExtensionManager().actionPopup(id)
        if (!action) throw new Error('This extension has no available popup.')
        const popup = await prepareBrowserExtensionPopup(owner, action)
        if (!valid() || getBrowserExtensionManager().actionPopup(id)?.url.href !== action.url.href) {
            if (!popup.isDestroyed()) popup.destroy()
            throw new Error('This extension is no longer available on the active tab.')
        }
        popup.once('blur', () => { if (!popup.isDestroyed()) popup.close() })
        popup.show()
        return { success: true as const }
    } catch (error) {
        return { success: false as const, error: error instanceof Error ? error.message : 'Could not open the extension popup.' }
    }
}
