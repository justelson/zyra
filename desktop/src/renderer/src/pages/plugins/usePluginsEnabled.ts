import { useSyncExternalStore } from 'react'
import type { AssistantPluginCatalog } from '@shared/assistant/contracts'

// Older hosts only return pluginsEnabled. New hosts distinguish legacy installs from opt-in.
export function isPluginOptInEnabled(catalog: AssistantPluginCatalog | null) {
    return catalog?.pluginsEnabled === true && catalog.pluginsOptedIn !== false
}

const listeners = new Set<() => void>()
let enabled: boolean | null = null

export function notifyPluginsEnabled(value: boolean) {
    if (enabled === value) return
    enabled = value
    for (const listener of listeners) listener()
}

async function readInitialOptIn() {
    let value = false
    try {
        const result = await window.devscope?.assistant?.getPluginCatalog?.()
        if (result?.success) value = isPluginOptInEnabled(result.catalog)
    } catch { /* Keep hidden if the plugin service is unavailable. */ }
    // A more recent catalog load or a successful toggle wins over this initial request.
    if (enabled === null) notifyPluginsEnabled(value)
}

function subscribe(listener: () => void) {
    listeners.add(listener)
    if (listeners.size === 1 && enabled === null) void readInitialOptIn()
    return () => { listeners.delete(listener) }
}

/** null while resolving a cold deep link; all navigation stays hidden until confirmed. */
export function usePluginOptIn() {
    return useSyncExternalStore(subscribe, () => enabled, () => null)
}

export function usePluginsEnabled() {
    return usePluginOptIn() === true
}
