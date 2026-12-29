import { watch, type FSWatcher } from 'node:fs'
import { dirname } from 'node:path'
import type { UsageHarness } from '../../../shared/assistant/usage-summary'
import type { HarnessRoot } from './harness-roots'

// Keep only cheap native notifications between reads. A write never launches
// a worker by itself, and the watcher retains no filenames or message data.
export class HarnessChanges {
    private readonly handles = new Map<string,FSWatcher>()
    private readonly changed = new Set<UsageHarness>()
    private readonly since = new Map<UsageHarness,number>()

    take(roots: readonly HarnessRoot[]) {
        // On Linux Node emulates recursion by visiting each folder. Avoid
        // replacing an expensive periodic scan with an expensive watcher tree.
        if (process.platform !== 'win32' && process.platform !== 'darwin') return {}
        const active = new Set<string>()
        for (const root of roots) {
            const paths = root.database ? [dirname(root.database)] : root.paths
            let complete = true
            for (const path of paths) {
                const key = root.id + '\0' + path
                active.add(key)
                if (this.handles.has(key)) continue
                // Missing project folders count too. Probing hundreds of them
                // synchronously on every open would make the main process stall.
                if (active.size > 32 || this.handles.size >= 32 || path.startsWith('\\\\')) { complete = false; continue }
                try {
                    const listener = watch(path, { recursive: true, persistent: false }, () => this.changed.add(root.id))
                    listener.on('error', () => {
                        listener.close()
                        if (this.handles.get(key) !== listener) return
                        this.handles.delete(key)
                        this.since.delete(root.id)
                        this.changed.add(root.id)
                    })
                    this.handles.set(key,listener)
                    if (this.since.has(root.id)) this.changed.add(root.id)
                } catch (error) {
                    // Missing roots are probed again on the next read, so a
                    // newly installed agent is detected without watching HOME.
                    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') complete = false
                }
            }
            if (complete && !this.since.has(root.id)) this.since.set(root.id,Date.now())
            if (!complete) this.since.delete(root.id)
        }
        for (const [key,listener] of this.handles) if (!active.has(key)) {
            listener.close()
            this.handles.delete(key)
        }
        const dirty = [...this.changed]
        this.changed.clear()
        return { dirty, watchedSince: Object.fromEntries(this.since) }
    }

    close() {
        for (const handle of this.handles.values()) handle.close()
        this.handles.clear()
        this.changed.clear()
        this.since.clear()
    }
}
