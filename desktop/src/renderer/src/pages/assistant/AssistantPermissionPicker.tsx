import { memo, useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react'
import { Check, createLucideIcon, FilePenLine, LockOpen, ShieldCheck } from 'lucide-react'
import type { AssistantRuntimeMode } from '@shared/assistant/contracts'
import type { AssistantPermissionLimit } from '@shared/assistant/contracts/runtime'
import { AnchoredNativeOverlay } from '@/components/ui/AnchoredNativeOverlay'
import { addOverlayEventListener, isOverlayEventInside } from '@/components/ui/native-overlay-portal'
import { cn } from '@/lib/utils'
import { AllowedCommands, useAllowedCommands } from './AssistantAllowedCommands'

const ShieldFlame = createLucideIcon('ShieldFlame', [
    ['path', { d: 'M10.2 20.377c-2.359 -1.033 -4.341 -2.806 -5.627 -5.076c-1.602 -2.827 -1.989 -6.183 -1.073 -9.301c3.116 .143 6.164 -.933 8.5 -3c2.336 2.067 5.384 3.143 8.5 3c.377 1.284 .534 2.608 .475 3.92', key: 'shield' }],
    ['path', { d: 'M15.5 16q 2.5 1.5 2.5 -1v-2c0 0 4 1.06 4 5c0 1.664 -.649 3.338 -2 4v-.25c0 -.957 -1.053 -1.75 -2 -1.75c-.947 0 -2 .793 -2 1.75v.25c-1.351 -.662 -2 -2 -2 -3.5c0 -1.5 1.5 -2.5 1.5 -2.5', key: 'flame' }]
])

const ASSISTANT_ACCESS_OPTIONS: Array<{
    mode: AssistantRuntimeMode
    label: string
    shortLabel: string
    pillWidth: string
    description: string
    pillClass: string
    accentClass: string
    selectedMenuClass: string
    icon: typeof ShieldCheck
}> = [
    { mode: 'approval-required', label: 'Supervised', shortLabel: 'Supervised', pillWidth: '104px', description: 'Ask before edits or commands.', pillClass: 'border-emerald-400/35 bg-emerald-500/[0.13] text-emerald-100 hover:bg-emerald-500/[0.18]', accentClass: 'text-emerald-300', selectedMenuClass: 'bg-emerald-500/[0.09]', icon: ShieldFlame },
    { mode: 'auto-review', label: 'Auto review', shortLabel: 'Auto', pillWidth: '68px', description: 'Review risk and ask if unsure.', pillClass: 'border-sky-400/35 bg-sky-500/[0.13] text-sky-100 hover:bg-sky-500/[0.18]', accentClass: 'text-sky-300', selectedMenuClass: 'bg-sky-500/[0.09]', icon: ShieldCheck },
    { mode: 'edits-only', label: 'Edits only', shortLabel: 'Edits', pillWidth: '72px', description: 'Edit files. Ask to run commands.', pillClass: 'border-amber-400/35 bg-amber-500/[0.13] text-amber-100 hover:bg-amber-500/[0.18]', accentClass: 'text-amber-300', selectedMenuClass: 'bg-amber-500/[0.09]', icon: FilePenLine },
    { mode: 'full-access', label: 'Full access', shortLabel: 'Full', pillWidth: '64px', description: 'Skip routine approval prompts.', pillClass: 'border-rose-400/35 bg-rose-500/[0.13] text-rose-100 hover:bg-rose-500/[0.18]', accentClass: 'text-rose-300', selectedMenuClass: 'bg-rose-500/[0.09]', icon: LockOpen }
]

type PermissionPickerProps = {
    threadId?: string | null
    mode: AssistantRuntimeMode
    limit?: AssistantPermissionLimit
    opensDown: boolean
    disabled: boolean
    onChange: (mode: AssistantRuntimeMode) => void
}

function restriction(limit?: AssistantPermissionLimit) {
    if (!limit) return null
    if (limit === 'worker-read') return 'Assigned to inspect files only.'
    if (limit === 'worker') return 'Assigned tools, folders and parent rules still apply.'
    const missing = limit === 'shell' ? 'commands' : limit === 'files' ? 'file edits' : 'commands or file edits'
    return `No ${missing}. Check project rules or switch models.`
}

// Keep hover and keyboard exploration local. Only a committed choice may
// update the composer or publish a configuration change.
export const AssistantPermissionPicker = memo(function AssistantPermissionPicker({
    mode, limit, opensDown, disabled, onChange, threadId
}: PermissionPickerProps) {
    const [open, setOpen] = useState(false)
    const [preview, setPreview] = useState<AssistantRuntimeMode | 'commands' | null>(null)
    const review = useAllowedCommands(open ? threadId : null)
    const holder = useRef<HTMLDivElement>(null)
    const trigger = useRef<HTMLButtonElement>(null)
    const menu = useRef<HTMLDivElement>(null)
    const keyboardOpen = useRef(false)
    const hintId = useId()
    const choice = ASSISTANT_ACCESS_OPTIONS.find(option => option.mode === mode) || ASSISTANT_ACCESS_OPTIONS[0]!
    const highlighted = ASSISTANT_ACCESS_OPTIONS.find(option => option.mode === preview) || choice
    const SelectedIcon = choice.icon
    const limitHint = restriction(limit)
    const limited = Boolean(limit && mode === 'full-access')
    const explanation = review.reviewing ? review.failed ? 'Reopen permissions to retry.' : 'Remove to ask again next time.'
        : preview === 'commands' ? 'Review or remove approvals.'
        : limit === 'worker-read' ? limitHint
        : highlighted.mode !== 'full-access' || !limit ? highlighted.description
        : limit === 'worker' ? 'Limited to assigned tools.'
        : limit === 'shell' ? 'Commands are unavailable.'
        : limit === 'files' ? 'File edits are unavailable.' : 'No file edits or commands.'
    const close = useCallback((restoreFocus = false) => {
        setOpen(false)
        setPreview(null)
        if (restoreFocus) trigger.current?.focus({ preventScroll: true })
    }, [])
    const focusSelected = useCallback(() => {
        if (keyboardOpen.current) menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
    }, [])
    const wasReviewing = useRef(false)
    useEffect(() => {
        if (!review.reviewing && wasReviewing.current) {
            menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true })
        }
        wasReviewing.current = review.reviewing
    }, [review.reviewing])
    useEffect(() => {
        if (!open) return
        if (disabled) { close(); return }
        const removePointer = addOverlayEventListener('pointerdown', (event: PointerEvent) => {
            if (!isOverlayEventInside(event, holder.current)) close()
        })
        const removeKey = addOverlayEventListener('keydown', (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault()
                close(true)
            }
        })
        return () => { removePointer(); removeKey() }
    }, [close, disabled, open])

    return <div ref={holder} className="relative shrink-0">
        {open && <AnchoredNativeOverlay enabled browserZIndex={180} autoFocus={keyboardOpen.current} onReady={focusSelected}>
            <div ref={menu} role="menu" aria-label={review.reviewing ? 'Allowed commands' : 'Permission mode'} aria-describedby={hintId}
                onPointerLeave={() => setPreview(null)}
                onKeyDown={event => {
                    if (event.key === 'Tab') { close(true); return }
                    if (event.key === 'ArrowLeft' && review.reviewing) {
                        event.preventDefault()
                        review.setReviewing(false)
                        return
                    }
                    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
                    const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"], [role="menuitem"]')]
                    const current = items.findIndex(item => item === event.currentTarget.ownerDocument.activeElement)
                    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                        : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
                    event.preventDefault()
                    event.stopPropagation()
                    items[next]?.focus()
                }}
                className={cn(
                    'absolute left-0 z-[180] w-[228px] max-w-[calc(100vw-80px)] max-h-[min(340px,65vh)] overflow-y-auto rounded-xl border border-[color-mix(in_srgb,var(--color-text)_16%,transparent)] bg-[var(--surface-floating)] p-1.5 text-[12px] text-sparkle-text shadow-[0_18px_48px_rgba(0,0,0,0.24)] backdrop-blur-xl animate-in fade-in duration-150',
                    opensDown ? 'top-[36px] slide-in-from-top-1' : 'bottom-[36px] slide-in-from-bottom-1'
                )}>
                {!review.reviewing && ASSISTANT_ACCESS_OPTIONS.map(option => {
                    const Icon = option.icon
                    const selected = choice.mode === option.mode
                    return <button key={option.mode} type="button" role="menuitemradio" aria-checked={selected}
                        aria-description={option.description} tabIndex={selected ? 0 : -1}
                        onPointerEnter={() => setPreview(option.mode)}
                        onFocus={() => setPreview(option.mode)}
                        onClick={() => { close(true); if (!selected) onChange(option.mode) }}
                        className={cn(
                            'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left font-medium transition-colors hover:bg-[var(--surface-hover)] focus-visible:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-primary)]',
                            selected && option.selectedMenuClass
                        )}>
                        <Icon size={14} aria-hidden className={cn('shrink-0', option.accentClass)} />
                        <span className="min-w-0 flex-1 truncate">{option.label}</span>
                        {selected && <Check size={14} aria-hidden className={cn('shrink-0', option.accentClass)} />}
                    </button>
                })}
                <AllowedCommands review={review} onPreview={value => setPreview(value ? 'commands' : null)} />
                <div className="mx-1.5 mt-1 border-t border-[color-mix(in_srgb,var(--color-text)_12%,transparent)] px-1 pb-0.5 pt-2 text-[11px] leading-4 text-sparkle-text-secondary">
                    <p id={hintId} data-permission-info className="whitespace-nowrap" title={limitHint || undefined}>{explanation}</p>
                </div>
            </div>
        </AnchoredNativeOverlay>}
        <button ref={trigger} type="button" disabled={disabled} aria-haspopup="menu" aria-expanded={open}
            onClick={event => {
                keyboardOpen.current = event.detail === 0
                if (open) close()
                else setOpen(true)
            }}
            onKeyDown={event => {
                if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                event.preventDefault()
                keyboardOpen.current = true
                if (open) focusSelected()
                else setOpen(true)
            }}
            aria-label={`${choice.label} permission mode${limitHint ? ', ' + limitHint : ''}`}
            style={{ '--assistant-access-expanded-width': limited ? '86px' : choice.pillWidth } as CSSProperties}
            className={cn(
                'assistant-composer-footer-access-control inline-flex h-7 shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-full border px-2.5 text-[12px] font-medium transition-[width,height,padding,gap,color,background-color,border-color]',
                choice.pillClass, disabled && 'cursor-not-allowed opacity-45'
            )}
            title={limitHint ? choice.label + ' · ' + limitHint : choice.label}>
            <SelectedIcon className="assistant-composer-footer-access-icon" />
            <span className="assistant-composer-footer-access-label">{limited ? limit === 'worker' || limit === 'worker-read' ? 'Scoped' : 'Limited' : choice.shortLabel}</span>
        </button>
    </div>
})
