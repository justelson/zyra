import { startTransition, useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import type { DevScopeFileTreeNode } from '@shared/contracts/devscope-project-contracts'
import { mergeDirectoryChildren, preserveLoadedDirectoryChildren } from '@/lib/filesystem/fileTreeMutations'
import {
    getCachedPreviewFolderTree,
    getCachedPreviewFolderTreeStatus,
    getOrCreatePreviewFolderTreeRequest,
    invalidateCachedPreviewFolderTreeRoot
} from '@/lib/projectViewCache'

function normalizePathKey(pathValue: string): string {
    const normalized = String(pathValue || '').replace(/\\/g, '/')
    return /^[a-z]:\//i.test(normalized) || normalized.startsWith('//')
        ? normalized.toLowerCase()
        : normalized
}

export function getPreviewNavigatorFolderPath(pathValue: string, directoryTarget = false): string {
    if (directoryTarget) {
        if (/^(?:[a-z]:)?[\\/]$/i.test(pathValue)) return pathValue
        return String(pathValue || '').replace(/[\\/]+$/, '')
    }
    const normalized = String(pathValue || '').replace(/\\/g, '/')
    const lastSlashIndex = normalized.lastIndexOf('/')
    if (lastSlashIndex === 0) return '/'
    if (lastSlashIndex === 2 && /^[a-z]:\//i.test(normalized)) return normalized.slice(0, 3)
    if (lastSlashIndex < 0) return normalized
    return normalized.slice(0, lastSlashIndex)
}

function collectAncestorDirectoryPaths(rootPath: string, folderPath: string): string[] {
    const normalizedRoot = String(rootPath || '').replace(/\\/g, '/').replace(/\/+$/, '')
    const normalizedFolder = String(folderPath || '').replace(/\\/g, '/').replace(/\/+$/, '')
    const rootKey = normalizePathKey(rootPath).replace(/\/+$/, '')
    const folderKey = normalizePathKey(normalizedFolder)
    if (!rootPath || !folderKey.startsWith(`${rootKey}/`)) return []

    const paths: string[] = []
    const relativeSegments = normalizedFolder.slice(normalizedRoot.length + 1).split('/').filter(Boolean)
    let currentPath = normalizedRoot
    for (const segment of relativeSegments) {
        currentPath = `${currentPath}/${segment}`
        paths.push(currentPath)
    }
    return paths
}

function collectAncestorDirectoryKeys(rootPath: string, folderPath: string): Set<string> {
    return new Set(collectAncestorDirectoryPaths(rootPath, folderPath).map(normalizePathKey))
}

function resolveTreeRootPath(projectPath: string | undefined, folderPath: string): string {
    const trimmedProjectPath = String(projectPath || '').trim()
    if (!trimmedProjectPath) return folderPath

    const normalizedProjectKey = normalizePathKey(trimmedProjectPath)
    const normalizedFolderKey = normalizePathKey(folderPath)

    if (
        normalizedFolderKey === normalizedProjectKey
        || normalizedFolderKey.startsWith(normalizedProjectKey.endsWith('/') ? normalizedProjectKey : `${normalizedProjectKey}/`)
    ) {
        return trimmedProjectPath
    }

    return folderPath
}

// Details belong to one exact listing. Refreshing a directory replaces the array,
// so a late response cannot reintroduce a deleted or renamed entry.
const detailsForListing = new WeakMap<DevScopeFileTreeNode[], Map<string, Promise<DevScopeFileTreeNode[]>>>()

function applyDetails(listing: DevScopeFileTreeNode[], details: DevScopeFileTreeNode[]) {
    const byPath = new Map(details.map(node => [node.path, node]))
    return listing.map(node => {
        const detail = byPath.get(node.path)
        return detail?.type === node.type ? detail : node
    })
}

function applyTreeUpdate(
    updateTree: Dispatch<SetStateAction<DevScopeFileTreeNode[]>>,
    nextValue: SetStateAction<DevScopeFileTreeNode[]>
): void {
    startTransition(() => {
        updateTree(nextValue)
    })
}

type UsePreviewFolderTreeOptions = {
    filePath: string
    projectPath?: string
    directoryTarget?: boolean
    enabled?: boolean
    refreshToken?: number
    showHidden?: boolean
    includeFileMetadata?: boolean
    directoryOnlyTree?: boolean
    initialFolderPath?: string | null
}

export function usePreviewFolderTree({
    filePath,
    projectPath,
    directoryTarget = false,
    enabled = true,
    refreshToken = 0,
    showHidden = false,
    includeFileMetadata = false,
    directoryOnlyTree = false,
    initialFolderPath = null
}: UsePreviewFolderTreeOptions) {
    const currentFileFolderPath = useMemo(
        () => getPreviewNavigatorFolderPath(filePath, directoryTarget),
        [directoryTarget, filePath]
    )
    const [activeFolderPath, setActiveFolderPath] = useState(() => String(initialFolderPath || currentFileFolderPath))
    const treeRootPath = useMemo(() => resolveTreeRootPath(projectPath, activeFolderPath), [activeFolderPath, projectPath])
    const targetAncestorPaths = useMemo(
        () => collectAncestorDirectoryPaths(treeRootPath, activeFolderPath),
        [activeFolderPath, treeRootPath]
    )

    const cacheKeyRootPath = `${treeRootPath}::${showHidden ? 'hidden' : 'visible'}`
    const [tree, setTree] = useState<DevScopeFileTreeNode[]>(() =>
        enabled && treeRootPath ? getCachedPreviewFolderTree(cacheKeyRootPath, treeRootPath) ?? [] : [])
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [settledNavigatorTargetKey, setSettledNavigatorTargetKey] = useState('')
    const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => new Set())
    const lastRefresh = useRef(0)
    const requestSequenceRef = useRef(0)
    const navigatorRequestSequenceRef = useRef(0)
    const latestRequestByPathRef = useRef(new Map<string, number>())
    const internalNavigationTargetRef = useRef<string | null>(null)
    const initialFolderPathRef = useRef(String(initialFolderPath || '').trim())
    const hasAppliedInitialFileSyncRef = useRef(false)
    const hasVisibleTreeRef = useRef(tree.length > 0)
    const includeGitStatus = !directoryOnlyTree && !!projectPath && treeRootPath === projectPath
    const generation = useRef(0)
    useEffect(() => {
        const pending = latestRequestByPathRef.current
        return () => {
            generation.current++
            navigatorRequestSequenceRef.current++
            pending.clear()
        }
    }, [cacheKeyRootPath, enabled])

    useEffect(() => {
        if (!hasAppliedInitialFileSyncRef.current) {
            hasAppliedInitialFileSyncRef.current = true
            if (initialFolderPathRef.current) return
        }
        const nextFileKey = normalizePathKey(filePath)
        if (!nextFileKey) return

        if (internalNavigationTargetRef.current === nextFileKey) {
            internalNavigationTargetRef.current = null
            if (directoryTarget) setActiveFolderPath(currentFileFolderPath)
            return
        }

        setActiveFolderPath(currentFileFolderPath)
    }, [currentFileFolderPath, directoryTarget, filePath])

    const readCachedDirectory = useCallback((folderPath: string) => {
        if (!cacheKeyRootPath || !folderPath) return null
        const cachedTree = getCachedPreviewFolderTree(cacheKeyRootPath, folderPath)
        return Array.isArray(cachedTree) ? (cachedTree as DevScopeFileTreeNode[]) : null
    }, [cacheKeyRootPath])

    const readCachedDirectoryStatus = useCallback((folderPath: string) => {
        if (!cacheKeyRootPath || !folderPath) return null
        const cached = getCachedPreviewFolderTreeStatus(cacheKeyRootPath, folderPath)
        if (!cached || !Array.isArray(cached.value)) return null
        return { value: cached.value as DevScopeFileTreeNode[], stale: cached.stale }
    }, [cacheKeyRootPath])

    const readDirectory = useCallback(async (folderPath: string, preferCache = true) => {
        const cachedTree = preferCache ? readCachedDirectoryStatus(folderPath) : null
        if (cachedTree && !cachedTree.stale) return cachedTree.value

        return getOrCreatePreviewFolderTreeRequest(cacheKeyRootPath, folderPath, async () => {
            const result = await window.devscope.getFileTree(treeRootPath, {
                showHidden, maxDepth: 0, rootPath: folderPath,
                includeGitStatus: false, includeFileSize: false, includeDirectoryChildHint: false
            })
            if (!result?.success) throw new Error(result?.error || 'Failed to load folder tree.')
            // The filesystem handler already sorts directories first, then by name.
            return result.tree
        })
    }, [cacheKeyRootPath, readCachedDirectoryStatus, showHidden, treeRootPath])

    const enrich = useCallback((folderPath: string, listing: DevScopeFileTreeNode[]) => {
        const includeFileSize = includeFileMetadata && folderPath === activeFolderPath
        if (!listing.length || !(includeFileSize || directoryOnlyTree || includeGitStatus)) return
        const key = `${includeFileSize}:${directoryOnlyTree}:${includeGitStatus}`
        const version = generation.current
        const current = () => generation.current === version && readCachedDirectory(folderPath) === listing
        // Defer optional disk work until the name-only result has reached React.
        setTimeout(() => {
            if (!current()) return
            const requests = detailsForListing.get(listing) ?? new Map<string, Promise<DevScopeFileTreeNode[]>>()
            detailsForListing.set(listing, requests)
            let request = requests.get(key)
            if (!request) {
                request = window.devscope.getFileTree(treeRootPath, {
                    showHidden, maxDepth: 0, rootPath: folderPath, includeGitStatus, includeFileSize,
                    includeDirectoryChildHint: directoryOnlyTree
                }).then(result => {
                    if (!result.success) throw Error(result.error)
                    return applyDetails(listing, result.tree)
                })
                requests.set(key, request)
            }
            void request.then(rows => {
                if (!current()) return
                applyTreeUpdate(setTree, previous => {
                    const next = folderPath === treeRootPath ? rows : mergeDirectoryChildren(previous, folderPath, rows)
                    return preserveLoadedDirectoryChildren(next, previous)
                })
            }, () => requests.delete(key))
        }, 0)
    }, [activeFolderPath, directoryOnlyTree, includeFileMetadata, includeGitStatus, readCachedDirectory, showHidden, treeRootPath])

    const combineDirectorySnapshots = useCallback((
        directoryPaths: string[],
        snapshots: DevScopeFileTreeNode[][]
    ) => {
        let nextTree = snapshots[0] || []
        for (let index = 1; index < snapshots.length; index += 1) {
            nextTree = mergeDirectoryChildren(nextTree, directoryPaths[index], snapshots[index] || [])
        }
        return nextTree
    }, [])

    const loadNavigatorTree = useCallback(async (preferCache = true) => {
        if (!enabled || !treeRootPath || !activeFolderPath) return
        const requestId = ++navigatorRequestSequenceRef.current
        const directoryPaths = [...new Set([treeRootPath, ...targetAncestorPaths])]
        const cachedSnapshots = directoryPaths.map(path => preferCache ? readCachedDirectoryStatus(path) : null)
        const cachedRoot = cachedSnapshots[0]?.value

        if (cachedRoot) {
            const cachedDirectoryPaths = [directoryPaths[0]]
            const availableSnapshots = [cachedRoot]
            for (let index = 1; index < cachedSnapshots.length; index += 1) {
                const snapshot = cachedSnapshots[index]?.value
                if (!snapshot) break
                cachedDirectoryPaths.push(directoryPaths[index])
                availableSnapshots.push(snapshot)
            }
            const cachedTree = combineDirectorySnapshots(cachedDirectoryPaths, availableSnapshots)
            hasVisibleTreeRef.current = cachedTree.length > 0
            setError(null)
            setLoading(false)
            applyTreeUpdate(setTree, currentTree => currentTree === cachedTree ? currentTree : preserveLoadedDirectoryChildren(cachedTree, currentTree))
            if (cachedSnapshots.every(snapshot => snapshot && !snapshot.stale)) {
                availableSnapshots.forEach((listing, index) => enrich(directoryPaths[index], listing))
                setSettledNavigatorTargetKey(normalizePathKey(activeFolderPath))
                return
            }
        } else if (!hasVisibleTreeRef.current) {
            setLoading(true)
            setError(null)
        }

        try {
            const snapshots = await Promise.all(directoryPaths.map((folderPath) => readDirectory(folderPath, preferCache)))
            if (navigatorRequestSequenceRef.current !== requestId) return
            const nextTree = combineDirectorySnapshots(directoryPaths, snapshots)
            directoryPaths.forEach((path, i) => enrich(path, snapshots[i]))
            hasVisibleTreeRef.current = nextTree.length > 0
            setError(null)
            applyTreeUpdate(setTree, (currentTree) => preserveLoadedDirectoryChildren(nextTree, currentTree))
            setSettledNavigatorTargetKey(normalizePathKey(activeFolderPath))
        } catch (loadError: any) {
            if (navigatorRequestSequenceRef.current !== requestId) return
            setError(loadError?.message || 'Failed to load folder tree.')
        } finally {
            if (navigatorRequestSequenceRef.current === requestId) setLoading(false)
        }
    }, [activeFolderPath, combineDirectorySnapshots, enabled, enrich, readCachedDirectoryStatus, readDirectory, targetAncestorPaths, treeRootPath])

    const loadTree = useCallback(async (targetPath: string) => {
        if (!enabled || !treeRootPath || !activeFolderPath) return
        const requestKey = normalizePathKey(targetPath)
        const requestId = ++requestSequenceRef.current
        latestRequestByPathRef.current.set(requestKey, requestId)
        try {
            const nextTree = await readDirectory(targetPath)
            if (latestRequestByPathRef.current.get(requestKey) !== requestId) return
            applyTreeUpdate(setTree, (currentTree) => mergeDirectoryChildren(currentTree, targetPath, nextTree))
            enrich(targetPath, nextTree)
        } catch {
            if (
                latestRequestByPathRef.current.get(requestKey) === requestId
                && normalizePathKey(targetPath) === normalizePathKey(activeFolderPath)
            ) setActiveFolderPath(treeRootPath)
        } finally {
            if (latestRequestByPathRef.current.get(requestKey) === requestId) {
                latestRequestByPathRef.current.delete(requestKey)
            }
        }
    }, [activeFolderPath, enabled, enrich, readDirectory, treeRootPath])

    useEffect(() => {
        if (!enabled || !activeFolderPath || !treeRootPath) {
            navigatorRequestSequenceRef.current += 1
            hasVisibleTreeRef.current = false
            setTree([])
            setExpandedPaths(new Set())
            setLoading(false)
            setError(null)
            setSettledNavigatorTargetKey('')
            return
        }

        setExpandedPaths(collectAncestorDirectoryKeys(treeRootPath, activeFolderPath))
        void loadNavigatorTree(true)
    }, [activeFolderPath, enabled, loadNavigatorTree, treeRootPath])

    useEffect(() => {
        if (!enabled || !activeFolderPath || !treeRootPath || refreshToken <= 0 || lastRefresh.current === refreshToken) return
        lastRefresh.current = refreshToken
        latestRequestByPathRef.current.clear()
        invalidateCachedPreviewFolderTreeRoot(cacheKeyRootPath)
        void loadNavigatorTree(false)
    }, [activeFolderPath, cacheKeyRootPath, enabled, loadNavigatorTree, refreshToken, treeRootPath])

    const ensureDirectoryLoaded = useCallback(async (node: DevScopeFileTreeNode) => {
        if (node.type !== 'directory' || node.childrenLoaded === true) return
        // The virtual tree owns live expansion state. Updating expandedPaths here
        // would flatten the visible rows once before loading and again after merge.
        await loadTree(node.path)
    }, [loadTree])

    const reload = useCallback(async () => {
        latestRequestByPathRef.current.clear()
        invalidateCachedPreviewFolderTreeRoot(cacheKeyRootPath)
        await loadNavigatorTree(false)
    }, [cacheKeyRootPath, loadNavigatorTree])

    const preserveContextForFile = useCallback((targetFilePath: string) => {
        internalNavigationTargetRef.current = normalizePathKey(targetFilePath)
    }, [])

    const navigateToFolder = useCallback((folderPath: string) => {
        const nextFolderPath = String(folderPath || '').trim()
        if (!nextFolderPath) return
        if (normalizePathKey(activeFolderPath) === normalizePathKey(nextFolderPath)) return
        setActiveFolderPath(nextFolderPath)
    }, [activeFolderPath])

    return {
        treeRootPath,
        activeFolderPath,
        tree,
        loading,
        error,
        navigatorTargetSettled: settledNavigatorTargetKey === normalizePathKey(activeFolderPath),
        expandedPaths,
        ensureDirectoryLoaded,
        reload,
        preserveContextForFile,
        navigateToFolder
    }
}
