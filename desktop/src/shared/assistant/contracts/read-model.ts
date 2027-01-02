import type { FileChangeKind } from './file-change'
import type { ChatWorkContext } from '../work-context'
import type { FleetSnapshot } from './fleet'
import type { AssistantChatScope } from './project'
import type {
    AssistantApprovalDecision,
    AssistantApprovalRequestType,
    AssistantInteractionMode,
    AssistantPlanStep,
    AssistantReasoningEffort,
    AssistantRuntimeMode,
    AssistantThreadState,
    AssistantTurnUsage,
    AssistantUserInputQuestion
} from './runtime'

export interface AssistantMessage {
    id: string
    role: 'user' | 'assistant' | 'system'
    text: string
    turnId: string | null
    streaming: boolean
    /** Provider metadata; never inferred from response text or turn completion. */
    phase?: 'commentary' | 'final_answer'
    timelineSequence?: number
    providerItemId?: string
    modality?: 'text' | 'voice' | 'image' | 'multimodal'
    createdAt: string
    updatedAt: string
}

export interface AssistantProposedPlan {
    id: string
    turnId: string | null
    planMarkdown: string
    timelineSequence?: number
    createdAt: string
    updatedAt: string
}

export interface AssistantActivity {
    id: string
    kind: string
    tone: 'info' | 'tool' | 'warning' | 'error'
    summary: string
    detail?: string
    turnId: string | null
    /** Present only when this activity is authoritative evidence that the whole turn ended. */
    turnTerminalOutcome?: 'failed' | 'interrupted'
    timelineSequence?: number
    createdAt: string
    payload?: Record<string, unknown>
}

export interface AssistantPendingApproval {
    id: string
    requestId: string
    requestType: AssistantApprovalRequestType
    toolCallId?: string
    grantLabel?: string
    title?: string
    detail?: string
    command?: string
    paths?: string[]
    status: 'pending' | 'resolved'
    decision: AssistantApprovalDecision | null
    turnId: string | null
    createdAt: string
    resolvedAt: string | null
}

export interface AssistantPendingUserInput {
    /** Async questions do not block the running turn or normal composer. */
    mode?: 'blocking' | 'async'
    id: string
    requestId: string
    questions: AssistantUserInputQuestion[]
    status: 'pending' | 'resolved'
    answers: Record<string, string | string[]> | null
    /** Local message created when submitted answers continue the conversation. */
    responseMessageId?: string | null
    turnId: string | null
    createdAt: string
    resolvedAt: string | null
}

export interface AssistantActivePlan {
    explanation?: string
    plan: AssistantPlanStep[]
    turnId: string | null
    updatedAt: string
}

export type AssistantSessionMode = 'work' | 'playground'

export interface AssistantPlaygroundPendingLabRequest {
    id: string
    kind: 'create-empty' | 'clone-repo'
    prompt: string
    suggestedLabName: string
    repoUrl: string | null
    createdAt: string
}

export interface AssistantPlaygroundLab {
    id: string
    title: string
    rootPath: string
    source: 'empty' | 'git-clone' | 'existing-folder'
    repoUrl: string | null
    createdAt: string
    updatedAt: string
}

export interface AssistantPlaygroundState {
    rootPath: string | null
    labs: AssistantPlaygroundLab[]
}

export interface AssistantLatestTurn {
    id: string
    memorySources?: import('../chat-memory').MemorySource[]
    /** Last observed work awaiting fresh canonical presence after Desktop restart, not a terminal outcome. */
    runtimeRecoveryPending?: boolean
    state: 'running' | 'completed' | 'interrupted' | 'error'
    requestedAt: string
    startedAt: string | null
    completedAt: string | null
    assistantMessageId: string | null
    effort?: AssistantReasoningEffort | null
    serviceTier?: 'fast' | 'ultrafast' | 'flex' | null
    usage?: AssistantTurnUsage | null
}

export type AssistantThreadSource = 'root' | 'subagent' | 'other'

export interface AssistantSessionTurnUsageEntry {
    memorySources?: import('../chat-memory').MemorySource[]
    canonicalThreadId?: string | null
    id: string
    sessionId: string
    threadId: string
    model: string
    state: AssistantLatestTurn['state']
    requestedAt: string
    startedAt: string | null
    completedAt: string | null
    assistantMessageId: string | null
    effort?: AssistantLatestTurn['effort']
    serviceTier?: AssistantLatestTurn['serviceTier']
    usage: AssistantTurnUsage | null
    updatedAt: string
}

