import { useEffect, useState } from 'react'
import { ChevronRight, HardDrive, RefreshCw } from 'lucide-react'
import { readExplorerDrives, type Drive } from './general-files-drives'
import { folderKey } from './general-files-model'

let pending: ReturnType<typeof readExplorerDrives> | undefined
let cached: { drives: Drive[]; time: number } | undefined

export function useExplorerDrives(activeTab: number | null) {
    const [drives, setDrives] = useState<Drive[]>(() => cached?.drives ?? [])
    const [loading, setLoading] = useState(!cached)
    const [revision, setRevision] = useState(0)
    useEffect(() => {
        if (cached && Date.now() - cached.time < 30_000) {
            setDrives(cached.drives)
            setLoading(false)
            return
        }
        let current = true
        setLoading(true)
        if (!pending) {
            pending = readExplorerDrives(mode => window.devscope.getFileSystemRoots(mode))
            pending.complete.then(drives => {
                if (drives) cached = { drives, time: Date.now() }
                pending = undefined
            })
        }
        pending.names.then(roots => {
            if (!current || !roots) return
            setDrives(previous => roots.map(root => root.capacity ? root : previous.find(d => d.path === root.path) ?? root))
        })
        pending.complete.then(next => {
            if (!current) return
            if (next) setDrives(next)
            setLoading(false)
        })
        return () => { current = false }
    }, [revision, activeTab])
    return { drives, loading, refresh: () => { cached = undefined; setRevision(value => value + 1) } }
}

function size(bytes: number) {
    if (!bytes) return '0 B'
    const unit = Math.min(5, Math.max(0, Math.floor(Math.log2(bytes) / 10)))
    const amount = bytes / 1024 ** unit
    return `${Number(amount.toFixed(amount < 10 ? 2 : 1))} ${['B','KB','MB','GB','TB','PB'][unit]}`
}

function driveInfo({ path, capacity }: Drive, loading: boolean) {
    const letter = /^[a-z]:[\\/]$/i.test(path) ? path.slice(0, 2) : null
    const name = letter ? `Drive (${letter})` : path
    const used = capacity ? 100 * (capacity.total - capacity.free) / capacity.total : 0
    const summary = capacity ? `${size(capacity.free)} free of ${size(capacity.total)}` : loading ? 'Checking space…' : 'Capacity unavailable'
    const title = capacity ? `${path} · ${size(capacity.total - capacity.free)} used · ${summary}` : path
    return { name, letter, used, summary, title }
}

function SpaceMeter({ used, compact = false }: { used: number; compact?: boolean }) {
    return <span role="meter" aria-label="Space used" aria-valuenow={Number(used.toFixed(2))} aria-valuemin={0} aria-valuemax={100}
        className={`overflow-hidden rounded-sm bg-[var(--surface-divider)] ${compact ? 'h-1' : 'h-1.5'}`}>
        <span className="block h-full rounded-sm" style={{width:`${used}%`,background:used >= 90 ? 'var(--status-danger, #ef5350)' : 'var(--accent-primary)'}}/>
    </span>
}

export function SidebarDrives({ drives, loading, refresh, current, open, busy, divider = true }: ReturnType<typeof useExplorerDrives> & {
    divider?: boolean
    current: string | null; open: (path: string) => void; busy: boolean
}) {
    return <>
        {divider && <div aria-hidden="true" data-drive-divider className="mx-3 h-px shrink-0 bg-[var(--surface-divider)]"/>}
        <nav aria-label="Drives" className="project-surface-scrollbar min-h-0 overflow-y-auto p-1">
            {!drives.length && <button type="button" disabled={loading} onClick={refresh} className="h-7 px-2 text-[11px] text-sparkle-text-muted">
                {loading ? 'Loading drives…' : 'Refresh drives'}
            </button>}
            {drives.map(drive => {
                const { name, letter, used, summary, title } = driveInfo(drive, loading)
                return <button key={drive.path} type="button" title={title} aria-label={`${name}, ${summary}`} disabled={busy}
                    aria-current={current && folderKey(current) === folderKey(drive.path) ? 'page' : undefined}
                    className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sparkle-text-secondary hover:bg-[var(--surface-hover)] aria-[current=page]:bg-[var(--surface-active)]"
                    onClick={() => open(drive.path)}>
                    <HardDrive size={17} className="shrink-0"/>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="flex items-baseline gap-2 text-[11px] leading-4">
                            <span className="max-w-[42%] truncate font-medium text-sparkle-text">{letter || name}</span>
                            <span className="ml-auto truncate tabular-nums text-sparkle-text-muted">{summary}</span>
                        </span>
                        {drive.capacity && <SpaceMeter used={used} compact/>}
                    </span>
                </button>
            })}
        </nav>
    </>
}

export function GeneralFilesDrives({ drives, loading, refresh, selection, select, open, busy }: ReturnType<typeof useExplorerDrives> & {
    selection: string; select: (path: string) => void; open: (path: string) => void; busy: boolean
}) {
    return <details className="files-shortcuts" open>
        <summary className="flex h-8 cursor-pointer select-none items-center gap-1 border-b border-[var(--surface-divider)] px-1 text-[11px] font-medium text-sparkle-text-secondary">
            <ChevronRight size={13}/>Devices and drives
            <button type="button" title="Refresh drives" aria-label="Refresh drives" disabled={loading} className="ml-auto grid size-6 place-items-center rounded hover:bg-[var(--surface-hover)]"
                onClick={event => { event.preventDefault(); refresh() }}><RefreshCw size={13} className={loading ? 'animate-spin motion-reduce:animate-none' : ''}/></button>
        </summary>
        {!drives.length && <p role="status" className="px-2 py-3 text-xs text-sparkle-text-muted">{loading ? 'Loading drives…' : 'No drives available'}</p>}
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,235px),1fr))] gap-x-2 gap-y-1 py-1">
            {drives.map(drive => {
                const { path, capacity } = drive
                const { name, used, summary, title } = driveInfo(drive, loading)
                return <button type="button" key={path} data-explorer-drive={path} disabled={busy} aria-label={`${name}, ${summary}`} title={title}
                    className={`flex min-w-0 items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-[var(--surface-hover)] ${selection === path ? 'bg-[var(--surface-active)]' : ''}`}
                    onClick={event => { select(path); if (!event.detail) open(path) }} onDoubleClick={() => open(path)}>
                    <HardDrive size={30} strokeWidth={1.5} className="shrink-0 text-sparkle-text-secondary"/>
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                        <span className="truncate text-xs font-medium">{name}</span>
                        {capacity ? <SpaceMeter used={used}/> : <span className="h-1.5"/>}
                        <span className="truncate text-[11px] tabular-nums text-sparkle-text-muted">{summary}</span>
                    </span>
                </button>
            })}
        </div>
    </details>
}
