import { useState } from 'react'
import { Check, Copy, Ellipsis, FileText, Folder, GitCompareArrows, MessageSquare, Pin, PinOff, RotateCcw, Sparkles, SquarePen, Terminal, Trash2, X } from 'lucide-react'
import { UI_PARTS } from '@shared/ui-parts'
import { DEFAULT_ROW_LAYOUT } from '@shared/sidebar-row-layout'
import { SidebarRowContents } from './SidebarRowContents'
import { editablePart, useInterfaceEditor } from './UiPartsRuntime'

const samples = {
    'sidebar.projectRow': [Folder, 'Design studio', Ellipsis, SquarePen],
    'workspace.inspectorTab': [FileText, 'Preview', X],
    'workspace.terminalSession': [Terminal, 'Terminal 1', X],
    'workspace.fileShortcut': [FileText, 'Notes.md', PinOff],
    'workspace.fileRow': [Folder, 'Documents', Ellipsis],
    'workspace.fileHeader': [FileText, 'Notes.md', Copy],
    'workspace.resourceVersion': [GitCompareArrows, 'Version 2', GitCompareArrows, RotateCcw]
} as const

function ActionSample({ area }: { area: keyof typeof samples }) {
    const [Icon, name, Action, Secondary] = samples[area]
    return <div data-zyra-part={area} className="group flex h-9 w-full max-w-xs items-center gap-2 rounded-md bg-[var(--surface-sidebar)] px-3 text-xs">
        <Icon size={14} />{name}
        <span data-hover-actions={area} aria-hidden="true" className={`ml-auto flex gap-3 group-hover:opacity-100 ${area === 'sidebar.projectRow' ? 'opacity-70' : 'opacity-0'}`}>
            <Action size={14} />{Secondary && <Secondary size={14} />}
        </span>
    </div>
}

function RowSample({ hover }: { hover: boolean }) {
    const { visible } = useInterfaceEditor()
    return <div className="w-full max-w-[20rem] rounded-xl border border-[var(--surface-divider)] bg-[var(--surface-sidebar)] p-2">
        <div className="group relative rounded-md hover:bg-[var(--surface-hover)] data-[preview-hover]:bg-[var(--surface-hover)]" data-zyra-part="sidebar.chatRow" data-row-layout="card" data-zyra-state="pinned working" data-preview-hover={hover || undefined}>
            <SidebarRowContents layout={visible.sidebarRowLayout ?? DEFAULT_ROW_LAYOUT} actions={
                <span aria-hidden="true" data-hover-actions="sidebar.chatRow" className="absolute right-0 top-1/2 flex w-[max(3.25rem,52px)] -translate-y-1/2 items-center justify-around opacity-0 group-hover:opacity-100">
                    <Check size={12} /><Ellipsis size={14} />
                </span>
            } content={{
                title: <span data-zyra-part="sidebar.chatRow.title" className="block min-w-0 truncate"><span className="block truncate">Refine the project overview</span></span>,
                time: <span data-zyra-part="sidebar.chatRow.activityIndicator" className="text-[var(--accent-primary)]">Working 2m</span>,
                projectIcon: <MessageSquare size={13} />, projectName: <span className="truncate" data-zyra-part="sidebar.chatRow.context">Design</span>,
                pin: <Pin size={12} />,
                workspace: form => <><Folder size={13} />{form === 'compact' ? null : 'Studio'}</>,
                model: form => <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px]" data-zyra-part="sidebar.chatRow.model">
                    <Sparkles className="shrink-0" size={15} />{form === 'compact' ? null : <span className="inline-flex min-w-0 flex-1"><span data-model-name className="min-w-0 truncate">gpt-6.3-astra</span></span>}
                </span>
            }} />
        </div>
    </div>
}

