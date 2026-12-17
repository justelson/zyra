import { shell } from 'electron'
import { access, cp, lstat, mkdir, open as fsOpen, opendir, readFile, readdir, rename, rm, stat, writeFile } from 'fs/promises'
import { basename, dirname, join, parse, relative, resolve, sep } from 'path'
import log from 'electron-log'
import { checkIsGitRepo, getGitStatus, type GitFileStatus } from '../../inspectors/git'
import { invalidateScanProjectsCache } from '../../services/project-discovery-service'
import { readBinaryPreviewFile } from './binary-preview-file'
import {
    handleCreateFileSystemItem,
    handleDeleteFileSystemItem,
    handleMoveFileSystemItem,
    handlePasteFileSystemItem,
    handleRenameFileSystemItem,
    handleWriteTextFile,
    pathExists
} from './file-tree-write-handlers'

export {
    handleWriteTextFile,
    handleRenameFileSystemItem,
    handleCreateFileSystemItem,
    handleDeleteFileSystemItem,
    handlePasteFileSystemItem,
    handleMoveFileSystemItem
} from './file-tree-write-handlers'

interface FileTreeNode {
    name: string
    path: string
    type: 'file' | 'directory'
    size?: number
    modifiedAt?: number
    children?: FileTreeNode[]
    childrenLoaded?: boolean
    hasDirectoryChildren?: boolean
    isHidden: boolean
    gitStatus?: GitFileStatus
}

const PREVIEW_MAX_BYTES = 8 * 1024 * 1024
const BINARY_DETECTION_BYTES = 4096
const FILE_METADATA_CONCURRENCY = 24
const DIRECTORY_CHILD_HINT_CONCURRENCY = 12
const DIRECTORY_READ_CONCURRENCY = 16
const TREE_IO_CONCURRENCY = 32
const SKIPPED_TREE_DIRECTORY_NAMES = new Set(['node_modules', '.git'])

async function mapWithConcurrency<T, R>(values: readonly T[], concurrency: number, worker: (value: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(values.length)
    let nextIndex = 0
    async function runWorker(): Promise<void> {
        while (nextIndex < values.length) {
            const index = nextIndex
            nextIndex += 1
            results[index] = await worker(values[index])
        }
    }
    await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), values.length) }, () => runWorker()))
    return results
}

function createIoLimiter(maxConcurrent: number) {
    let active = 0
    const waiting: Array<() => void> = []
    return async <T>(task: () => Promise<T>): Promise<T> => {
        if (active >= maxConcurrent) {
            await new Promise<void>(resolve => waiting.push(resolve))
        } else {
            active += 1
        }
        try {
            return await task()
        } finally {
            const next = waiting.shift()
            if (next) next()
            else active -= 1
        }
    }
}

function includeTreeEntry(name: string, showHidden: boolean): boolean {
    if (!showHidden && name.startsWith('.')) return false
    return !SKIPPED_TREE_DIRECTORY_NAMES.has(name.toLowerCase())
}

async function hasVisibleDirectoryChild(directoryPath: string, showHidden: boolean): Promise<boolean | undefined> {
    try {
        const directory = await opendir(directoryPath)
        for await (const entry of directory) {
            if (entry.isDirectory() && includeTreeEntry(entry.name, showHidden)) return true
        }
        return false
    } catch {
        // Preserve the expandable fallback when permissions or transient I/O prevent a reliable answer.
        return undefined
    }
}

