import { ipcRenderer } from 'electron'
import {
    BROWSER_VIEW_IPC,
    type BrowserViewApi,
    type BrowserDraftTarget,
    type BrowserTabDraft,
    type BrowserViewCommand,
    type BrowserViewEnsureInput,
    type BrowserViewEvent,
    type BrowserViewSlotInput
} from '../../shared/browser-view'

export function createBrowserViewAdapter(): { browserView: BrowserViewApi } {
    return {
        browserView: {
            ensure: (input: BrowserViewEnsureInput) => ipcRenderer.invoke(BROWSER_VIEW_IPC.ensure, input),
            command: (command: BrowserViewCommand) => ipcRenderer.invoke(BROWSER_VIEW_IPC.command, command),
            close: (tabId: string) => ipcRenderer.invoke(BROWSER_VIEW_IPC.close, tabId),
            release: (tabId: string) => ipcRenderer.send(BROWSER_VIEW_IPC.release, tabId),
            reportSlot: (input: BrowserViewSlotInput) => ipcRenderer.send(BROWSER_VIEW_IPC.reportSlot, input),
            refreshTheme: () => ipcRenderer.send(BROWSER_VIEW_IPC.refreshTheme),
            onDraftMove: (read, receive) => {
                const collect = (_: Electron.IpcRendererEvent, token: string, target: BrowserDraftTarget) => {
                    const draft = read(target)
                    if (draft !== undefined) ipcRenderer.send(BROWSER_VIEW_IPC.replyDraft, target.tabId, token, draft)
                }
                const accept = (_: Electron.IpcRendererEvent, target: BrowserDraftTarget, draft: BrowserTabDraft) => receive(target, draft)
                ipcRenderer.on(BROWSER_VIEW_IPC.readDraft, collect)
                ipcRenderer.on(BROWSER_VIEW_IPC.moveDraft, accept)
                return () => {
                    ipcRenderer.off(BROWSER_VIEW_IPC.readDraft, collect)
                    ipcRenderer.off(BROWSER_VIEW_IPC.moveDraft, accept)
                }
            },
            onEvent: (callback: (event: BrowserViewEvent) => void) => {
                const listener = (_event: Electron.IpcRendererEvent, browserEvent: BrowserViewEvent) => callback(browserEvent)
                ipcRenderer.on(BROWSER_VIEW_IPC.event, listener)
                return () => ipcRenderer.removeListener(BROWSER_VIEW_IPC.event, listener)
            }
        }
    }
}
