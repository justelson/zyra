import type { DevScopeProject } from '@shared/contracts/devscope-project-contracts'
import { isSystemProjectPath, isWithinPath, pathKey } from './devscopePortfolioPaths'

const MAX_SCAN_FOLDERS = 72
const MAX_SCAN_DEPTH = 2

export async function readProject(path: string): Promise<DevScopeProject> {
    const result = await window.devscope.scanProjects(path, { mode: 'project' })
    if (!result.success) throw new Error(result.error || 'Could not read this project.')
    const project = result.projects.find(project => pathKey(project.path) === pathKey(path))
    if (!project) throw new Error('Choose a folder with project files or a Git repository.')
    return project
}

export async function scanLocation(
    root: string,
    force: boolean,
    unavailable: Set<string> = new Set(),
    cancelled: () => boolean = () => false,
    progress?: (projects: DevScopeProject[]) => void
): Promise<DevScopeProject[]> {
    if (isSystemProjectPath(root)) return []
    const projects: DevScopeProject[] = []
    const queue = [{ path: root, depth: 0 }]
    const seen = new Set([pathKey(root)])
    while (queue.length && !cancelled()) {
        const results = await Promise.all(queue.splice(0, 2).map(async entry => {
            try {
                const result = await window.devscope.scanProjects(entry.path, { mode: 'discovery', forceRefresh: force })
                if (!result.success) throw new Error(result.error || 'Could not discover projects.')
                return { ...entry, result }
            } catch (error) {
                if (!entry.depth) throw error
                unavailable.add(entry.path)
                return null
            }
        }))
        if (cancelled()) return []
        const previousLength = projects.length
        for (const entry of results) {
            if (!entry) continue
            for (const path of entry.result.unavailable ?? []) unavailable.add(path)
            projects.push(...entry.result.projects.filter(project => !isSystemProjectPath(project.path)))
            if (entry.depth >= MAX_SCAN_DEPTH) continue
            for (const folder of entry.result.folders) {
                if (seen.size >= MAX_SCAN_FOLDERS) break
                const key = pathKey(folder.path)
                if (seen.has(key) || isSystemProjectPath(folder.path) || !isWithinPath(entry.path, folder.path)) continue
                seen.add(key)
                queue.push({ path: folder.path, depth: entry.depth + 1 })
            }
        }
        if (previousLength !== projects.length) progress?.(projects)
    }
    return projects
}

// Never interpret a missing drive or denied directory as a request to forget its projects.
export function preserveUnavailable(
    current: DevScopeProject[], cached: DevScopeProject[], unavailable: Set<string>
): DevScopeProject[] {
    if (!unavailable.size) return current
    const paths = new Set(current.map(project => pathKey(project.path)))
    const failed = [...unavailable]
    return [...current, ...cached.filter(project => !paths.has(pathKey(project.path)) &&
        failed.some(path => isWithinPath(path, project.path)))]
}
