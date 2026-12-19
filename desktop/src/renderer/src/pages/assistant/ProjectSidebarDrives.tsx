import { createContext, useContext, useState } from 'react'
import { ArrowLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { SidebarDrives, useExplorerDrives } from '../accessories/GeneralFilesDrives'

export const ProjectDriveNavigation = createContext<{
    drive: string | null
    select: (path: string | null) => void
} | null>(null)

export function ProjectSidebarDrives({ current, close }: { current: string; close: () => void }) {
    const navigation = useContext(ProjectDriveNavigation)
    const storage = useExplorerDrives(null)
    const [expanded, setExpanded] = useState(true)
    if (!navigation) return null
    const open = (path: string | null) => {
        close()
        navigation.select(path)
    }
    return (
        <section className="mt-auto flex max-h-[35%] min-h-0 shrink-0 flex-col border-t border-[var(--surface-divider)]" aria-label="Drive shortcuts">
            <div className="mx-1 flex h-8 shrink-0 items-center gap-1 text-[11px] font-medium text-sparkle-text-secondary">
                <button type="button" className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded px-1 hover:bg-[var(--surface-hover)]" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
                    <ChevronRight size={13} className={expanded ? 'rotate-90' : ''}/>Drives
                </button>
                <button type="button" title="Refresh drives" aria-label="Refresh drives" disabled={storage.loading} onClick={storage.refresh} className="grid size-6 place-items-center rounded hover:bg-[var(--surface-hover)]">
                    <RefreshCw size={13} className={storage.loading ? 'animate-spin motion-reduce:animate-none' : ''}/>
                </button>
            </div>
            {navigation.drive && <button type="button" onClick={() => open(null)} className="mx-1 flex h-7 shrink-0 items-center gap-2 rounded px-2 text-[11px] text-sparkle-text-secondary hover:bg-[var(--surface-hover)]"><ArrowLeft size={13}/>Back to project</button>}
            {expanded && <SidebarDrives {...storage} current={navigation.drive ? current : null} open={open} busy={false} divider={false}/>}
        </section>
    )
}
