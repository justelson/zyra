import { useState } from 'react'
import type { ModelProviderInput, ModelProviderConnection } from '@shared/onboarding/contracts'
import { SettingsButton, SettingsInput, SettingsSelect } from '@/pages/settings/settings-layout'

const keyLabels = { anthropic: 'Claude API key', opencode: 'Zen API key', custom: 'Provider API key' }
const notes = {
    anthropic: 'Uses Anthropic API credits, separate from your Claude subscription.',
    opencode: 'Requires a Zen key. OpenCode’s free tier is limited to its own app.',
    custom: 'Zyra sends a test request to this endpoint before saving.'
}

type Props = {
    provider: ModelProviderInput['provider']
    firstRun?: boolean
    disabled?: boolean
    onConnected: (connection: ModelProviderConnection) => void | Promise<void>
    onBusyChange: (busy: boolean) => void
    onCancel?: () => void
}

// Changing providers must discard the entire draft, especially a pasted key.
export function ModelProviderForm(props: Props) {
    return <ProviderFields key={props.provider} {...props} />
}

function ProviderFields({ provider, firstRun, disabled, onConnected, onBusyChange, onCancel }: Props) {
    const [apiKey, setApiKey] = useState('')
    const [name, setName] = useState('')
    const [baseUrl, setBaseUrl] = useState('')
    const [model, setModel] = useState('')
    const [api, setApi] = useState<ModelProviderInput['api']>('openai-completions')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const custom = provider === 'custom'
    const ready = !busy && !disabled && apiKey.trim() && (!custom || (name.trim() && baseUrl.trim()))

    async function connect() {
        if (!ready) return
        setBusy(true); onBusyChange(true); setError('')
        try {
            const result = await window.devscope.onboarding.connectModelProvider({ provider, apiKey, name, baseUrl, model, api })
            if (!result.success) throw new Error(result.error)
            setApiKey('')
            await onConnected(result.connection)
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Could not connect this provider.')
        } finally {
            setBusy(false); onBusyChange(false)
        }
    }
    return <form className="provider-form" onSubmit={event => { event.preventDefault(); void connect() }}>
        <div className="provider-fields">
            {custom && <>
                <label>Provider name
                    <SettingsInput aria-label="Provider name" placeholder="My provider" value={name} disabled={busy} onChange={event => setName(event.target.value)} required />
                </label>
                <label>API format
                    <SettingsSelect aria-label="API format" value={api} disabled={busy} onChange={event => setApi(event.target.value as ModelProviderInput['api'])}>
                        <option value="openai-completions">Chat Completions</option>
                        <option value="openai-responses">Responses</option>
                        <option value="anthropic-messages">Anthropic Messages</option>
                    </SettingsSelect>
                </label>
                <label className="provider-field-wide">Base URL
                    <SettingsInput aria-label="API base URL" placeholder="https://example.com/v1" value={baseUrl} disabled={busy} onChange={event => setBaseUrl(event.target.value)} spellCheck={false} required />
                </label>
            </>}
            <label>API key
                <SettingsInput type="password" aria-label={keyLabels[provider]} placeholder={provider === 'anthropic' ? 'sk-ant-…' : 'Paste API key'}
                    autoComplete="off" spellCheck={false} value={apiKey} disabled={busy} onChange={event => setApiKey(event.target.value)} required />
            </label>
            <label><span>Model ID <span className="provider-detail">(optional)</span></span>
                <SettingsInput aria-label="Model ID" placeholder="Detect automatically" value={model} disabled={busy} onChange={event => setModel(event.target.value)} spellCheck={false} />
            </label>
        </div>
        {error && <p role="alert" className="text-[var(--status-danger)]">{error}</p>}
        <div className="provider-form-footer">
            <p>{notes[provider]}</p>
            <div className="provider-actions">
                {onCancel && <SettingsButton variant="ghost" disabled={busy || disabled} onClick={onCancel}>Cancel</SettingsButton>}
                <SettingsButton type="submit" variant="accent" disabled={!ready}>{busy ? 'Verifying…' : firstRun ? 'Connect' : 'Verify and save'}</SettingsButton>
            </div>
        </div>
    </form>
}
