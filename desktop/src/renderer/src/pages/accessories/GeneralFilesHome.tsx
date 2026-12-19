import { createContext, useState } from 'react'
import { ChevronRight, FolderOpen, House, Star } from 'lucide-react'
import type { InspectorExplorerView } from '@/components/ui/file-preview/inspectorExplorerPreferences'
import { FileSystemEntryIcon } from '@/components/ui/file-preview/FileSystemEntryIcon'
import { folderKey, folderLocation, type Location } from './general-files-model'
import { GeneralFilesDrives, SidebarDrives, type useExplorerDrives } from './GeneralFilesDrives'

export type ExplorerLocations = {
    home: boolean
    locations: Location[]
    projects: Location[]
    favorites: string[]
    recent: string[]
    storage: ReturnType<typeof useExplorerDrives>
    busy: boolean
    goHome: () => void
    back?: () => void
    forward?: () => void
    onChoose: () => void
    onOpen: (path: string) => void
    onFavorite: (path: string) => void
    onClear: () => void
    view: InspectorExplorerView
    changeView: (view: InspectorExplorerView) => void
    paneWidth: number
    setPaneWidth: (width:number) => void
}
export const ExplorerLocationsContext = createContext<ExplorerLocations | null>(null)

function places(model: ExplorerLocations) {
    const known = new Map([...model.projects, ...model.locations].map(entry => [folderKey(entry.path),entry]))
    const pinned = model.favorites.map(path => known.get(folderKey(path)) || folderLocation(path))
    const favorites = new Set(model.favorites.map(folderKey))
    return [...pinned, ...model.locations.filter(item => !favorites.has(folderKey(item.path)))]
}

export function ExplorerPlaces({ model, current, light, close }: {model: ExplorerLocations; current:string; light:boolean; close:()=>void}) {
    const row = 'flex h-[29px] w-full items-center gap-2 rounded-md px-2 text-[12px] text-sparkle-text-secondary hover:bg-[var(--surface-hover)] aria-[current=page]:bg-[var(--surface-active)] aria-[current=page]:text-sparkle-text'
    return <>
        <nav aria-label="Explorer locations" className="project-surface-scrollbar max-h-[52%] shrink-0 overflow-y-auto p-1">
        <button type="button" className={row} aria-current={model.home?'page':undefined} onClick={()=>{close();model.goHome()}}><House size={16} className="text-[var(--accent-primary)]"/>Home</button>
        {places(model).map(({path,label}) => {
            const pinned = model.favorites.some(item => folderKey(item) === folderKey(path))
            const action = `${pinned ? 'Remove from favorites' : 'Add to favorites'}: ${label}`
            return <div key={path} className="group relative">
                <button type="button" title={path} aria-current={!model.home && folderKey(current)===folderKey(path)?'page':undefined} className={`${row} pr-8`} onClick={()=>{close();model.onOpen(path)}}>
                    <FileSystemEntryIcon path={path} light={light} kind="directory" size={17}/><span className="truncate">{label}</span>
                </button>
                <button type="button" aria-label={action} title={action} aria-pressed={pinned} onClick={() => model.onFavorite(path)} className={`absolute right-0.5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded hover:bg-[var(--surface-hover)] ${pinned ? 'text-amber-500' : 'text-sparkle-text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'}`}>
                    <Star size={12} fill={pinned ? 'currentColor' : 'none'}/>
                </button>
            </div>
        })}
        <button type="button" className={row} onClick={()=>{close();model.onChoose()}} disabled={model.busy}><FolderOpen size={16}/>Open folder…</button>
        </nav>
        <SidebarDrives {...model.storage} current={model.home ? null : current} busy={model.busy}
            open={path => { close(); model.onOpen(path) }} />
    </>
}

export function GeneralFilesHome({model,query,icons,light}:{model:ExplorerLocations;query:string;icons:boolean;light:boolean}) {
    const [selection,setSelection] = useState('')
    const favoriteKeys = new Set(model.favorites.map(folderKey))
    const { storage } = model
    const quick = places(model)
    const known = new Set([...quick, ...storage.drives].map(item => folderKey(item.path)))
    const projects = model.projects.filter(item => !known.has(folderKey(item.path)))
    for (const item of projects) known.add(folderKey(item.path))
    const recent = model.recent.filter(path => !known.has(folderKey(path))).map(folderLocation)
    const term = query.trim().toLowerCase()
    const drives = storage.drives.filter(drive => !term || `drive ${drive.path}`.toLowerCase().includes(term))
    const groups: [string,Location[]][] = [['Recent folders',recent],['Projects',projects]]
    if (term) groups.unshift(['Locations',quick])
    const visible=groups.map(([heading,items])=>({heading,items:items.filter(item=>!term || `${item.label} ${item.path}`.toLowerCase().includes(term))})).filter(group=>group.items.length)
    return <section aria-label="File Explorer Home" className="project-surface-scrollbar min-h-0 flex-1 overflow-auto px-1 pb-2">
        {(!term || drives.length > 0) && <GeneralFilesDrives {...storage} drives={drives} selection={selection} select={setSelection} open={model.onOpen} busy={model.busy} />}
        {term && !visible.length && !drives.length && !storage.loading && <p className="p-3 text-xs text-sparkle-text-muted">No matching locations</p>}
        {visible.map(({heading,items})=><details className="files-shortcuts" open key={heading+term}>
            <summary className="flex h-8 cursor-pointer select-none items-center gap-1 border-b border-[var(--surface-divider)] px-1 text-[11px] font-medium text-sparkle-text-secondary"><ChevronRight size={13}/>{heading}
                {heading==='Recent folders' && <button type="button" aria-label="Clear recent folders" onClick={event=>{event.preventDefault();model.onClear()}} className="ml-auto rounded px-2 py-1 hover:bg-[var(--surface-hover)]">Clear</button>}
            </summary>
            <div className={icons?'grid grid-cols-[repeat(auto-fill,minmax(108px,1fr))] gap-1 py-1':'py-1'}>
                {items.map(({label,path})=>{
                    const id=heading+folderKey(path)
                    const pinned=favoriteKeys.has(folderKey(path))
                    const action=`${pinned?'Remove from favorites':'Add to favorites'}: ${label}`
                    return <div key={id} className={`group relative flex min-w-0 items-center rounded-md hover:bg-[var(--surface-hover)] ${selection===id?'bg-[var(--surface-active)]':''}`}>
                        <button type="button" title={path} disabled={model.busy} className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-[12px] ${icons?'h-[88px] flex-col justify-center':'h-[29px]'}`}
                            onClick={e=>{setSelection(id);if(!e.detail)model.onOpen(path)}} onDoubleClick={()=>model.onOpen(path)}>
                            <FileSystemEntryIcon path={path} kind="directory" light={light} size={icons?40:18}/>
                            <span className={`truncate font-medium ${icons?'max-w-full':'w-[38%] min-w-0'}`}>{label}</span>
                            {!icons && <span className="min-w-0 flex-1 truncate text-[11px] text-sparkle-text-muted" dir="rtl"><bdi>{path}</bdi></span>}
                        </button>
                        <button type="button" aria-label={action} title={action} aria-pressed={pinned} onClick={()=>model.onFavorite(path)} className={`grid size-6 shrink-0 place-items-center rounded hover:bg-[var(--surface-hover)] ${icons?'absolute right-1 top-1':'mr-1'} ${pinned?'text-amber-500':'text-sparkle-text-muted opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100'}`}><Star size={13} fill={pinned?'currentColor':'none'}/></button>
                    </div>
                })}
            </div>
        </details>)}
    </section>
}
