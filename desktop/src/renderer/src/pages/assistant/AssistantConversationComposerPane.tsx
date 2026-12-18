import type { AssistantSpeedPreference } from './assistant-model-groups'
// @refresh reset
import { memo, useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useNonPassiveWheel } from '@/lib/useNonPassiveWheel'
import type { AssistantApprovalDecision, AssistantPendingApproval, AssistantPendingUserInput, AssistantPlaygroundPendingLabRequest, AssistantReasoningEffort, AssistantRuntimeMode, AssistantThreadShell, AssistantTurnUsage, AssistantVoiceExecutionConfiguration } from '@shared/assistant/contracts'
import type { ControlPendingActionApproval, ControlPendingGrant, ControlTarget } from '@shared/agent-control/contracts'
import type { PreviewOpenOptions } from '@/components/ui/file-preview/types'
import { cn } from '@/lib/utils'
import { AssistantWorkStatus } from './AssistantWorkStatus'
import { AssistantComposer } from './AssistantComposer'
import { useAssistantComposerQueueState } from './AssistantComposerQueue'
import type { AssistantModelRequestProgress } from '@shared/assistant/model-progress'
import { resolveAssistantQuestionExecution } from '@shared/assistant/user-input-continuation'
import { AssistantNewChatGreeting } from './AssistantNewChatGreeting'
import { AssistantPendingApprovalPanel } from './AssistantPendingApprovalPanel'
import { AssistantPendingControlApprovalPanel } from './AssistantPendingControlApprovalPanel'
import { AssistantPendingPlaygroundLabPanel } from './AssistantPendingPlaygroundLabPanel'
import { AssistantPendingTerminalAccessPanel, getPendingTerminalAccessRequest } from './AssistantPendingTerminalAccessModal'
import { AssistantPendingUserInputPanel } from './AssistantPendingUserInputPanel'
import { AssistantAsyncQuestionCard } from './AssistantAsyncQuestionCard'
import { deriveAssistantComposerDisabledReason } from './assistant-composer-capabilities'
import { ASSISTANT_COMPOSER_OVERLAY_TOP_PADDING_PX } from './assistant-pane-layout'
import type { AssistantComposerProjectRoot, AssistantComposerSendOptions, AssistantElementBounds, AssistantQueuedComposerMessage, ComposerContextFile } from './assistant-composer-types'
import { useAssistantComposerPlacementMotion } from './useAssistantComposerPlacementMotion'
import type { AssistantProjectChoice } from './assistant-project-choices'

function syncAttentionShelfOffset(node: HTMLDivElement | null, bounds: AssistantElementBounds | null) {
    if (!node) return
    const offset = bounds && Number.isFinite(bounds.top) ? Math.max(0, node.getBoundingClientRect().top - bounds.top) : 0
    node.parentElement?.style.setProperty('--assistant-attention-shelf-offset', `${offset}px`)
}