export interface AssistantThreadShell {
    /** Existing desktop persistence key; retained as a local compatibility alias. */
    id: string
    /** Canonical cross-surface Pi thread ID (Pi calls this its session ID). */
    providerThreadId: string | null
    source: AssistantThreadSource
    parentThreadId: string | null
    providerParentThreadId: string | null
    subagentDepth: number | null
    agentNickname: string | null
    agentRole: string | null
    model: string
    codexServiceTier?: 'priority' | 'default' | 'ultrafast' | 'flex' | 'auto'
    thinking?: AssistantReasoningEffort | null
    profile?: string | null
    cwd: string | null
    messageCount: number
    /** Latest known message creation time, retained when history is unloaded. */
    lastMessageAt?: string | null
    activityCount: number
    proposedPlanCount: number
    lastSeenCompletedTurnId: string | null
    runtimeMode: AssistantRuntimeMode
    interactionMode: AssistantInteractionMode
    /** Desktop choices, independent of the device's master memory switch. */
    memoryUse?: boolean
    memoryContribute?: boolean
    /** Per-chat execution values. Null/undefined means a legacy canonical chat owns the value. */
    webSearch?: boolean | null
    webFetch?: boolean | null
    state: AssistantThreadState
    /** Live model wait state; never used as persisted liveness evidence. */
    modelRequestProgress?: import('../model-progress').AssistantModelRequestProgress | null
    canonicalHistoryModifiedAt?: string | null
    canonicalHistoryEntryCount?: number | null
    /** Live mobile adapter state; cleared on process startup, never inferred from attached clients. */
    mobileVoice?: { deviceName: string } | null
    canonicalPresence?: {
        permissionLimit?: import('./runtime').AssistantPermissionLimit
        state: 'detached' | 'ready' | 'running' | 'background'
        activeTurnId: string | null
        clients: Array<{ clientId: string; surface: string; displayName?: string }>
        viewers?: Array<{ clientId: string; surface: string }>
        backgroundWorkActive: boolean
        attention?: 'approval' | 'input' | 'user-input' | null
        latestTurn?: AssistantLatestTurn | null
        modelRequestProgress?: import('../model-progress').AssistantModelRequestProgress | null
        /** Highest canonical event sequence applied to the Desktop projection. */
        latestSequence?: number
        /** Server-observed high-water mark; never used as a replay acknowledgement. */
        observedSequence?: number
    }
    lastError: string | null
    createdAt: string
    updatedAt: string
    latestTurn: AssistantLatestTurn | null
    hasPendingApprovals: boolean
    hasPendingUserInputs: boolean
    hasActivePlan: boolean
}

/** Main-process runtime shape. IPC bootstrap uses AssistantThreadShell instead. */
export interface AssistantThread extends AssistantThreadShell {
    activePlan: AssistantActivePlan | null
    messages: AssistantMessage[]
    proposedPlans: AssistantProposedPlan[]
    activities: AssistantActivity[]
    pendingApprovals: AssistantPendingApproval[]
    pendingUserInputs: AssistantPendingUserInput[]
}

export type AssistantHistoryCursor = string

export interface AssistantGetHistoryPageInput {
    threadId: string
    before?: AssistantHistoryCursor | null
    after?: AssistantHistoryCursor | null
    turnLimit?: number
}

export interface AssistantHistoryBodyRef {
    version: 1
    canonicalChatId: string
    entryIndex: number
    entryId: string
    entrySha256: string
    toolCallId?: string | null
    toolName?: string | null
    bodyBytes?: number
    contentTypes?: string[]
    imageCount?: number
}

export function parseAssistantHistoryBodyRef(value: unknown): AssistantHistoryBodyRef | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const ref = value as Partial<AssistantHistoryBodyRef>
    return ref.version === 1
        && typeof ref.canonicalChatId === 'string'
        && Number.isSafeInteger(ref.entryIndex)
        && Number(ref.entryIndex) >= 0
        && typeof ref.entryId === 'string'
        && /^[a-f0-9]{64}$/i.test(String(ref.entrySha256 || ''))
        ? ref as AssistantHistoryBodyRef
        : null
}

export interface AssistantHydrateHistoryBodyInput {
    activityId: string
    ref: AssistantHistoryBodyRef
}

export interface AssistantHistoryBody {
    payload: Record<string, unknown>
}

export interface AssistantGetTurnDetailInput {
    threadId: string
    turnId: string
}

export interface AssistantGetReviewIndexInput {
    threadId: string
}

export interface AssistantReviewMessagePreview {
    id: string
    text: string
    truncated: boolean
    createdAt: string
    updatedAt: string
}

export interface AssistantReviewChangeIndexEntry {
    activityId: string
    turnId: string
    filePath: string
    previousPath?: string
    changeKind?: FileChangeKind
    isNew?: boolean
    additions: number
    deletions: number
    status: 'running' | 'completed'
    authoritative: boolean
    truncated?: boolean
    unavailableReason?: string
    createdAt: string
}

