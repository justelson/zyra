import { useCallback, useEffect, useRef, useState } from 'react'
import { CLAUDE_CODE_PROVIDER_ID, type ClaudeCodeDetection, type ModelProviderConnection } from '@shared/onboarding/contracts'
import { isElectronRendererRuntime } from '@/lib/browser-file-url'

type Operation = 'sign-in' | 'link' | 'cancel'
type Options = {
    open: boolean
    refreshRevision: number
    disabled: boolean
    onBusyChange: (busy: boolean) => void
    onConnected: (connection: ModelProviderConnection) => Promise<void>
    onRefresh: () => Promise<void>
}

export function useClaudeSubscription({ open, refreshRevision, disabled, onBusyChange, onConnected, onRefresh }: Options) {
    const api = typeof window !== 'undefined' && isElectronRendererRuntime() ? window.devscope?.onboarding : undefined
    const supported = typeof api?.detectClaudeCode === 'function' && typeof api.connectClaudeCode === 'function'
        && typeof api.cancelClaudeCode === 'function' && typeof api.disconnectModelProvider === 'function'
    const [detection, setDetection] = useState<ClaudeCodeDetection | null>(null)
    const [checking, setChecking] = useState(false)
    const [operation, setOperation] = useState<Operation | null>(null)
    const [acknowledged, setAcknowledged] = useState(false)
    const [error, setError] = useState('')
    const [message, setMessage] = useState('')
    const generation = useRef(0)
    const pending = useRef<Operation | null>(null)

    function changeOperation(next: Operation | null) {
        pending.current = next
        setOperation(next)
        onBusyChange(next !== null)
    }

    const detect = useCallback(async () => {
        if (!api || !supported || !open || pending.current) return
        const request = ++generation.current
        setAcknowledged(false)
        setChecking(true)
        setError('')
        setMessage('')
        setDetection(null)
        try {
            const result = await api.detectClaudeCode()
            if (request !== generation.current) return
            if (!result.success) throw new Error()
            setDetection(result)
        } catch {
            // Never display raw CLI output or an IPC exception (e.g. a login URL).
            if (request === generation.current) setError('Could not check Claude Code. Check your installation and try again.')
        } finally {
            if (request === generation.current) setChecking(false)
        }
    }, [api, open, supported])

    useEffect(() => {
        setAcknowledged(false)
        if (open) void detect()
        return () => { generation.current++ }
    }, [detect, open, refreshRevision])
    useEffect(() => () => {
        if (!pending.current) return
        if (pending.current !== 'cancel') void api?.cancelClaudeCode().catch(() => {})
        onBusyChange(false)
    }, [api, onBusyChange])

    const ready = supported && open && !disabled && !operation && !checking && detection?.installed === true
    async function connect(signIn: boolean) {
        if (!api || !ready || !acknowledged || pending.current || (!signIn && detection?.signedIn !== true)) return
        const request = ++generation.current
        changeOperation(signIn ? 'sign-in' : 'link')
        setAcknowledged(false)
        setError('')
        setMessage('')
        try {
            const result = await api.connectClaudeCode({ riskAcknowledged: true, signIn })
            if (request !== generation.current) return
            if (!result.success || result.connection.provider !== CLAUDE_CODE_PROVIDER_ID || result.connection.verified !== true
                || !result.connection.model.startsWith(`${CLAUDE_CODE_PROVIDER_ID}/`)) {
                if (pending.current === 'cancel' || (!result.success && result.code === 'ZYRA_CLAUDE_CODE_CANCELLED')) setMessage('Connection cancelled.')
                else if (!result.success && result.code === 'ZYRA_CLAUDE_CODE_TIMEOUT') setError('Claude Code sign-in timed out. Please try again.')
                else setError(signIn ? 'Could not verify a Claude subscription. Finish sign-in with an eligible plan and try again.'
                    : 'Could not link this subscription. Refresh the account status or sign in again.')
                return
            }
            changeOperation(null)
            await onConnected(result.connection)
            if (request === generation.current) void detect()
        } catch {
            if (request === generation.current) setError('Claude Code could not connect. Check your installation and try again.')
        } finally {
            if (request === generation.current && pending.current) changeOperation(null)
        }
    }

    async function cancel() {
        const previous = pending.current
        if (!api || !previous || previous === 'cancel') return
        const request = generation.current
        changeOperation('cancel')
        try {
            const result = await api.cancelClaudeCode()
            if (request !== generation.current || pending.current !== 'cancel') return
            if (!result.success) throw new Error()
            // A cancelled host request can still resolve later. It no longer owns this row.
            ++generation.current
            changeOperation(null)
            setError('')
            setMessage(previous === 'sign-in' ? 'Sign-in cancelled.' : 'Link cancelled.')
            await onRefresh()
        } catch {
            if (request !== generation.current || pending.current !== 'cancel') return
            changeOperation(previous)
            setError('Could not cancel. Try cancelling again or finish in Claude Code.')
        }
    }
    return { supported, checking, detection, operation, acknowledged, setAcknowledged, error, message, ready, connect, cancel, detect }
}
