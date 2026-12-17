export type FileSystemVolume = { path: string; total: number; free: number }

export function fileSystemRoots(entries: readonly { mount: string; size: number; available: number }[], windows: boolean) {
    const roots = new Set<string>()
    const volumes = new Map<string, FileSystemVolume>()
    for (const { mount, size, available } of entries) {
        if (!mount) continue
        const path = windows ? mount.replace(/[\\/]+$/, '') + '\\' : mount
        roots.add(path)
        if (Number.isFinite(size) && size > 0 && Number.isFinite(available) && available >= 0 && available <= size) {
            volumes.set(path, { path, total: size, free: available })
        }
    }
    if (!roots.size) roots.add(windows ? 'C:\\' : '/')
    return { roots: [...roots].sort(), volumes: [...volumes.values()] }
}
