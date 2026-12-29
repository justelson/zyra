import { useCallback, useEffect, useRef, useState } from 'react'
import type { DevScopeProjectGitOverviewItem } from '@shared/contracts/devscope-git-contracts'
import { pathKey } from './devscopePortfolioPaths'

const FRESH_MS = 30_000

export function usePortfolioGit(visiblePathsKey: string) {
    const [overview, setOverview] = useState<Record<string, DevScopeProjectGitOverviewItem>>({})
    const [checking, setChecking] = useState(false)
    const [version, setVersion] = useState(0)
    const fetched = useRef(new Map<string, number>())
    const invalidate = useCallback(() => {
        fetched.current.clear()
        setVersion(value => value + 1)
    }, [])

    useEffect(() => {
        let active = true
        let busy = false
        const hidden = () => document.visibilityState === 'hidden'
        const check = async () => {
            if (!active || busy || !visiblePathsKey || hidden()) return
            const now = Date.now()
            const pending = visiblePathsKey.split('\0').filter(path => now - (fetched.current.get(pathKey(path)) ?? 0) > FRESH_MS)
            if (!pending.length) return
            busy = true
            setChecking(true)
            try {
                for (let i = 0; i < pending.length && active && !hidden(); i += 4) {
                    const batch = pending.slice(i, i + 4)
                    const items = new Map<string, DevScopeProjectGitOverviewItem>()
                    let error = 'Could not check Git status'
                    try {
                        const result = await window.devscope.getProjectsGitOverview(batch)
                        if (result.success) {
                            for (const item of result.items) items.set(pathKey(item.path), item)
                        } else if (result.error) error = result.error
                    } catch (cause) { if (cause instanceof Error) error = cause.message }
                    if (!active) return
                    const next: Record<string, DevScopeProjectGitOverviewItem> = {}
                    for (const path of batch) {
                        const key = pathKey(path)
                        next[key] = items.get(key) ?? { path, error, isGitRepo: false, changedCount: 0, unpushedCount: 0, hasRemote: false }
                        if (!next[key].error) fetched.current.set(key, Date.now())
                    }
                    setOverview(current => ({ ...current, ...next }))
                }
            } finally {
                busy = false
                if (active) setChecking(false)
            }
        }
        setChecking(false)
        void check()
        window.addEventListener('focus', check)
        document.addEventListener('visibilitychange', check)
        return () => {
            active = false
            window.removeEventListener('focus', check)
            document.removeEventListener('visibilitychange', check)
        }
    }, [visiblePathsKey, version])
    return { overview, checking, invalidate }
}
