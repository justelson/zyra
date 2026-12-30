import type { BrowserProfile } from '@shared/accessories'
import { BrowserProfileAvatar } from './BrowserProfileAvatar'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Copy, LayoutGrid, Search, PanelLeft, PanelLeftClose, PanelLeftOpen, PanelTop, Plus, UsersRound, X } from 'lucide-react'
import { AnchoredNativeOverlay } from '@/components/ui/AnchoredNativeOverlay'
import { AnchoredMenuPopover } from '@/components/ui/AnchoredMenuPopover'
import { FileActionsMenu } from '@/components/ui/FileActionsMenu'
import { addOverlayEventListener, addOverlayWindowBlurListener, isOverlayEventInside } from '@/components/ui/native-overlay-events'
import type { AssistantBrowserWorkspaceState } from '../assistant/assistant-browser-workspace-state'
import { assignGroup, groupedOrder, BrowserGroupEditor, BrowserGroupRow, type BrowserTabGroup, type RenderTab } from './BrowserTabGroups'
import { BrowserTabSearch } from './BrowserTabSearch'
import type { DevScopeBrowserHistoryEntry } from '@shared/contracts/devscope-api'
import { siteOrigin } from './browser-shortcuts'
import { BrowserShortcuts, ShortcutListMenu, ShortcutMenu, useBrowserShortcuts, type ShortcutPanel } from './BrowserShortcuts'
import './browser-tab-rail.css'

type MenuProps = {
    vertical: boolean
    incognito: boolean
    profile?: BrowserProfile
    chooseProfile?: () => void
    changeLayout: (vertical: boolean) => void
    create: () => void
    duplicate?: () => void
    close: () => void
}

export function BrowserTitleMenu({ vertical, incognito, profile, chooseProfile, changeLayout, create, duplicate, close }: MenuProps) {
    return <FileActionsMenu title="Browser menu" density="compact" menuWidth={198} preferredDirection="down"
        buttonClassName="!w-auto gap-1.5 px-1.5 text-[12px] !text-sparkle-text-secondary hover:!text-sparkle-text"
        triggerIcon={<><strong className="font-semibold text-sparkle-text">Zyra</strong><span className="text-sparkle-text-muted">/</span>{!incognito && profile && <span className="grid h-5 w-5 place-items-center rounded-full bg-white/10" aria-hidden><BrowserProfileAvatar profile={profile}/></span>}<span className="max-w-[110px] truncate" title={incognito ? undefined : profile?.name}>{incognito ? 'Incognito Browser' : profile?.name || 'Browser'}</span><ChevronDown size={12} /></>}
        items={[
            ...(chooseProfile ? [{ id: 'profiles', icon: <UsersRound size={14} />, label: 'Choose profile', onSelect: chooseProfile }] : []),
            { id: 'vertical', separatorBefore: !!chooseProfile, icon: <PanelLeft size={14} />, label: 'Vertical tabs', checked: vertical, onSelect: () => changeLayout(true) },
            { id: 'horizontal', icon: <PanelTop size={14} />, label: 'Horizontal tabs', checked: !vertical, onSelect: () => changeLayout(false) },
            { id: 'new', icon: <Plus size={14} />, label: 'New tab', separatorBefore: true, onSelect: create },
            ...(duplicate ? [{ id: 'duplicate', icon: <Copy size={14} />, label: 'Duplicate tab', onSelect: duplicate }] : []),
            { id: 'close', icon: <X size={14} />, label: 'Close tab', onSelect: close }
        ]} />
}

type Tabs = AssistantBrowserWorkspaceState['tabs']
const pinKey = 'zyra:browser:vertical-tabs-pinned'
const HOVER_OPEN_MS = 120
const HOVER_HOLD_MS = 310

