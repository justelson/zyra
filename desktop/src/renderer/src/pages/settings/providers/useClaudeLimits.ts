import { useCallback, useEffect, useRef, useState } from 'react'
import { CLAUDE_CODE_PROVIDER_ID, type ModelProviderConnection } from '@shared/onboarding/contracts'

export function useClaudeLimits() {
    const supported = typeof window !== 'undefined' && typeof window.devscope?.onboarding?.listModelProviders === 'function'
    const [connection, setConnection] = useState<ModelProviderConnection | null>(null)
    const [refreshing, setRefreshing] = useState(supported)
    const [failed, setFailed] = useState(false)
    const generation = useRef(0)
    const refresh = useCallback(async () => {
        if (!supported) return
        const request = ++generation.current
        setRefreshing(true)
        try {
            const result = await window.devscope.onboarding.listModelProviders()
            if (request !== generation.current) return
            if (!result.success) {
                setFailed(true)
                return
            }
            setConnection(result.connections.find(item => item.provider === CLAUDE_CODE_PROVIDER_ID) ?? null)
            setFailed(false)
        } catch {
            if (request === generation.current) setFailed(true)
        } finally {
            if (request === generation.current) setRefreshing(false)
        }
    }, [supported])
    useEffect(() => {
        void refresh()
        return () => { ++generation.current }
    }, [refresh])
    return { connection, refreshing, failed, refresh }
}
