import { useEffect, useRef, type CSSProperties } from 'react'
import { Folder, Home, Plus, Star, X } from 'lucide-react'
import { AccessoryHeaderPortal } from './AccessoryHeaderContext'
import { folderLocation, type FolderTab } from './general-files-model'

type Props = {
    tabs: FolderTab[]
    active: number | null
    pinned: boolean
    busy: boolean
    onActivate: (id: number | null) => void
    onClose: (id: number) => void
    onFavorite: () => void
    onChoose: () => void
}

const iconButton = 'grid size-6 shrink-0 place-items-center rounded-md hover:bg-[var(--surface-hover)] hover:text-sparkle-text disabled:opacity-50'
const tabStyle = (selected: boolean) => selected ? 'bg-[var(--surface-hover)] text-sparkle-text' : 'hover:bg-[var(--surface-hover)]'

export function GeneralFilesTabs({ tabs, active, pinned, busy, onActivate, onClose, onFavorite, onChoose }: Props) {
    const selected = useRef<HTMLDivElement>(null)
    useEffect(() => { selected.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [active])
    const favorite = pinned ? 'Remove from favorites' : 'Add to favorites'
    return <AccessoryHeaderPortal draggable>
        <nav aria-label="Folder tabs" className="flex h-full min-w-0 items-center gap-1 px-1.5 text-[11px] text-sparkle-text-secondary" style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}>
            <button type="button" title="Home" aria-label="Home" aria-current={active === null ? 'page' : undefined} onClick={() => onActivate(null)} className={`${iconButton} ${tabStyle(active === null)}`}><Home size={14} /></button>
            <div className="no-scrollbar flex min-w-0 gap-1 overflow-x-auto" onWheel={event => { if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY }}>
                {tabs.map(tab => {
                    const label = folderLocation(tab.current).label
                    const current = active === tab.id
                    const close = tab.preview ? `Close the preview in ${label} first` : `Close ${label}`
                    return <div key={tab.id} ref={current ? selected : null} className={`flex h-6 max-w-[162px] shrink-0 items-center rounded-md ${tabStyle(current)}`}>
                        <button type="button" aria-current={current ? 'page' : undefined} title={tab.current} onClick={() => onActivate(tab.id)} className="flex h-full min-w-0 items-center gap-1.5 pl-2 pr-1">
                            <Folder size={13} className="shrink-0 text-amber-500" /><span className="truncate">{label}</span>
                        </button>
                        <button type="button" title={close} aria-label={close} disabled={tab.preview} onClick={() => onClose(tab.id)} className={iconButton}><X size={12} /></button>
                    </div>
                })}
            </div>
            {active !== null && <button type="button" aria-label={favorite} title={favorite} aria-pressed={pinned} onClick={onFavorite} className={`${iconButton} ${pinned ? 'text-amber-500' : ''}`}><Star size={14} fill={pinned ? 'currentColor' : 'none'} /></button>}
            <button type="button" disabled={busy} aria-label="Choose folder" title="Open folder in new tab" onClick={onChoose} className={iconButton}><Plus size={15} /></button>
        </nav>
        <span aria-hidden="true" className="min-w-5 flex-1 self-stretch" />
    </AccessoryHeaderPortal>
}
