import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, CircleAlert, Plus, Repeat2 } from 'lucide-react'
import { isLocalAgentId } from '@shared/onboarding/contracts'
import { addOverlayEventListener, isOverlayEventInside, NativeOverlayPortal } from '@/components/ui/native-overlay-portal'
import { cn } from '@/lib/utils'
import { AssistantModelPicker, modelControlsPanelClass, modelTriggerClass } from '../assistant/AssistantModelPicker'
import { groupAssistantModels, modelRouteLabel } from '../assistant/assistant-model-groups'
import { RouteMark } from '../assistant/RouteMark'

export type ChatDefaultModelOption = { id: string; label: string; description?: string; providerLabel?: string; hint?: string }
type Group = { id: string; label: string; choices: ChatDefaultModelOption[] }
type PickerProps = {
    value: string
    models: readonly ChatDefaultModelOption[]
    onValueChange: (value: string) => void | Promise<void>
    ariaLabel?: string
    placeholder?: string
    fallbackId?: string
    missingHint?: string
    // Only a real preference (e.g. following the provider) can submit the empty value.
    emptyChoice?: { label: string; hint: string }
    disabled?: boolean
    loading?: boolean
    saving?: boolean
}

export function supportsBackgroundModel(model: ChatDefaultModelOption) {
    const provider = model.id.split('/', 1)[0]
    return !!provider && model.id.length > provider.length + 1 && !isLocalAgentId(provider)
        && !/(?:pi|transport) support pending/i.test(model.description || '')
}

function providerName(id: string, label: string) {
    if (id === 'openai-codex') return 'ChatGPT subscription'
    if (id === 'opencode-harness') return 'OpenCode harness'
    if (label !== id) return label
    return id.replace(/^custom-/, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase())
}

// Keep provider and route distinctions even when search leaves just one result.
export function settingsModelGroups(models: readonly ChatDefaultModelOption[]): Group[] {
    const unique = new Map<string, ChatDefaultModelOption>()
    for (const model of models) if (model.id && !unique.has(model.id)) unique.set(model.id, model)
    const groups = groupAssistantModels([...unique.values()]).map(group => ({ ...group, label: providerName(group.id, group.label) }))
    return groups.map(group => {
        const label = groups.some(other => other !== group && other.label === group.label) ? `${group.label} · ${group.id}` : group.label
        const rows = group.models.map(({ model }) => ({ ...model, label: model.label?.trim() || model.id.split('/').at(-1) || model.id }))
        const names = new Map<string, number>()
        for (const row of rows) names.set(row.label, (names.get(row.label) || 0) + 1)
        const choices = rows.map(row => {
            if (names.get(row.label) === 1) return { ...row, providerLabel: label }
            const route = row.id.slice(group.id.length + 1)
            const upstream = route.split('/', 1)[0]
            const distinctSource = group.id === 'opencode-harness' && route.includes('/')
                && !rows.some(other => other !== row && other.label === row.label && other.id.startsWith(`${group.id}/${upstream}/`))
            const detail = distinctSource ? modelRouteLabel(route) : route
            return { ...row, providerLabel: label, label: `${row.label} · ${detail}` }
        })
        return { id: group.id, label, choices }
    })
}

function position(trigger: HTMLElement) {
    const rect = trigger.getBoundingClientRect()
    const gutter = 16, gap = 5
    const width = Math.min(304, window.innerWidth - 2 * gutter)
    const below = window.innerHeight - rect.bottom - gap
    const above = rect.top - gap
    const up = below < 240 && above > below
    return {
        left: Math.max(gutter, Math.min(rect.right - width, window.innerWidth - width - gutter)),
        top: up ? above : rect.bottom + gap,
        transform: up ? 'translateY(-100%)' : undefined,
        // The shared picker header, tabs, border and padding occupy 95px.
        '--picker-list-room': `${Math.max(37, Math.floor(up ? above : below) - 95 - 8)}px`
    }
}

