import type { AssistantActivity } from './contracts'

/** Process lifetime is independent once Bash hands a managed job back to the app. */
export function isAssistantBackgroundProcessActivity(activity: AssistantActivity): boolean {
    if (activity.kind !== 'command') return false
    const payload = activity.payload || {}
    if (payload.background === true || payload.detached === true) return true
    return Boolean(payload.jobId) && payload.toolLifecyclePhase !== 'start' && payload.toolLifecyclePhase !== 'update'
}

// Restored jobs can arrive hours after their command with no originating
// turn ID. Sort them at launch, keeping completion and exit data intact.
export function managedCommandStart(kind: string, payload: AssistantActivity['payload'], fallback: string): string {
    if (kind !== 'command' || !payload?.jobId || payload.background !== true || typeof payload.startedAt !== 'string') return fallback
    const start = Date.parse(payload.startedAt)
    return Number.isFinite(start) && start < Date.parse(fallback) ? new Date(start).toISOString() : fallback
}

/** A finished foreground turn cannot keep a lost tool call animated indefinitely. */
export function settleActivityAtTurnEnd(activity: AssistantActivity, completedAt: string, outcome: string): AssistantActivity {
    const payload = activity.payload || {}
    const surface = payload.surface && typeof payload.surface === 'object' ? payload.surface as Record<string, unknown> : null
    const raw = String(payload.status || payload.state || payload.phase || surface?.lifecycle || '').toLowerCase().replace(/[-_\s]/g, '')
    if (isAssistantBackgroundProcessActivity(activity) || payload.background === true || payload.detached === true || activity.kind.startsWith('subagent.')) return activity
    const recovery = activity.kind === 'connection.recovery' || activity.kind === 'provider.recovery' || payload.category === 'connection-recovery'
    if (recovery && raw === 'retrying') return {
        ...activity,
        summary: outcome === 'completed' ? 'Reconnected' : 'Connection interrupted',
        payload: { ...payload, status: outcome === 'completed' ? 'recovered' : 'paused', completedAt }
    }
    if (!['running', 'inprogress', 'pending', 'started', 'loading', 'working'].includes(raw)) return activity
    return {
        ...activity,
        payload: { ...payload, status: 'interrupted', completedAt, completionSource: 'turn-boundary', settlementReason: 'The turn ended before this action returned a completion result.' }
    }
}
