import { Check, ChevronLeft, Search, X } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { cn } from '@/lib/utils'
import { SettingsProviderIcon } from '../settings/SettingsProviderIcon'
import { groupAssistantModels, type AssistantSpeedPreference } from './assistant-model-groups'
import { formatAssistantModelLabel } from './assistant-model-labels'
import { RouteMark } from './RouteMark'

type Model = { id: string; label: string; description?: string; providerLabel?: string; hint?: string }
type LeadingOption = Model & { icon: ReactNode; disabled?: boolean }
type Row = { model: Model; label: string; index?: number; group?: { id: string; label: string }; icon?: ReactNode; disabled?: boolean }

export function modelControlsPanelClass(picker: boolean) {
    return cn('max-w-[calc(100vw-32px)] overflow-hidden border border-[color-mix(in_srgb,var(--color-text)_16%,transparent)] bg-[var(--surface-floating)] text-[13px] text-sparkle-text shadow-[0_18px_48px_rgba(0,0,0,0.22),inset_0_1px_0_color-mix(in_srgb,var(--color-text)_5%,transparent)] backdrop-blur-xl',
        picker ? 'w-[304px] rounded-[14px] p-[7px]' : 'w-[256px] rounded-xl p-1.5')
}

export function modelTriggerClass(locked: boolean) {
    return cn('relative inline-flex h-7 w-fit min-w-0 max-w-full items-center overflow-hidden whitespace-nowrap rounded-md px-1 text-[12px] font-medium text-sparkle-text transition-colors duration-150 motion-reduce:transition-none sm:px-1.5',
        locked ? 'cursor-not-allowed opacity-45' : 'hover:bg-[var(--surface-hover)] focus-visible:bg-[var(--surface-hover)] aria-expanded:bg-[var(--surface-hover)]')
}

const iconButton = 'inline-flex size-[29px] shrink-0 items-center justify-center rounded-[7px] text-inherit transition-colors hover:bg-[var(--surface-hover)] hover:text-sparkle-text focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-primary)]'

function revealOption(list: HTMLElement, row: HTMLElement | null) {
    // Only move the list, not the outer height transition or its portal anchor.
    if (!row) return
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight
    }
}