export function BrowserTabRail({ profileId, menu, tabs, activeId, groups, setGroups, dragging, renderStrip, getClosedTabs, choose, history, openSite, closeTab, toggleMute }: {
    profileId?: string
    closeTab: (id: string) => void
    toggleMute: (id: string, muted: boolean) => void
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
    const shortcuts = useBrowserShortcuts(history, profileId)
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
        setPeek(pinned ? 'closing' : peek !== 'closed' ? 'open' : 'closed')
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
    const reveal = () => { cancel(); if (!pinned && !resizing) setPeek('open') }
    const leave = () => {
        cancel()
        if (pinned || resizing || dragging || sorting.current || panel || peek === 'closed') return
        timer.current = window.setTimeout(() => {
            if (!floatingRail.current?.querySelector('[aria-haspopup="menu"][aria-expanded="true"]')) dismiss()
        }, HOVER_HOLD_MS)
    }
    useEffect(() => cancel, [dragging, pinned, resizing, panel])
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
    // Include overflow pins and only the suggestions actually shown. Each
    // shortcut owns one page. Other pages at the same origin keep their rows.
    const shortcutSites = new Set([...shortcuts.state.pins, ...shortcuts.sites])
    const shortcutTabs = new Map<string, Tabs[number]>()
    const regularTabs = tabs.filter(tab => {
        const site = history && tab.sessionMode === 'normal' && siteOrigin(tab.url)
        if (!site || !shortcutSites.has(site) || shortcutTabs.has(site)) return true
        shortcutTabs.set(site, tab)
        return false
    })
    const activeOrigin = siteOrigin(byId.get(activeId)?.url)
    const activeSite = activeOrigin && shortcutTabs.get(activeOrigin)?.id === activeId ? activeOrigin : null
    const menuTab = panel && typeof panel === 'object' && panel.site
        ? panel.source === 'tab' ? byId.get(panel.tabId) : shortcutTabs.get(panel.site)
        : undefined
    const openShortcut = (site: string) => {
        const existing = shortcutTabs.get(site) ?? tabs.find(tab => tab.id === activeId && siteOrigin(tab.url) === site)
            ?? tabs.find(tab => tab.sessionMode === 'normal' && siteOrigin(tab.url) === site)
        if (existing) choose(existing.id, false)
        else openSite(site + '/')
        dismiss()
    }
    const rows = groupedOrder(regularTabs, groups)
    const regularIds = new Set(regularTabs.map(tab => tab.id))
    const surface = (compact: boolean, floating: boolean) => <aside ref={floating ? floatingRail : undefined} aria-label="Vertical Browser tabs" data-rail={compact ? 'compact' : floating ? peek : pinned ? 'pinned' : 'collapsing'}
        aria-hidden={compact && peek !== 'closed' ? true : undefined}
        inert={compact && peek !== 'closed'}
        onPointerDownCapture={cancel}
        onPointerEnter={event => {
            if (event.pointerType !== 'mouse') return
            cancel()
            if (floating) reveal()
            else if (compact && !panel && !event.buttons && !dragging && !resizing) {
                timer.current = window.setTimeout(reveal, HOVER_OPEN_MS)
            }
        }} onPointerLeave={() => {
            // Moving into the native overlay also leaves the compact document.
            if (!compact || peek === 'closed') leave()
        }} className="browser-rail"
            onContextMenu={event => {
                if (!history || event.defaultPrevented) return
                const row = (event.target as Element).closest<HTMLElement>('[data-accessory-browser-tab-id]')
                if (!row) return
                const tab = byId.get(row.dataset.accessoryBrowserTabId!)
                if (tab?.sessionMode !== 'normal') return
                const site = siteOrigin(tab.url)
                if (!site) return
                event.preventDefault()
                showShortcut({source:'tab',site,tabId:tab.id},row)
            }}>
        <div className="browser-rail-head">
            <button type="button" className="browser-rail-action" aria-label={pinned ? 'Collapse vertical tabs' : 'Pin vertical tabs open'} title={pinned ? 'Collapse vertical tabs' : 'Pin vertical tabs open'} onClick={togglePin}>
                {pinned ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
            </button>
            {!compact && menu}
        </div>
        {history && <BrowserShortcuts model={shortcuts} tabs={tabs} compact={compact} active={activeSite} shortcutTabs={shortcutTabs} closeTab={closeTab}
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
                <BrowserGroupRow key={row.id} group={row} compact={compact} active={regularIds.has(activeId) && row.ids.includes(activeId)}
                    toggle={() => setGroups(groups.map(group => group === row ? { ...group, collapsed: !group.collapsed } : group))}
                    edit={() => edit(row.id)} remove={() => setGroups(groups.filter(group => group !== row))}>
                    {row.ids.filter(id => regularIds.has(id)).map(id => render(byId.get(id)!))}
                </BrowserGroupRow> : render(row)))}
    </aside>
    return <div ref={root} className="browser-rail-slot" data-pinned={pinned} data-resizing={resizing}>
        {surface(!pinned, false)}
        {panel === 'overflow' && <ShortcutListMenu model={shortcuts} anchor={shortcutAnchor} picker={picker} tabs={tabs}
            active={activeSite} overflow open={openShortcut} close={() => setPanel(null)} show={setPanel} />}
        {panel && typeof panel === 'object' && <ShortcutMenu model={shortcuts} anchor={shortcutAnchor} panel={panel} picker={picker}
            tab={menuTab} closeTab={closeTab} toggleMute={toggleMute}
            close={() => setPanel(null)} add={() => setPanel({source:'add',site:null})}/> }
        {peek !== 'closed' && <div className="browser-rail-anchor">
            <AnchoredNativeOverlay scoped autoFocus={false} browserZIndex={90}>{surface(false, true)}</AnchoredNativeOverlay>
        </div>}
    </div>
}
