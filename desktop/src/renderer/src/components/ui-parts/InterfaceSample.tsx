import { Folder, MessageSquare, Pin, Sparkles } from 'lucide-react'
import { DEFAULT_ROW_LAYOUT } from '@shared/sidebar-row-layout'
import { SidebarRowContents } from './SidebarRowContents'
import { editablePart, useInterfaceEditor } from './UiPartsRuntime'

function RowSample() {
    const { visible } = useInterfaceEditor()
    return <div className="w-full max-w-[20rem] rounded-xl border border-[var(--surface-divider)] bg-[var(--surface-sidebar)] p-2">
        <div className="relative rounded-md" data-zyra-part="sidebar.chatRow" data-row-layout="card" data-zyra-state="pinned working">
            <SidebarRowContents layout={visible.sidebarRowLayout ?? DEFAULT_ROW_LAYOUT} content={{
                title: <span data-zyra-part="sidebar.chatRow.title" className="block min-w-0 truncate"><span className="block truncate">Refine the project overview</span></span>,
                time: <span data-zyra-part="sidebar.chatRow.activityIndicator" className="text-[var(--accent-primary)]">Working 2m</span>,
                projectIcon: <MessageSquare size={13} />, projectName: <span className="truncate" data-zyra-part="sidebar.chatRow.context">Design</span>,
                pin: <Pin size={12} />,
                workspace: form => <><Folder size={13} />{form === 'compact' ? null : 'Studio'}</>,
                model: form => <span className="inline-flex min-w-0 items-center gap-1 truncate" data-zyra-part="sidebar.chatRow.model">
                    <Sparkles size={12} />{form === 'compact' ? null : 'Assistant'}
                </span>
            }} />
        </div>
    </div>
}

export function InterfaceSample() {
    const { selected, select, compare, setCompare, changed } = useInterfaceEditor()
    return <div className="rounded-xl border border-[var(--settings-border)] bg-[var(--settings-control)]">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 text-xs text-[var(--settings-text-secondary)]">
            <span>{compare ? 'Saved appearance' : 'Preview'}</span>
            {changed && <button type="button" className="text-[var(--accent-primary)]" onClick={() => setCompare(!compare)}>
                {compare ? 'Show proposed appearance' : 'Show saved appearance'}
            </button>}
        </div>
        <div className="flex min-h-44 items-center justify-center p-4 text-sm" data-interface-sample onClick={event => {
            const part = editablePart(event.target)
            if (part && event.currentTarget.contains(part.element)) select(part.id)
        }}>
            {selected.startsWith('sidebar') ? <RowSample />
                : selected.startsWith('chat.') ? <div className="flex w-full max-w-sm flex-col gap-3 rounded-lg bg-sparkle-bg p-3 text-xs" data-zyra-part="chat.timeline">
                    <div data-zyra-part="chat.header" className="font-medium">Design review</div>
                    <span data-zyra-part="chat.userMessage" className="self-end rounded-xl bg-[var(--surface-floating)] px-3 py-2">What changed?</span>
                    <span data-zyra-part="chat.assistantMessage" className="self-start p-1">The new layout gives titles more room.</span>
                    <span data-zyra-part="chat.composer" className="rounded-xl border border-[var(--surface-divider)] bg-[var(--surface-floating)] px-3 py-3 text-sparkle-text-muted">Message Zyra…</span>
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