function normalizePathForComparison(pathValue: string): string {
    const normalized = resolve(String(pathValue || ''))
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

function isLikelyBinaryBuffer(buffer: Buffer): boolean {
    if (buffer.length === 0) return false

    let suspicious = 0
    for (let i = 0; i < buffer.length; i++) {
        const byte = buffer[i]
        if (byte === 0) return true
        const isControl = byte < 32 && byte !== 9 && byte !== 10 && byte !== 13
        if (isControl) suspicious += 1
    }

    return suspicious / buffer.length > 0.2
}

export async function handleGetFileTree(
    _event: Electron.IpcMainInvokeEvent,
    projectPath: string,
    options?: {
        showHidden?: boolean
        maxDepth?: number
        rootPath?: string
        includeGitStatus?: boolean
        includeFileSize?: boolean
        includeDirectoryChildHint?: boolean
    }
) {
    log.debug('IPC: getFileTree', projectPath, options)

    const showHidden = options?.showHidden ?? false
    const maxDepth = options?.maxDepth ?? 20
    const includeGitStatus = options?.includeGitStatus ?? true
    const includeFileSize = options?.includeFileSize ?? true
    const includeDirectoryChildHint = options?.includeDirectoryChildHint ?? false
    const resolvedProjectPath = resolve(projectPath)
    const resolvedRootPath = resolve(options?.rootPath || projectPath)
    // A deep monorepo can start many recursive directory workers; bound actual disk I/O
    // across the entire request rather than only within each directory.
    const limitIo = createIoLimiter(TREE_IO_CONCURRENCY)

    try {
        const normalizedProjectPath = normalizePathForComparison(resolvedProjectPath)
        const normalizedRootPath = normalizePathForComparison(resolvedRootPath)
        const rootPathPrefix = normalizedProjectPath.endsWith(sep) ? normalizedProjectPath : normalizedProjectPath + sep

        if (
            normalizedRootPath !== normalizedProjectPath
            && !normalizedRootPath.startsWith(rootPathPrefix)
        ) {
            return { success: false, error: 'Requested path is outside the project root.' }
        }

        await access(resolvedRootPath)
        const rootStats = await lstat(resolvedRootPath)
        if (!rootStats.isDirectory()) {
            return { success: false, error: 'Requested path is not a directory.' }
        }

        let gitStatusMap: Record<string, GitFileStatus> = {}
        if (includeGitStatus) {
            try {
                if (await checkIsGitRepo(resolvedProjectPath)) {
                    gitStatusMap = await getGitStatus(resolvedProjectPath)
                }
            } catch {
                // Ignore git errors.
            }
        }

        async function readDirRec(currentPath: string, depth: number): Promise<FileTreeNode[]> {
            if (maxDepth >= 0 && depth > maxDepth) return []

            const entries = await limitIo(() => readdir(currentPath, { withFileTypes: true }))
            const concurrency = includeFileSize
                ? FILE_METADATA_CONCURRENCY
                : includeDirectoryChildHint
                    ? DIRECTORY_CHILD_HINT_CONCURRENCY
                    : DIRECTORY_READ_CONCURRENCY
            const nodes = await mapWithConcurrency(entries, concurrency, async (entry) => {
                const isHiddenEntry = entry.name.startsWith('.')
                if (!includeTreeEntry(entry.name, showHidden)) return null

                const fullPath = join(currentPath, entry.name)
                const relativePath = relative(resolvedProjectPath, fullPath).replace(/\\/g, '/')
                const status = gitStatusMap[relativePath] || gitStatusMap[fullPath]

                if (entry.isDirectory()) {
                    const shouldLoadChildren = maxDepth < 0 || depth < maxDepth
                    const children = shouldLoadChildren
                        ? await readDirRec(fullPath, depth + 1)
                        : undefined
                    const hasDirectoryChildren = !includeDirectoryChildHint
                        ? undefined
                        : children
                            ? children.some((child) => child.type === 'directory')
                            : await hasVisibleDirectoryChild(fullPath, showHidden)
                    return {
                        name: entry.name,
                        path: fullPath,
                        type: 'directory',
                        children,
                        childrenLoaded: shouldLoadChildren,
                        hasDirectoryChildren,
                        isHidden: isHiddenEntry,
                        gitStatus: status
                    } satisfies FileTreeNode
                } else if (entry.isFile()) {
                    if (!includeFileSize) {
                        return {
                            name: entry.name,
                            path: fullPath,
                            type: 'file',
                            isHidden: isHiddenEntry,
                            gitStatus: status
                        } satisfies FileTreeNode
                    }

                    try {
                        const stats = await limitIo(() => stat(fullPath))
                        return {
                            name: entry.name,
                            path: fullPath,
                            type: 'file',
                            size: stats.size,
                            modifiedAt: stats.mtimeMs,
                            isHidden: isHiddenEntry,
                            gitStatus: status
                        } satisfies FileTreeNode
                    } catch {
                        // Ignore unreadable file metadata.
                        return null
                    }
                }
                return null
            })

            const filteredNodes = nodes.filter((node): node is NonNullable<typeof node> => node !== null)

            filteredNodes.sort((a, b) => {
                if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
                return a.name.localeCompare(b.name)
            })

            return filteredNodes
        }

        const tree = await readDirRec(resolvedRootPath, 0)
        return { success: true, tree }
    } catch (err: any) {
        log.error('Failed to get file tree:', err)
        return { success: false, error: err.message }
    }
}

export async function handleReadFileContent(
    _event: Electron.IpcMainInvokeEvent,
    filePath: string,
    options?: { knownSize?: number | null; knownModifiedAt?: number | null }
) {
    log.debug('IPC: readFileContent', filePath)

    try {
        const fileHandle = await fsOpen(filePath, 'r')
        try {
            const stats = await fileHandle.stat()
            const size = stats.size
            if (
                typeof options?.knownSize === 'number'
                && typeof options.knownModifiedAt === 'number'
                && options.knownSize === size
                && options.knownModifiedAt === stats.mtimeMs
            ) {
                return {
                    success: true,
                    notModified: true,
                    size,
                    modifiedAt: stats.mtimeMs
                }
            }
            const previewBytes = Math.min(size, PREVIEW_MAX_BYTES)
            const previewBuffer = Buffer.alloc(previewBytes)
            const probeBytes = Math.min(BINARY_DETECTION_BYTES, previewBytes)
            if (probeBytes > 0) {
                await fileHandle.read(previewBuffer, 0, probeBytes, 0)
            }

            if (isLikelyBinaryBuffer(previewBuffer.subarray(0, probeBytes))) {
                return {
                    success: false,
                    error: 'Binary files cannot be previewed safely in text mode.',
                    isBinary: true,
                    size
                }
            }

            if (previewBytes > probeBytes) {
                await fileHandle.read(previewBuffer, probeBytes, previewBytes - probeBytes, probeBytes)
            }

            const content = previewBuffer.toString('utf-8')
            const truncated = size > PREVIEW_MAX_BYTES

            return {
                success: true,
                content,
                size,
                previewBytes,
                truncated,
                modifiedAt: stats.mtimeMs
            }
        } finally {
            await fileHandle.close().catch(() => undefined)
        }
    } catch (err: any) {
        log.error('Failed to read file:', err)
        return { success: false, error: err.message }
    }
}

export async function handleReadBinaryFile(_event: Electron.IpcMainInvokeEvent, filePath: string) {
    log.debug('IPC: readBinaryFile', filePath)

    try {
        return await readBinaryPreviewFile(filePath)
    } catch (err: any) {
        log.error('Failed to read binary file:', err)
        return { success: false, error: err.message }
    }
}

export async function handleReadTextFileFull(_event: Electron.IpcMainInvokeEvent, filePath: string) {
    log.debug('IPC: readTextFileFull', filePath)

    try {
        const fileHandle = await fsOpen(filePath, 'r')
        try {
            const fileStats = await fileHandle.stat()
            const probeBytes = Math.min(BINARY_DETECTION_BYTES, fileStats.size)
            const probeBuffer = Buffer.alloc(probeBytes)
            if (probeBytes > 0) {
                await fileHandle.read(probeBuffer, 0, probeBytes, 0)
            }

            if (isLikelyBinaryBuffer(probeBuffer.subarray(0, probeBytes))) {
                return {
                    success: false,
                    error: 'Binary files cannot be edited in text mode.',
                    isBinary: true,
                    size: fileStats.size
                }
            }

            const fullText = await fileHandle.readFile({ encoding: 'utf-8' })
            return {
                success: true,
                content: fullText,
                size: fileStats.size,
                modifiedAt: fileStats.mtimeMs
            }
        } finally {
            await fileHandle.close().catch(() => undefined)
        }
    } catch (err: any) {
        log.error('Failed to read full text file:', err)
        return { success: false, error: err.message }
    }
}

export async function handleGetPathInfo(_event: Electron.IpcMainInvokeEvent, targetPath: string) {
    log.info('IPC: getPathInfo', targetPath)

    try {
        const normalizedTargetPath = String(targetPath || '').trim()
        if (!normalizedTargetPath) {
            return { success: false, error: 'Path is required.' }
        }

        const resolvedTargetPath = resolve(normalizedTargetPath)

        if (!(await pathExists(resolvedTargetPath))) {
            return {
                success: true,
                path: resolvedTargetPath,
                name: basename(resolvedTargetPath),
                exists: false,
                type: null
            }
        }

        const targetStats = await lstat(resolvedTargetPath)
        return {
            success: true,
            path: resolvedTargetPath,
            name: basename(resolvedTargetPath),
            exists: true,
            type: targetStats.isDirectory() ? 'directory' : 'file'
        }
    } catch (err: any) {
        log.error('Failed to get path info:', err)
        return { success: false, error: err.message }
    }
}
