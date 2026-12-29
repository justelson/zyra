import { access, readdir, readFile, stat } from 'fs/promises'
import { basename, dirname, join } from 'path'
import { isSystemProjectPath } from '../../shared/devscope-paths'
import type { DevScopeScanOptions } from '../../shared/contracts/devscope-project-contracts'
import log from 'electron-log'
import {
    detectFrameworksFromPackageJson,
    detectProjectTypeFromMarkers,
    PROJECT_MARKERS,
    type FrameworkDefinition,
    type ProjectTypeDefinition
} from '../ipc/project-detection'
import { indexFilesAcrossFolders } from './file-index-service'
import { resolveProjectIconPath } from './project-icon-resolver'

export type ScannedProject = {
    name: string
    path: string
    type: string
    projectIconPath?: string | null
    typeInfo?: ProjectTypeDefinition
    markers: string[]
    frameworks: string[]
    frameworkInfo?: FrameworkDefinition[]
    lastModified?: number
    isProject: boolean
}

export type ScannedFolder = {
    name: string
    path: string
    lastModified?: number
    isProject: boolean
}

export type ScannedFile = {
    name: string
    path: string
    size: number
    lastModified?: number
    extension: string
}

export type ScanProjectsSuccess = {
    success: true
    projects: ScannedProject[]
    folders: ScannedFolder[]
    files: ScannedFile[]
    cached?: boolean
    cachedAt?: number
    unavailable?: string[]
}

export type ScanProjectsError = {
    success: false
    error: string
}

export type ScanProjectsResult = ScanProjectsSuccess | ScanProjectsError

type IndexAllFoldersOptions = {
    forceRefresh?: boolean
}

type IndexAllFoldersResult = {
    success: boolean
    projects: Array<ScannedProject & { sourceFolder: string; depth: number }>
    totalFolders: number
    indexedFolders: number
    indexedFiles: number
    scannedFolderPaths: string[]
    indexedCount: number
    errors?: Array<{ folder: string; error: string }>
}

const SCAN_PROJECTS_CACHE_TTL_MS = 2 * 60 * 1000
const scanProjectsCache = new Map<string, { timestamp: number; value: ScanProjectsSuccess }>()
const scanProjectsInFlight = new Map<string, Promise<ScanProjectsResult>>()
const indexAllFoldersCache = new Map<string, { timestamp: number; value: IndexAllFoldersResult }>()
const indexAllFoldersInFlight = new Map<string, Promise<IndexAllFoldersResult>>()

function normalizeScanPathKey(folderPath: string): string {
    return process.platform === 'win32' ? folderPath.replace(/\\/g, '/').toLowerCase() : folderPath
}

function normalizeIndexFolders(folders: string[]): string[] {
    return Array.from(new Set(
        folders
            .map((folder) => String(folder || '').trim())
            .filter(Boolean)
    ))
}

function normalizeIndexAllFoldersKey(folders: string[]): string {
    return normalizeIndexFolders(folders)
        .map((folder) => normalizeScanPathKey(folder))
        .sort((left, right) => left.localeCompare(right))
        .join('||')
}

function getCachedScanProjects(folderPath: string): ScanProjectsSuccess | null {
    const key = normalizeScanPathKey(folderPath)
    const cached = scanProjectsCache.get(key)
    if (!cached) return null

    const ageMs = Date.now() - cached.timestamp
    if (ageMs > SCAN_PROJECTS_CACHE_TTL_MS) {
        scanProjectsCache.delete(key)
        return null
    }

    return {
        ...cached.value,
        cached: true,
        cachedAt: cached.timestamp
    }
}

function cacheScanProjects(folderPath: string, value: ScanProjectsSuccess): void {
    scanProjectsCache.set(normalizeScanPathKey(folderPath), {
        timestamp: Date.now(),
        value
    })
}

