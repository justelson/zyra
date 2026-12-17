import { createContext, useContext, useMemo, useState } from 'react'
import { ChevronRight, Pin, PinOff } from 'lucide-react'
import type { AssistantChatScopeRoot } from '@shared/assistant/contracts'
import { FileSystemEntryIcon } from '../../components/ui/file-preview/FileSystemEntryIcon'
import { getPathName, normalizePathKey } from '../../components/ui/file-preview/previewNavigationSidebar.tree'
import type { AssistantDiffTarget } from './assistant-diff-types'
import { loadShortcuts, owningRoot, storeShortcuts, type Shortcut, type WorkingFile } from './assistant-files-priorities'

export const FileScope = createContext<{
    general?: boolean
    visible?: boolean
    roots: AssistantChatScopeRoot[]
    active?: AssistantChatScopeRoot | null
    working: Map<string, WorkingFile>
    sessionId?: string
    openChange?: (target: AssistantDiffTarget) => void
    switchLocation: (root: string, item?: Shortcut) => void
} | null>(null)

export function useProjectShortcuts() {
    const scope = useContext(FileScope)
    const project = scope?.roots.find(root => root.kind === 'project-home') || scope?.active
    const key = `zyra:files:pins:${project?.id}:${normalizePathKey(project?.path || '')}`
    const [stored, setStored] = useState(() => ({ key, items:loadShortcuts(key) }))
    if (stored.key !== key) setStored({ key, items:loadShortcuts(key) })
    return useMemo(() => {
        if (!scope || scope.general || !project || stored.key !== key) return null
        const allowed = (item: Shortcut) => !!owningRoot(scope.roots, item.path)
        const pins = stored.items.filter(allowed)
        const pinned = (path:string) => pins.some(item => normalizePathKey(item.path) === normalizePathKey(path))
        const toggle = (item:Shortcut) => {
            if (!allowed(item)) return
            const items = pinned(item.path) ? stored.items.filter(other => normalizePathKey(other.path) !== normalizePathKey(item.path)) : [item, ...stored.items].slice(0,32)
            storeShortcuts(key, items)
            setStored({key, items})
        }
        const working = [...scope.working.values()].filter(item => allowed(item) && !pinned(item.path)).slice(0,5)
        return { pins, toggle, pinned, working, priorityPaths: [...pins, ...working].map(item => item.path) }
    }, [scope, project, key, stored])
}

export function ProjectFileShortcuts({ shortcuts, open, light }: {
    shortcuts: ReturnType<typeof useProjectShortcuts>
    open: (item:Shortcut) => void
    light: boolean
}) {
    const scope = useContext(FileScope)
    if (!scope || !shortcuts || !shortcuts.working.length && !shortcuts.pins.length) return null
    function group(title:string, items:WorkingFile[]) {
        if (!items.length || !scope || !shortcuts) return null
        return <details open className="files-shortcuts">
            <summary className="flex h-7 cursor-pointer select-none items-center gap-1 rounded px-1 text-[11px] font-medium text-sparkle-text-secondary hover:bg-[var(--surface-hover)]"><ChevronRight size={13}/>{title}</summary>
            {items.map(item => {
                const name = getPathName(item.path)
                const key = normalizePathKey(item.path)
                const parent = item.path.replace(/\\/g,'/').split('/').at(-2)
                const target = scope.working.get(key)?.target
                const pinned = shortcuts.pinned(item.path)
                return <div key={key} className="group flex h-7 items-center rounded-md pl-2 pr-1 hover:bg-[var(--surface-hover)] focus-within:bg-[var(--surface-hover)]">
                    <button className="flex h-full min-w-0 flex-1 items-center gap-2 text-left text-[12px]" title={item.path} onClick={() => open(item)}>
                        <FileSystemEntryIcon path={item.path} kind={item.type} light={light} size={17}/>
                        <span className="truncate">{name}</span><span className="min-w-0 max-w-[30%] truncate text-[10px] text-sparkle-text-muted">{parent}</span>
                    </button>
                    <button aria-label={`${pinned ? 'Unpin' : 'Pin'} ${name}`} title={pinned ? 'Unpin' : 'Pin to project'} className="grid size-6 shrink-0 place-items-center rounded text-sparkle-text-muted opacity-0 hover:text-sparkle-text group-hover:opacity-100 group-focus-within:opacity-100" onClick={() => shortcuts.toggle(item)}>{pinned ? <PinOff size={13}/> : <Pin size={13}/>}</button>
                    {target && scope.openChange && <button className="grid size-6 shrink-0 place-items-center rounded font-mono text-[10px] text-[var(--accent-primary)] hover:bg-[var(--surface-active)]" title="View chat changes" aria-label={`View changes to ${name}`} onClick={() => scope.openChange?.(target)}>{target.isNew || target.changeKind === 'add' ? 'A' : target.changeKind === 'move' ? 'R' : 'M'}</button>}
                </div>
            })}
        </details>
    }
    return <div className="project-surface-scrollbar max-h-[35%] shrink-0 overflow-auto border-b border-[var(--surface-divider)] p-1 text-sparkle-text">{group('Pinned', shortcuts.pins)}{group('Working on', shortcuts.working)}</div>
}
