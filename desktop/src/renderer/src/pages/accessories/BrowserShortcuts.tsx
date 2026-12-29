import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { ChevronDown, EyeOff, LayoutGrid, Pin, PinOff, Plus, Volume2, VolumeX, X } from 'lucide-react'
import { AnchoredMenuPopover } from '@/components/ui/AnchoredMenuPopover'
import type { DevScopeBrowserHistoryEntry } from '@shared/contracts/devscope-api'
import { AssistantBrowserPageIcon } from '../assistant/AssistantBrowserPageIcon'
import type { AssistantBrowserTabState } from '../assistant/assistant-browser-workspace-state'
import { movePin, parseShortcuts, pinSite, rankSites, removeSite, shortcutKey, shortcutList, siteOrigin, visibleCount, type Shortcuts } from './browser-shortcuts'
import './browser-shortcuts.css'

function load(key: string) {
    try { return parseShortcuts(localStorage.getItem(key)) }
    catch { return parseShortcuts(null) }
}

export function useBrowserShortcuts(history: DevScopeBrowserHistoryEntry[] | null, profileId?: string) {
    const key = profileId ? shortcutKey + ':' + profileId : shortcutKey
    const [state, setState] = useState(() => history ? load(key) : parseShortcuts(null))
    const [error, setError] = useState(false)
    const [ranking, setRanking] = useState<string[]>([])
    const enabled = !!history
    useEffect(() => {
        if (!enabled) return
        const sync = (event: StorageEvent) => {
            if (event.key === key || event.key === null) setState(load(key))
        }
        window.addEventListener('storage', sync)
        return () => window.removeEventListener('storage', sync)
    }, [enabled, key])
    useEffect(() => {
        // Keep existing suggestions in place during navigation. Re-rank on a new
        // session, fill vacancies immediately and forget cleared history.
        const ranked = rankSites(history ?? [])
        setRanking(previous => [...previous.filter(site => ranked.includes(site)), ...ranked.filter(site => !previous.includes(site))])
    }, [history])
    const icons = useMemo(() => {
        const result = new Map<string,string>()
        for (const entry of history ?? []) {
            const site = siteOrigin(entry.url)
            if (site && entry.faviconUrl && !result.has(site)) result.set(site,entry.faviconUrl)
        }
        return result
    }, [history])
    function save(next: Shortcuts) {
        if (!enabled) return
        try { localStorage.setItem(key, JSON.stringify(next)); setError(false) }
        catch { setError(true); return }
        setState(next)
    }
    return { state, save, icons, sites: shortcutList(state, ranking), error }
}

type Model = ReturnType<typeof useBrowserShortcuts>
export type ShortcutPanel =
    | { site: null; source: 'add' }
    | { site: string; source: 'tile' }
    | { site: string; source: 'tab'; tabId: string }
