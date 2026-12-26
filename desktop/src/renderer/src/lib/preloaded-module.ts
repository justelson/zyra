import { useEffect, useState } from 'react'

// A dynamic import always resolves asynchronously, even after a successful
// preload. Reusing its value lets a ready route skip the Suspense retry delay.
export function createPreloadedModule<T extends object>(load: () => Promise<T>) {
    let loaded: T | undefined
    let request: Promise<T> | undefined
    function preload() {
        return request ??= load().then(module => {
            loaded = module
            return module
        }, error => {
            request = undefined // A failed speculative preload must be retryable on navigation.
            throw error
        })
    }

    function useModule() {
        const [result, setResult] = useState<{ module: T } | { error: unknown } | null>(
            () => loaded ? { module: loaded } : null
        )
        useEffect(() => {
            if (result) return
            let mounted = true
            void preload().then(
                module => { if (mounted) setResult({ module }) },
                error => { if (mounted) setResult({ error }) }
            )
            return () => { mounted = false }
        }, [result])
        if (result && 'error' in result) throw result.error
        return result?.module
    }

    return { preload, useModule }
}
