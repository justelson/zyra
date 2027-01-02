import { useMemo, useSyncExternalStore } from 'react'

// Picker presentation belongs to this device, never to the host catalog or a
// conversation. Store complete IDs so equal model names cannot cross providers.
const key = 'zyra:picker:hidden-models:v1'
function snapshot() {
    try { return localStorage.getItem(key) || '[]' } catch { return '[]' }
}
function subscribe(changed: () => void) {
    const storage = (event: StorageEvent) => { if (!event.key || event.key === key) changed() }
    window.addEventListener('storage', storage)
    window.addEventListener(key, changed)
    return () => { window.removeEventListener('storage', storage); window.removeEventListener(key, changed) }
}
function parse(raw: string): Set<string> {
    try {
        const ids: unknown = JSON.parse(raw)
        if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === 'string' && id.includes('/')))
    } catch { /* Malformed local presentation data must never hide the catalog. */ }
    return new Set()
}
export function useHiddenModels(): ReadonlySet<string> {
    const raw = useSyncExternalStore(subscribe, snapshot, () => '[]')
    return useMemo(() => parse(raw), [raw])
}
export function changeModelVisibility(id: string, visible: boolean) {
    const hidden = parse(snapshot())
    if (visible) hidden.delete(id)
    else hidden.add(id)
    localStorage.setItem(key, JSON.stringify([...hidden]))
    window.dispatchEvent(new Event(key))
}