export function ChatDefaultModelPicker({ value: saved, models, onValueChange, ariaLabel = 'Choose model', placeholder = 'Choose model',
    fallbackId = '', missingHint = 'Saved model unavailable', emptyChoice, disabled, loading, saving }: PickerProps) {
    const value = saved || fallbackId
    const id = useId()
    const trigger = useRef<HTMLButtonElement>(null)
    const popup = useRef<HTMLDivElement>(null)
    const list = useRef<HTMLDivElement>(null)
    const positions = useRef(new Map<string, number>())
    const [layout, setLayout] = useState<ReturnType<typeof position> | null>(null)
    const [search, setSearch] = useState(false)
    const choices = useMemo(() => settingsModelGroups(models).flatMap(group => group.choices), [models])
    const selected = choices.find(choice => choice.id === value)
    const missing = value && !selected && !loading
    const unavailable = disabled || loading || (!emptyChoice && !choices.length)
    // Keep focus on the trigger during a save; native disabled would drop it onto the page.
    const blocked = unavailable || saving
    const open = !!layout && !blocked
    const close = (restore = false) => {
        setLayout(null)
        if (restore) trigger.current?.focus({ preventScroll: true })
    }
    const show = (withSearch = false) => {
        if (!trigger.current || blocked) return
        positions.current.clear()
        setSearch(withSearch)
        setLayout(position(trigger.current))
    }
    useLayoutEffect(() => {
        if (blocked) setLayout(null)
    }, [blocked])
    useEffect(() => {
        if (!open) return
        const outside = (event: Event) => { if (!isOverlayEventInside(event, trigger.current, popup.current)) close() }
        const removePointer = addOverlayEventListener('pointerdown', outside)
        const removeFocus = addOverlayEventListener('focusin', outside)
        const update = (event: Event) => {
            if (isOverlayEventInside(event, popup.current) || !trigger.current) return
            const rect = trigger.current.getBoundingClientRect()
            if (rect.bottom < 0 || rect.top > window.innerHeight) close()
            else setLayout(position(trigger.current))
        }
        window.addEventListener('resize', update)
        window.addEventListener('scroll', update, true)
        return () => {
            removePointer(); removeFocus()
            window.removeEventListener('resize', update)
            window.removeEventListener('scroll', update, true)
        }
    }, [open])

    const leadingOptions = []
    if (missing) leadingOptions.push({ id: value, label: value, hint: missingHint, disabled: true, icon: <CircleAlert size={15} /> })
    if (emptyChoice) leadingOptions.push({ id: '', ...emptyChoice, icon: <Repeat2 size={15} /> })
    const text = loading ? 'Loading models…' : selected?.label || value || emptyChoice?.label || placeholder
    const detail = selected?.providerLabel
    const ambiguous = selected && choices.some(choice => choice.id !== value && choice.label === selected.label)
    return <div className="flex min-w-0 max-w-full sm:max-w-[17.5rem]">
        <button ref={trigger} type="button" aria-label={ariaLabel} aria-describedby={`${id}-value`} aria-haspopup="dialog" aria-expanded={open}
            aria-controls={open ? id : undefined} title={selected ? `${text} · ${detail}\n${value}` : missing ? `${text}\n${missingHint}` : text}
            disabled={unavailable} aria-disabled={saving || undefined} aria-busy={saving || undefined}
            onClick={() => open ? close() : show()} onKeyDown={event => {
                if (event.altKey || event.metaKey || event.ctrlKey || !['/', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
                event.preventDefault(); event.stopPropagation(); show(event.key === '/')
            }}
            className={modelTriggerClass(Boolean(blocked))}>
            <span id={`${id}-value`} className="pointer-events-none inline-flex min-w-0 max-w-full items-center gap-1.5">
                {!loading && (selected ? <RouteMark id={value} summary /> : missing ? <CircleAlert size={14} /> : emptyChoice ? <Repeat2 size={14} /> : !unavailable && <Plus size={14} />)}
                <span className="min-w-0 truncate px-0.5">{text}</span>
                {missing && <span className="sr-only">{missingHint}</span>}
                {detail && !loading && <span className={ambiguous ? 'max-w-[50%] truncate text-[var(--settings-text-secondary)]' : 'sr-only'}>{detail}</span>}
                <ChevronDown size={12} className="-mr-0.5 ml-0.5 shrink-0 opacity-70" />
            </span>
        </button>
        {layout && open && <NativeOverlayPortal autoFocus={false} onReady={() => {
            const focus = popup.current?.querySelector<HTMLInputElement>('[role=combobox]') ?? list.current
            focus?.focus({ preventScroll: true })
        }}>
            <div ref={popup} role="dialog" aria-label={ariaLabel} id={id} data-model-chooser style={layout}
                className={cn('fixed z-[3000]', modelControlsPanelClass(true))}
                onKeyDown={event => {
                    if (event.key === 'Tab' && !event.shiftKey && event.target === list.current) close(true)
                }}>
                <AssistantModelPicker models={choices} selectedId={value} speed={false} latestModelId={null}
                    listRef={list} positions={positions} startWithSearch={search} onBack={() => close(true)}
                    standalone={{ backLabel: 'Back to settings', leadingOptions }}
                    onChoose={next => { close(true); void onValueChange(next) }} />
            </div>
        </NativeOverlayPortal>}
    </div>
}
