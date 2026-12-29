import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DevScopeProject } from '@shared/contracts/devscope-project-contracts'
import { collapseNestedProjects, isSystemProjectPath, isWithinPath, pathKey, uniqueRoots } from './devscopePortfolioPaths'
import { preserveUnavailable, readProject, scanLocation } from './devscopeDiscovery'
export { scanLocation } from './devscopeDiscovery'

const STORAGE_KEY = 'zyra:devscope:portfolio:v1'
const DISCOVERY_MAX_AGE_MS = 10 * 60 * 1000

export type PortfolioProject = DevScopeProject & {
    displayName: string
    archived: boolean
    pinned: boolean
    source: 'added' | 'discovered'
}

type PortfolioState = {
    roots: string[] | null
    added: DevScopeProject[]
    discovered: DevScopeProject[]
    archived: string[]
    pinned: string[]
    names: Record<string, string>
    view: 'list' | 'cards'
    scannedAt: number
    scannedRootsKey: string
}

const EMPTY: PortfolioState = { roots: null, added: [], discovered: [], archived: [], pinned: [], names: {}, view: 'list', scannedAt: 0, scannedRootsKey: '' }

function readState(): PortfolioState {
    try {
        const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
        if (!value || typeof value !== 'object') return EMPTY
        return {
            roots: Array.isArray(value.roots) ? value.roots.filter((path: unknown) => typeof path === 'string') : null,
            added: Array.isArray(value.added) ? value.added.filter((project: DevScopeProject) => typeof project?.path === 'string') : [],
            discovered: Array.isArray(value.discovered) ? value.discovered.filter((project: DevScopeProject) => typeof project?.path === 'string') : [],
            archived: Array.isArray(value.archived) ? value.archived.filter((key: unknown) => typeof key === 'string') : [],
            pinned: Array.isArray(value.pinned) ? value.pinned.filter((key: unknown) => typeof key === 'string') : [],
            names: value.names && typeof value.names === 'object' ? value.names : {},
            view: value.view === 'cards' ? 'cards' : 'list',
            scannedAt: typeof value.scannedAt === 'number' ? value.scannedAt : 0,
            scannedRootsKey: typeof value.scannedRootsKey === 'string' ? value.scannedRootsKey : ''
        }
    } catch { return EMPTY }
}

