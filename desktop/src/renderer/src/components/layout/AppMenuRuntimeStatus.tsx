import { useState } from 'react'
import type { useRuntimeConnection } from '@/lib/runtime-connection'

export function AppMenuRuntimeStatus({ connection, onSelect }: {
    connection: ReturnType<typeof useRuntimeConnection>
    onSelect: () => void
}) {
    const [attempt, setAttempt] = useState<'idle' | 'pending' | 'failed'>('idle')
    if (connection.live || !connection.message || connection.detail === 'Connecting') return null

    const refresh = window.devscope.runtimeActivation?.refresh
    const stale = connection.state.connection === 'connected' && connection.state.phase !== 'failed'
    const pending = attempt === 'pending'
    const details = attempt === 'failed' || stale || !refresh
    const reconnect = async () => {
        if (details) return onSelect()
        setAttempt('pending')
        try {
            const next = await refresh()
            setAttempt(next.phase === 'failed' || next.connection === 'disconnected' ? 'failed' : 'idle')
        } catch { setAttempt('failed') }
    }
    return <div className="mb-1 border-b border-[var(--surface-divider)] pb-1">
        <button type="button" role="menuitem" disabled={pending} onClick={() => void reconnect()}
            title={connection.message}
            className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[12px] text-sparkle-text-secondary hover:bg-[var(--surface-hover)] hover:text-sparkle-text focus-visible:bg-[var(--surface-hover)]">
            <span className="flex-1" style={{ color: `var(--status-${connection.tone})` }}>{stale ? 'Status stale' : connection.state.connection === 'disconnected' ? 'Disconnected' : 'Connection failed'}</span>
            {details ? 'Details' : pending ? 'Reconnecting…' : 'Reconnect'}
        </button>
    </div>
}
