import { ArrowUpRight } from 'lucide-react'
import { isElectronRendererRuntime } from '@/lib/browser-file-url'
import { SettingsButton } from '../settings-layout'
import { ClaudeSubscriptionConsent } from './ClaudeSubscriptionConsent'
import type { useClaudeSubscription } from './useClaudeSubscription'

// First run and Settings share the consent and authentication controls, not the surrounding layout.
export function ClaudeSignIn({ session, firstRun, linked, showSetup = true, onCancelReconnect }: {
    session: ReturnType<typeof useClaudeSubscription>
    firstRun?: boolean
    linked?: boolean
    showSetup?: boolean
    onCancelReconnect?: () => void
}) {
    const { detection, checking, supported, ready, operation, acknowledged, setAcknowledged, error, message, connect, cancel, detect } = session
    const signedIn = detection?.installed && detection.signedIn
    const plan = detection?.plan?.replace(/^./, letter => letter.toUpperCase())
    if (!supported) return <p role="status">{isElectronRendererRuntime() ? 'Update Zyra Desktop to use Claude subscriptions on this host.' : 'Open Zyra Desktop on this computer to manage a Claude subscription.'}</p>
    if (checking) return <p role="status">Checking Claude Code…</p>
    return <>
        {detection && !detection.installed && <p role="status">Claude Code wasn’t found. <a href="https://code.claude.com/docs/en/setup" target="_blank" rel="noopener noreferrer">Install Claude Code</a>, then refresh.</p>}
        {error && <p role="alert" className="text-[var(--status-danger)]">{error}</p>}
        {message && <p role="status">{message}</p>}
        {firstRun && !operation && (!detection?.installed || signedIn) && <div className="provider-actions justify-between">
            {signedIn && <span>Signed in to Claude Code{plan ? ` · ${plan}` : ''}</span>}
            <SettingsButton variant="ghost" onClick={() => void detect()}>Refresh</SettingsButton>
        </div>}
        {showSetup && detection?.installed && (operation ? <div className="provider-actions justify-between">
            <span role="status">{operation === 'sign-in' ? 'Waiting for Claude Code sign-in in your browser…' : operation === 'link' ? 'Verifying your subscription…' : 'Cancelling…'}</span>
            <SettingsButton autoFocus disabled={operation === 'cancel'} onClick={() => void cancel()}>{operation === 'link' ? 'Cancel linking' : 'Cancel sign-in'}</SettingsButton>
        </div> : <div className="provider-section provider-signin">
            <ClaudeSubscriptionConsent disabled={!ready} checked={acknowledged} onChange={setAcknowledged} />
            <div className="provider-actions">
                {signedIn && <SettingsButton variant="accent" disabled={!ready || !acknowledged} onClick={() => void connect(false)}>
                    {linked ? 'Verify and reconnect' : 'Link subscription'}
                </SettingsButton>}
                <SettingsButton variant={signedIn ? 'outline' : 'accent'} disabled={!ready || !acknowledged} onClick={() => void connect(true)}>
                    {signedIn || linked ? 'Sign in again' : 'Sign in with Claude Code'}<ArrowUpRight size={13} aria-hidden="true" />
                </SettingsButton>
                {onCancelReconnect && <SettingsButton variant="ghost" onClick={() => { setAcknowledged(false); onCancelReconnect() }}>Cancel</SettingsButton>}
            </div>
        </div>)}
    </>
}
