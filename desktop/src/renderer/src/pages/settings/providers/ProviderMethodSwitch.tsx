import type { ProviderFamily } from './ProviderLogos'

const labels: Record<string, string> = {
    'openai-codex': 'Subscription', openai: 'OpenAI API key',
    'claude-code': 'Subscription', anthropic: 'API key',
    opencode: 'Zen API', 'opencode-harness': 'Installed harness'
}

// A single selection controls the one visible form. A change can remount the
// row (e.g. Claude Code → Anthropic), so restore keyboard focus by method ID.
export function ProviderMethodSwitch<T extends string>({ family, options, selected, disabled, onSelect }: {
    family: ProviderFamily
    options: readonly T[]
    selected: T
    disabled: boolean
    onSelect: (id: T) => void
}) {
    function select(id: T) {
        if (disabled || selected === id) return
        onSelect(id)
        requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-method="${id}"][aria-checked=true]`)?.focus({ preventScroll: true }))
    }
    return <div className="provider-method-switch" role="radiogroup" aria-label={`${family.name} connection method`}>
        {options.map((id, index) => <button key={id} type="button" role="radio" data-method={id}
            disabled={disabled} tabIndex={selected === id ? 0 : -1} aria-checked={selected === id}
            onClick={() => select(id)} onKeyDown={event => {
                const next = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0
                if (!next) return
                event.preventDefault()
                select(options[(index + next + options.length) % options.length])
            }}>{labels[id]}</button>)}
    </div>
}
