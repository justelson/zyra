import { Archive, ArrowUpRight, Code2, Copy, FolderOpen, MoreHorizontal, Pencil, Pin, PinOff, RotateCcw, Terminal } from 'lucide-react'
import { FileActionsMenu, type FileActionsMenuItem } from '@/components/ui/FileActionsMenu'
import type { DevScopeInstalledIde } from '@shared/contracts/devscope-project-contracts'
import type { PortfolioProject } from './useDevScopePortfolio'

export type ProjectLaunchers = {
    editors: DevScopeInstalledIde[]
    loadEditors: () => void
    run: (path: string, target: 'terminal' | 'files' | 'copy' | 'editor', editorId?: string) => void
}

export function DevScopeProjectActions({ project, launchers, onOpen, onArchive, onPin, onRename }: {
    project: PortfolioProject
    launchers: ProjectLaunchers
    onOpen: () => void
    onArchive: () => void
    onPin: () => void
    onRename: () => void
}) {
    const { path, pinned, archived, displayName } = project
    const items: FileActionsMenuItem[] = [
        { id: 'open', label: 'Open project', icon: <ArrowUpRight size={14} />, onSelect: onOpen },
        { id: 'terminal', label: 'Open terminal here', icon: <Terminal size={14} />, onSelect: () => launchers.run(path, 'terminal') },
        { id: 'files', label: 'Show in folder', icon: <FolderOpen size={14} />, onSelect: () => launchers.run(path, 'files') },
        { id: 'copy', label: 'Copy path', icon: <Copy size={14} />, onSelect: () => launchers.run(path, 'copy') },
        { id: 'pin', label: pinned ? 'Unpin' : 'Pin to top', separatorBefore: true, icon: pinned ? <PinOff size={14} /> : <Pin size={14} />, onSelect: onPin },
        { id: 'rename', label: 'Rename in DevScope', icon: <Pencil size={14} />, onSelect: onRename },
        { id: 'archive', label: archived ? 'Restore' : 'Archive', icon: archived ? <RotateCcw size={14} /> : <Archive size={14} />, onSelect: onArchive }
    ]
    if (launchers.editors.length) {
        const choices = launchers.editors.map(editor => ({
            id: editor.id, label: editor.name, onSelect: () => launchers.run(path, 'editor', editor.id)
        }))
        items.push({
            id: 'editor', icon: <Code2 size={14} />, onSelect: choices[0].onSelect,
            label: choices.length === 1 ? `Open in ${choices[0].label}` : 'Open in editor',
            ...(choices.length > 1 ? { choices, submenuOnly: true } : {})
        })
    }

    return <div className="flex shrink-0 items-center gap-1">
        {pinned && <button type="button" aria-label={`Unpin ${displayName}`} onClick={onPin} className="rounded p-1.5 text-[var(--accent-primary)] hover:bg-white/5"><Pin size={14} /></button>}
        <FileActionsMenu title={`Project actions for ${displayName}`} items={items} onOpen={launchers.loadEditors}
            buttonClassName="text-sparkle-text-secondary hover:text-sparkle-text hover:bg-[var(--surface-hover)]"
            openButtonClassName="bg-[var(--surface-hover)] text-sparkle-text" density="compact" menuWidth={213} containEscape triggerIcon={<MoreHorizontal size={16} />} />
    </div>
}