export function invalidateScanProjectsCache(folderPath: string, options?: { includeParents?: boolean }): void {
    const includeParents = options?.includeParents ?? true
    const normalizedInput = String(folderPath || '').trim()
    if (!normalizedInput) return

    let currentPath = normalizedInput
    const visited = new Set<string>()

    while (currentPath) {
        const key = normalizeScanPathKey(currentPath)
        if (visited.has(key)) break
        visited.add(key)
        scanProjectsCache.delete(key)
        scanProjectsInFlight.delete(key)

        if (!includeParents) break

        const parentPath = dirname(currentPath)
        if (normalizeScanPathKey(parentPath) === key) break
        currentPath = parentPath
    }

    indexAllFoldersCache.clear()
    indexAllFoldersInFlight.clear()
}

async function projectInFolder(path: string, entries: string[]): Promise<ScannedProject | null> {
    const names = new Set(entries)
    const markers = PROJECT_MARKERS.filter(marker => marker.startsWith('*')
        ? entries.some(entry => entry.endsWith(marker.slice(1)))
        : names.has(marker))
    if (names.has('.git') && !markers.includes('.git')) markers.unshift('.git')
    if (!markers.length) return null
    const typeInfo = detectProjectTypeFromMarkers(markers)
    let frameworkInfo: FrameworkDefinition[] = []
    let pkg = null
    if (typeInfo?.id === 'node' && names.has('package.json')) {
        try {
            pkg = JSON.parse(await readFile(join(path, 'package.json'), 'utf-8'))
            frameworkInfo = detectFrameworksFromPackageJson(pkg, entries)
        } catch (error) {
            log.warn(`Could not parse package.json in ${path}`, error)
        }
    }
    const [stats, projectIconPath] = await Promise.all([stat(path), resolveProjectIconPath(path, entries, pkg)])
    return {
        path, name: basename(path) || path, type: typeInfo?.id || 'unknown', typeInfo, markers, projectIconPath,
        frameworks: frameworkInfo.map(framework => framework.id), frameworkInfo, lastModified: stats.mtimeMs, isProject: true
    }
}

async function scanProjectsUncached(folderPath: string, mode?: DevScopeScanOptions['mode']): Promise<ScanProjectsResult> {
    await access(folderPath)
    const entries = await readdir(folderPath, { withFileTypes: true })
    const projects: ScannedProject[] = []
    const folders: ScannedFolder[] = []
    const files: ScannedFile[] = []
    const unavailable: string[] = []
    if (mode) {
        const root = await projectInFolder(folderPath, entries.map(entry => entry.name))
        if (root || mode === 'project') return { success: true, projects: root ? [root] : [], folders, files }
    }

    for (const entry of entries) {
        if (entry.isFile()) {
            if (mode) continue
            const isHidden = entry.name.startsWith('.')
            if (!isHidden) {
                try {
                    const filePath = join(folderPath, entry.name)
                    const stats = await stat(filePath)
                    const ext = entry.name.includes('.') ? entry.name.split('.').pop() || '' : ''
                    files.push({
                        name: entry.name,
                        path: filePath,
                        size: stats.size,
                        lastModified: stats.mtimeMs,
                        extension: ext
                    })
                } catch {
                    // Skip files we cannot stat.
                }
            }
            continue
        }

        if (!entry.isDirectory()) continue
        if (entry.name === 'node_modules') continue

        const isHidden = entry.name.startsWith('.')
        const projectPath = join(folderPath, entry.name)
        if (mode && isSystemProjectPath(entry.name)) continue
        try {
            const project = await projectInFolder(projectPath, await readdir(projectPath))
            if (project) projects.push(project)
            else if (!isHidden) {
                folders.push({ name: entry.name, path: projectPath, isProject: false,
                    lastModified: mode ? undefined : (await stat(projectPath)).mtimeMs })
            }
        } catch (err) {
            if (mode) unavailable.push(projectPath)
            log.warn(`Could not scan project folder: ${projectPath}`, err)
        }
    }

    projects.sort((a, b) => (b.lastModified || 0) - (a.lastModified || 0))
    folders.sort((a, b) => a.name.localeCompare(b.name))
    files.sort((a, b) => a.name.localeCompare(b.name))

    return { success: true, projects, folders, files, ...(unavailable.length ? { unavailable } : {}) }
}

