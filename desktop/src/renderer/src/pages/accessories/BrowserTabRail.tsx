import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Copy, LayoutGrid, Search, PanelLeft, PanelLeftClose, PanelLeftOpen, PanelTop, Plus, X } from 'lucide-react'
import { AnchoredNativeOverlay } from '@/components/ui/AnchoredNativeOverlay'
import { AnchoredMenuPopover } from '@/components/ui/AnchoredMenuPopover'
import { FileActionsMenu } from '@/components/ui/FileActionsMenu'
import { addOverlayEventListener, addOverlayWindowBlurListener, isOverlayEventInside } from '@/components/ui/native-overlay-events'
import type { AssistantBrowserWorkspaceState } from '../assistant/assistant-browser-workspace-state'
import { assignGroup, groupedOrder, BrowserGroupEditor, BrowserGroupRow, type BrowserTabGroup, type RenderTab } from './BrowserTabGroups'
import { BrowserTabSearch } from './BrowserTabSearch'
import { ASSISTANT_SIDEBAR_PREVIEW_CLOSE_MS } from '../assistant/assistant-sidebar-preview-state'
import type { DevScopeBrowserHistoryEntry } from '@shared/contracts/devscope-api'
import { siteOrigin } from './browser-shortcuts'
import { BrowserShortcuts, ShortcutListMenu, ShortcutMenu, useBrowserShortcuts, type ShortcutPanel } from './BrowserShortcuts'
import './browser-tab-rail.css'

type MenuProps = {
    vertical: boolean
    incognito: boolean
    changeLayout: (vertical: boolean) => void
    create: () => void
    duplicate?: () => void
    close: () => void
}

export function BrowserTitleMenu({ vertical, incognito, changeLayout, create, duplicate, close }: MenuProps) {
    return <FileActionsMenu title="Browser menu" density="compact" menuWidth={198} preferredDirection="down"
        buttonClassName="!w-auto gap-1.5 px-1.5 text-[12px] !text-sparkle-text-secondary hover:!text-sparkle-text"
        triggerIcon={<><strong className="font-semibold text-sparkle-text">Zyra</strong><span className="text-sparkle-text-muted">/</span>{incognito ? 'Incognito Browser' : 'Browser'}<ChevronDown size={12} /></>}
        items={[
            { id: 'vertical', icon: <PanelLeft size={14} />, label: 'Vertical tabs', checked: vertical, onSelect: () => changeLayout(true) },
            { id: 'horizontal', icon: <PanelTop size={14} />, label: 'Horizontal tabs', checked: !vertical, onSelect: () => changeLayout(false) },
            { id: 'new', icon: <Plus size={14} />, label: 'New tab', separatorBefore: true, onSelect: create },
            ...(duplicate ? [{ id: 'duplicate', icon: <Copy size={14} />, label: 'Duplicate tab', onSelect: duplicate }] : []),
            { id: 'close', icon: <X size={14} />, label: 'Close tab', onSelect: close }
        ]} />
}

type Tabs = AssistantBrowserWorkspaceState['tabs']
const pinKey = 'zyra:browser:vertical-tabs-pinned'

