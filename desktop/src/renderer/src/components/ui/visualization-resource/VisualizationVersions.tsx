import { useEffect, useRef, useState, type ReactNode } from 'react'
import { GitCompareArrows, RotateCcw } from 'lucide-react'
import type { VisualizationResource, VisualizationRevision } from '@shared/visualization-resources'
import { visualizationDate } from './visualization-resource-utils'

// Only visible cards own a frame or scene. Thumbnails cannot take keyboard focus.
function Thumbnail({ children }: { children: ReactNode }) {
    const ref = useRef<HTMLDivElement>(null)
    const [visible, setVisible] = useState(false)
    useEffect(() => {
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
        observer.observe(ref.current!)
        return () => observer.disconnect()
    }, [])
    return <div ref={ref} inert aria-hidden="true" className="pointer-events-none relative h-10 w-[68px] shrink-0 overflow-hidden rounded-md bg-[var(--color-bg)]">
        {visible && <div className="absolute left-0 top-0 flex h-[800%] w-[800%] origin-top-left scale-[0.125] flex-col [&_button]:hidden">{children}</div>}
    </div>
}

export function VisualizationVersions({ resource, version, preview, open, compare, restore }: {
    resource: VisualizationResource; version: number; preview: (item: VisualizationRevision) => ReactNode
    open: (version: number) => void; compare: (version: number) => void; restore?: (item: VisualizationRevision) => void
}) {
    return <ol className="mx-auto flex w-full max-w-2xl flex-col gap-1 p-2">
        {[...resource.versions].reverse().map((item,index) => {
            const selected = item.version === version
            const latest = item.version === resource.latestVersion
            return <li key={item.version} data-zyra-part="workspace.resourceVersion" className={`visualization-history-row group relative flex min-w-0 items-center gap-3 rounded-lg p-2 ${selected ? 'bg-[var(--surface-active)]' : 'hover:bg-[var(--surface-hover)]'}`} style={{ animationDelay:`${Math.min(5,index)*25}ms` }}>
                <Thumbnail>{preview(item)}</Thumbnail>
                <div className="min-w-0">
                    <button type="button" aria-pressed={selected} aria-current={latest ? 'true' : undefined} title={item.changeNote || item.summary || item.title} onClick={() => open(item.version)} className="block text-xs font-medium after:absolute after:inset-0 aria-pressed:text-[var(--accent-primary)]">Version {item.version}</button>
                    <time className="mt-0.5 block truncate text-[10px] text-sparkle-text-muted" dateTime={item.createdAt}>{visualizationDate(item.createdAt)}</time>
                </div>
                <div data-hover-actions="workspace.resourceVersion" className="relative ml-auto flex gap-1 text-sparkle-text-secondary opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                            {!selected && <button type="button" aria-label={`Compare v${item.version} with v${version}`} title={`Compare with v${version}`} className="rounded p-1 hover:bg-[var(--surface-hover)]" onClick={() => compare(item.version)}><GitCompareArrows size={14}/></button>}
                            {!latest && restore && <button type="button" aria-label={`Restore v${item.version} as new version`} title="Restore as a new version" className="rounded p-1 hover:bg-[var(--surface-hover)]" onClick={() => restore(item)}><RotateCcw size={14}/></button>}
                </div>
            </li>
        })}
    </ol>
}
