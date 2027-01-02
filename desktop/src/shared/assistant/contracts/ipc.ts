import type { FleetOperationInput, FleetSnapshot } from './fleet'
import type {
    AssistantApprovalDecision,
    AssistantInteractionMode,
    AssistantReasoningEffort,
    AssistantRuntimeMode
} from './runtime'
import type {
    AssistantAccountOverview,
    AssistantDomainEvent,
    AssistantRateLimitResetRedemption,
    AssistantGetHistoryPageInput,
    AssistantGetHistoryAroundMessageInput,
    AssistantHydrateHistoryBodyInput,
    AssistantHistoryBody,
    AssistantGetReviewIndexInput,
    AssistantGetTurnDetailInput,
    AssistantHistoryPage,
    AssistantPlaygroundState,
    AssistantReviewIndex,
    AssistantRuntimeStatus,
    AssistantSearchChatsInput,
    AssistantSearchChatsResult,
    AssistantSearchTurnsInput,
    AssistantSearchTurnsResult,
    AssistantSessionTurnUsagePayload,
    AssistantShellSnapshot,
    AssistantThreadDetail,
    AssistantTurnDetail
} from './read-model'
import type { AssistantVoiceExecutionConfiguration } from './realtime-voice'

export const ASSISTANT_IPC = {
    subscribe: 'devscope:assistant:subscribe',
    unsubscribe: 'devscope:assistant:unsubscribe',
    bootstrap: 'devscope:assistant:bootstrap',
    getSnapshot: 'devscope:assistant:getSnapshot',
    getFleetSnapshot: 'devscope:assistant:getFleetSnapshot',
    agentAction: 'devscope:assistant:agentAction',
    workflowAction: 'devscope:assistant:workflowAction',
    getStatus: 'devscope:assistant:getStatus',
    getAccountOverview: 'devscope:assistant:getAccountOverview',
    redeemAccountReset: 'devscope:assistant:redeemAccountReset',
    getUsageSummary: 'devscope:assistant:getUsageSummary',
    getSessionTurnUsage: 'devscope:assistant:getSessionTurnUsage',
    listModels: 'devscope:assistant:listModels',
    listProjects: 'devscope:assistant:listProjects',
    getPluginCatalog: 'devscope:assistant:getPluginCatalog',
    getPluginMcpConnections: 'devscope:assistant:getPluginMcpConnections',
    connectPluginMcp: 'devscope:assistant:connectPluginMcp',
    disconnectPluginMcp: 'devscope:assistant:disconnectPluginMcp',
    startPluginDownload: 'devscope:assistant:startPluginDownload',
    getPluginDownload: 'devscope:assistant:getPluginDownload',
    cancelPluginDownload: 'devscope:assistant:cancelPluginDownload',
    createPluginChat: 'devscope:assistant:createPluginChat',
    inspectLocalPlugin: 'devscope:assistant:inspectLocalPlugin',
    installInspectedPlugin: 'devscope:assistant:installInspectedPlugin',
    setPluginSet: 'devscope:assistant:setPluginSet',
    refreshChatPluginScope: 'devscope:assistant:refreshChatPluginScope',
    setPluginState: 'devscope:assistant:setPluginState',
    setPluginAppViewSettings: 'devscope:assistant:setPluginAppViewSettings',
    readPluginAppView: 'devscope:assistant:readPluginAppView',
    callPluginAppViewTool: 'devscope:assistant:callPluginAppViewTool',
    rollbackPlugin: 'devscope:assistant:rollbackPlugin',
    createProject: 'devscope:assistant:createProject',
    associateProjectFolder: 'devscope:assistant:associateProjectFolder',
    removeProjectFolder: 'devscope:assistant:removeProjectFolder',
    updateProject: 'devscope:assistant:updateProject',
    dismissProjectCandidate: 'devscope:assistant:dismissProjectCandidate',
    listPromptResources: 'devscope:assistant:listPromptResources',
    getSkillSourceOverview: 'devscope:assistant:getSkillSourceOverview',
    updateSkillSourceSettings: 'devscope:assistant:updateSkillSourceSettings',
    connect: 'devscope:assistant:connect',
    disconnect: 'devscope:assistant:disconnect',
    createSession: 'devscope:assistant:createSession',
    selectSession: 'devscope:assistant:selectSession',
    selectedConfigurationSequence: 'devscope:assistant:selectedConfigurationSequence',
    permissionCommands: 'devscope:assistant:permissionCommands',
    selectThread: 'devscope:assistant:selectThread',
    setThreadView: 'devscope:assistant:setThreadView',
    getThreadDetailBootstrap: 'devscope:assistant:getThreadDetailBootstrap',
    getHistoryPage: 'devscope:assistant:getHistoryPage',
    getHistoryAroundMessage: 'devscope:assistant:getHistoryAroundMessage',
    hydrateHistoryBody: 'devscope:assistant:hydrateHistoryBody',
    getReviewIndex: 'devscope:assistant:getReviewIndex',
    listVisualizations: 'devscope:assistant:listVisualizations',
    getVisualization: 'devscope:assistant:getVisualization',
    reviseVisualization: 'devscope:assistant:reviseVisualization',
    getTurnDetail: 'devscope:assistant:getTurnDetail',
    searchChats: 'devscope:assistant:searchChats',
    searchTurns: 'devscope:assistant:searchTurns',
    renameSession: 'devscope:assistant:renameSession',
    predictNextPrompt: 'devscope:assistant:predictNextPrompt',
    regenerateSessionTitle: 'devscope:assistant:regenerateSessionTitle',
    archiveSession: 'devscope:assistant:archiveSession',
    settleSession: 'devscope:assistant:settleSession',
    deleteSession: 'devscope:assistant:deleteSession',
    deleteMessage: 'devscope:assistant:deleteMessage',
    clearLogs: 'devscope:assistant:clearLogs',
    updateSessionConfiguration: 'devscope:assistant:updateSessionConfiguration',
    updateChatMemory: 'devscope:assistant:updateChatMemory',
    setSessionProject: 'devscope:assistant:setSessionProject',
    setSessionProjectPath: 'devscope:assistant:setSessionProjectPath',
    setPlaygroundRoot: 'devscope:assistant:setPlaygroundRoot',
    createPlaygroundLab: 'devscope:assistant:createPlaygroundLab',
    deletePlaygroundLab: 'devscope:assistant:deletePlaygroundLab',
    attachSessionToPlaygroundLab: 'devscope:assistant:attachSessionToPlaygroundLab',
    approvePendingPlaygroundLabRequest: 'devscope:assistant:approvePendingPlaygroundLabRequest',
    declinePendingPlaygroundLabRequest: 'devscope:assistant:declinePendingPlaygroundLabRequest',
    persistClipboardImage: 'devscope:assistant:persistClipboardImage',
    resolveClipboardAttachment: 'devscope:assistant:resolveClipboardAttachment',
    newThread: 'devscope:assistant:newThread',
    sendPrompt: 'devscope:assistant:sendPrompt',
    interruptTurn: 'devscope:assistant:interruptTurn',
    pingModel: 'devscope:assistant:pingModel',
    listBackgroundProcesses: 'devscope:assistant:listBackgroundProcesses',
    stopBackgroundProcesses: 'devscope:assistant:stopBackgroundProcesses',
    respondApproval: 'devscope:assistant:respondApproval',
    respondUserInput: 'devscope:assistant:respondUserInput',
    subscribeRealtimeVoice: 'devscope:assistant:realtimeVoice:subscribe',
    unsubscribeRealtimeVoice: 'devscope:assistant:realtimeVoice:unsubscribe',
    startRealtimeVoice: 'devscope:assistant:realtimeVoice:start',
    sendRealtimeVoiceMessage: 'devscope:assistant:realtimeVoice:sendMessage',
    ingestRealtimeVoiceEvent: 'devscope:assistant:realtimeVoice:ingestWebRtcEvent',
    stopRealtimeVoice: 'devscope:assistant:realtimeVoice:stop',
    realtimeVoiceEvent: 'devscope:assistant:realtimeVoice:event',
    getVoiceTranscriptionState: 'devscope:assistant:getVoiceTranscriptionState',
    openDictation: 'devscope:assistant:openDictation',
    finishDictation: 'devscope:assistant:finishDictation',
    transcribeVoice: 'devscope:assistant:transcribeVoice',
    cancelVoiceTranscription: 'devscope:assistant:cancelVoiceTranscription',
    saveVoiceHistory: 'devscope:assistant:saveVoiceHistory',
    listVoiceHistory: 'devscope:assistant:listVoiceHistory',
    getFailedVoiceRecording: 'devscope:assistant:getFailedVoiceRecording',
    deleteVoiceHistory: 'devscope:assistant:deleteVoiceHistory',
    eventStream: 'devscope:assistant:event'
} as const

