import { useEffect, useState, type ReactNode } from 'react'
import { RefreshCw, Unplug } from 'lucide-react'
import { CLAUDE_CODE_PROVIDER_ID, type ModelProviderConnection } from '@shared/onboarding/contracts'
import { isElectronRendererRuntime } from '@/lib/browser-file-url'
import { ClaudeAccessHelp } from './ClaudeSubscriptionConsent'
import { ClaudeSignIn } from './ClaudeSignIn'
import { SettingsButton } from '../settings-layout'
import { ProviderConnectionRow } from './ProviderConnectionRow'
import { useClaudeSubscription } from './useClaudeSubscription'

type Props = Parameters<typeof useClaudeSubscription>[0] & {
    onToggle: () => void
    methodSwitch?: ReactNode
    connection: ModelProviderConnection | undefined
    onDisconnect: () => Promise<void>
}

export function ClaudeSubscriptionRow(props: Props) {
    const { connection, open, disabled, onToggle, onDisconnect } = props
    const session = useClaudeSubscription(props)
    const { detection, checking, supported, ready, operation, setAcknowledged, error, detect } = session
    const [reconnecting, setReconnecting] = useState(false)
    const [removing, setRemoving] = useState(false)
    const signedIn = detection?.installed && detection.signedIn === true
    const healthy = connection?.verified && signedIn && ready
    const needsAttention = connection && (!connection.verified || (detection && !signedIn) || (!detection && error))
    const status = !supported ? 'Unavailable' : needsAttention ? 'Needs attention' : connection ? 'Connected' : 'Claude Code'
    useEffect(() => {
        setRemoving(false)
        setReconnecting(false)
    }, [open, props.refreshRevision, connection])
    const showSetup = !connection || !connection.verified || !signedIn || reconnecting || Boolean(operation)
    const setupAvailable = supported && detection?.installed && !removing && showSetup
    const plan = detection?.plan?.replace(/^./, letter => letter.toUpperCase())
    const account = signedIn && (connection || open) ? `Signed in${plan ? ` · ${plan}` : ''}` : connection ? 'Claude Code · Zyra profile' : undefined
    const summary = open && supported ? <span className="provider-check">
        <span role="status" title="Claude Code uses a separate Zyra profile">
            {needsAttention ? status : `Claude Code${detection?.version ? ` ${detection.version}` : ''}`}
        </span>
        <button type="button" aria-label="Refresh Claude Code status" title="Refresh Claude Code status"
            disabled={disabled || checking || !!operation} onClick={() => void detect()}>
            <RefreshCw aria-hidden="true" size={13} className={checking ? 'motion-safe:animate-spin' : ''} />
        </button>
    </span> : status
    return <ProviderConnectionRow provider={CLAUDE_CODE_PROVIDER_ID} title="Claude subscription" add={!connection}
        description={account} summary={summary} methodSwitch={props.methodSwitch}
        open={open} disabled={disabled} onToggle={onToggle} help={!open || !setupAvailable ? <ClaudeAccessHelp /> : null}>
        {props.methodSwitch && account && <p>{account}</p>}
        <ClaudeSignIn session={session} linked={!!connection} showSetup={!!setupAvailable}
            onCancelReconnect={reconnecting ? () => setReconnecting(false) : undefined} />
        {connection && !operation && (!reconnecting || !setupAvailable) && (removing ? <div role="group" aria-label="Disconnect Claude subscription" className="space-y-2" onKeyDown={event => {
            if (event.key === 'Escape') { event.stopPropagation(); setRemoving(false) }
        }}>
            <p className="font-medium text-[var(--settings-text)]">Disconnect Claude subscription?</p>
            <p>This removes only Zyra’s saved connection. You’ll stay signed in to Claude Code. Chats using this subscription will need another model.</p>
            <div className="provider-actions">
                <SettingsButton autoFocus disabled={disabled} onClick={() => setRemoving(false)}>Cancel</SettingsButton>
                <SettingsButton variant="danger" className="!text-[var(--status-danger)]" disabled={disabled} onClick={() => void onDisconnect?.()}>Disconnect</SettingsButton>
            </div>
        </div> : <div className="provider-actions provider-section">
            {healthy && <SettingsButton disabled={disabled} onClick={() => setReconnecting(true)}><RefreshCw size={13} />Reconnect</SettingsButton>}
            <SettingsButton variant="ghost" className="provider-remove" disabled={disabled || !isElectronRendererRuntime() || typeof window.devscope?.onboarding?.disconnectModelProvider !== 'function'} onClick={() => { setAcknowledged(false); setRemoving(true) }}>
                <Unplug size={13} aria-hidden="true" />Disconnect
            </SettingsButton>
        </div>)}
    </ProviderConnectionRow>
}
