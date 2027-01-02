import { useCallback, useEffect, useRef, useState } from 'react'
import { CLAUDE_CODE_PROVIDER_ID, type ModelProviderConnection } from '@shared/onboarding/contracts'
import { isElectronRendererRuntime } from '@/lib/browser-file-url'
import { invalidateSettingsModels, loadSettingsModels } from '../settings-model-catalog-cache'

export function useModelProviderConnections() {
    const desktopHost = isElectronRendererRuntime()
    const [connections, setConnections] = useState<ModelProviderConnection[]>([])
    const [loading, setLoading] = useState(desktopHost)
    const [loaded, setLoaded] = useState(!desktopHost)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const requestId = useRef(0)
    const mounted = useRef(false)
    const load = useCallback(async () => {
        if (!desktopHost) return
        const id = ++requestId.current
        setLoading(true)
        setError('')
        try {
            const result = await window.devscope.onboarding.listModelProviders()
            if (!mounted.current || id !== requestId.current) return
            if (!result.success) throw new Error()
            setConnections(result.connections)
            setLoaded(true)
        } catch {
            if (mounted.current && id === requestId.current) setError('Could not refresh provider connections.')
        } finally {
            if (mounted.current && id === requestId.current) setLoading(false)
        }
    }, [desktopHost])
    useEffect(() => {
        mounted.current = true
        void load()
        return () => { mounted.current = false; requestId.current += 1 }
    }, [load])

    async function refreshCatalog() {
        invalidateSettingsModels()
        const [, models] = await Promise.all([load(), loadSettingsModels(true)])
        return models
    }
    async function refresh() {
        try { await refreshCatalog() }
        catch { if (mounted.current) setError('Could not refresh the model list.') }
    }
    async function connected(connection: ModelProviderConnection) {
        setBusy(true)
        setConnections(current => [...current.filter(item => item.provider !== connection.provider), connection])
        try { await refreshCatalog() }
        catch { if (mounted.current) setError('Provider connected, but its model list could not be refreshed.') }
        finally { if (mounted.current) setBusy(false) }
    }
    async function disconnect(provider: string) {
        if (busy) return false
        setBusy(true)
        setError('')
        let disconnected = false
        try {
            const result = await window.devscope.onboarding.disconnectModelProvider(provider)
            if (!result.success) throw new Error(result.error)
            disconnected = true
            setConnections(current => current.filter(item => item.provider !== provider))
            // Keep the unavailable ID until the user chooses a replacement. The
            // first remaining model can belong to a different billing account.
            await refreshCatalog()
        } catch (cause) {
            if (mounted.current) setError(disconnected ? 'Provider disconnected, but the model list could not be refreshed.'
                : provider !== CLAUDE_CODE_PROVIDER_ID && cause instanceof Error ? cause.message : 'Could not disconnect provider. Try again.')
        } finally { if (mounted.current) setBusy(false) }
        return disconnected
    }
    return { desktopHost, connections, loaded, loading, busy, error, load, refresh, connected, disconnect }
}