export type AssistantIpcChannel = (typeof ASSISTANT_IPC)[keyof typeof ASSISTANT_IPC]

export interface AssistantDraftRoute {
    model: string
    codexServiceTier: 'default' | 'priority' | 'ultrafast'
}

export interface AssistantConnectOptions {
    sessionId?: string
    voicePreparation?: AssistantVoiceExecutionConfiguration
    draftRoute?: AssistantDraftRoute & { threadId: string }
}

export type AssistantPromptResourceScope = 'built-in' | 'personal' | 'project'

export interface AssistantPromptCommandResource {
    name: string
    description: string
    scope: AssistantPromptResourceScope
}

export interface AssistantPromptSkillResource extends AssistantPromptCommandResource {
    disableModelInvocation: boolean
    sourceId?: string
    sourceLabel?: string
    pluginId?: string
    pluginReleaseId?: string
    pluginContentDigest?: string
}

export interface AssistantSkillConflictSource {
    id: string
    label: string
}

export interface AssistantSkillConflict {
    name: string
    winnerSourceId: string
    winnerSourceLabel: string
    preferredSourceId: string | null
    sources: AssistantSkillConflictSource[]
}

export interface AssistantPromptResourcesPayload {
    commands: AssistantPromptCommandResource[]
    skills: AssistantPromptSkillResource[]
    skillConflicts?: AssistantSkillConflict[]
    diagnostics: Array<{
        type: string
        message: string
    }>
}

