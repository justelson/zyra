import { useRef, useState } from 'react'
import type { LocalAgentId, ModelProviderConnection } from '@shared/onboarding/contracts'
import { SettingsButton } from '../settings-layout'

export const agentSetup = {
    'grok-build': { command: 'grok', protocol: 'ACP', login: 'grok login', docs: 'https://docs.x.ai/build/cli/headless-scripting' },
    antigravity: { command: 'agy', protocol: 'ACP', login: 'agy acp --login', docs: 'https://antigravity.google/docs/cli/acp/' },
    muse: { command: 'muse', protocol: 'MSP', login: 'muse login', docs: 'https://dev.meta.ai/docs/muse-code/auth' }
}

export function LocalAgentSetup({ provider, onConnected, onBusyChange, disabled, onCancel }: {
    provider: LocalAgentId
    onConnected: (connection: ModelProviderConnection) => void | Promise<void>
    onBusyChange: (busy: boolean) => void
    disabled: boolean
    onCancel?: () => void
}) {
    const { login, docs, command } = agentSetup[provider]
    const pending = useRef(false)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    async function connect() {
        if (pending.current || disabled) return
        pending.current = true
        setBusy(true); onBusyChange(true); setError('')
        try {
            const api = window.devscope?.onboarding
            if (!api?.connectLocalAgent) throw new Error('Update Zyra Desktop to connect this agent.')
            const result = await api.connectLocalAgent(provider)
            if (!result.success) throw new Error(result.error)
            if (!result.connection.verified || result.connection.provider !== provider) throw new Error('This agent could not confirm its model list.')
            await onConnected(result.connection)
        } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Could not connect this agent.')
        } finally {
            pending.current = false
            setBusy(false); onBusyChange(false)
        }
    }
    return <div className="provider-form">
        <div className="provider-form-footer">
            <div><p>Sign in with <code>{login}</code> in your terminal, then connect. <a href={docs} target="_blank" rel="noopener noreferrer">Setup guide</a></p>
                <p>The <code>{command}</code> CLI runs its own tools. Check your billing settings before sending a message.</p></div>
            <div className="provider-actions">
                {onCancel && <SettingsButton variant="ghost" disabled={busy || disabled} onClick={onCancel}>Cancel</SettingsButton>}
                <SettingsButton variant="accent" disabled={busy || disabled} onClick={() => void connect()}>{busy ? 'Checking…' : error ? 'Try again' : 'Connect'}</SettingsButton>
            </div>
        </div>
        {error && <p role="alert" className="text-[var(--status-danger)]">{error}</p>}
    </div>
}
