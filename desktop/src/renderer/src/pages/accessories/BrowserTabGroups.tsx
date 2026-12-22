import { useState, type CSSProperties, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronRight, Pencil, Ungroup } from 'lucide-react'
import { FileActionsMenu } from '@/components/ui/FileActionsMenu'
import { ZyraColorPicker } from '../settings/appearance/ZyraColorPicker'
import { cn } from '@/lib/utils'
import { AssistantBrowserPageIcon } from '../assistant/AssistantBrowserPageIcon'
import { IncognitoIcon } from '@/components/ui/IncognitoIcon'
import type { AssistantBrowserTabState as Tab } from '../assistant/assistant-browser-workspace-state'

const palette = {
    Sky: '#78baff', Indigo: '#8590ff', Violet: '#b59aff', Rose: '#f393bb', Coral: '#ff817a',
    Amber: '#efb260', Lemon: '#f1d86d', Lime: '#a4d774', Mint: '#65cfaa', Slate: '#a3afbe'
}
const presets = Object.values(palette)
export type BrowserTabGroup = { id: string; name: string; color: string; ids: string[]; collapsed: boolean }
export type RenderTab = (tab: Tab) => ReactNode

export function assignGroup(groups: BrowserTabGroup[], next: BrowserTabGroup) {
    const members = new Set(next.ids)
    return [...groups.filter(group => group.id !== next.id).map(group => ({
        ...group, ids: group.ids.filter(id => !members.has(id))
    })).filter(group => group.ids.length), next]
}

// Keep shortcuts, horizontal tabs and native drop positions in the same order as the rail.
export function groupedOrder(tabs: Tab[], groups: BrowserTabGroup[]) {
    const membership = new Map(groups.flatMap(group => group.ids.map(id => [id, group] as const)))
    const rows: (Tab | BrowserTabGroup)[] = []
    const seen = new Set<string>()
    for (const tab of tabs) {
        const group = membership.get(tab.id)
        if (!group) rows.push(tab)
        else if (!seen.has(group.id)) { seen.add(group.id); rows.push(group) }
    }
    return rows
}