export interface AssistantCustomSkillSource {
    id: string
    label: string
    path: string
    enableOnAdd?: boolean
}

export interface AssistantSkillSourceSettings {
    version: 1
    enabledSourceIds: string[]
    priority: string[]
    preferredSourceBySkill: Record<string, string>
    customSources: AssistantCustomSkillSource[]
}

export interface AssistantSkillSourcePath {
    path: string
    scope: AssistantPromptResourceScope
    detected: boolean
}

export interface AssistantSkillSourceSummary {
    id: string
    label: string
    description: string
    enabled: boolean
    priority: number
    detected: boolean
    skillCount: number
    paths: AssistantSkillSourcePath[]
    custom: boolean
}

export interface AssistantSkillSourceOverviewPayload {
    settings: AssistantSkillSourceSettings
    sources: AssistantSkillSourceSummary[]
    conflicts: AssistantSkillConflict[]
    diagnostics: Array<{
        type: string
        message: string
    }>
}

export interface AssistantBootstrapPayload {
    snapshot: AssistantShellSnapshot
    status: AssistantRuntimeStatus
}

export interface AssistantAccountOverviewPayload {
    resetAccountId?: string
    overview: AssistantAccountOverview
}

export interface AssistantRedeemAccountResetInput {
    accountId?: string
    creditId: string
    confirmed: true
}

export interface AssistantRedeemAccountResetPayload {
    redemption: AssistantRateLimitResetRedemption
    overview: AssistantAccountOverview | null
    refreshError: string | null
}

export interface AssistantFleetSnapshotPayload {
    snapshot: FleetSnapshot | null
}

export interface AssistantFleetOperationResultPayload {
    result: Record<string, unknown>
}

export type { FleetOperationInput }

export type { AssistantGetHistoryPageInput, AssistantGetHistoryAroundMessageInput, AssistantHydrateHistoryBodyInput, AssistantGetReviewIndexInput, AssistantGetTurnDetailInput, AssistantSearchChatsInput, AssistantSearchTurnsInput }

export interface AssistantThreadDetailResultPayload {
    detail: AssistantThreadDetail
}

export interface AssistantHistoryPageResultPayload {
    page: AssistantHistoryPage
}

export interface AssistantHistoryAroundMessageResultPayload {
    messageId: string
    page: AssistantHistoryPage
}

export interface AssistantHistoryBodyResultPayload {
    body: AssistantHistoryBody
}

export interface AssistantTurnDetailResultPayload {
    detail: AssistantTurnDetail
}

export interface AssistantReviewIndexResultPayload {
    index: AssistantReviewIndex
}

export interface AssistantSearchChatsResultPayload {
    result: AssistantSearchChatsResult
}

export interface AssistantSearchTurnsResultPayload {
    result: AssistantSearchTurnsResult
}

export interface AssistantGetSessionTurnUsageInput {
    sessionId?: string
}

export interface AssistantSessionTurnUsageResultPayload {
    usage: AssistantSessionTurnUsagePayload
}

export interface AssistantPromptImageInput {
    path: string
    name?: string
    mimeType?: string
}

export interface AssistantUpdateChatMemoryInput {
    sessionId: string
    threadId: string
    memoryUse?: boolean
    memoryContribute?: boolean
}

export interface AssistantUpdateSessionConfigurationInput {
    sessionId: string
    threadId: string
    model?: string
    runtimeMode?: AssistantRuntimeMode
    effort?: AssistantReasoningEffort
    codexServiceTier?: 'priority' | 'default' | 'ultrafast'
}

