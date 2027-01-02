import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react'
import { ChevronDown, Plus, X } from 'lucide-react'
import { SettingsExpander } from '../SettingsExpander'
import { SettingsProviderIcon } from '../SettingsProviderIcon'
import { SettingsRow } from '../settings-layout'
import { createSettingsRowTargetId } from '../settings-search'
import './provider-connections.css'

type Disclosure = {
    provider: string
    title: string
    description?: ReactNode
    summary?: ReactNode
    help?: ReactNode
    methodSwitch?: ReactNode
    add?: boolean
    open: boolean
    disabled?: boolean
    onToggle: () => void
    children: ReactNode
}

function ProviderDisclosure({ provider, title, description, summary, help, methodSwitch, add, open, disabled, onToggle, children }: Disclosure) {
    const heading = useId()
    const region = useId()
    const row = useRef<HTMLDivElement>(null)
    const trigger = useRef<HTMLButtonElement>(null)
    useEffect(() => {
        const node = row.current
        if (!open || !node) return
        let cancelled = false
        const reveal = () => {
            if (!node.isConnected || node.querySelector('[role=region] :focus')) return
            const viewport = node.closest('.settings-content-scrollbar, main')?.getBoundingClientRect()
            const bounds = node.getBoundingClientRect()
            if (viewport && bounds.bottom > viewport.bottom && bounds.top >= viewport.top && bounds.top < viewport.bottom) {
                node.scrollIntoView({ block: bounds.height + 24 <= viewport.height ? 'nearest' : 'start' })
            }
        }
        // Detection can finish after the disclosure animation. Reveal the additional
        // controls only while the heading remains in view.
        const observer = new ResizeObserver(reveal)
        const frame = requestAnimationFrame(async () => {
            const transitions = node.getAnimations({ subtree: true }).filter(animation =>
                animation instanceof CSSTransition && animation.transitionProperty === 'grid-template-rows')
            await Promise.allSettled(transitions.map(animation => animation.finished))
            if (!cancelled) observer.observe(node)
        })
        return () => { cancelled = true; cancelAnimationFrame(frame); observer.disconnect() }
    }, [open])
    const section = provider === 'openai' || provider === 'openai-codex' ? 'OpenAI connections' : 'Connections'
    const searchTitle = provider === 'openai' ? 'OpenAI API key' : title
    return <div ref={row} className="provider-disclosure" data-zyra-part="settings.row" data-provider={provider}
        data-settings-search-target={createSettingsRowTargetId(section, searchTitle)} tabIndex={-1}
        onKeyDown={event => {
            if (event.key !== 'Escape' || !open || disabled || event.defaultPrevented || document.querySelector('[role=tooltip], [role=dialog], [role=menu]')) return
            event.stopPropagation()
            trigger.current?.focus({ preventScroll: true })
            onToggle()
        }}>
        {methodSwitch ? <div className="provider-method-heading">
            <SettingsProviderIcon provider={provider} size={20} />
            <span id={heading} className="sr-only">{title}</span>
            {methodSwitch}
            <div className="provider-summary">{summary}{help}</div>
            <button ref={trigger} type="button" className="provider-toggle provider-method-close" aria-controls={region} aria-expanded={open}
                aria-label="Close connection setup" disabled={disabled} onClick={onToggle}><X size={16} aria-hidden="true" /></button>
        </div> : <div className="provider-heading" data-open={open}>
            <SettingsProviderIcon provider={provider} size={20} />
            <div className="min-w-0">
                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5">
                    <button ref={trigger} type="button" id={heading} aria-expanded={open} aria-controls={region}
                        aria-describedby={summary || description ? `${heading}-detail` : undefined}
                        disabled={disabled} onClick={onToggle} className="provider-toggle">{title}</button>
                    {help}
                </div>
                {description && <div className="provider-detail truncate">{description}</div>}
            </div>
            <span className="provider-summary" id={`${heading}-detail`}>
                {description && <span className="sr-only">{description}. </span>}{summary}
            </span>
            {add ? <Plus aria-hidden="true" size={16} /> : <ChevronDown aria-hidden="true" size={15} />}
        </div>}
        <div id={region} role="region" aria-labelledby={heading}>
            <SettingsExpander open={open} contentClassName="provider-panel">{children}</SettingsExpander>
        </div>
    </div>
}

// Account rows keep their native action menu inside the provider disclosure.
export function ProviderConnectionRow(props: Disclosure | ComponentProps<typeof SettingsRow>) {
    if ('provider' in props) return <ProviderDisclosure {...props} />
    const { status, statusTone, ...row } = props
    const visibleStatus = status === 'Connected' && statusTone === 'ready' ? undefined : status
    return <SettingsRow {...row} layout="connection" status={visibleStatus} statusTone={statusTone} />
}
