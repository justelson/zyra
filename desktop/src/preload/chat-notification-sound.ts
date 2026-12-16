import { ipcRenderer } from 'electron'
import { CHAT_NOTIFICATION_SOUND_CHANNEL } from '../shared/preload-surfaces'

export function installChatNotificationSound(): void {
    let cue: HTMLAudioElement | undefined
    let lastPlayed = -Infinity
    ipcRenderer.on(CHAT_NOTIFICATION_SOUND_CHANNEL, () => {
        // Recheck focus after IPC and collapse bursts from simultaneous agents.
        const now = performance.now()
        if (document.hasFocus() || now - lastPlayed < 1000) return
        lastPlayed = now
        cue ??= new Audio(new URL('./pebble.wav', window.location.href).href)
        cue.currentTime = 0
        void cue.play().catch(error => console.warn('[Zyra] Could not play notification sound', error))
    })
}
