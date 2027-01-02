const { contextBridge, ipcRenderer } = require('electron')
const { createBrowserViewAdapter } = require('../../src/preload/adapters/browser-view-adapter')
const { BROWSER_PREVIEW_SHORTCUT_CHANNEL } = require('../../src/shared/contracts/devscope-api')
function subscribe(channel) {
    return callback => {
        const listener = (_, value) => callback(value)
        ipcRenderer.on(channel, listener)
        return () => ipcRenderer.removeListener(channel, listener)
    }
}
contextBridge.exposeInMainWorld('fullscreenTest', {
    ...createBrowserViewAdapter(),
    focusTestOverlay: require('../../src/preload/adapters/native-overlay-adapter').createNativeOverlayAdapter(),
    onBrowserAdDetected: subscribe('fixture:ads'),
    onBrowserDownloadsChanged: subscribe('fixture:downloads'),
    onBrowserShortcut: subscribe(BROWSER_PREVIEW_SHORTCUT_CHANNEL),
    window: {
        setFullScreen: enabled => ipcRenderer.send('window:setFullScreen', enabled === true),
        onFullScreenChange: subscribe('window:fullscreen-changed'),
        isFullScreen: () => ipcRenderer.invoke('window:isFullScreen'),
        getRuntimeInfo: async () => ({platform: process.platform})
    }
})
