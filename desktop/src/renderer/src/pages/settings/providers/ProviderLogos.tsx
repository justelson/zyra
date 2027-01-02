import { Link } from 'react-router-dom'
import { SettingsProviderIcon } from '../SettingsProviderIcon'
import './provider-connections.css'

export const families = [
    { id: 'openai', name: 'ChatGPT', routes: ['openai-codex', 'openai'] },
    { id: 'claude', name: 'Claude', routes: ['claude-code', 'anthropic'] },
    { id: 'antigravity', name: 'Google AI', routes: ['antigravity'] },
    { id: 'opencode', name: 'OpenCode', routes: ['opencode', 'opencode-harness'] },
    { id: 'grok-build', name: 'Grok', routes: ['grok-build'] },
    { id: 'muse', name: 'Meta', routes: ['muse'] },
    { id: 'custom', name: 'Custom', routes: ['custom'] }
] as const
export type ProviderFamily = typeof families[number]
export const familyFor = (route: string) => families.find(family => family.routes.some(id => id === route))

export function ProviderLogos({ active, onChoose, disabled, available, dialog }: {
    active?: string
    onChoose?: (family: ProviderFamily, button: HTMLButtonElement) => void
    disabled?: boolean
    available?: readonly string[]
    dialog?: boolean
}) {
    return <div className="provider-logos" role="group" aria-label="Model providers">
        {families.map(family => {
            const { id, name, routes } = family
            if (available && !routes.some(route => available.includes(route))) return null
            const title = id === 'muse' ? 'Meta Muse Code' : id === 'antigravity' ? 'Google Antigravity' : id === 'grok-build' ? 'Grok Build'
                : id === 'openai' && (!available || available.includes('openai')) ? 'ChatGPT or OpenAI API' : name
            const icon = <><SettingsProviderIcon provider={id} size={dialog ? 30 : 24} /><span>{name}</span></>
            return onChoose ? <button type="button" key={id} data-family={id} title={title} aria-label={name}
                aria-haspopup={dialog ? 'dialog' : undefined} aria-pressed={dialog ? undefined : id === active}
                disabled={disabled} onClick={event => onChoose(family, event.currentTarget)}>{icon}</button>
                : <Link key={id} data-family={id} aria-label={name} title={title} to={`/settings/providers?connect=${id}`}>{icon}</Link>
        })}
    </div>
}
