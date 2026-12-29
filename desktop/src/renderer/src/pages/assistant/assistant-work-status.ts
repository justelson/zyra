import type { AssistantThread } from '@shared/assistant/contracts'

type WorkStatusInput = {
    thread?: Pick<AssistantThread, 'state' | 'latestTurn' | 'modelRequestProgress'> | null
    connecting?: boolean
    reconnecting?: boolean
    compacting?: boolean
    submitting?: boolean
}

export function assistantWorkStatus({ thread, connecting, reconnecting, compacting, submitting }: WorkStatusInput): string {
    const turn = thread?.latestTurn?.state === 'running' ? thread.latestTurn : null
    const progress = turn && thread?.modelRequestProgress?.turnId === turn.id ? thread.modelRequestProgress : null
    if (turn?.runtimeRecoveryPending || progress?.phase === 'recovering' || reconnecting) return 'Reconnecting'
    if (compacting) return 'Compacting context'
    if (progress?.phase === 'waiting') return 'Waiting for model'
    if (progress?.phase === 'streaming') return progress.firstTextAt ? 'Responding' : 'Thinking'
    // A cold send reserves the turn before the worker attaches. A background
    // attach without a submitted turn is only a connection, not running work.
    if (thread?.state === 'starting' && (turn || submitting)) return 'Starting environment'
    if (connecting) return 'Connecting'
    if (submitting && !turn) return 'Sending'
    return 'Working...'
}

// Keep the work disclosure stable during token/tool activity. Its timer must
// never mask startup or recovery, even when elapsed time is already available.
export function timelineWorkVerb(label?: string): string {
    const clean = label?.replace(/(?:\.\.\.|…)$/, '')
    return clean === 'Starting environment' || clean === 'Connecting' || clean === 'Reconnecting' ? clean : 'Working'
}
