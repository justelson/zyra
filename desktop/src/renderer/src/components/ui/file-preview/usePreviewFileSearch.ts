import { useEffect, useMemo, useRef, useState } from 'react'
import type { DevScopeFileTreeNode } from '@shared/contracts/devscope-project-contracts'
import { captureProductEvent } from '@/lib/product-analytics'
import {
    createPreviewIndexSearch, normalizeSearchPath, previewSearchRoots, rankPreviewSearch,
    type PreviewFileSearchEntry, type PreviewSearchRoot
} from './previewFileSearchRank'

export { searchLoadedPreviewTree, type PreviewFileSearchEntry } from './previewFileSearchRank'

export function usePreviewFileSearch({
    projectPath,
    scopePath,
    query,
    loadedTree,
    showHidden,
    searchRoots,
    priorityPaths,
    limit = 120
}: {
    projectPath: string
    scopePath: string
    query: string
    loadedTree: DevScopeFileTreeNode[]
    showHidden: boolean
    searchRoots?: readonly PreviewSearchRoot[]
    priorityPaths?: readonly string[]
    limit?: number
}) {
    const normalizedQuery = query.trim().toLowerCase()
    // Equal inline arrays must not restart the debounce after state updates.
    const rootsKey = normalizedQuery && searchRoots ? JSON.stringify(searchRoots) : undefined
    const request = useMemo(() => {
        const normalizedProjectPath = normalizeSearchPath(projectPath)
        const normalizedScopePath = normalizeSearchPath(scopePath || projectPath)
        if (!normalizedQuery || !normalizedProjectPath || !normalizedScopePath) return null
        const roots = previewSearchRoots(rootsKey ? JSON.parse(rootsKey) : [{ path: normalizedScopePath, label: '' }])
        if (!roots.length || limit <= 0) return null
        return {
            roots, query: normalizedQuery, showHidden, limit, loadedTree,
            projectPath: rootsKey ? undefined : normalizedProjectPath
        }
    }, [limit, loadedTree, normalizedQuery, projectPath, rootsKey, scopePath, showHidden])
    const [searchIndex] = useState(createPreviewIndexSearch)
    const [reply, setReply] = useState<{
        request: typeof request; indexed?: PreviewFileSearchEntry[]; error: string | null
    } | null>(null)
    const capturedQueryRef = useRef('')

    useEffect(() => {
        if (!request) {
            setReply(null)
            return
        }
        let current = true
        const timer = window.setTimeout(() => {
            void searchIndex(request.roots, async (scopePath) => {
                const result = await window.devscope.searchIndexedPaths({
                    scopePath,
                    term: normalizedQuery,
                    limit,
                    includeFiles: true,
                    includeDirectories: true,
                    includeAncestors: false,
                    showHidden
                })
                if (!result.success) throw new Error(result.error || 'File search failed.')
                return result.entries || []
            }, () => current).then(result => {
                if (current && result) setReply({ request, ...result })
            })
        }, 180)
        return () => {
            current = false
            window.clearTimeout(timer)
        }
    }, [request, searchIndex, normalizedQuery, limit, showHidden])

    // Never render a previous project's results, even before effect cleanup runs.
    const activeReply = reply?.request === request ? reply : null
    const searching = Boolean(request && !activeReply)
    const error = activeReply?.error ?? null
    const entries = useMemo(() => request ? rankPreviewSearch({
        ...request, priorityPaths, indexed: activeReply?.indexed
    }) : [], [request, priorityPaths, activeReply])

    useEffect(() => {
        if (!normalizedQuery) {
            capturedQueryRef.current = ''
            return
        }
        if (searching || capturedQueryRef.current === normalizedQuery) return
        const timer = window.setTimeout(() => {
            capturedQueryRef.current = normalizedQuery
            captureProductEvent({
                event: 'zyra_v1_files',
                properties: {
                    action: 'search',
                    outcome: error ? 'failed' : 'completed',
                    result_count: entries.length,
                    ...(error ? { error_code: 'unknown' } : {})
                }
            })
        }, 750)
        return () => window.clearTimeout(timer)
    }, [entries.length, error, normalizedQuery, searching])

    return { entries, searching, error }
}