export function ShortcutMenu({ model, panel, anchor, picker, close, add, tab, closeTab, toggleMute }: {
    tab?: AssistantBrowserTabState
    closeTab?: (id: string) => void
    toggleMute?: (id: string, muted: boolean) => void
    model: Model; panel: ShortcutPanel; anchor: RefObject<HTMLElement | null>; picker: RefObject<HTMLDivElement | null>
    close: () => void; add: () => void
}) {
    const { site, source } = panel
    const [value, setValue] = useState('')
    const [invalid, setInvalid] = useState('')
    const { state, save } = model
    const pinned = site && state.pins.includes(site)
    const commit = (next: Shortcuts) => { save(next); close() }
    const editing = source === 'add'
    return <AnchoredMenuPopover key={source} anchorRef={anchor} contentRef={picker} width={editing ? 244 : 196} browserZIndex={100}
        label={editing ? 'Add shortcut' : 'Shortcut options'} role={editing ? 'dialog' : 'menu'} autoFocus onClose={close}>
        {editing ? <form className="site-editor" onSubmit={event => {
            event.preventDefault()
            const address = value.trim()
            const origin = siteOrigin(/^[a-z][\w+.-]*:/i.test(address) ? address : `https://${address}`)
            if (!origin) return setInvalid('Enter a valid web address.')
            if (state.pins.includes(origin)) return setInvalid('This site is already pinned.')
            commit(pinSite(state, origin))
        }}>
            <label>Pin a website<input autoFocus aria-label="Website address" placeholder="example.com" value={value} onChange={event => { setValue(event.target.value); setInvalid('') }}/></label>
            {invalid && <span role="alert">{invalid}</span>}
            <div><button type="button" onClick={close}>Cancel</button><button type="submit" disabled={!value.trim()}>Add shortcut</button></div>
        </form> : site && <div className="site-context">
            <div title={site}>{new URL(site).host}</div>
            {tab && toggleMute && <button type="button" role="menuitem" onClick={() => { toggleMute(tab.id, !tab.muted); close() }}>
                {tab.muted ? <Volume2 size={14}/> : <VolumeX size={14}/>}{tab.muted ? 'Unmute tab' : 'Mute tab'}
            </button>}
            {tab && closeTab && <button type="button" role="menuitem" onClick={() => { closeTab(tab.id); close() }}><X size={14}/>Close tab</button>}
            <button type="button" role="menuitem" onClick={() => commit(pinned ? removeSite(state, site) : pinSite(state, site))}>
                {pinned ? <PinOff size={14}/> : <Pin size={14}/>}{pinned ? 'Unpin site' : 'Pin site'}
            </button>
            {!pinned && source === 'tile' && <button type="button" role="menuitem" onClick={() => commit(removeSite(state, site))}><EyeOff size={14}/>Dismiss suggestion</button>}
            <button type="button" role="menuitem" onClick={add}><Plus size={14}/>Add shortcut</button>
        </div>}
    </AnchoredMenuPopover>
}

type SiteListProps = { tabs: AssistantBrowserTabState[]; active?: string | null; open: (site: string) => void }