export async function scanProjects(folderPath: string, options?: DevScopeScanOptions): Promise<ScanProjectsResult> {
    const mode = options?.mode
    if (mode === 'project' || mode === 'discovery') {
        // DevScope owns a persistent catalog. Share concurrent scans but never cache
        // a partial catalog listing as the full file explorer response.
        const key = mode + '\0' + normalizeScanPathKey(folderPath)
        const current = scanProjectsInFlight.get(key)
        if (current) return current
        const pending = scanProjectsUncached(folderPath, mode)
            .catch((err): ScanProjectsError => ({ success: false, error: err?.message || 'Could not read this location.' }))
            .finally(() => scanProjectsInFlight.delete(key))
        scanProjectsInFlight.set(key, pending)
        return pending
    }
    if (options?.forceRefresh) {
        invalidateScanProjectsCache(folderPath, { includeParents: false })
    }

    const cached = getCachedScanProjects(folderPath)
    if (cached) {
        return cached
    }

    const key = normalizeScanPathKey(folderPath)
    const inFlight = scanProjectsInFlight.get(key)
    if (inFlight) {
        return await inFlight
    }

    const scanPromise = (async () => {
        try {
            const result = await scanProjectsUncached(folderPath)
            if (result.success) {
                cacheScanProjects(folderPath, result)
            }
            return result
        } catch (err: any) {
            const errorResult: ScanProjectsError = { success: false, error: err?.message || 'Failed to scan projects' }
            return errorResult
        } finally {
            scanProjectsInFlight.delete(key)
        }
    })()

    scanProjectsInFlight.set(key, scanPromise)
    return await scanPromise
}

function getCachedIndexAllFolders(folders: string[]): IndexAllFoldersResult | null {
    const key = normalizeIndexAllFoldersKey(folders)
    const cached = indexAllFoldersCache.get(key)
    if (!cached) return null

    const ageMs = Date.now() - cached.timestamp
    if (ageMs > SCAN_PROJECTS_CACHE_TTL_MS) {
        indexAllFoldersCache.delete(key)
        return null
    }

    return cached.value
}

function cacheIndexAllFolders(folders: string[], value: IndexAllFoldersResult): void {
    indexAllFoldersCache.set(normalizeIndexAllFoldersKey(folders), {
        timestamp: Date.now(),
        value
    })
}

async function indexAllFoldersUncached(
    folders: string[],
    options?: IndexAllFoldersOptions
): Promise<IndexAllFoldersResult> {
    return await indexFilesAcrossFolders(folders, options)
}

export async function indexAllFolders(
    folders: string[],
    options?: IndexAllFoldersOptions
): Promise<IndexAllFoldersResult> {
    const normalizedFolders = normalizeIndexFolders(folders)
    const key = normalizeIndexAllFoldersKey(normalizedFolders)

    if (options?.forceRefresh) {
        indexAllFoldersCache.delete(key)
        indexAllFoldersInFlight.delete(key)
    } else {
        const cached = getCachedIndexAllFolders(normalizedFolders)
        if (cached) return cached

        const inFlight = indexAllFoldersInFlight.get(key)
        if (inFlight) {
            return await inFlight
        }
    }

    const indexPromise = (async () => {
        try {
            const result = await indexAllFoldersUncached(normalizedFolders, options)
            cacheIndexAllFolders(normalizedFolders, result)
            return result
        } finally {
            indexAllFoldersInFlight.delete(key)
        }
    })()

    indexAllFoldersInFlight.set(key, indexPromise)
    return await indexPromise
}