export interface AssistantReviewTurnIndexEntry {
    id: string
    number: number
    state: AssistantLatestTurn['state']
    prompt: AssistantReviewMessagePreview | null
    response: AssistantReviewMessagePreview | null
    agentLabel: string
    requestedAt: string
    updatedAt: string
    changes: AssistantReviewChangeIndexEntry[]
}

export interface AssistantReviewIndex {
    threadId: string
    totalTurns: number
    turns: AssistantReviewTurnIndexEntry[]
}

export type AssistantChatSearchScope = 'active' | 'archived' | 'all'

export interface AssistantSearchChatsInput {
    query: string
    scope?: AssistantChatSearchScope
    limit?: number
}

export interface AssistantChatSearchMatch {
    sessionId: string
    threadId: string
    messageId: string
    role: 'user' | 'assistant'
    title: string
    projectPath: string | null
    snippet: string
    createdAt: string
    archived: boolean
}

export interface AssistantSearchChatsResult {
    query: string
    scope: AssistantChatSearchScope
    matches: AssistantChatSearchMatch[]
    indexingOlderChats: boolean
    searchBackend: 'fts5' | 'scan'
}

export interface AssistantSearchTurnsInput {
    threadId: string
    query: string
    limit?: number
}

export interface AssistantSearchTurnsResult {
    threadId: string
    turnIds: string[]
}

export interface AssistantGetHistoryAroundMessageInput {
    threadId: string
    messageId: string
    turnLimit?: number
}

export interface AssistantHistoryAroundMessageResult {
    messageId: string
    page: AssistantHistoryPage
}

export interface AssistantTurnDetail {
    threadId: string
    turnId: string
    messages: AssistantMessage[]
    activities: AssistantActivity[]
    proposedPlans: AssistantProposedPlan[]
}

export interface AssistantHistoryPage {
    threadId: string
    /** Persisted event watermark captured atomically with these rows. */
    snapshotSequence?: number
    messages: AssistantMessage[]
    activities: AssistantActivity[]
    proposedPlans: AssistantProposedPlan[]
    pageInfo: {
        oldestCursor: AssistantHistoryCursor | null
        newestCursor: AssistantHistoryCursor | null
        hasOlder: boolean
        hasNewer: boolean
        turnCount: number
    }
}

export interface AssistantThreadHistoryState extends AssistantHistoryPage {
    initialLoading: boolean
    loadingOlder: boolean
    loadingNewer: boolean
    loadOlderError: string | null
    loadNewerError: string | null
    fullyLoaded: boolean
}

export interface AssistantThreadDetail {
    threadId: string
    activePlan: AssistantActivePlan | null
    pendingApprovals: AssistantPendingApproval[]
    pendingUserInputs: AssistantPendingUserInput[]
    history: AssistantThreadHistoryState
}

export interface AssistantSession {
    id: string
    title: string
    titleGenerating?: boolean
    /** Agent-reported display context only; never execution cwd or Project authority. */
    workContext?: ChatWorkContext | null
    /** Retains an explicit local rename before a canonical chat is attached. */
    titleManuallySet?: boolean
    /** History provenance only. This never asserts a historical filesystem checkpoint. */
    forkOrigin?: { canonicalChatId: string; entryId: string; messageId?: string; createdAt: string; namespaceId?: string | null; worktree?: 'shared' | 'isolated' } | null
    /** Authoritative agent-server catalog state; absent for an unattached/legacy chat. */
    settled?: boolean
    settlementManual?: boolean
    mode: AssistantSessionMode
    /** Compatibility projection of workingRoot for legacy runtime and canonical-chat integrations. */
    projectPath: string | null
    projectId?: string | null
    workingRoot?: string | null
    chatScope?: AssistantChatScope | null
    playgroundLabId: string | null
    pendingLabRequest: AssistantPlaygroundPendingLabRequest | null
    archived: boolean
    createdAt: string
    updatedAt: string
    activeThreadId: string | null
    threadIds: string[]
    threads: AssistantThread[]
}

export type AssistantSessionShell = Omit<AssistantSession, 'threads'> & {
    threads: AssistantThreadShell[]
}

export interface AssistantModelInfo {
    id: string
    label: string
    description?: string
    serviceTiers?: ('fast' | 'ultrafast')[]
    supportedEfforts?: AssistantReasoningEffort[]
    reasoningStatus?: 'known' | 'unknown'
    inputModes?: string[]
    outputModes?: string[]
    contextWindow?: number | null
    provider?: string
    maxTokens?: number | null
    context_window?: number | null
    max_context_window?: number | null
    auto_compact_token_limit?: number | null
    effective_context_window_percent?: number | null
    metadataSource?: string | null
    pricing?: import('../../../../../src/model-pricing/index.mjs').ModelPricing | null
    pricingFetchedAt?: string
    pricingSource?: string
}