export function InterfaceSample() {
    const { selected, select, compare, setCompare, changed, minimal } = useInterfaceEditor()
    const [hover, setHover] = useState(false)
    const previewable = !!UI_PARTS.find(part => part.id === selected)?.properties.actionVisibility
    const previewHover = previewable && hover
    return <div className="rounded-xl border border-[var(--settings-border)] bg-[var(--settings-control)]">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 text-xs text-[var(--settings-text-secondary)]">
            <span>{compare ? 'Saved appearance' : 'Preview'}</span>
            {previewable && <label className="inline-flex cursor-pointer items-center gap-1.5"><input type="checkbox" checked={hover} onChange={event => setHover(event.target.checked)} />Preview hover</label>}
            {changed && <button type="button" className="text-[var(--accent-primary)]" onClick={() => setCompare(!compare)}>
                {compare ? 'Show proposed appearance' : 'Show saved appearance'}
            </button>}
        </div>
        <div className="flex min-h-44 items-center justify-center p-4 text-sm" data-interface-sample data-preview-actions={previewHover ? selected : undefined} onClick={event => {
            const part = editablePart(event.target)
            if (part && event.currentTarget.contains(part.element)) select(part.id)
        }}>
            {selected === 'sidebar.chatRow' ? <RowSample hover={previewHover} />
                : Object.hasOwn(samples, selected) ? <ActionSample area={selected as keyof typeof samples} />
                : selected.startsWith('chat.') ? <div className="flex w-full max-w-sm flex-col gap-3 rounded-lg bg-sparkle-bg p-3 text-xs" data-zyra-part="chat.timeline">
                    <div data-zyra-part="chat.header" className="font-medium">Design review</div>
                    <div className="group self-end">
                        <span data-zyra-part="chat.userMessage" className="block rounded-xl bg-[var(--surface-floating)] px-3 py-2">What changed?</span>
                        {selected === 'chat.userMessage' && <span data-hover-actions={selected} className={`mt-1 flex items-center justify-between gap-1 text-[10px] group-hover:opacity-100 ${minimal ? 'opacity-0' : 'opacity-100'}`}>10:28 <Copy size={12} /><Trash2 size={12} /></span>}
                    </div>
                    <span data-zyra-part="chat.assistantMessage" className="group self-start p-1">The new layout gives titles more room.
                        {selected === 'chat.assistantMessage' && <span data-hover-actions={selected} className="mt-1 flex items-center gap-1 opacity-0 group-hover:opacity-100"><Copy size={11} />Copy</span>}
                    </span>
                    <span data-zyra-part="chat.composer" className="rounded-xl border border-[var(--surface-divider)] bg-[var(--surface-floating)] px-3 py-3 text-sparkle-text-muted">
                        {selected === 'chat.composer' && <span className="group mb-2 flex w-fit items-center gap-2 rounded-md border border-[var(--surface-divider)] p-2"><FileText size={13} />Notes.md<X data-hover-actions={selected} size={13} className="opacity-0 group-hover:opacity-100" /></span>}
                        Message Zyra…
                    </span>
                </div> : selected.startsWith('settings.') ? <div data-zyra-part="settings.section" className="w-full max-w-sm rounded-xl border border-[var(--settings-border)] bg-[var(--settings-card)] p-2 text-xs">
                    {['Appearance', 'Keyboard shortcuts'].map(text => <div key={text} data-zyra-part="settings.row" className="rounded-md px-3 py-2.5" >{text}</div>)}
                </div> : <div data-zyra-part={selected} className="flex h-36 w-full max-w-sm gap-2 rounded-lg border border-[var(--surface-divider)] bg-sparkle-bg p-3">
                    <div className="w-1/4 rounded-md bg-[var(--surface-sidebar)]" />
                    <div className="flex flex-1 flex-col gap-3 p-2">
                        <div className="h-2 w-1/3 rounded bg-current opacity-70" />
                        <div className="h-8 rounded-md border border-[var(--surface-divider)] bg-[var(--surface-floating)]" />
                    </div>
                </div>}
        </div>
    </div>
}