export interface AssistantSendPromptOptions {
    /** Local performance-clock timestamp; never sent to the model provider. */
    responseTimingStartedAt?: number
    /** Device-local queue identity; the service joins/replays one delivery. */
    queueEntryId?: string
    /** Steer the exact active turn without cancelling it or changing its configuration. */
    dispatchMode?: 'immediate' | 'steer'
    targetTurnId?: string
    /** Reject stale admission if this session has navigated to another thread. */
    expectedThreadId?: string
    startInNewWorktree?: boolean
    sessionId?: string
    model?: string
    runtimeMode?: AssistantRuntimeMode
    interactionMode?: AssistantInteractionMode
    effort?: AssistantReasoningEffort
    serviceTier?: 'fast' | 'ultrafast'
    profile?: string
    images?: AssistantPromptImageInput[]
    skipPlaygroundLabSetup?: boolean
    playgroundTerminalAccess?: boolean
    skipPlaygroundTerminalAccessRequest?: boolean
    playgroundTerminalAccessRequestSuppressed?: boolean
    suppressUserMessage?: boolean
    /** Stable identity for a structured answer or an optimistic Desktop submission. */
    userMessageId?: string
}

export interface AssistantDeleteMessageInput {
    sessionId?: string
    messageId: string
}

export interface AssistantCreateSessionInput {
    /** Nonselecting creation preserves active work, voice and navigation. Defaults true for UI creation. */
    select?: boolean
    /** Immutable composer choices captured by the client at creation. */
    composer?: { model: string; effort: AssistantReasoningEffort; runtimeMode: AssistantRuntimeMode }
    workspace?: import('../../contracts/developer-workflow').ChatWorkspaceChoice
    title?: string
    projectPath?: string
    projectId?: string
    workingRoot?: string
    mode?: 'work' | 'playground'
    playgroundLabId?: string | null
}

export interface AssistantSelectThreadInput {
    sessionId: string
    threadId: string
}

export interface AssistantThreadViewInput {
    threadId: string
    observing?: boolean
    viewing: boolean
}

export interface AssistantSetPlaygroundRootInput {
    rootPath: string | null
}

export interface AssistantCreatePlaygroundLabInput {
    title?: string
    source: 'empty' | 'git-clone' | 'existing-folder'
    repoUrl?: string
    existingFolderPath?: string
    openSession?: boolean
}

export interface AssistantAttachSessionToPlaygroundLabInput {
    sessionId: string
    labId: string
}

export interface AssistantDeletePlaygroundLabInput {
    labId: string
}

export interface AssistantApprovePendingPlaygroundLabRequestInput {
    sessionId: string
    source: 'empty' | 'git-clone'
    title?: string
    repoUrl?: string
}

export interface AssistantDeclinePendingPlaygroundLabRequestInput {
    sessionId: string
}

export interface AssistantPlaygroundResultPayload {
    playground: AssistantPlaygroundState
}

export interface AssistantPersistClipboardImageInput {
    dataUrl: string
    fileName?: string
    mimeType?: string
    source?: 'paste' | 'manual'
}

export interface AssistantResolveClipboardAttachmentInput {
    reference: string
}

export interface AssistantClearLogsInput {
    sessionId?: string
}

export interface AssistantApprovalResponseInput {
    requestId: string
    decision: AssistantApprovalDecision
}

export interface AssistantUserInputResponseInput {
    /** Local submission timing for a foreground answer continuation. */
    responseTimingStartedAt?: number
    cancelled?: boolean
    /** The client durably queued an async answer before resolving its question. */
    deferContinuation?: boolean
    requestId: string
    answers: Record<string, string | string[]>
    contextText?: string
    images?: AssistantPromptImageInput[]
}

export type AssistantVoiceTranscriptionStatus = 'ready' | 'signed-out' | 'unavailable'

export interface AssistantVoiceTranscriptionState {
    provider: 'codex'
    status: AssistantVoiceTranscriptionStatus
    available: boolean
    signedIn: boolean
    message: string | null
}

export interface AssistantTranscribeVoiceInput {
    /** A replaceable interim hypothesis; never persist as a recording. */
    previewOnly?: boolean
    requestId?: string
    audioBase64: string
    mimeType: 'audio/wav'
    sampleRateHz: 24_000
    durationMs: number
}

export interface AssistantVoiceHistoryEntry {
    id: string
    createdAt: string
    engine: 'browser' | 'codex'
    status: 'success' | 'failed'
    durationMs: number
    transcript: string | null
    error: string | null
    hasRecording: boolean
}

// Compatible with the original bridge. A completed live turn needs no WAV.
export type AssistantDictationFinal = { transcript: string } & (
    | { durationMs: number }
    | { recording: AssistantTranscribeVoiceInput }
)

export type AssistantSaveVoiceHistoryInput = {
    engine: 'browser'
    recording: AssistantTranscribeVoiceInput
    transcript?: string
    error?: string
} | { engine: 'codex'; failed: true; recording: AssistantTranscribeVoiceInput }

export interface AssistantEventStreamPayload {
    event?: AssistantDomainEvent
    events?: AssistantDomainEvent[]
}

export function assertAssistantIpcContract(): void {
    const values = Object.values(ASSISTANT_IPC)
    const unique = new Set(values)
    if (unique.size !== values.length) {
        throw new Error('Assistant IPC contract has duplicate channel names.')
    }
}