export function useDevScopePortfolio(configuredRoots: string[]) {
    const [state, setState] = useState(readState)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const revision = useRef(0)
    const [firstResults, setFirstResults] = useState<DevScopeProject[]>([])
    const roots = uniqueRoots(state.roots ?? configuredRoots)
    const rootsKey = roots.map(pathKey).join('\0')

    const save = useCallback((change: (current: PortfolioState) => PortfolioState) => {
        setState(current => {
            const next = change(current)
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)) } catch { /* Keep the current window usable. */ }
            return next
        })
    }, [])

    // Seed DevScope from the user's coding locations once, then keep its catalog independent.
    useEffect(() => {
        if (state.roots !== null || configuredRoots.length === 0) return
        save(current => current.roots === null ? { ...current, roots: [...configuredRoots] } : current)
    }, [state.roots, configuredRoots.map(pathKey).join('\0'), save])

    const projects = useMemo(() => {
        const catalog = state.discovered.length ? state.discovered : firstResults
        const archived = new Set(state.archived)
        const pinned = new Set(state.pinned)
        return collapseNestedProjects([
            ...state.added.map(project => ({ ...project, source: 'added' as const })),
            ...catalog.filter(project => roots.some(root => isWithinPath(root, project.path))).map(project => ({ ...project, source: 'discovered' as const }))
        ]).map(project => ({
            ...project,
            displayName: state.names[pathKey(project.path)] || state.names[pathKey(project.path).toLowerCase()] || project.name,
            archived: archived.has(pathKey(project.path)) || archived.has(pathKey(project.path).toLowerCase()),
            pinned: pinned.has(pathKey(project.path))
        }))
    }, [state.added, state.discovered, firstResults, state.archived, state.pinned, state.names, rootsKey])

    const refresh = useCallback(async (force = false) => {
        const current = ++revision.current
        const cancelled = () => current !== revision.current
        const unavailable = new Set<string>()
        const discovered: DevScopeProject[] = []
        const updates = new Map<string, DevScopeProject>()
        setLoading(true)
        setError('')
        let showedFirstPage = state.discovered.length > 0
        try {
            for (const root of roots) {
                if (cancelled()) return
                try {
                    const batch = await scanLocation(root, force, unavailable, cancelled, partial => {
                        if (!showedFirstPage && partial.length) {
                            showedFirstPage = true
                            setFirstResults(partial.slice())
                        }
                    })
                    discovered.push(...batch)
                } catch { unavailable.add(root) }
            }
            if (force) {
                for (const project of state.added) {
                    if (cancelled()) return
                    try { updates.set(pathKey(project.path), await readProject(project.path)) }
                    catch { unavailable.add(project.path) }
                }
            }
            if (cancelled()) return
            if (unavailable.size) setError(`Could not scan ${unavailable.size === 1 ? 'one folder' : unavailable.size + ' folders'}. Kept any saved projects there. Refresh to try again.`)
            save(previous => ({
                ...previous,
                added: updates.size ? previous.added.map(item => updates.get(pathKey(item.path)) ?? item) : previous.added,
                discovered: collapseNestedProjects(preserveUnavailable(discovered, previous.discovered, unavailable)),
                scannedAt: unavailable.size ? 0 : Date.now(),
                scannedRootsKey: rootsKey
            }))
        } finally {
            if (!cancelled()) {
                setFirstResults([])
                setLoading(false)
            }
        }
    }, [rootsKey, save, state.added, state.discovered.length])

    useEffect(() => {
        if (state.scannedRootsKey !== rootsKey || Date.now() - state.scannedAt > DISCOVERY_MAX_AGE_MS) void refresh()
        return () => { revision.current += 1 }
    }, [rootsKey])

    const addProject = useCallback(async (path: string): Promise<{ path: string; added: boolean }> => {
        const existing = projects.find(project => isWithinPath(project.path, path))
        if (existing) return { path: existing.path, added: false }
        if (isSystemProjectPath(path)) throw new Error('Choose a development project outside application or build folders.')
        const project = await readProject(path)
        save(current => ({ ...current, added: [...current.added, project] }))
        return { path, added: true }
    }, [projects, save])

    const addRoot = useCallback((path: string) => {
        if (isSystemProjectPath(path)) throw new Error('Choose a location outside application or build folders.')
        save(current => ({ ...current, roots: uniqueRoots([...(current.roots ?? configuredRoots), path]) }))
    }, [configuredRoots, save])

    const removeRoot = useCallback((path: string) => {
        save(current => ({ ...current, roots: (current.roots ?? configuredRoots).filter(root => pathKey(root) !== pathKey(path)) }))
    }, [configuredRoots, save])

    const rename = useCallback((path: string, name: string) => {
        save(current => ({ ...current, names: { ...current.names, [pathKey(path)]: name } }))
    }, [save])
    const setArchived = useCallback((path: string, archived: boolean) => {
        save(current => ({ ...current, archived: archived
            ? [...new Set([...current.archived, pathKey(path)])]
            : current.archived.filter(key => key !== pathKey(path) && key !== pathKey(path).toLowerCase()) }))
    }, [save])
    const togglePin = useCallback((path: string) => {
        const key = pathKey(path)
        save(current => ({ ...current, pinned: current.pinned.includes(key)
            ? current.pinned.filter(item => item !== key) : [...current.pinned, key] }))
    }, [save])
    const setView = useCallback((view: 'list' | 'cards') => save(current => ({ ...current, view })), [save])

    return { projects, roots, loading, error, view: state.view, refresh, addProject, addRoot, removeRoot, rename, setArchived, togglePin, setView }
}