export type AssistantAccountPlanType =
    | 'free'
    | 'go'
    | 'plus'
    | 'pro'
    | 'team'
    | 'business'
    | 'enterprise'
    | 'edu'
    | 'unknown'

export type AssistantAuthMode = 'apikey' | 'chatgpt' | 'chatgptAuthTokens'

export interface AssistantAccountIdentity {
    type: 'apiKey' | 'chatgpt'
    email: string | null
    planType: AssistantAccountPlanType | null
}

export interface AssistantCreditsSnapshot {
    hasCredits: boolean
    unlimited: boolean
    balance: string | null
}

export interface AssistantRateLimitWindow {
    usedPercent: number
    remainingPercent: number
    windowDurationMins: number | null
    resetsAt: number | null
}

export interface AssistantRateLimitSnapshot {
    limitId: string | null
    limitName: string | null
    primary: AssistantRateLimitWindow | null
    secondary: AssistantRateLimitWindow | null
    credits: AssistantCreditsSnapshot | null
    planType: AssistantAccountPlanType | null
}

export interface AssistantRateLimitResetCredit {
    id: string
    title: string
    status: string
    available: boolean
    resetType: string | null
    grantedAt: string | null
    expiresAt: string | null
    description: string | null
}

export interface AssistantRateLimitResetRedemption {
    code: string | null
    windowsReset: number | null
    redeemedAt: string | null
    credit: AssistantRateLimitResetCredit | null
}

export interface AssistantAccountOverview {
    provider: string | null
    source: string | null
    account: AssistantAccountIdentity | null
    accountId: string | null
    emailVerified: boolean | null
    tokenExpiresAt: string | null
    authMode: AssistantAuthMode | null
    requiresOpenaiAuth: boolean
    rateLimits: AssistantRateLimitSnapshot | null
    rateLimitsByLimitId: Record<string, AssistantRateLimitSnapshot>
    usageError: string | null
    availableResetCount: number | null
    resetCredits: AssistantRateLimitResetCredit[]
    resetCreditsError: string | null
    fetchedAt: string
}

export interface AssistantSessionUsageTotals extends AssistantTurnUsage {
    threadId: string
    contextTokens?: number | null
    /** Weighted cache reuse over this session, not its latest response. */
    cacheHitPercent?: number | null
    latestRequestCacheHitPercent?: number | null
    cacheInputTokens?: number | null
    compactionThresholdTokens?: number | null
    costComplete?: boolean | null
    autoCompactionEnabled?: boolean | null
}

export interface AssistantSessionTurnUsagePayload {
    sessionId: string
    turns: AssistantSessionTurnUsageEntry[]
    totals?: AssistantSessionUsageTotals | null
    fetchedAt: string
}

export interface AssistantRuntimeStatus {
    available: boolean
    connected: boolean
    selectedSessionId: string | null
    activeThreadId: string | null
    state: AssistantThreadState | 'disconnected'
    reason: string | null
}

export interface AssistantSnapshot {
    snapshotSequence: number
    updatedAt: string
    selectedSessionId: string | null
    playground: AssistantPlaygroundState
    sessions: AssistantSession[]
    knownModels: AssistantModelInfo[]
    fleetByThreadId: Record<string, FleetSnapshot>
}

export type AssistantShellSnapshot = Omit<AssistantSnapshot, 'sessions'> & {
    sessions: AssistantSessionShell[]
}

export interface AssistantThreadDetailBootstrap {
    detail: AssistantThreadDetail
}

export type AssistantDomainEventType =
    | 'models.updated'
    | 'session.created'
    | 'session.selected'
    | 'session.updated'
    | 'session.deleted'
    | 'session.merged'
    | 'playground.updated'
    | 'thread.created'
    | 'thread.updated'
    | 'thread.message.user'
    | 'thread.message.assistant.delta'
    | 'thread.message.assistant.completed'
    | 'thread.plan.updated'
    | 'thread.proposed-plan.upserted'
    | 'thread.activity.appended'
    | 'thread.approval.updated'
    | 'thread.user-input.updated'
    | 'thread.latest-turn.updated'
    | 'fleet.snapshot.updated'

export interface AssistantDomainEvent {
    sequence: number
    eventId: string
    type: AssistantDomainEventType
    occurredAt: string
    sessionId?: string
    threadId?: string
    payload: Record<string, unknown>
}