export function BrowserGroupEditor({ tabs, groups, initial, activeId, save, cancel }: {
    tabs: Tab[]; groups: BrowserTabGroup[]; initial?: BrowserTabGroup; activeId: string
    save: (group: BrowserTabGroup) => void; cancel: () => void
}) {
    const [name, setName] = useState(initial?.name || '')
    const [color, setColor] = useState(initial?.color || presets[groups.length % presets.length])
    const custom = !presets.includes(color.toLowerCase())
    const [ids, setIds] = useState(initial?.ids || [activeId])
    const members = ids.filter(id => tabs.some(tab => tab.id === id))
    const duplicate = groups.some(group => group.id !== initial?.id && group.name.toLowerCase() === name.trim().toLowerCase())
    const renderRow = (tab: Tab) => {
        const included = members.includes(tab.id)
        const prior = groups.find(group => group.id !== initial?.id && group.ids.includes(tab.id))
        const title = tab.title || 'New tab'
        return <button key={tab.id} type="button" aria-pressed={included} className={cn(
            'flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs transition-colors focus-visible:outline-offset-[-2px]',
            included ? 'bg-[color-mix(in_srgb,var(--accent-primary)_15%,transparent)] hover:bg-[color-mix(in_srgb,var(--accent-primary)_21%,transparent)]' : 'hover:bg-[var(--surface-hover)]'
        )} title={prior ? `${title} · ${prior.name}` : title}
            aria-label={`${included ? 'Remove' : 'Add'} ${title}`} onClick={() => setIds(included ? members.filter(id => id !== tab.id) : [...members, tab.id])}>
            {tab.sessionMode === 'incognito' ? <IncognitoIcon size={15} /> : <AssistantBrowserPageIcon size={15} faviconUrl={tab.faviconUrl} pageUrl={tab.url} />}
            <span className="min-w-0 flex-1 truncate text-left">{title}</span>
            {prior && !included && <i className="browser-group-dot" style={{ background: prior.color }} />}
            <span aria-hidden="true" className={cn('grid size-3.5 shrink-0 place-items-center rounded-full border', included ? 'border-[var(--accent-primary)]' : 'border-[var(--settings-border-strong)]')}>
                {included && <span className="size-2 rounded-full bg-[var(--accent-primary)]" />}
            </span>
        </button>
    }
    return <form className="browser-group-editor text-xs" onSubmit={event => {
        event.preventDefault()
        if (!members.length || !name.trim() || duplicate) return
        save({ id: initial?.id || crypto.randomUUID(), name: name.trim(), color, ids: members, collapsed: false })
    }}>
        <div className="flex h-8 items-center gap-2 px-2">
            <i className="size-2.5 rounded-full" style={{ background: color }} />
            <input autoFocus aria-label="Group name" placeholder="Group name" className="min-w-0 flex-1 bg-transparent text-sparkle-text outline-none placeholder:text-sparkle-text-muted" maxLength={64} value={name} onChange={event => setName(event.target.value)} />
        </div>
        {duplicate && <p className="px-2 text-sparkle-text-muted" role="status">That name is already in use.</p>}
        <div role="group" aria-label="Group color" className="mb-1 grid grid-cols-11 items-center justify-items-center border-b border-[var(--surface-divider)] px-0.5 pb-1.5">
            {Object.entries(palette).map(([label, value]) => <button key={label} type="button" aria-label={label} title={label} aria-pressed={color.toLowerCase() === value} className="grid h-6 w-full place-items-center rounded-md hover:bg-[var(--surface-hover)]" onClick={() => setColor(value)}>
                <i className="grid size-4 place-items-center rounded-full text-black/80" style={{ background: value }}>{color.toLowerCase() === value && <Check size={11} strokeWidth={3} />}</i>
            </button>)}
            <ZyraColorPicker label="Tab group" inline addSwatch value={color} selected={custom} addSwatchBackground={custom ? color : undefined} onChange={setColor} />
        </div>
        <div className="browser-group-choices custom-scrollbar max-h-[min(36vh,240px)] space-y-0.5 overflow-y-auto">{tabs.map(renderRow)}</div>
        <div className="mt-1 flex items-center justify-end gap-1 border-t border-[var(--surface-divider)] px-1 pt-1.5 pb-0.5">
            <span className="mr-auto pl-1 text-[11px] text-sparkle-text-muted">{members.length} selected</span>
            <button type="button" className="h-7 rounded-md px-2 text-sparkle-text-secondary hover:bg-[var(--surface-hover)]" onClick={cancel}>Cancel</button>
            <button type="submit" className="h-7 rounded-md bg-[var(--accent-primary)] px-3 font-medium text-[var(--accent-contrast)] disabled:opacity-40" disabled={!members.length || !name.trim() || duplicate}>{initial ? 'Save' : 'Create group'}</button>
        </div>
    </form>
}

export function BrowserGroupRow({ group, compact, active, toggle, edit, remove, children }: {
    group: BrowserTabGroup; compact: boolean; active: boolean; toggle: () => void; edit: () => void; remove: () => void; children: ReactNode
}) {
    return <div className="browser-tab-group" data-group-target={group.id} style={{ '--group-color': group.color } as CSSProperties}>
        <div className="browser-group-heading" data-current={active && group.collapsed} onContextMenu={event => { event.preventDefault(); edit() }}>
            <button type="button" aria-label={group.name} aria-expanded={!group.collapsed} title={group.name} onClick={toggle}>
                <i className="browser-group-dot" />
                {!compact && <><span className="truncate">{group.name}</span><small>{group.ids.length}</small>{group.collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}</>}
            </button>
            {!compact && <FileActionsMenu title={`Manage ${group.name}`} density="compact" menuWidth={180} items={[
                { id: 'edit', label: 'Edit group', icon: <Pencil size={14} />, onSelect: edit },
                { id: 'ungroup', label: 'Ungroup tabs', icon: <Ungroup size={14} />, onSelect: remove }
            ]} />}
        </div>
        {!group.collapsed && <div className="browser-group-members">{children}</div>}
    </div>
}
