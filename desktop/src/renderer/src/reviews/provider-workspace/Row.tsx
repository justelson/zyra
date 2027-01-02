import { useEffect, useId, useRef, type ReactNode } from 'react'
import { ChevronDown, Plus } from 'lucide-react'
import { SettingsExpander } from '../../pages/settings/SettingsExpander'
import { SettingsProviderIcon } from '../../pages/settings/SettingsProviderIcon'
import { SettingsInfoTooltip } from '../../pages/settings/SettingsInfoTooltip'
import { SettingsButton } from '../../pages/settings/settings-layout'

export function Mark({ id, size = 20 }: { id: string; size?: number }) {
    return <SettingsProviderIcon provider={id === 'anthropic' ? 'claude' : id === 'custom' ? 'custom-local' : id} size={size} />
}

export function Help({ label, children }: { label: string; children: ReactNode }) {
    return <SettingsInfoTooltip glyph="question" label={label}>{children}</SettingsInfoTooltip>
}

export function ProviderRow({ provider, label, detail, action, open, onToggle, recommended, add, children }: {
    provider: string; label: string; detail?: ReactNode; action: ReactNode; open: boolean
    onToggle: () => void; recommended?: boolean; add?: boolean; children: ReactNode
}) {
    const panel = useId()
    const heading = useId()
    const row = useRef<HTMLDivElement>(null)
    useEffect(() => {
        const current = row.current
        if (!open || !current) return
        let cancelled = false
        const frame = requestAnimationFrame(async () => {
            // Wait for the native expander, including the reduced-motion case.
            const moves = current.getAnimations({ subtree: true }).filter(animation =>
                animation instanceof CSSTransition && animation.transitionProperty === 'grid-template-rows')
            await Promise.allSettled(moves.map(animation => animation.finished))
            if (cancelled || current.querySelector('[role=region] :focus')) return
            const viewport = current.closest('main')?.getBoundingClientRect()
            if (!viewport) return
            const bounds = current.getBoundingClientRect()
            const fits = bounds.height <= viewport.height - 24
            if (bounds.top < viewport.top || (fits && bounds.bottom > viewport.bottom) ||
                (!fits && bounds.top > viewport.top + 12)) {
                current.scrollIntoView({ block: fits ? 'nearest' : 'start' })
            }
        })
        return () => { cancelled = true; cancelAnimationFrame(frame) }
    }, [open])
    return <div ref={row} data-zyra-part="settings.row" className={'pv-row' + (open ? ' pv-expanded' : '')}
        onKeyDown={event => {
            if (event.key !== 'Escape' || !open || document.querySelector('[role=tooltip]')) return
            if (event.target instanceof HTMLInputElement && event.target.type === 'search' && event.target.value) return
            event.stopPropagation()
            document.getElementById(heading)?.focus()
            onToggle()
        }}>
        <button type="button" className={'pv-line' + (add ? ' pv-add-line' : '')} data-pv-row={provider}
            id={heading} aria-expanded={open} aria-controls={panel} onClick={onToggle}>
            <span className="pv-mark"><Mark id={provider} /></span>
            <span className="pv-copy">
                <span className="pv-title"><strong>{label}</strong>{recommended && <span className="pv-default">New chats</span>}</span>
                {detail && <span className="pv-detail">{detail}</span>}
            </span>
            <span className="pv-trailing">{action}</span>
            {add ? <Plus className="pv-plus" size={16} /> : <ChevronDown className="pv-chevron" size={15} />}
        </button>
        <div id={panel} role="region" aria-labelledby={heading}>
            <SettingsExpander open={open}>{children}</SettingsExpander>
        </div>
    </div>
}

export function Eligibility() {
    return <div data-zyra-part="settings.row" className="pv-line pv-add-line pv-restricted">
        <span className="pv-mark"><Mark id="claude" /></span>
        <div className="pv-copy"><span className="pv-title"><strong>Claude subscription</strong>
            <Help label="Why is Claude unavailable?">Claude accounts require users to be 18 or older. Anthropic has separate rules for running Claude Code and offering subscription access in another app. Approval for Zyra is unconfirmed.</Help>
        </span></div>
        <span className="pv-trailing">Unavailable</span>
    </div>
}

export function ConfirmRemoval({ label, detail, onCancel, onRemove }: {
    label: string; detail: string; onCancel: () => void; onRemove: () => void
}) {
    return <div className="pv-confirm" role="group" aria-label={'Disconnect ' + label} onKeyDown={event => {
        if (event.key === 'Escape') { event.stopPropagation(); onCancel() }
    }}>
        <div className="pv-copy"><strong>Disconnect {label}?</strong><span className="pv-detail">{detail}</span></div>
        <div className="pv-flex">
            <SettingsButton variant="ghost" autoFocus onClick={onCancel}>Cancel</SettingsButton>
            <SettingsButton variant="danger" onClick={onRemove}>Disconnect</SettingsButton>
        </div>
    </div>
}
