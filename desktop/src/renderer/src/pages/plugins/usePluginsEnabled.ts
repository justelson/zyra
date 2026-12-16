import { useEffect, useState } from 'react'

const listeners = new Set<(enabled: boolean) => void>()

export function notifyPluginsEnabled(enabled: boolean) {
    for (const listener of listeners) listener(enabled)
}

/** Only show the beta entry after the host confirms opt-in. */
export function usePluginsEnabled() {
    const [enabled, setEnabled] = useState(false)
    useEffect(() => {
        let ignoreInitial = false
        const onChange = (value: boolean) => {
            ignoreInitial = true
            setEnabled(value)
        }
        listeners.add(onChange)
        void window.devscope?.assistant?.getPluginCatalog?.().then(result => {
            if (!ignoreInitial && result.success) setEnabled(result.catalog.pluginsEnabled === true && result.catalog.pluginsOptedIn !== false)
        }).catch(() => { /* Keep hidden if the plugin service is unavailable. */ })
        return () => { ignoreInitial = true; listeners.delete(onChange) }
    }, [])
    return enabled
}
