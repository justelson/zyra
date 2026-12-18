import { useSyncExternalStore } from 'react'
import type { RuntimeActivationStatus } from '@shared/runtime-activation'
import { presentRuntimeConnection } from './runtime-connection-presentation'

let status: RuntimeActivationStatus = { phase: 'idle', connection: 'unknown' }
const listeners = new Set<() => void>()
let stop: (() => void) | undefined
function update(next: RuntimeActivationStatus) {
    status = next
    for (const listener of listeners) listener()
}
function subscribe(listener: () => void) {
    listeners.add(listener)
    if (listeners.size === 1) {
        let live = true, received = false
        const api = window.devscope.runtimeActivation
        const unsubscribe = api?.onStateChange(next => { if (live) { received = true; update(next) } })
        void api?.getState().then(next => { if (live && !received) update(next) }).catch(() => {
            if (live && !received) update({ ...status, phase: 'failed', connection: 'disconnected' })
        })
        // A suspended renderer may have missed pushes. Read main's latest
        // confirmation before requesting a more expensive authenticated probe.
        let checking = false, nextProbeAt = 0
        const check = async () => {
            if (!live || !api || checking || document.visibilityState === 'hidden') return
            const before = status
            const old = (state: RuntimeActivationStatus) => state.connection === 'connected'
                && (!state.lastConfirmedAt || Date.now() - Date.parse(state.lastConfirmedAt) >= 25_000)
            if (!old(before)) return
            checking = true
            try {
                const current = await api.getState()
                if (!live || before !== status) return
                update(current)
                if (!old(current) || !api.refresh || Date.now() < nextProbeAt || current.phase === 'restarting'
                    || current.phase === 'failed' || current.errorCode === 'AGENT_SERVER_AUTH_FAILED') return
                nextProbeAt = Date.now() + 30_000
                const fresh = await api.refresh()
                if (live && current === status) update(fresh)
            } catch {
                // Failed reads cannot refresh a timestamp or prove socket loss.
                if (live && before === status) update({ ...status })
            } finally { checking = false }
        }
        const timer = window.setInterval(() => {
            if (status.connection === 'connected' && !presentRuntimeConnection(status).live && !checking) update({ ...status })
            void check()
        }, 10_000)
        window.addEventListener('focus', check)
        document.addEventListener('visibilitychange', check)
        stop = () => {
            live = false
            unsubscribe?.()
            window.clearInterval(timer)
            window.removeEventListener('focus', check)
            document.removeEventListener('visibilitychange', check)
        }
    }
    return () => {
        listeners.delete(listener)
        if (!listeners.size) { stop?.(); stop = undefined }
    }
}
export function useRuntimeConnection() {
    const state = useSyncExternalStore(subscribe, () => status, () => status)
    return { state, ...presentRuntimeConnection(state) }
}