export function AssistantModelPicker({ models, selectedId, latestModelId, speed, listRef, positions, startWithSearch, onBack, onChoose, onManageProviders, standalone }: {
    models: Model[]
    selectedId: string
    latestModelId: string | null
    speed: AssistantSpeedPreference
    listRef: RefObject<HTMLDivElement | null>
    positions: RefObject<Map<string, number>>
    startWithSearch: boolean
    // Outside the effort submenu, a preference can also have provider-independent choices.
    standalone?: { backLabel: string; leadingOptions: readonly LeadingOption[] }
    onBack: () => void
    onManageProviders?: () => void
    onChoose: (id: string) => void
}) {
    const id = useId()
    const tabsRef = useRef<HTMLDivElement>(null)
    const inputRef = useRef<HTMLInputElement>(null)
    const searchRef = useRef<HTMLButtonElement>(null)
    const [provider, setProvider] = useState<string>()
    // Keep the controller's paired catalog intact while searching so tabs and counts stay live.
    const [query, setQuery] = useState<string | null>(startWithSearch ? '' : null)
    const [activeId, setActiveId] = useState<string | null>(null)
    const groups = useMemo(() => groupAssistantModels(models), [models])
    const current = groups.find(group => group.id === provider)
        ?? groups.find(group => group.models.some(({ model }) => model.id === selectedId))
        ?? groups[0]
    const terms = query?.trim().toLowerCase() || ''
    const rows = useMemo(() => {
        const result: Row[] = (standalone?.leadingOptions ?? []).map(model => ({ model, label: model.label, icon: model.icon, disabled: model.disabled }))
        for (const group of groups) {
            if (!terms && group !== current) continue
            for (const { model, index } of group.models) {
                result.push({ model, index, group, label: formatAssistantModelLabel(model.label || model.id) })
            }
        }
        if (!terms) return result
        const words = terms.split(/\s+/)
        return result.filter(({ model, label, group }) => {
            const text = [label, group?.label, model.id, model.description, standalone && model.providerLabel, model.hint].join(' ').toLowerCase()
            return words.every(word => text.includes(word))
        })
    }, [current, groups, terms, standalone])
    const navigable = standalone ? rows.filter(row => !row.disabled) : rows
    const active = navigable.find(row => row.model.id === activeId) ?? (standalone && terms ? navigable[0] : undefined)
    const activeIndex = active ? rows.indexOf(active) : -1
    const activeOption = activeIndex < 0 ? undefined : `${id}-option-${activeIndex}`
    const currentId = current?.id
    const currentTab = groups.indexOf(current)
    // A short preference catalog needs only its tallest tab. Keep the height stable when switching tabs.
    const maxListHeight = standalone ? 37 * Math.max(groups.length || query !== null ? 3 : 1,
        standalone.leadingOptions.length + Math.max(0, ...groups.map(group => group.models.length))) : undefined

    useLayoutEffect(() => {
        const tabs = tabsRef.current
        const tab = tabs?.children[currentTab] as HTMLElement | undefined
        if (!tabs || !tab) return
        if (tab.offsetLeft < tabs.scrollLeft) tabs.scrollLeft = tab.offsetLeft - 3
        else if (tab.offsetLeft + tab.offsetWidth > tabs.scrollLeft + tabs.clientWidth) {
            tabs.scrollLeft = tab.offsetLeft + tab.offsetWidth - tabs.clientWidth + 3
        }
    }, [currentTab, groups.length])

    useLayoutEffect(() => {
        const list = listRef.current
        if (!list) return
        const saved = currentId ? positions.current.get(currentId) : undefined
        list.scrollTop = terms ? 0 : saved ?? 0
        if (!terms && saved === undefined) revealOption(list, list.querySelector('[aria-selected="true"]'))
    }, [currentId, listRef, positions, terms])

    useLayoutEffect(() => {
        const list = listRef.current
        if (list && activeOption) revealOption(list, list.querySelector('[data-highlighted]'))
    }, [activeOption, listRef])

    const rememberScroll = () => {
        if (currentId && !terms && listRef.current) positions.current.set(currentId, listRef.current.scrollTop)
    }
    const updateQuery = (value: string | null) => {
        rememberScroll()
        setActiveId(null)
        setQuery(value)
    }
    const switchTab = (index: number) => {
        updateQuery(null)
        setProvider(groups[index].id)
        tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus({ preventScroll: true })
    }
    const closeSearch = () => {
        updateQuery(null)
        requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }))
    }
    const choose = (row: Row) => {
        if (row.disabled) return
        rememberScroll()
        if (terms && row.group) positions.current.delete(row.group.id)
        onChoose(row.model.id)
    }
    const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
        const inInput = event.target === inputRef.current
        const inList = event.target === listRef.current
        const key = event.key
        if (key === 'Escape' && standalone) onBack()
        else if (key === 'Escape' && query !== null) closeSearch()
        else if (key === '/' && !inInput) {
            if (query === null) updateQuery('')
            else inputRef.current?.focus()
        } else if (standalone && inList && groups.length && (key === 'ArrowLeft' || key === 'ArrowRight')) {
            switchTab((currentTab + (key === 'ArrowRight' ? 1 : -1) + groups.length) % groups.length)
        } else if (navigable.length && (key === 'ArrowDown' || key === 'ArrowUp' || ((inList || (standalone && inInput)) && (key === 'Home' || key === 'End')))) {
            const down = key === 'ArrowDown'
            const index = active ? navigable.indexOf(active) : standalone ? navigable.findIndex(row => row.model.id === selectedId) : -1
            const count = navigable.length
            const next = key === 'Home' ? 0 : key === 'End' ? count - 1
                : index < 0 ? (down ? 0 : count - 1) : (index + (down ? 1 : -1) + count) % count
            setActiveId(navigable[next].model.id)
            if (query === null) listRef.current?.focus({ preventScroll: true })
            else inputRef.current?.focus({ preventScroll: true })
        } else if ((key === 'Enter' && (inList || inInput)) || (key === ' ' && inList)) {
            const row = active ?? (standalone ? navigable.find(choice => choice.model.id === selectedId) : rows[0])
            if (row) choose(row)
        } else return
        event.preventDefault()
        event.stopPropagation()
    }

    return <div onKeyDown={handleKey} className="[--picker-muted:color-mix(in_srgb,var(--color-text)_68%,transparent)]">
        {query === null ? <div className="flex h-8 items-center justify-between text-[var(--picker-muted)]">
            <button type="button" className={iconButton} aria-label={standalone?.backLabel ?? 'Back to effort'} onClick={onBack}><ChevronLeft size={16} /></button>
            <span className="font-semibold text-sparkle-text">Model</span>
            <button ref={searchRef} type="button" className={iconButton} aria-label="Search models" title="Search all models  /" aria-keyshortcuts="/" onClick={() => updateQuery('')}><Search size={16} /></button>
        </div> : <div className="flex h-8 items-center gap-[7px] rounded-lg bg-[var(--surface-hover)] pl-[9px] text-[var(--picker-muted)] ring-1 ring-inset ring-[var(--accent-primary)]">
            <Search size={16} className="shrink-0" />
            <input ref={inputRef} autoFocus autoComplete="off" role="combobox" aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={activeOption} aria-autocomplete="list"
                value={query} onChange={event => updateQuery(event.currentTarget.value)} placeholder="Search all models" aria-label="Search models"
                className="min-w-0 flex-1 bg-transparent text-sparkle-text outline-none placeholder:text-[var(--picker-muted)]" />
            <button type="button" className={iconButton} aria-label="Close model search" title="Close search" onClick={closeSearch}><X size={16} /></button>
        </div>}
        {(!standalone || groups.length > 0) && <div ref={tabsRef} role="tablist" aria-label="Providers"
            className={cn('relative mx-0.5 mb-[7px] mt-1.5 flex h-[34px] gap-[3px] overflow-x-auto overscroll-contain rounded-[9px] p-[3px] [scrollbar-width:none]', groups.length > 0 && 'bg-[color-mix(in_srgb,var(--color-text)_4%,transparent)]')}
            onWheel={event => {
                const tabs = event.currentTarget
                if (tabs.scrollWidth > tabs.clientWidth && !event.deltaX) {
                    tabs.scrollLeft += event.deltaY
                    event.stopPropagation()
                }
            }}>
            {groups.map((group, index) => {
                const selected = !terms && group === current
                return <button key={group.id} id={`${id}-tab-${index}`} type="button" role="tab" aria-selected={selected} aria-controls={`${id}-panel`}
                    title={group.label} data-provider-id={standalone && group.id} tabIndex={group === current ? 0 : -1} onClick={() => switchTab(index)}
                    onKeyDown={event => {
                        const key = event.key
                        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
                        event.preventDefault()
                        event.stopPropagation()
                        switchTab(key === 'Home' ? 0 : key === 'End' ? groups.length - 1 : (index + (key === 'ArrowRight' ? 1 : -1) + groups.length) % groups.length)
                    }}
                    className={cn('inline-flex h-7 items-center justify-center rounded-[7px] text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--accent-primary)]',
                        standalone && groups.length > 1 ? 'min-w-[90px] max-w-[210px] flex-[1_0_auto] gap-1.5 px-1.5'
                            : cn('flex-1 gap-[7px] px-[7px]', groups.length > 2 ? 'min-w-[120px]' : 'min-w-0'),
                        selected ? 'bg-[color-mix(in_srgb,var(--color-text)_8%,transparent)] text-sparkle-text shadow-sm' : 'text-[var(--picker-muted)] hover:bg-[var(--surface-hover)] hover:text-sparkle-text')}>
                    <SettingsProviderIcon provider={group.id === 'anthropic' ? 'claude' : group.id} size={14} />
                    <span className="truncate">{group.label}</span>
                    <span className="text-[11px] tabular-nums text-[var(--picker-muted)]">{group.models.length}</span>
                </button>
            })}
        </div>}
        <div id={`${id}-panel`} role={standalone && !groups.length ? undefined : 'tabpanel'} aria-labelledby={!terms && current ? `${id}-tab-${currentTab}` : undefined} aria-label={terms ? 'Search results' : undefined} className="relative">
            <div ref={listRef} role="listbox" id={`${id}-list`} tabIndex={0} aria-label="Available models" aria-activedescendant={activeOption}
                className="assistant-chat-scrollbar relative overflow-y-auto overscroll-contain outline-none [overflow-anchor:none] [scrollbar-width:thin]"
                style={{ height: 'min(clamp(146px, 100dvh - 340px, 224px), var(--picker-list-room, 224px))', maxHeight: maxListHeight }}
                onScroll={rememberScroll} onWheel={event => event.stopPropagation()}>
                {rows.map((row, index) => {
                    const { model, group, label } = row
                    const selected = model.id === selectedId
                    const harness = group?.id === 'opencode-harness' || /opencode harness/i.test(model.description || '')
                    const identity = [label, model.providerLabel || group?.label, model.hint].filter(Boolean).join(', ')
                    return <button key={model.id} id={`${id}-option-${index}`} type="button" role="option" tabIndex={-1} aria-selected={selected}
                        data-model-index={row.index} data-model-id={standalone && model.id} data-highlighted={index === activeIndex || undefined}
                        disabled={row.disabled} aria-label={standalone && identity}
                        title={standalone ? [identity, model.id].filter(Boolean).join('\n') : `${label} · ${harness ? 'OpenCode harness route' : group?.label}`} onClick={() => choose(row)}
                        className={cn('mb-px flex h-9 w-full items-center gap-2 rounded-[7px] px-2.5 text-left font-[450] transition-colors',
                            selected ? 'bg-[color-mix(in_srgb,var(--accent-primary)_11%,transparent)] text-[var(--accent-primary)]' : 'hover:bg-[var(--surface-hover)]',
                            index === activeIndex && 'ring-1 ring-inset ring-[var(--accent-primary)]')}>
                        <span className="inline-flex w-[19px] shrink-0">{row.icon ?? <RouteMark id={model.id} speed={selected && speed} />}</span>
                        <span className={cn('min-w-0 flex-1 truncate text-sparkle-text', selected && 'font-semibold')}>{label}</span>
                        {model.id === latestModelId && <span className="rounded-md bg-emerald-400/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-500">Latest</span>}
                        {terms && group && <span className={cn('truncate text-[11px] text-[var(--picker-muted)]', standalone ? 'max-w-[45%]' : 'max-w-[35%]')}>{group.label}</span>}
                        {selected && <Check size={16} className="shrink-0" />}
                    </button>
                })}
                {!rows.length && <div role="status" className="pt-6 text-center text-[var(--picker-muted)]">No models found</div>}
            </div>
            {!models.length && !terms && onManageProviders && <button type="button" onClick={onManageProviders} className="absolute inset-x-0 top-12 mx-auto w-fit rounded-md px-2 py-1 text-[var(--accent-primary)] hover:bg-[var(--surface-hover)]">Manage providers</button>}
            {!rows.length && terms && <button type="button" className="absolute inset-x-0 top-12 mx-auto w-fit rounded-md px-2 py-1 text-[var(--accent-primary)] hover:bg-[var(--surface-hover)]" onClick={() => { updateQuery(''); inputRef.current?.focus() }}>Clear search</button>}
        </div>
    </div>
}
