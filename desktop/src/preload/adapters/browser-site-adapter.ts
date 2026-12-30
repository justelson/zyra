import { ipcRenderer } from 'electron'
import { BROWSER_SITE_IPC as IPC, type BrowserSiteApi } from '../../shared/browser-site-access'

export function createBrowserSiteAdapter(): BrowserSiteApi {
    return {
        current: tabId => ipcRenderer.invoke(IPC.current, tabId),
        respond: reply => ipcRenderer.invoke(IPC.respond, reply),
        reset: (tabId, rule) => ipcRenderer.invoke(IPC.reset, tabId, rule),
        settings: reset => ipcRenderer.invoke(IPC.settings, reset),
        handoff: (tabId, epoch, pause) => ipcRenderer.invoke(IPC.handoff, tabId, epoch, pause),
        onChanged(callback) {
            const changed = () => callback()
            ipcRenderer.on(IPC.changed, changed)
            return () => ipcRenderer.removeListener(IPC.changed, changed)
        }
    }
}