export function ShortcutListMenu({ model, tabs, active, anchor, picker, overflow, close, open, show }: SiteListProps & {
    model: Model; anchor: RefObject<HTMLElement | null>; picker: RefObject<HTMLDivElement | null>
    overflow?: boolean; close: () => void; show: (next: ShortcutPanel) => void
}) {
    const sites = model.state.pins.length > visibleCount ? model.state.pins : model.sites
    return <AnchoredMenuPopover anchorRef={anchor} contentRef={picker} width={232} browserZIndex={100}
        label={overflow ? 'More shortcuts' : 'Website shortcuts'} autoFocus onClose={close}>
        <div className="site-list" onKeyDown={event => {
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
            const items = [...event.currentTarget.querySelectorAll('button')]
            const position = items.indexOf(event.target as HTMLButtonElement)
            event.preventDefault(); event.stopPropagation()
            items[(position + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
        }}>
            {sites.slice(overflow ? visibleCount : 0).map(site => {
                const icon = tabs.find(tab => tab.sessionMode === 'normal' && siteOrigin(tab.url) === site)?.faviconUrl || model.icons.get(site)
                const pinned = model.state.pins.includes(site)
                const name = new URL(site).host
                return <div className="site-list-row" key={site}>
                    <button type="button" role="menuitem" aria-current={active === site ? 'page' : undefined} title={site}
                        onClick={() => { close(); open(site) }} onContextMenu={event => { event.preventDefault(); show({ source:'tile', site }) }}>
                        <AssistantBrowserPageIcon pageUrl={site} faviconUrl={icon || null} size={16}/><span>{name}</span>
                    </button>
                    <button type="button" role="menuitem" title={pinned ? 'Unpin' : 'Pin'} aria-label={`${pinned ? 'Unpin' : 'Pin'} ${name}`}
                        onClick={() => model.save(pinned ? removeSite(model.state,site) : pinSite(model.state,site))}>
                        <Pin size={13} fill={pinned ? 'currentColor' : 'none'} />
                    </button>
                </div>
            })}
            <button type="button" role="menuitem" onClick={() => show({source:'add', site:null})}><Plus size={15}/>Add shortcut</button>
            {model.error && <small role="alert">Could not save shortcuts.</small>}
        </div>
    </AnchoredMenuPopover>
}

export function HorizontalShortcuts({history, profileId, ...props}: SiteListProps & { profileId?: string; history: DevScopeBrowserHistoryEntry[] }) {
    const model = useBrowserShortcuts(history, profileId)
    const anchor = useRef<HTMLButtonElement>(null)
    const picker = useRef<HTMLDivElement>(null)
    const [panel,setPanel] = useState<'list' | ShortcutPanel | null>(null)
    const close = () => setPanel(null)
    return <>
        <button type="button" className="site-launcher no-drag" aria-label="Website shortcuts" title="Website shortcuts" aria-haspopup="menu"
            aria-expanded={!!panel} ref={anchor} onClick={() => setPanel(panel ? null : 'list')}><LayoutGrid size={15}/></button>
        {panel === 'list' ? <ShortcutListMenu {...props} model={model} anchor={anchor} picker={picker} close={close} show={setPanel} />
            : panel && <ShortcutMenu model={model} anchor={anchor} picker={picker} panel={panel} close={close} add={() => setPanel({source:'add',site:null})}/>}
    </>
}

export function BrowserShortcuts({model, tabs, active, compact, open, show, onDrag, overflowOpen, toggleOverflow, cancelPeek, shortcutTabs, closeTab}: {
    shortcutTabs: ReadonlyMap<string, AssistantBrowserTabState>; closeTab: (id: string) => void
    model: Model; tabs: AssistantBrowserTabState[]; active?: string | null; compact: boolean
    open: (site: string) => void; show: (panel: ShortcutPanel, anchor: HTMLElement) => void; onDrag: (value:boolean) => void
    overflowOpen: boolean; toggleOverflow: (anchor: HTMLElement) => void; cancelPeek: () => void
}) {
    const { state, save, sites, icons } = model
    const { pins, expanded } = state
    const activeOverflow = active && pins.indexOf(active) >= visibleCount
    const grid = useRef<HTMLDivElement>(null)
    const drag = useRef<{ id: number; site: string; x: number; y: number; moving: boolean; to: number } | null>(null)
    const skipClick = useRef(false)
    const previous = useRef(new Map<string,DOMRect>())
    const previousCompact = useRef(compact)
    const hasMore = pins.length > visibleCount
    const visible = compact ? sites.slice(0,visibleCount) : hasMore ? pins : sites
    const order = visible.join(' ')
    useLayoutEffect(() => {
        const root = grid.current!
        const animate = !root.ownerDocument.body.classList.contains('zyra-reduce-motion') && !root.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches
        // A column-count change is a rail transition, not a pin reorder.
        if (previousCompact.current !== compact) previous.current.clear()
        previousCompact.current = compact
        const next = new Map<string,DOMRect>()
        for (const node of root.querySelectorAll<HTMLElement>('[data-site]')) {
            const site = node.dataset.site!
            const before = previous.current.get(site)
            const rect = node.getBoundingClientRect()
            next.set(site,rect)
            if (animate && before && (before.left !== rect.left || before.top !== rect.top)) {
                node.animate([{translate:`${before.left-rect.left}px ${before.top-rect.top}px`},{translate:'0 0'}],{duration:240,easing:'cubic-bezier(.2,.8,.24,1)'})
            }
        }
        previous.current = next
    }, [order, compact])
    const finish = (event: PointerEvent<HTMLButtonElement>, commit: boolean) => {
        const current = drag.current
        if (!current || current.id !== event.pointerId) return
        drag.current = null
        if (!current.moving) return
        onDrag(false)
        const button = event.currentTarget
        previous.current.set(current.site, button.getBoundingClientRect())
        button.style.removeProperty('transform')
        button.removeAttribute('data-moving')
        grid.current?.querySelector('[data-target]')?.removeAttribute('data-target')
        if (commit && pins[current.to] !== current.site && pins.includes(current.site)) {
            save({...state,pins:movePin(pins,pins.indexOf(current.site),current.to)})
        }
    }
    const move = (event: PointerEvent<HTMLButtonElement>) => {
        const current = drag.current
        if (!current || event.pointerId !== current.id) return
        const x = event.clientX - current.x, y = event.clientY - current.y
        if (!current.moving && Math.hypot(x,y) < 5) return
        const button = event.currentTarget
        if (!current.moving) {
            current.moving = true
            skipClick.current = true
            onDrag(true)
            button.dataset.moving = ''
        }
        button.style.transform = `translate(${x}px,${y}px) scale(1.04)`
        const target = button.ownerDocument.elementFromPoint(event.clientX,event.clientY)?.closest<HTMLElement>('[data-site]')
        const index = target && grid.current?.contains(target) ? pins.indexOf(target.dataset.site!) : -1
        grid.current?.querySelector('[data-target]')?.removeAttribute('data-target')
        current.to = index < 0 ? pins.indexOf(current.site) : index
        if (index >= 0) target!.dataset.target = ''
    }
    return <section className="site-shortcuts" aria-label="Website shortcuts">
        <div className="site-grid" ref={grid} data-expanded={hasMore && !compact ? expanded : undefined}>
            {visible.map((site,index) => {
                const pinned = index < pins.length
                const name = new URL(site).host
                const icon = tabs.find(tab => tab.sessionMode === 'normal' && siteOrigin(tab.url) === site)?.faviconUrl || icons.get(site) || null
                const tab = shortcutTabs.get(site)
                return <button type="button" key={site} data-open={!!tab}
                    aria-description={tab?.muted ? 'Muted' : tab?.audible ? 'Playing audio' : tab ? 'Open' : undefined}
                    onAuxClick={event => { if (event.button === 1 && tab) { event.preventDefault(); closeTab(tab.id) } }}
                    inert={!expanded && index >= visibleCount} data-site={site} data-pin={pinned} aria-current={site === active ? 'page' : undefined}
                    title={`${name} · ${pinned ? 'Pinned' : 'Frequently visited'}`} aria-label={name} aria-haspopup="menu"
                    onContextMenu={event => {event.preventDefault(); show({site,source:'tile'},event.currentTarget)}}
                    onPointerDown={event => {
                        skipClick.current = false
                        if (!pinned || compact || event.button !== 0 || !event.isPrimary || pins.length < 2) return
                        event.currentTarget.setPointerCapture(event.pointerId)
                        drag.current = {site,id:event.pointerId,x:event.clientX,y:event.clientY,moving:false,to:index}
                    }} onPointerMove={move} onPointerUp={event => finish(event,true)} onLostPointerCapture={event => finish(event,false)}
                    onKeyDown={event => {
                        if (event.key === 'Escape' && drag.current) event.currentTarget.releasePointerCapture(drag.current.id)
                        const stride = compact ? 1 : 2
                        const delta = ({ArrowLeft:-1,ArrowRight:1,ArrowUp:-stride,ArrowDown:stride} as Record<string,number>)[event.key]
                        if (!pinned || !event.altKey || !delta || !visible[index+delta] || (!expanded && index+delta >= visibleCount)) return
                        event.preventDefault(); event.stopPropagation()
                        save({...state, pins:movePin(pins,index,index+delta)})
                    }} onClick={event => {if (!skipClick.current || !event.detail) open(site); skipClick.current = false}}>
                    <AssistantBrowserPageIcon pageUrl={site} faviconUrl={icon} size={compact ? 16 : 22}/>
                    {(tab?.muted || tab?.audible) && <span className="site-audio">{tab.muted ? <VolumeX size={12}/> : <Volume2 size={12}/>}</span>}
                </button>
            })}
            {sites.length < visibleCount && <button type="button" className="site-add" title="Add shortcut" aria-label="Add shortcut"
                onClick={event => show({site:null,source:'add'},event.currentTarget)}><Plus size={16}/>{!compact && !sites.length && 'Add shortcut'}</button>}
        </div>
        {compact && hasMore && <button type="button" className="site-more site-overflow" data-selected={!!activeOverflow} aria-label="More shortcuts" title="More shortcuts"
            aria-haspopup="menu" aria-expanded={overflowOpen} onPointerEnter={cancelPeek} onPointerDown={cancelPeek}
            onClick={event => toggleOverflow(event.currentTarget)}><ChevronDown size={15}/></button>}
        {!compact && hasMore && <button type="button" className="site-more" data-selected={!!activeOverflow && !expanded} aria-expanded={expanded} onClick={() => save({...state,expanded:!expanded})}>
            {expanded ? 'Show less' : `Show more (${pins.length-visibleCount})`}<ChevronDown size={12}/>
        </button>}
        {model.error && !compact && <small role="alert">Could not save shortcuts.</small>}
    </section>
}
