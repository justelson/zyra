import type { FileSystemVolume } from '@shared/filesystem-volumes'
import { folderKey } from './general-files-model'

export type Drive = { path: string; capacity?: FileSystemVolume }
type RootResult = { success: true; roots: string[]; volumes?: FileSystemVolume[] } | { success: false }

function withCapacity(roots: string[], volumes: FileSystemVolume[] = []): Drive[] {
    const capacities = new Map(volumes.map(volume => [folderKey(volume.path), volume]))
    return roots.map(path => ({ path, capacity: capacities.get(folderKey(path)) }))
}

// Both stages are shared across tab changes. A slow or unavailable volume must not
// hide other roots, or remove a mounted drive which reports no capacity.
export function readExplorerDrives(read: (mode?: 'names') => Promise<RootResult>) {
    const first = read('names').catch(() => null)
    const names = first.then(result => result?.success ? withCapacity(result.roots, result.volumes) : null)
    const complete = first.then(async result => {
        if (!result?.success || result.volumes) return names // Single-stage platforms and legacy hosts.
        const details = await read().catch(() => null)
        return details?.success ? withCapacity(result.roots, details.volumes) : names
    })
    return { names, complete }
}
