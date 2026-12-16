import { Fragment, useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, History, Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { IncognitoIcon } from '@/components/ui/IncognitoIcon'
import { AssistantBrowserPageIcon } from '../assistant/AssistantBrowserPageIcon'
import type { AssistantBrowserTabState as Tab } from '../assistant/assistant-browser-workspace-state'
import type { BrowserTabGroup } from './BrowserTabGroups'

function highlight(text: string, query: string) {
    if (!query) return text
    const start = text.toLowerCase().indexOf(query)
    if (start < 0) return text
    const end = start + query.length
    return <>{text.slice(0, start)}<mark className="bg-transparent font-medium text-[var(--accent-primary)]">{text.slice(start, end)}</mark>{text.slice(end)}</>
}

function addressFor(tab: Tab, query: string) {
    try {
        const { host, pathname } = new URL(tab.url)
        const domain = host.replace(/^www\./, '')
        return query && pathname.toLowerCase().includes(query) ? domain + pathname : domain
    } catch { return tab.displayAddress || '' }
}

export function BrowserTabSearch({ tabs, closed, groups, activeId, choose, dismiss }: {
    tabs: Tab[]; closed: Tab[]; groups: BrowserTabGroup[]; activeId: string
    choose: (id: string, closed: boolean) => void; dismiss: () => void
}) {
    const [text, setText] = useState('')
    const [index, setIndex] = useState(0)
    const query = text.trim().toLowerCase()
    const region = useRef<HTMLDivElement>(null)
    const listId = useId()
    const results = [tabs, closed].flatMap((source, section) => source.flatMap(tab => {
        const title = tab.title || 'New tab'
        const group = section ? undefined : groups.find(item => item.ids.includes(tab.id))
        const address = addressFor(tab, query)
        if (query && ![title, address, group?.name].some(value => value?.toLowerCase().includes(query))) return []
        return [{ tab, group, title, address, closed: section === 1 }]
    }))
    const selected = Math.min(index, results.length - 1)
    useLayoutEffect(() => {
        region.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
    }, [selected, query])
    return <div ref={region} className="text-xs">
                <div className="mb-1 flex h-8 items-center gap-2 border-b border-[var(--surface-divider)] px-2 text-sparkle-text-muted">
                    <Search size={13} />
                    <input autoFocus role="combobox" aria-label="Search open tabs" placeholder="Search tabs…" autoComplete="off" className="min-w-0 flex-1 bg-transparent text-sparkle-text outline-none placeholder:text-sparkle-text-muted"
                        aria-expanded aria-controls={listId} aria-activedescendant={selected >= 0 ? `${listId}-${selected}` : undefined}
                        value={text} onChange={event => { setText(event.target.value); setIndex(0) }}
                        onKeyDown={event => {
                            if (event.nativeEvent.isComposing) return
                            const result = results[selected]
                            if (event.key === 'Escape') dismiss()
                            else if (event.key === 'Enter' && result) choose(result.tab.id, result.closed)
                            else if (result && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                                setIndex((selected + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
                            } else return
                            event.preventDefault()
                            event.stopPropagation()
                        }} />
                    {text && <button type="button" aria-label="Clear search" className="rounded p-1 hover:bg-[var(--surface-hover)]" onClick={() => { setText(''); setIndex(0); region.current?.querySelector('input')?.focus() }}><X size={12} /></button>}
                </div>
                <div className="custom-scrollbar max-h-[min(50vh,320px)] overflow-y-auto" id={listId} role="listbox" aria-label="Matching tabs">
                    {results.map(({ tab, group, title, address, closed }, i) => <Fragment key={`${closed}:${tab.id}`}>
                        {closed && !results[i - 1]?.closed && <div className="my-1 flex items-center gap-1.5 border-t border-[var(--surface-divider)] px-2 pt-2 text-[11px] text-sparkle-text-muted"><History size={12} />Recently closed</div>}
                        <button type="button" role="option" tabIndex={-1} aria-selected={selected === i} id={`${listId}-${i}`}
                            className={cn('flex h-8 w-full items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-[var(--surface-hover)]', selected === i && 'bg-[var(--surface-hover)]')}
                            title={[title, address, group?.name].filter(Boolean).join(' · ')} onPointerMove={() => setIndex(i)} onMouseDown={event => event.preventDefault()} onClick={() => choose(tab.id, closed)}>
                            {tab.sessionMode === 'incognito' ? <IncognitoIcon size={16} /> : <AssistantBrowserPageIcon size={16}
                                faviconUrl={!closed || tab.faviconUrl?.startsWith('data:image/') ? tab.faviconUrl : null} pageUrl={closed ? null : tab.url} />}
                            <span className="min-w-0 flex-1 truncate">{highlight(title, query)}</span>
                            {group && <i title={group.name} className="size-1.5 shrink-0 rounded-full" style={{ background: group.color }} />}
                            <span className="max-w-[35%] truncate text-[11px] text-sparkle-text-muted">{highlight(query && group?.name.toLowerCase().includes(query) ? group.name : address, query)}</span>
                            {!closed && tab.id === activeId && <Check size={13} className="shrink-0 text-[var(--accent-primary)]" />}
                        </button>
                    </Fragment>)}
                    {!results.length && <p role="status" className="px-2 py-3 text-sparkle-text-muted">No matching tabs</p>}
                </div>
    </div>
}
