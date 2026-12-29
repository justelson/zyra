import { useEffect, useState } from 'react'
import { Chrome, Globe, LoaderCircle, Monitor, MousePointer2, ShieldCheck, Square, Unplug } from 'lucide-react'
import type { ControlCursorState, ControlStateSnapshot } from '@shared/agent-control/contracts'
import { useAssistantStoreSelector } from '@/lib/assistant/store'
import { buildControlStatus, controlPrincipalKey, isControlCursorBusy } from '../assistant/assistant-control-status-model'
import { SettingsButton, SettingsRow, SettingsSection } from './settings-layout'

const SURFACES = [
    { kind: 'chrome-tab', label: 'Chrome', Icon: Chrome },
    { kind: 'zyra-browser', label: 'Zyra browser', Icon: Globe },
    { kind: 'windows-window', label: 'Computer', Icon: Monitor },
] as const

export function ComputerUseSettings() {
    const [state, setState] = useState<ControlStateSnapshot | null>(null)
    const [unavailable, setUnavailable] = useState(false)
    const [attempt, setAttempt] = useState(0)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [releasing, setReleasing] = useState<string | null>(null)
    const [cursors, setCursors] = useState<ControlCursorState[]>([])
    const sessions = useAssistantStoreSelector(value => value.snapshot.sessions)

    useEffect(() => {
        let disposed = false
        let receivedUpdate = false
        const changed = new Set<string>()
        const control = window.devscope.agentControl
        const unsubscribeState = control.onStateChange(next => {
            receivedUpdate = true
            setUnavailable(false)
            setState(next)
            setCursors(next.cursors)
        })
        const unsubscribeCursor = control.onCursorChange(cursor => {
            if (!receivedUpdate) changed.add(cursor.targetId)
            setCursors(previous => {
                const old = previous.find(entry => entry.targetId === cursor.targetId)
                // The owner and activity matter here, not the pointer coordinates.
                if (old && isControlCursorBusy(old) === isControlCursorBusy(cursor)
                    && controlPrincipalKey(old.principal) === controlPrincipalKey(cursor.principal)) return previous
                return [...previous.filter(entry => entry.targetId !== cursor.targetId), cursor]
            })
        })
        void control.getState().then(result => {
            if (disposed || receivedUpdate) return
            if (!result.success) return setUnavailable(true)
            receivedUpdate = true
            setState(result.state)
            setCursors(previous => [
                ...previous.filter(cursor => changed.has(cursor.targetId)),
                ...result.state.cursors.filter(cursor => !changed.has(cursor.targetId))
            ])
        }).catch(() => { if (!disposed && !receivedUpdate) setUnavailable(true) })
        return () => { disposed = true; unsubscribeState(); unsubscribeCursor() }
    }, [attempt])

    if (!state) return <SettingsSection title="Computer use">
        <SettingsRow title={unavailable ? 'Could not load access' : 'Checking access…'} description={null}
            control={unavailable && <SettingsButton onClick={() => { setUnavailable(false); setAttempt(n => n + 1) }}>Retry</SettingsButton>} />
    </SettingsSection>

    const pending = state.pendingGrants.length + state.pendingActionApprovals.length
    const status = buildControlStatus(state, sessions, cursors)
    const release = async (key: string, grantIds: string[]) => {
        setReleasing(key); setError(null)
        try {
            const results = await Promise.all(grantIds.map(id => window.devscope.agentControl.revokeGrant(id)))
            const failed = results.find(result => !result.success)
            if (failed) throw new Error(failed.error || 'Could not release access.')
        } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not release access.') }
        finally { setReleasing(null) }
    }
    const stop = async () => {
        setBusy(true); setError(null)
        try {
            const result = await window.devscope.agentControl.emergencyStop()
            if (!result.success) throw new Error(result.error || 'Could not stop control.')
        } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not stop control.') }
        finally { setBusy(false) }
    }
    const canStop = state.active || state.pairing.state !== 'stopped' || pending > 0 || status.groups.length > 0
    return <SettingsSection title="Computer use" headerAction={
        <SettingsButton variant="danger" disabled={busy || !canStop} onClick={() => void stop()}>
            <Square size={12} />{busy ? 'Stopping…' : 'Emergency stop'}
        </SettingsButton>
    }>
        {SURFACES.map(({ kind, label, Icon }) => {
            const chats = status.groups.filter(group => group.kind === kind)
            const using = chats.some(group => group.usingNow)
            const detail = using ? 'Using now' : chats.length ? 'Has access' : kind === 'chrome-tab' ? status.chrome : 'Not in use'
            return <SettingsRow key={kind} title={label} icon={<Icon size={15} />} description={null}
                status={detail} statusTone={using || detail === 'Connected' ? 'ready' : detail === 'Connection issue' ? 'warning' : 'muted'}>
                {chats.length > 0 && <ul className="space-y-1 pl-5">{chats.map(chat => <li key={chat.key} className="flex items-center gap-2 text-xs">
                    <span className="min-w-0 flex-1 truncate" title={[chat.title, ...chat.surfaces].join(' · ')}>{chat.title}</span>
                    <span role="img" aria-label={chat.usingNow ? 'Using now' : 'Has access'} title={chat.usingNow ? 'Using now' : 'Has access'}
                        className={chat.usingNow ? 'text-[var(--accent-primary)]' : 'text-[var(--settings-text-secondary)]'}>
                        {chat.usingNow ? <MousePointer2 size={14} /> : <ShieldCheck size={14} />}
                    </span>
                    <SettingsButton disabled={busy || releasing !== null} aria-label={`Release ${label} access for ${chat.title}`}
                        onClick={() => void release(chat.key, chat.grantIds)}>
                        {releasing === chat.key ? <LoaderCircle size={13} className="motion-safe:animate-spin" /> : <Unplug size={13} />}Release
                    </SettingsButton>
                </li>)}</ul>}
            </SettingsRow>
        })}
        {pending > 0 && <p role="status" className="px-4 py-2 text-xs text-[var(--settings-text-secondary)]">{pending} {pending === 1 ? 'request needs' : 'requests need'} approval in chat</p>}
        {error && <p role="alert" className="px-4 py-2 text-xs text-[var(--status-danger)]">{error}</p>}
    </SettingsSection>
}
