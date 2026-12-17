import type { DevScopeFileTreeNode, DevScopeIndexedPathEntry } from '@shared/contracts/devscope-project-contracts'

export type PreviewSearchRoot = { path: string; label: string }
export type PreviewFileSearchEntry = Pick<DevScopeIndexedPathEntry,
    'path' | 'parentPath' | 'relativePath' | 'name' | 'type' | 'extension' | 'isHidden' | 'depth'
> & { searchRootPath?: string; searchRootLabel?: string }

export function normalizeSearchPath(value: string): string {
    const path = value.trim().replace(/\\/g, '/')
    if (/(?:^|\/)\.{1,2}(?:\/|$)|\0/.test(path)) return ''
    const normalized = path.replace(/([^/])\/{2,}/g, '$1/').replace(/\/$/, '')
    // Never turn a drive root into a drive-relative scope (C: resolves against the current directory).
    return /^(?:[a-z]:\/|\/[^/]|\/\/[^/]+\/[^/]+)/i.test(normalized) ? normalized : ''
}

function pathKey(path: string): string {
    return /^[a-z]:/i.test(path) || path.startsWith('//') ? path.toLowerCase() : path
}

export function previewSearchRoots(roots: readonly PreviewSearchRoot[]) {
    const unique = new Map<string, PreviewSearchRoot>()
    const counts = new Map<string, number>()
    for (const root of roots) {
        const path = normalizeSearchPath(root.path)
        const key = pathKey(path)
        if (!path || unique.has(key)) continue
        const label = root.label.trim() || path.split('/').pop() || path
        unique.set(key, { path, label })
        counts.set(label, (counts.get(label) || 0) + 1)
    }
    return Array.from(unique, ([key, { path, label }], order) => ({
        key, path, order, label: counts.get(label) === 1 ? label : `${label} (${order + 1})`
    }))
}

type Roots = ReturnType<typeof previewSearchRoots>

function searchScore(name: string, path: string, query: string): number {
    const nameScore = name === query ? 120 : name.startsWith(query) ? 90 : name.includes(query) ? 55 : 0
    return nameScore + (path.startsWith(query) ? 40 : path.includes(query) ? 25 : 0)
}

export function rankPreviewSearch({
    roots, query, showHidden, limit, loadedTree, indexed, priorityPaths = [], projectPath
}: {
    roots: Roots
    query: string
    showHidden: boolean
    limit: number
    loadedTree: DevScopeFileTreeNode[]
    indexed?: PreviewFileSearchEntry[]
    priorityPaths?: readonly string[]
    /** Set only for the original single-scope search, where display paths are project-relative. */
    projectPath?: string
}): PreviewFileSearchEntry[] {
    if (!query || !roots.length || limit <= 0) return []
    const priorities = new Map<string, number>()
    for (const path of priorityPaths) {
        const key = pathKey(normalizeSearchPath(path))
        if (key && !priorities.has(key)) priorities.set(key, priorities.size)
    }
    const bySpecificity = [...roots].sort((a, b) => b.key.length - a.key.length)
    const seen = new Set<string>()
    const matches: Array<{
        entry: PreviewFileSearchEntry; exact: number; priority: number; score: number; order: number; key: string
    }> = []
    const add = (node: DevScopeFileTreeNode | PreviewFileSearchEntry, depth: number) => {
        if (!showHidden && node.isHidden) return
        const path = normalizeSearchPath(node.path)
        const key = pathKey(path)
        if (!path || seen.has(key)) return
        const root = bySpecificity.find(candidate => key.startsWith(`${candidate.key}/`))
        if (!root) return
        const withinRoot = path.slice(root.path.length + 1)
        if (!showHidden && /(^|\/)\./.test(withinRoot)) return
        const relativePath = projectPath && key.startsWith(`${pathKey(projectPath)}/`)
            ? path.slice(projectPath.length + 1) : withinRoot
        const name = node.name.toLowerCase()
        const score = searchScore(name, relativePath.toLowerCase(), query)
        if (!score) return
        seen.add(key)
        const entry: PreviewFileSearchEntry = 'relativePath' in node ? node : {
            name: node.name, path: node.path, type: node.type, isHidden: node.isHidden, depth,
            parentPath: path.slice(0, path.lastIndexOf('/')) || null,
            extension: node.type === 'file' && name.includes('.') ? name.split('.').pop() || '' : '',
            relativePath
        }
        matches.push({
            entry: projectPath ? entry : {
                ...entry, relativePath, depth: relativePath.split('/').length,
                searchRootPath: root.path, searchRootLabel: root.label
            },
            exact: Number(name === query), priority: priorities.get(key) ?? priorities.size,
            score: score + (node.type === 'directory' ? 4 : 0), order: root.order, key
        })
    }
    const visit = (nodes: DevScopeFileTreeNode[], depth: number) => {
        for (const node of nodes) {
            if (!showHidden && node.isHidden) continue
            add(node, depth)
            if (node.children) visit(node.children, depth + 1)
        }
    }
    // A successful legacy search replaces its provisional tree results in index order.
    if (!indexed || !projectPath) visit(loadedTree, 0)
    indexed?.forEach(entry => add(entry, entry.depth))
    if (!indexed || !projectPath || priorities.size) {
        matches.sort((a, b) => b.exact - a.exact || a.priority - b.priority || b.score - a.score
            || a.entry.depth - b.entry.depth || a.entry.name.localeCompare(b.entry.name)
            || a.order - b.order || a.key.localeCompare(b.key))
    }
    return matches.slice(0, limit).map(match => match.entry)
}

export function searchLoadedPreviewTree(
    loadedTree: DevScopeFileTreeNode[], rootPath: string, scopePath: string,
    query: string, showHidden: boolean, limit: number
) {
    return rankPreviewSearch({
        roots: previewSearchRoots([{ path: scopePath, label: '' }]), projectPath: normalizeSearchPath(rootPath),
        loadedTree, query: query.trim().toLowerCase(), showHidden, limit
    })
}

// Keep the same three slots across query changes: in-flight IPC cannot be cancelled.
export function createPreviewIndexSearch() {
    const slots = Array.from({ length: 3 }, () => Promise.resolve())
    return async (roots: Roots, search: (scope: string) => Promise<PreviewFileSearchEntry[]>, current: () => boolean) => {
        const batches: PreviewFileSearchEntry[][] = []
        const errors: string[] = []
        let next = 0
        const worker = async () => {
            while (current() && next < roots.length) {
                const root = roots[next++]
                try {
                    const entries = await search(root.path)
                    if (!current()) return
                    batches[root.order] = entries.filter(entry => pathKey(normalizeSearchPath(entry.path)).startsWith(`${root.key}/`))
                } catch (error) {
                    errors[root.order] = error instanceof Error ? error.message : 'File search failed.'
                }
            }
        }
        await Promise.all(slots.slice(0, roots.length).map((slot, i) => (slots[i] = slot.then(worker))))
        if (!current()) return null
        return { indexed: batches.length ? batches.flat() : undefined, error: errors.find(Boolean) || null }
    }
}
