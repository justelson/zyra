import { randomUUID } from 'node:crypto'
import { app, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { localBrowserDisplayName } from './browser-profile-store'
import { BROWSER_EXTENSIONS_IPC, type ExtensionPrompt } from '../shared/browser-extensions'
import { ownerBrowserScope } from './browser-profile-scope'

const prompts = new WeakMap<WebContents, { request: string; settle(approve: boolean): void }>()

export function localExtensionOwner(owner: BrowserWindow) {
    if (owner.isDestroyed() || owner.webContents.isDestroyed() || !owner.isVisible() || owner.isMinimized() || !owner.isFocused()) return false
    const scope = ownerBrowserScope(owner.webContents.id)
    return !scope || (scope.mode === 'normal' && !scope.profileId)
}

export function promptExtension(owner: BrowserWindow, data: Omit<ExtensionPrompt, 'request'>, valid: () => boolean) {
    if (!localExtensionOwner(owner) || !valid()) return Promise.resolve(false)
    const sender = owner.webContents
    if (prompts.has(sender)) return Promise.resolve(false)
    const request = randomUUID()
    return new Promise<boolean>(resolve => {
        const current = () => {
            try { return localExtensionOwner(owner) && valid() } catch { return false }
        }
        const cancel = () => settle(false)
        const timeout = setTimeout(cancel, 120_000)
        const watch = setInterval(() => { if (!current()) cancel() }, 200)
        function settle(approve: boolean) {
            if (prompts.get(sender)?.request !== request) return
            prompts.delete(sender)
            clearTimeout(timeout)
            clearInterval(watch)
            sender.off('destroyed', cancel).off('render-process-gone', cancel).off('did-start-navigation', cancel)
            owner.off('blur', cancel).off('hide', cancel).off('minimize', cancel)
            resolve(approve && !!data.extension && current())
            try { if (!sender.isDestroyed()) sender.send(BROWSER_EXTENSIONS_IPC.review, { request, tabId: data.tabId, closed: true }) } catch { /* Owner exited. */ }
        }
        prompts.set(sender, { request, settle })
        sender.once('destroyed', cancel).once('render-process-gone', cancel).once('did-start-navigation', cancel)
        owner.once('blur', cancel).once('hide', cancel).once('minimize', cancel)
        void localBrowserDisplayName(app.getPath('userData')).then(profileName => {
            if (prompts.get(sender)?.request !== request) return
            if (!current()) return cancel()
            sender.send(BROWSER_EXTENSIONS_IPC.review, { ...data, request, profileName })
        }).catch(cancel)
    })
}

export function replyExtension(event: IpcMainInvokeEvent, request: string, approve: boolean) {
    const pending = prompts.get(event.sender)
    if (!pending || pending.request !== request || event.senderFrame !== event.sender.mainFrame) return { success: false }
    pending.settle(approve)
    return { success: true }
}
