import { contextBridge, ipcRenderer } from 'electron'
import { installKeybindingBridge } from './keybindings'
import { createBrowserPopupAdapter } from './adapters/browser-popup-adapter'
import { createBrowserSiteAdapter } from './adapters/browser-site-adapter'
import { createNativeOverlayAdapter } from './adapters/native-overlay-adapter'
import { createWindowAdapter } from './adapters/window-adapter'
import {
    DEVICE_PREFERENCES_IPC,
    type DevicePreferencesChangedEvent
} from '../shared/preferences/contracts'

const unavailable = () => Promise.resolve({
    success: false as const,
    error: 'This operation is unavailable in a Browser popup window.'
})

export function installBrowserPopupPreload(): void {
    installKeybindingBridge()
    // Popup chrome is trusted local UI, but it receives only window controls,
    // popup navigation, site prompts, overlay presentation, downloads and read-only appearance. The remote website
    // runs in a separate sandboxed WebContentsView with no preload at all.
    contextBridge.exposeInMainWorld('devscope', {
        ...createWindowAdapter(),
        ...createNativeOverlayAdapter(),
        browserSite: createBrowserSiteAdapter(),
        browserPopup: createBrowserPopupAdapter(),
        preferences: {
            get: () => ipcRenderer.invoke(DEVICE_PREFERENCES_IPC.get, { surface: 'desktop' }),
            update: unavailable,
            onChanged: (callback: (event: DevicePreferencesChangedEvent) => void) => {
                const listener = (_event: Electron.IpcRendererEvent, payload: DevicePreferencesChangedEvent) => callback(payload)
                ipcRenderer.on(DEVICE_PREFERENCES_IPC.changed, listener)
                return () => ipcRenderer.removeListener(DEVICE_PREFERENCES_IPC.changed, listener)
            }
        },
        secrets: {
            updateHostedAiKeys: unavailable,
            migrateLegacyHostedAiKeys: unavailable,
            updateBrowserIntegrationSecrets: unavailable
        }
    })
}
