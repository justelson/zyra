import type { AssistantProject } from '@shared/assistant/contracts'
import type { DevScopeFileTreeNode } from '@shared/contracts/devscope-project-contracts'
import { getPathName, normalizePathKey } from '../../components/ui/file-preview/previewNavigationSidebar.tree'

export type Location = { path: string; label: string }
export const nativeNames = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos'] as const

export function folderKey(path: string) {
    return normalizePathKey(path).replace(/\/+$/, '') || '/'
}

export function folderLocation(path: string): Location {
    return { path, label: getPathName(path) || path }
}

export function nativeLocations(home: string, tree: Pick<DevScopeFileTreeNode, 'type' | 'isHidden' | 'name' | 'path'>[]): Location[] {
    // Electron supplies the user directory. Only offer shortcuts found in its shallow listing.
    const locations = home ? [{ path: home, label: 'User folder' }] : []
    for (const name of nativeNames) {
        const entry = tree.find(item => item.type === 'directory' && !item.isHidden && item.name.toLowerCase() === name.toLowerCase())
        if (entry?.path) locations.push({ path: entry.path, label: entry.name })
    }
    return locations
}

type Project = Pick<AssistantProject, 'name' | 'archived' | 'homePath'> & {
    folders: Pick<AssistantProject['folders'][number], 'available' | 'access' | 'path'>[]
}

export function projectLocations(projects: Project[]): Location[] {
    const locations = new Map<string, Location>()
    for (const project of projects) {
        if (project.archived) continue
        // The general workspace has filesystem actions, so never promote a read-only association.
        const paths = project.folders.length
            ? project.folders.filter(folder => folder.available && folder.access === 'read-write').map(folder => folder.path)
            : [project.homePath]
        for (const path of paths) {
            if (!path || locations.has(folderKey(path))) continue
            const label = paths.length > 1 ? `${project.name} / ${getPathName(path)}` : project.name
            locations.set(folderKey(path), { path, label })
        }
    }
    return [...locations.values()]
}

export const recentLimit = 12
export function restoreFolders(raw: string | null): string[] {
    const values: unknown = JSON.parse(raw || '[]')
    if (!Array.isArray(values)) return []
    const paths = new Map<string, string>()
    for (const path of values) {
        if (typeof path !== 'string' || !/^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path) || path.includes('\0')) continue
        if (!paths.has(folderKey(path))) paths.set(folderKey(path), path)
    }
    return [...paths.values()]
}

export function toggleFavorite(paths: string[], path: string) {
    const remaining = paths.filter(item => folderKey(item) !== folderKey(path))
    return remaining.length === paths.length ? [path, ...paths] : remaining
}

export function recordVisit(paths: string[], path: string) {
    if (paths[0] === path) return paths
    return [path, ...paths.filter(item => folderKey(item) !== folderKey(path))].slice(0, recentLimit)
}

export type FolderTab = { id: number; root: string; current: string; preview: boolean }
type Visit = number | null
export type FolderState = { tabs: FolderTab[]; active: Visit; nextId: number; previous: Visit[]; next: Visit[] }
export const initialFolders: FolderState = { tabs: [], active: null, nextId: 1, previous:[], next:[] }

function visit(state: FolderState, active: Visit): FolderState {
    if (active === state.active || (active !== null && !state.tabs.some(tab=>tab.id===active))) return state
    return { ...state, active, previous:[...state.previous.slice(-49),state.active], next:[] }
}

type Action = { type: 'open'; path: string } | { type: 'activate'; id: number | null } | { type: 'close'; id: number }
    | { type: 'back' } | { type: 'forward' }
    | { type: 'preview'; id: number; open: boolean } | { type: 'navigate'; id: number; path: string }

export function updateFolders(state: FolderState, action: Action): FolderState {
    switch (action.type) {
        case 'open': {
            const existing = state.tabs.find(tab => folderKey(tab.current) === folderKey(action.path))
            if (existing) return visit(state, existing.id)
            const tab = { id: state.nextId, root: action.path, current: action.path, preview: false }
            return visit({ ...state, tabs:[...state.tabs,tab], nextId:tab.id+1 }, tab.id)
        }
        case 'activate': return visit(state, action.id)
        case 'back': return !state.previous.length ? state : { ...state, active:state.previous.at(-1) ?? null, previous:state.previous.slice(0,-1), next:[...state.next,state.active] }
        case 'forward': return !state.next.length ? state : { ...state, active:state.next.at(-1) ?? null, next:state.next.slice(0,-1), previous:[...state.previous,state.active] }
        case 'close': {
            const index = state.tabs.findIndex(tab => tab.id === action.id)
            if (index < 0 || state.tabs[index].preview) return state
            const tabs = state.tabs.filter(tab => tab.id !== action.id)
            const neighbor = tabs[index] ?? tabs[index - 1]
            const active = action.id === state.active ? neighbor?.id ?? null : state.active
            const prune = (ids:Visit[]) => {
                const remaining = ids.filter(id => id !== action.id)
                while (remaining.length && remaining.at(-1) === active) remaining.pop()
                return remaining
            }
            return { ...state, tabs, active, previous:prune(state.previous), next:prune(state.next) }
        }
        case 'preview':
        case 'navigate': {
            const tab = state.tabs.find(item => item.id === action.id)
            if (!tab || (action.type === 'preview' ? action.open === tab.preview : !action.path || action.path === tab.current)) return state
            const updated = action.type === 'preview' ? { ...tab, preview: action.open } : { ...tab, current: action.path }
            return { ...state, tabs: state.tabs.map(item => item === tab ? updated : item) }
        }
    }
}