export const AssistantConversationComposerPane = memo(function AssistantConversationComposerPane(props: {
    workStartedAt?: string | null
    showWorkStatus?: boolean
    placement?: 'bottom' | 'center'
    paneRef?: RefObject<HTMLDivElement | null>
    newChatPrompt?: string | null
    pendingPlaygroundLabRequest: AssistantPlaygroundPendingLabRequest | null
    pendingApprovals: AssistantPendingApproval[]
    pendingControlActions: ControlPendingActionApproval[]
    pendingControlGrants: ControlPendingGrant[]
    controlTargets: ControlTarget[]
    pendingUserInputs: AssistantPendingUserInput[]
    userInputResponding: boolean
    commandPending: boolean
    composerDisabled?: boolean
    creatingChat?: boolean
    acceptNewChatDraft?: boolean
    sending: boolean
    thinking: boolean
    queuedMessageCount: number
    queuedMessages: AssistantQueuedComposerMessage[]
    onForceQueuedMessage?: (messageId: string) => Promise<void> | void
    onDeleteQueuedMessage?: (messageId: string) => boolean | Promise<void> | void
    onMoveQueuedMessage?: (messageId: string, targetMessageId: string) => boolean | Promise<void> | void
    selectedSessionId: string | null
    configurationThreadId?: string | null
    configurationLoading?: boolean
    useSettingsDefaults: boolean
    resetComposerStateToken?: string | null
    selectedSessionMode: 'work' | 'playground'
    assistantAvailable: boolean
    assistantConnected: boolean
    selectedProjectId?: string | null
    selectedProjectPath: string | null
    selectedProjectName?: string | null
    projectIconSourcePath?: string | null
    projectRoots?: AssistantComposerProjectRoot[]
    projectChoices?: AssistantProjectChoice[]
    projectContextDisabled?: boolean
    projectContextUnavailableReason?: string | null
    onProjectContextUnavailable?: (reason: string) => void
    onSelectProject?: (projectId: string | null) => Promise<void> | void
    onCreateProject?: () => Promise<void> | void
    availableModels: Array<{ id: string; label: string; description?: string }>
    activeModel: string | undefined
    activeEffort?: AssistantReasoningEffort | null
    questionThread?: Pick<AssistantThreadShell, 'model' | 'thinking' | 'latestTurn'> | null
    activeFastModeEnabled?: AssistantSpeedPreference
    modelsLoading: boolean
    latestTurnUsage?: AssistantTurnUsage | null
    runtimeMode: AssistantRuntimeMode
    interactionMode: 'default' | 'plan'
    activeProfile: 'safe-dev' | 'yolo-fast'
    zyraProfile: 'concise' | 'friendly' | 'direct' | 'thoughtful' | 'playful'
    onZyraProfileChange: (profile: 'concise' | 'friendly' | 'direct' | 'thoughtful' | 'playful') => void
    activeStatusLabel: string
    isConnecting?: boolean
    reconnectPending?: boolean
    modelRequestProgress?: AssistantModelRequestProgress | null
    modelProgressTurnId?: string | null
    onPingModel?: (requestId: string) => Promise<void>
    onStop?: () => Promise<void> | void
    isStopping?: boolean
    canContinue?: boolean
    queueHeld?: boolean
    onHoldQueue?: () => unknown
    onResumeQueue?: () => boolean | Promise<boolean> | void
    onUpdateQueuedMessage?: (id: string, prompt: string) => boolean | Promise<boolean> | void
    onDismissUserInput?: (requestId: string) => Promise<void> | void
    onReconnect?: () => Promise<void> | void
    onPrepareRealtimeVoice?: (configuration: AssistantVoiceExecutionConfiguration) => void
    onStartRealtimeVoice?: (configuration: AssistantVoiceExecutionConfiguration) => void
    realtimeVoiceDisabled?: boolean
    onOverflowWheel?: (deltaY: number) => void
    onBlockedSend?: (message: string) => void
    onOpenAttachmentPreview?: (
        file: { name: string; path: string },
        ext: string,
        options?: PreviewOpenOptions
    ) => Promise<void> | void
    onAttachmentShelfBoundsChange?: (bounds: AssistantElementBounds | null) => void
    onDraftStarted?: () => void
    sendPrompt: (
        prompt: string,
        contextFiles: ComposerContextFile[],
        options: AssistantComposerSendOptions
    ) => Promise<boolean>
    refreshModels: () => void
    respondApproval: (requestId: string, decision: AssistantApprovalDecision) => Promise<void>
    respondUserInput: (requestId: string, answers: Record<string, string | string[]>, files?: ComposerContextFile[]) => Promise<void>
    setPlaygroundTerminalAccess: (enabled: boolean) => void
    setPlaygroundTerminalAccessRequestMuted: (muted: boolean) => void
    approvePendingPlaygroundLabRequest: (input: { title?: string; source: 'empty' | 'git-clone'; repoUrl?: string }) => Promise<void>
    declinePendingPlaygroundLabRequest: () => Promise<void>
}) {
    const placement = props.placement || 'bottom'
    const animatePlacement = useAssistantComposerPlacementMotion(
        props.paneRef, placement, `${props.selectedSessionId || ''}:${props.configurationThreadId || ''}`
    )
    const queueState = useAssistantComposerQueueState(props.selectedSessionId)
    const dockRef = useRef<HTMLDivElement | null>(null)
    const shelfBoundsRef = useRef<AssistantElementBounds | null>(null)
    const setDockRef = useCallback((node: HTMLDivElement | null) => {
        if (!node) dockRef.current?.parentElement?.style.removeProperty('--assistant-attention-shelf-offset')
        dockRef.current = node
        syncAttentionShelfOffset(node, shelfBoundsRef.current)
    }, [])
    const handleShelfBoundsChange = useCallback((bounds: AssistantElementBounds | null) => {
        // Measure only the ordinary shelf; attention must not feed back into its anchor.
        shelfBoundsRef.current = bounds
        syncAttentionShelfOffset(dockRef.current, bounds)
        props.onAttachmentShelfBoundsChange?.(bounds)
    }, [props.onAttachmentShelfBoundsChange, props.selectedSessionId, props.resetComposerStateToken])
    const hasPendingPlaygroundLabRequest = Boolean(props.pendingPlaygroundLabRequest)
    const isWaitingForControlApproval = props.pendingControlActions.length > 0 || props.pendingControlGrants.length > 0
    const isWaitingForApproval = props.pendingApprovals.some(approval => approval.status === 'pending')
    const pendingTerminalAccessRequest = getPendingTerminalAccessRequest(props.pendingUserInputs)
    const questionInputs = props.pendingUserInputs.filter(request => request.requestId !== pendingTerminalAccessRequest?.requestId)
    const pendingQuestionInputs = questionInputs.filter(request => request.mode !== 'async')
    const asyncQuestions = questionInputs.filter(request => request.mode === 'async')
    const hasPendingQuestions = pendingQuestionInputs.length > 0
    const questionExecution = resolveAssistantQuestionExecution(props.questionThread, pendingQuestionInputs[0])
    const asyncQuestionExecution = resolveAssistantQuestionExecution(props.questionThread, asyncQuestions[0])
    // Only a deliberate Answer click replaces the message dock. Keep the owner
    // with the selection so request/session changes can never auto-open a dock.
    const [answering, setAnswering] = useState<{ sessionId: string | null; resetToken: string | null; requestId: string } | null>(null)
    const canAnswerAsync = !isWaitingForControlApproval && !isWaitingForApproval && !pendingTerminalAccessRequest && !hasPendingQuestions && !hasPendingPlaygroundLabRequest
    const answeringAsync = Boolean(canAnswerAsync && answering && answering.sessionId === props.selectedSessionId && answering.resetToken === (props.resetComposerStateToken ?? null) && answering.requestId === asyncQuestions[0]?.requestId)
    useEffect(() => {
        if (!answeringAsync) setAnswering(null)
    }, [answeringAsync, props.selectedSessionId, props.resetComposerStateToken])
    const showMessageDock = isWaitingForControlApproval || isWaitingForApproval || (!hasPendingQuestions && !hasPendingPlaygroundLabRequest && !pendingTerminalAccessRequest)
    const isConnecting = props.isConnecting ?? (props.commandPending && !props.assistantConnected)
    const reconnectPending = props.reconnectPending ?? (props.commandPending && !props.assistantConnected)
    const composerDisabledReason = props.creatingChat ? null : deriveAssistantComposerDisabledReason({
        sessionId: props.selectedSessionId,
        sessionMode: props.selectedSessionMode,
        projectPath: props.selectedProjectPath
    })
    const handlePaneWheel = useCallback((event: WheelEvent) => {
        if (!props.onOverflowWheel || event.deltaY === 0 || isWaitingForControlApproval || isWaitingForApproval || hasPendingPlaygroundLabRequest) return
        if (event.target instanceof Element && event.target.closest('[data-assistant-composer-hitbox="true"]')) return

        const element = event.currentTarget as HTMLDivElement
        const lineHeight = Number.parseFloat(window.getComputedStyle(element).lineHeight || '0') || 20
        const pageHeight = element.clientHeight || lineHeight * 3
        const deltaFactor = event.deltaMode === 1 ? lineHeight : event.deltaMode === 2 ? pageHeight : 1
        event.preventDefault()
        props.onOverflowWheel(event.deltaY * deltaFactor)
    }, [hasPendingPlaygroundLabRequest, isWaitingForApproval, isWaitingForControlApproval, props.onOverflowWheel])
    const paneWheelRef = useNonPassiveWheel<HTMLDivElement>(handlePaneWheel, props.paneRef)

    return (
        <div
            ref={paneWheelRef}
            data-composer-pane="true"
            className={cn(
                'w-full px-4 will-change-transform',
                placement === 'center'
                    ? '-translate-y-[7vh] pb-0 pt-0'
                    : 'pointer-events-none absolute inset-x-0 bottom-0 z-40 translate-y-0 pb-4'
            )}
            style={placement === 'bottom' ? { paddingTop: ASSISTANT_COMPOSER_OVERLAY_TOP_PADDING_PX } : undefined}
        >
            {placement === 'bottom' && props.showWorkStatus && <AssistantWorkStatus startedAt={props.workStartedAt}
                label={props.isStopping ? 'Stopping' : isWaitingForControlApproval || isWaitingForApproval || pendingTerminalAccessRequest ? 'Waiting for approval'
                    : hasPendingQuestions || hasPendingPlaygroundLabRequest ? 'Waiting for input' : props.activeStatusLabel || 'Working'} />}
            {isWaitingForControlApproval ? (
                <AssistantPendingControlApprovalPanel
                    pendingActions={props.pendingControlActions}
                    pendingGrants={props.pendingControlGrants}
                    targets={props.controlTargets}
                />
            ) : null}
            {!isWaitingForControlApproval && !isWaitingForApproval && pendingTerminalAccessRequest ? (
                <AssistantPendingTerminalAccessPanel
                    request={pendingTerminalAccessRequest}
                    responding={props.commandPending}
                    onRespond={props.respondUserInput}
                    onSetTerminalAccess={props.setPlaygroundTerminalAccess}
                    onSetRequestMuted={props.setPlaygroundTerminalAccessRequestMuted}
                />
            ) : null}
            {!isWaitingForControlApproval && !isWaitingForApproval && !pendingTerminalAccessRequest && hasPendingQuestions ? (
                <AssistantPendingUserInputPanel
                    key={pendingQuestionInputs[0]?.requestId}
                    pendingUserInputs={pendingQuestionInputs}
                    responding={props.userInputResponding}
                    onRespond={props.respondUserInput}
                    sessionId={props.selectedSessionId}
                    assistantAvailable={props.assistantAvailable}
                    assistantConnected={props.assistantConnected}
                    selectedProjectPath={props.selectedProjectPath}
                    availableModels={props.availableModels}
                    activeModel={questionExecution.model ?? props.activeModel}
                    activeEffort={questionExecution.effort ?? props.activeEffort}
                    activeServiceTier={questionExecution.serviceTier}
                    modelsLoading={props.modelsLoading}
                    runtimeMode={props.runtimeMode}
                    interactionMode={props.interactionMode}
                    activeProfile={props.activeProfile}
                    activeStatusLabel={props.activeStatusLabel}
                    isConnecting={isConnecting}
                />
            ) : null}
            {!isWaitingForControlApproval && !isWaitingForApproval && !hasPendingQuestions && hasPendingPlaygroundLabRequest && props.pendingPlaygroundLabRequest ? (
                <AssistantPendingPlaygroundLabPanel
                    request={props.pendingPlaygroundLabRequest}
                    responding={props.commandPending}
                    onApprove={props.approvePendingPlaygroundLabRequest}
                    onDecline={props.declinePendingPlaygroundLabRequest}
                />
            ) : null}
            {showMessageDock ? (
                <div
                    ref={setDockRef}
                    className={cn(
                        'relative isolate mx-auto w-full',
                        animatePlacement ? 'transition-[max-width] duration-[460ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none' : 'transition-none',
                        placement === 'center' ? 'max-w-2xl' : 'max-w-[760px]'
                    )}
                    data-assistant-composer-hitbox="true"
                >
                    {placement === 'center' && !answeringAsync ? (
                        <AssistantNewChatGreeting prompt={props.newChatPrompt} />
                    ) : null}
                    {!isWaitingForControlApproval && isWaitingForApproval ? (
                        <AssistantPendingApprovalPanel
                            pendingApprovals={props.pendingApprovals}
                            responding={props.commandPending}
                            onRespond={props.respondApproval}
                        />
                    ) : null}
                    {canAnswerAsync && asyncQuestions.length > 0 ? <AssistantAsyncQuestionCard
                        key={`${props.selectedSessionId}:${props.resetComposerStateToken ?? ''}:${asyncQuestions[0]?.requestId}`}
                        expanded={answeringAsync}
                        onExpandedChange={expanded => {
                            const owner = { sessionId: props.selectedSessionId, resetToken: props.resetComposerStateToken ?? null, requestId: asyncQuestions[0].requestId }
                            setAnswering(current => expanded ? owner : current?.sessionId === owner.sessionId && current.resetToken === owner.resetToken && current.requestId === owner.requestId ? null : current)
                        }}
                        pendingUserInputs={asyncQuestions} responding={props.userInputResponding} onRespond={props.respondUserInput} onDismiss={props.onDismissUserInput}
                        agentWorking={props.thinking} sessionId={props.selectedSessionId} assistantAvailable={props.assistantAvailable} assistantConnected={props.assistantConnected}
                        selectedProjectPath={props.selectedProjectPath} availableModels={props.availableModels} modelsLoading={props.modelsLoading}
                        activeModel={asyncQuestionExecution.model ?? props.activeModel}
                        activeEffort={asyncQuestionExecution.effort ?? props.activeEffort}
                        activeServiceTier={asyncQuestionExecution.serviceTier}
                        runtimeMode={props.runtimeMode} interactionMode={props.interactionMode} activeProfile={props.activeProfile} activeStatusLabel={props.activeStatusLabel} isConnecting={isConnecting}
                    /> : null}
                    {/* Unmounting flushes the session draft/attachments and stops mic
                        capture through the existing composer/voice cleanup. Never
                        CSS-hide a second composer or a live recorder. */}
                    {!answeringAsync ? <AssistantComposer
                        queueState={queueState}
                        sessionId={props.selectedSessionId}
                        creatingChat={props.creatingChat}
                        acceptNewChatDraft={props.acceptNewChatDraft}
                        modelInactivity={props.assistantConnected && !isWaitingForApproval && !isWaitingForControlApproval && props.onPingModel && props.onStop ? {
                            progress: props.modelRequestProgress || null,
                            turnId: props.modelProgressTurnId || null,
                            onPing: props.onPingModel,
                            onStop: async () => { await props.onStop?.() }
                        } : undefined}
                        predictionTurn={props.questionThread?.latestTurn}
                        configurationThreadId={props.configurationThreadId}
                        configurationLoading={props.configurationLoading}
                        useSettingsDefaults={props.useSettingsDefaults}
                        resetStateToken={props.resetComposerStateToken}
                        placement={placement}
                        disabled={Boolean(composerDisabledReason) || props.composerDisabled === true}
                        disabledReason={composerDisabledReason}
                        isSending={props.sending}
                        isThinking={props.thinking || isWaitingForApproval || isWaitingForControlApproval || props.isStopping === true}
                        thinkingLabel={props.activeStatusLabel}
                        queuedMessageCount={props.queuedMessageCount}
                        queuedMessages={props.queuedMessages}
                        onForceQueuedMessage={props.onForceQueuedMessage}
                        onDeleteQueuedMessage={props.onDeleteQueuedMessage}
                        onMoveQueuedMessage={props.onMoveQueuedMessage}
                        isConnected={props.assistantConnected && !props.configurationLoading}
                        isConnecting={isConnecting || props.configurationLoading}
                        activeModel={props.activeModel}
                        activeEffort={props.activeEffort}
                        activeFastModeEnabled={props.activeFastModeEnabled}
                        modelOptions={props.availableModels}
                        modelsLoading={props.modelsLoading}
                        modelsError={null}
                        latestTurnUsage={props.latestTurnUsage}
                        activeProfile={props.activeProfile}
                        zyraProfile={props.zyraProfile}
                        onZyraProfileChange={props.onZyraProfileChange}
                        runtimeMode={props.runtimeMode}
                        interactionMode={props.interactionMode}
                        projectId={props.selectedProjectId}
                        projectPath={props.selectedProjectPath}
                        projectName={props.selectedProjectName}
                        projectIconSourcePath={props.projectIconSourcePath}
                        projectRoots={props.projectRoots}
                        projectChoices={props.projectChoices}
                        projectContextDisabled={props.projectContextDisabled}
                        projectContextUnavailableReason={props.projectContextUnavailableReason}
                        onProjectContextUnavailable={props.onProjectContextUnavailable}
                        onSelectProject={props.onSelectProject}
                        onCreateProject={props.onCreateProject}
                        onReconnect={props.onReconnect}
                        onPrepareRealtimeVoice={props.onPrepareRealtimeVoice}
                        onStartRealtimeVoice={props.onStartRealtimeVoice}
                        realtimeVoiceDisabled={props.realtimeVoiceDisabled}
                        onOverflowWheel={props.onOverflowWheel}
                        onBlockedSend={props.onBlockedSend}
                        onOpenAttachmentPreview={props.onOpenAttachmentPreview}
                        onAttachmentShelfBoundsChange={handleShelfBoundsChange}
                        onDraftStarted={props.onDraftStarted}
                        onRefreshModels={props.refreshModels}
                        onStop={props.onStop}
                        isStopping={props.isStopping}
                        canContinue={props.canContinue}
                        queueHeld={props.queueHeld}
                        onHoldQueue={props.onHoldQueue}
                        onResumeQueue={props.onResumeQueue}
                        onUpdateQueuedMessage={props.onUpdateQueuedMessage}
                        onSend={props.sendPrompt}
                        reconnectPending={reconnectPending}
                    /> : null}
                </div>
            ) : null}
        </div>
    )
})
