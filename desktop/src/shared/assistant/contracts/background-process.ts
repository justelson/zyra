export interface AssistantBackgroundProcess {
    jobId: string
    toolCallId: string
    ownerAgentRunId?: string
    command: string
    status: 'running' | 'completed' | 'failed' | 'stopped'
    background: boolean
    persistent?: boolean
    expiresAt?: string
    lastOutputAt?: string
    sessionKey?: string
    chatTitle?: string
    ownerLabel?: string
    workerBytes?: number
    attemptId?: string
    phase?: string
    tokens?: number
    kind?: 'agent' | 'command'
    startedAt: string
    completedAt?: string
    exitCode?: number | null
    output?: string
    errorMessage?: string
    /** The process tree has not been confirmed dead. */
    cleanupFailed?: boolean
}

/** Bind process controls to the displayed thread, never the current selection at dispatch. */
export interface AssistantBackgroundProcessesInput {
    sessionId: string
    threadId: string
    allChats?: boolean
}

export interface AssistantStopBackgroundProcessesInput extends AssistantBackgroundProcessesInput {
    jobId?: string
    all?: boolean
    target?: { sessionKey: string; jobId: string; startedAt: string; attemptId?: string }
}

export interface AssistantBackgroundProcessesPayload {
    jobs: AssistantBackgroundProcess[]
    runtimeAvailable: boolean
}
