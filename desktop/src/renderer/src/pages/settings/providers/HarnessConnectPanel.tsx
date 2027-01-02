import { useCallback, useEffect, useRef, useState } from 'react'
import type { HarnessDetection, ModelProviderConnection } from '@shared/onboarding/contracts'
import { SettingsButton } from '../settings-layout'

type DetectionState = { phase: 'checking' } | { phase: 'found'; version: string } | { phase: 'missing' }

/** Explicit opt-in for the local OpenCode harness. Detection never connects:
 *  the harness stays dormant until the user confirms here. */
export function HarnessConnectPanel({ onConnected, onBusyChange, disabled, onCancel }: {
    onConnected: (connection: ModelProviderConnection) => void | Promise<void>
    onBusyChange: (busy: boolean) => void
    disabled: boolean
    onCancel?: () => void
}) {
    const [detection, setDetection] = useState<DetectionState>({ phase: 'checking' })
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [success, setSuccess] = useState('')
    const mounted = useRef(false)
    const detect = useCallback(async () => {
        setDetection({ phase: 'checking' }); setError('')
        try {
            const result: { success: boolean; error?: string; detected?: HarnessDetection['detected'] } = await window.devscope.onboarding.detectHarness()
            if (!mounted.current) return
            if (!result.success) throw new Error(result.error || 'Could not check for OpenCode.')
            setDetection(result.detected ? { phase: 'found', version: result.detected.version } : { phase: 'missing' })
        } catch (cause) {
            if (mounted.current) {
                setDetection({ phase: 'missing' })
                setError(cause instanceof Error ? cause.message : 'Could not check for OpenCode.')
            }
        }
    }, [])
    useEffect(() => {
        mounted.current = true
        void detect()
        return () => { mounted.current = false }
    }, [detect])
    async function connect() {
        if (busy || disabled || detection.phase !== 'found') return
        setBusy(true); onBusyChange(true); setError(''); setSuccess('')
        try {
            const result = await window.devscope.onboarding.connectHarness({})
            if (!mounted.current) return
            if (!result.success) throw new Error(result.error || 'Could not connect the harness.')
            setSuccess(`${result.connection.label} connected`)
            await onConnected(result.connection)
        } catch (cause) {
            if (mounted.current) setError(cause instanceof Error ? cause.message : 'Could not connect the harness.')
        } finally {
            if (mounted.current) { setBusy(false); onBusyChange(false) }
        }
    }
    const cancel = onCancel && <SettingsButton variant="ghost" disabled={busy || disabled} onClick={onCancel}>Cancel</SettingsButton>
    return <div className="provider-form">
        {detection.phase === 'checking' && <p role="status">Checking for OpenCode…</p>}
        {detection.phase === 'missing' && <div className="provider-form-footer">
            <p>Install OpenCode, then run <code>opencode auth login</code>.</p>
            <div className="provider-actions">{cancel}<SettingsButton disabled={busy || disabled} onClick={() => void detect()}>Check again</SettingsButton></div>
        </div>}
        {detection.phase === 'found' && <form className="provider-form" onSubmit={event => { event.preventDefault(); void connect() }}>
            <div className="provider-form-footer">
                <p>Use your OpenCode {detection.version} login through a local server.</p>
                <div className="provider-actions">{cancel}<SettingsButton type="submit" variant="accent" disabled={busy || disabled}>{busy ? 'Connecting…' : 'Connect'}</SettingsButton></div>
            </div>
        </form>}
        {error || success ? <p role={error ? 'alert' : 'status'} className={`text-[12px] leading-5 ${error ? 'text-[var(--status-danger)]' : 'text-[var(--status-success)]'}`}>{error || success}</p> : null}
    </div>
}