export function BrowserTabRail({ menu, tabs, activeId, groups, setGroups, dragging, renderStrip, getClosedTabs, choose, history, openSite }: {
    history: DevScopeBrowserHistoryEntry[] | null
    openSite: (site: string) => void
    activeId: string
    groups: BrowserTabGroup[]
    setGroups: (groups: BrowserTabGroup[]) => void
    menu: ReactNode
    tabs: Tabs
    dragging: boolean
    renderStrip: (compact: boolean, floating: boolean, rows: (render: RenderTab) => ReactNode) => ReactNode
    getClosedTabs: () => Tabs
    choose: (id: string, closed: boolean) => void
}) {
    const [pinned, setPinned] = useState(() => localStorage.getItem(pinKey) === 'true')
    const [resizing, setResizing] = useState(false)
    const [peek, setPeek] = useState<'closed' | 'open' | 'closing'>('closed')
    const [panel, setPanel] = useState<'search' | 'groups' | 'overflow' | ShortcutPanel | null>(null)
    const shortcuts = useBrowserShortcuts(history)
    const shortcutAnchor = useRef<HTMLElement>(null)
    const sorting = useRef(false)
    const showShortcut = (next: ShortcutPanel, anchor: HTMLElement) => {
        cancel()
        shortcutAnchor.current = anchor
        setPanel(next)
    }
    const [editing, setEditing] = useState<string | null>(null)
    const root = useRef<HTMLDivElement>(null)
    const floatingRail = useRef<HTMLElement>(null)
    const groupButton = useRef<HTMLButtonElement>(null)
    const searchButton = useRef<HTMLButtonElement>(null)
    const picker = useRef<HTMLDivElement>(null)
    const timer = useRef<number | undefined>(undefined)
    const cancel = () => window.clearTimeout(timer.current)
    const dismiss = () => {
        cancel()
        setPanel(null)
        setPeek(value => value === 'open' ? 'closing' : value)
    }
    const togglePin = () => {
        cancel()
        localStorage.setItem(pinKey, String(!pinned))
        setResizing(true)
        setPinned(!pinned)
        setPeek(!pinned && peek !== 'closed' ? 'open' : 'closed')
    }
    useEffect(() => {
        if (!resizing) return
        const transition = root.current?.getAnimations().find(animation =>
            'transitionProperty' in animation && animation.transitionProperty === 'flex-basis')
        let current = true
        const finish = () => {
            if (!current) return
            if (pinned) setPeek('closed')
            setResizing(false)
        }
        if (transition) void transition.finished.then(finish, finish)
        else finish()
        return () => { current = false }
    }, [resizing, pinned])
    const reveal = () => { cancel(); if (!pinned) setPeek('open') }
    const leave = () => {
        cancel()
        if (pinned || dragging || sorting.current || panel) return
        timer.current = window.setTimeout(() => {
            if (!floatingRail.current?.querySelector('[aria-haspopup="menu"][aria-expanded="true"]')) dismiss()
        }, ASSISTANT_SIDEBAR_PREVIEW_CLOSE_MS)
    }
    useEffect(() => cancel, [])
    useEffect(() => {
        if (peek !== 'closing') return
        // Follow the actual CSS transition, including reversals and reduced motion.
        const transition = floatingRail.current?.getAnimations().find(animation =>
            'transitionProperty' in animation && animation.transitionProperty === 'clip-path')
        if (!transition) { setPeek('closed'); return }
        let current = true
        const finish = () => { if (current) setPeek(value => value === 'closing' ? 'closed' : value) }
        void transition.finished.then(finish, finish)
        return () => { current = false }
    }, [peek])
    useEffect(() => {
        if (peek === 'closed' && !panel) return
        const offClick = addOverlayEventListener('pointerdown', event => {
            const menu = (event.target as Element)?.closest?.('[role="menu"]')
            if (!menu && !isOverlayEventInside(event, root.current, floatingRail.current, picker.current)) dismiss()
        }, true)
        const offKey = addOverlayEventListener('keydown', event => {
            if (event.key !== 'Escape' || event.defaultPrevented) return
            if (panel) setPanel(null)
            else dismiss()
        })
        const offBlur = addOverlayWindowBlurListener(dismiss)
        return () => { offClick(); offKey(); offBlur() }
    }, [peek, panel, pinned])
    const edit = (id: string | null) => { reveal(); setEditing(id); setPanel('groups') }
    const byId = new Map(tabs.map(tab => [tab.id, tab]))
    const openShortcut = (site: string) => {
        const existing = tabs.find(tab => tab.id === activeId && siteOrigin(tab.url) === site)
            ?? tabs.find(tab => tab.sessionMode === 'normal' && siteOrigin(tab.url) === site)
        if (existing) choose(existing.id, false)
        else openSite(site + '/')
        dismiss()
    }
    const rows = groupedOrder(tabs, groups)
    const surface = (compact: boolean, floating: boolean) => <aside ref={floating ? floatingRail : undefined} aria-label="Vertical Browser tabs" data-rail={compact ? 'compact' : floating ? peek : pinned ? 'pinned' : 'collapsing'}
        aria-hidden={compact && peek !== 'closed' ? true : undefined}
        inert={compact && peek !== 'closed'}
        onPointerEnter={event => {
            if (event.pointerType !== 'mouse') return
            cancel()
            if (compact && !panel) timer.current = window.setTimeout(reveal, 100)
            else if (floating) reveal()
        }} onPointerLeave={() => { if (!compact || peek === 'closed') leave() }} className="browser-rail"
            onContextMenu={event => {
                if (!history || event.defaultPrevented) return
                const row = (event.target as Element).closest<HTMLElement>('[data-accessory-browser-tab-id]')
                const tab = row && byId.get(row.dataset.accessoryBrowserTabId!)
                const site = tab?.sessionMode === 'normal' && siteOrigin(tab.url)
                if (!site || !row) return
                event.preventDefault()
                showShortcut({source:'tab',site},row)
            }}>
        <div className="browser-rail-head">
            <button type="button" className="browser-rail-action" aria-label={pinned ? 'Collapse vertical tabs' : 'Pin vertical tabs open'} title={pinned ? 'Collapse vertical tabs' : 'Pin vertical tabs open'} onClick={togglePin}>
                {pinned ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
            </button>
            {!compact && menu}
        </div>
        {history && <BrowserShortcuts model={shortcuts} tabs={tabs} compact={compact} active={siteOrigin(byId.get(activeId)?.url)}
            show={showShortcut} onDrag={value => { sorting.current = value; cancel() }} open={openShortcut}
            overflowOpen={panel === 'overflow'} cancelPeek={cancel} toggleOverflow={anchor => {
                cancel(); shortcutAnchor.current = anchor
                setPanel(panel === 'overflow' ? null : 'overflow')
            }}/> }
        <div className="browser-rail-tools">
            <button ref={compact ? undefined : groupButton} type="button" className="browser-rail-action" aria-label="New tab group" title="Group the current tab" aria-expanded={!compact && panel === 'groups'} onClick={() => panel === 'groups' ? setPanel(null) : edit(null)}><LayoutGrid size={15} />{!compact && <span>New tab group</span>}</button>
            <button ref={compact ? undefined : searchButton} type="button" className="browser-rail-action" aria-label="Tab search" title="Search tabs" aria-expanded={!compact && panel === 'search'} onClick={() => { reveal(); setPanel(panel === 'search' ? null : 'search') }}><Search size={16} />{!compact && <span>Tab search</span>}</button>
        </div>
        {!compact && (panel === 'groups' || panel === 'search') && <AnchoredMenuPopover key={panel} role="dialog" autoFocus browserZIndex={100} contentRef={picker}
            anchorRef={panel === 'groups' ? groupButton : searchButton} width={300} onClose={() => setPanel(null)}
            label={panel === 'search' ? 'Find a tab' : editing ? 'Edit tab group' : 'Create tab group'}>
            {panel === 'groups' ? <BrowserGroupEditor tabs={tabs} groups={groups} initial={groups.find(group => group.id === editing)} activeId={activeId}
                save={group => { setGroups(assignGroup(groups, group)); setPanel(null) }} cancel={() => setPanel(null)} />
                : <BrowserTabSearch tabs={tabs} closed={getClosedTabs()} activeId={activeId} groups={groups}
                    dismiss={() => setPanel(null)} choose={(id, closed) => { choose(id, closed); dismiss() }} />}
        </AnchoredMenuPopover>}
        {renderStrip(compact, floating, render => rows.map(row => 'ids' in row ?
                <BrowserGroupRow key={row.id} group={row} compact={compact} active={row.ids.includes(activeId)}
                    toggle={() => setGroups(groups.map(group => group === row ? { ...group, collapsed: !group.collapsed } : group))}
                    edit={() => edit(row.id)} remove={() => setGroups(groups.filter(group => group !== row))}>
                    {row.ids.map(id => { const tab = byId.get(id); return tab ? render(tab) : null })}
                </BrowserGroupRow> : render(row)))}
    </aside>
    const docking = pinned && resizing && peek !== 'closed'
    return <div ref={root} className="browser-rail-slot" data-pinned={pinned} data-resizing={resizing}>
        {surface(docking || (!pinned && !resizing), false)}
        {panel === 'overflow' && <ShortcutListMenu model={shortcuts} anchor={shortcutAnchor} picker={picker} tabs={tabs}
            active={siteOrigin(byId.get(activeId)?.url)} overflow open={openShortcut} close={() => setPanel(null)} show={setPanel} />}
        {panel && typeof panel === 'object' && <ShortcutMenu model={shortcuts} anchor={shortcutAnchor} panel={panel} picker={picker}
            close={() => setPanel(null)} add={() => setPanel({source:'add',site:null})}/> }
        {peek !== 'closed' && <div className="browser-rail-anchor">
            <AnchoredNativeOverlay scoped autoFocus={false} browserZIndex={90}>{surface(false, true)}</AnchoredNativeOverlay>
        </div>}
    </div>
}
