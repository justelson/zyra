import { createHash } from 'node:crypto'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Fingerprint file names and bytes, not just the manifest or package version. */
export async function extensionSnapshot(root: string, local = false) {
    const hash = createHash('sha256')
    let count = 0, bytes = 0
    async function visit(path: string) {
        const file = join(root, path)
        const info = await lstat(file)
        if (++count > 20000 || (bytes += info.size) > 256 * 1024 * 1024) throw new Error('Extension folder is too large.')
        if (info.isDirectory()) {
            hash.update(JSON.stringify(['directory', path]))
            for (const name of (await readdir(file)).sort()) {
                if (!local || name !== 'node_modules') await visit(join(path, name))
            }
        } else if (info.isFile()) {
            hash.update(JSON.stringify(['file', path, info.size])).update(await readFile(file))
        } else throw new Error('Extension folders cannot contain links or special files.')
    }
    await visit('')
    return hash.digest('hex')
}
