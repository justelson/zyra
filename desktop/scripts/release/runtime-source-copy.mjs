import { chmod, copyFile, lstat, mkdir, readdir } from 'node:fs/promises'
import path from 'node:path'
import { mapReleaseWork, runtimeFileConcurrency } from './resource-work.mjs'

// The stage root already exists. Create each directory once, then copy its
// regular files concurrently. Recurse serially so the bound is per stage.
export async function copyRuntimeTree(sourceRoot, targetRoot, relativePath, concurrency = runtimeFileConcurrency()) {
    const source = path.join(sourceRoot, relativePath)
    const target = path.join(targetRoot, relativePath)
    const sourceStats = await lstat(source)
    if (sourceStats.isSymbolicLink()) throw new Error(`Runtime source symlinks are not supported: ${relativePath}`)
    if (sourceStats.isDirectory()) {
        await mkdir(target, { recursive: true })
        const entries = await readdir(source, { withFileTypes: true })
        entries.sort((left, right) => left.name.localeCompare(right.name))
        const copyEntry = entry => copyRuntimeTree(sourceRoot, targetRoot, path.join(relativePath, entry.name), concurrency)
        const files = []
        for (const entry of entries) {
            if (concurrency > 1 && entry.isFile()) files.push(entry)
            else await copyEntry(entry)
        }
        if (files.length) await mapReleaseWork(files, concurrency, copyEntry)
        return
    }
    if (!sourceStats.isFile()) throw new Error(`Unsupported runtime source entry: ${relativePath}`)
    await copyFile(source, target)
    await chmod(target, sourceStats.mode & 0o777)
}
