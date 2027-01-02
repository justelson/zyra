import { forwardAssistantComposerWheel } from './assistant-timeline-scroll-events'
import { assistantWorkStatus } from './assistant-work-status'
import { assistantStore } from '@/lib/assistant/assistant-store-core'
import { waitForAssistantStopConfirmation } from './assistant-stop-confirmation'
import { createPendingAssistantUserMessage, isPendingAssistantUserMessage, useAssistantPendingMessages } from './useAssistantPendingMessages'
import { withExtensionTabContext } from '@/lib/browser-extension'
import { useAssistantTimelineLatestNavigation } from './useAssistantTimelineLatestNavigation'
import { normalizeSpeakingStyle } from '@shared/assistant/speaking-style'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AssistantApprovalDecision, AssistantChatScopeRoot, AssistantMessage, AssistantProject, AssistantProposedPlan, AssistantSession, AssistantVoiceExecutionConfiguration } from '@shared/assistant/contracts'
import { reconcileAssistantMessageReplays } from '@shared/assistant/message-reconciliation'
import { activeAssistantCompaction, hasActiveAssistantCompaction } from '@shared/assistant/compaction-state'
import { isAssistantSessionProjectLocked } from '@shared/assistant/session-project'
import { usePinnedSessionIds } from './assistant-pinned-sessions'
import { useAssistantSettlementOverrides } from './assistant-settlement-store'
import { createChatSettlementToast, resolveChatMenuSettlement, setChatSettlement, toggleChatPinned } from './assistant-chat-menu-state'
import type { AssistantToastInput } from './AssistantToast'
import { useAssistantRailTitleRegeneration } from './useAssistantRailTitleRegeneration'
import { resolveAssistantWorkingDirectory } from '@shared/assistant/working-directory'
import { useSettings, type AssistantProductProfile } from '@/lib/settings'
import {
    rendererVisibility,
    shouldSnapRendererPresentation,
    useRendererVisibilitySnapshot
} from '@/lib/renderer-visibility'
import { useAssistantConversationStore, useAssistantStoreActions, useAssistantStoreSelector } from '@/lib/assistant/store'
import { usePublishAssistantTitleBarContent } from '@/lib/assistant/assistant-title-bar'
import { type ReadAssistantHistoryViewport, hasAssistantPersistedThreadContent, shouldShowAssistantThreadHistoryLoader } from '@/lib/assistant/assistant-history-state'
import { isAssistantThreadActivelyWorking } from '@/lib/assistant/selectors'
import { cn } from '@/lib/utils'
import { chooseProjectFolder, useProjectCreation } from '@/lib/projects/project-creation'
import { resolveAssistantComposerContextUsage } from './assistant-composer-context-usage'
import { buildAssistantTurnUsageIndex } from './assistant-turn-usage-index'
import { buildPromptImageInputs, buildPromptWithContextFiles } from './assistant-composer-utils'
import { ASSISTANT_USER_INPUT_CONTEXT_HEADING, formatAssistantUserInputContinuationPrompt, resolveAssistantQuestionExecution } from '@shared/assistant/user-input-continuation'
import { projectVoiceLiveTimelineMessages } from './assistant-voice-live-timeline'
import { resolveAssistantComposerLaunchConfiguration } from './assistant-new-chat-composer-config'
import { useComposerConfigurationSequence } from './useComposerConfigurationSequence'
import { composerServiceTier, resolveComposerSpeed } from './assistant-model-groups'
import { VoiceDockContext } from './AssistantCanonicalVoiceDock'
import { AssistantCanonicalVoiceStage } from './AssistantCanonicalVoiceStage'
import { VoiceHandoffDialog } from './VoiceHandoffDialog'
import { AssistantChatOnboardingOverlay } from './AssistantChatOnboardingOverlay'
import { AssistantConnectionRecoveryBanner } from './AssistantConnectionRecoveryBanner'
import { AssistantConversationHeader } from './AssistantConversationHeader'
import { AssistantForkOriginNote } from './AssistantForkOriginNote'
import { AssistantConversationComposerPane } from './AssistantConversationComposerPane'
import { AssistantConversationTimelinePane } from './AssistantConversationTimelinePane'
import type { AssistantConversationPaneProps } from './AssistantConversationPane.types'
import { RenameSessionModal, SessionDeleteModal } from './AssistantSessionsRailDialogs'
import type { AssistantComposerSendOptions, AssistantElementBounds, ComposerContextFile } from './assistant-composer-types'
import { getAssistantLinkBaseFilePath } from './assistant-file-navigation'
import {
    ASSISTANT_COMPOSER_OVERLAY_TOP_PADDING_PX,
    resolveAssistantComposerInsetEnd,
    resolveAssistantStableComposerInsetEnd
} from './assistant-pane-layout'
import { getAssistantThreadDisplayTitle, getProjectLabel, getSessionDisplayTitle, groupSessionsByProject, isAssistantDraftSession, resolveSessionProjectPath } from './assistant-sessions-rail-utils'
import {
    resolveAssistantTurnPresentationStartedAt,
    deriveAssistantConversationSurfaceMode,
    isAssistantComposerTurnActive,
    resolveAssistantComposerConnectionPresentation
} from './assistant-conversation-surface-mode'
import { readInstructorVoicePreferences } from './instructor-voice-preferences'
import { useAssistantConnectionRecovery } from './useAssistantConnectionRecovery'
import { isRejectedSteerTarget } from '@shared/assistant/steer-rejection'
import { useAssistantQueuedComposer, type AssistantQueuedComposerSessionState } from './useAssistantQueuedComposer'
import { registerAppStopOwner } from './assistant-app-owner-state'
import { useAssistantSessionTurnUsage } from './useAssistantSessionTurnUsage'
import { useAppVoiceSession } from './useAppVoiceSession'
import { useAssistantPageTimelineScroll } from './useAssistantPageTimelineScroll'
import { useAssistantProjectCatalog } from './useAssistantProjectCatalog'
import { resolveAssistantProjectLabel } from './assistant-project-label'
import { resolveAssistantSessionProjectPath } from '@shared/assistant/project-identity'
import { getAssistantNewChatGreeting } from './assistant-new-chat-greeting'
import { buildAssistantProjectChoices, getAssistantProjectIconSourcePath } from './assistant-project-choices'
import { getNewChatProjectUnavailableReason, getOptimisticProjectWorkingRoot, runLatestProjectSave } from './assistant-new-chat-project-selection'
import { useAgentControlState } from './useAgentControlState'
import { isControlPrincipalForThread } from './assistant-thread-details'
import { useAssistantThreadView } from './useAssistantThreadView'

const TIMELINE_SHOW_SCROLL_BUTTON_THRESHOLD_PX = 420
const TIMELINE_HIDE_SCROLL_BUTTON_THRESHOLD_PX = 180
const IMPLEMENT_MODE_TOAST_MS = 2600
const VOICE_TIMELINE_RESERVE_PX = 150
const VOICE_SCROLL_BUTTON_BOTTOM_PX = 78
type PendingProjectSelection = {
    sessionId: string
    projectId: string | null
    projectPath: string
    project: AssistantProject | null
    saving: boolean
}
function areQueuedComposerSessionStatesEqual(
    left: AssistantQueuedComposerSessionState[],
    right: AssistantQueuedComposerSessionState[]
): boolean {
    if (left === right) return true
    if (left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) {
        const leftState = left[index]
        const rightState = right[index]
        if (
            leftState.sessionId !== rightState.sessionId
            || leftState.threadState !== rightState.threadState
            || leftState.latestTurnState !== rightState.latestTurnState
            || leftState.latestTurnId !== rightState.latestTurnId
            || leftState.pendingApprovalCount !== rightState.pendingApprovalCount
            || leftState.pendingUserInputCount !== rightState.pendingUserInputCount
            || leftState.compacting !== rightState.compacting
        ) {
            return false
        }
    }
    return true
}

function getPendingPromptTarget(sessionId: string) {
    const session = assistantStore.getState().snapshot.sessions.find(candidate => candidate.id === sessionId)
    const thread = session?.threads.find(candidate => candidate.id === session.activeThreadId) || session?.threads[0]
    return thread ? { threadId: thread.id, turnId: thread.latestTurn?.id } : null
}

export function AssistantConversationPane(props: AssistantConversationPaneProps) {
    const controller = useAssistantConversationStore()
    useAssistantThreadView(controller.activeThread)
    const historyWindowKey = `${controller.selectedSession?.id || ''}:${controller.activeThread?.id || ''}`
    const initialHistoryRef = useRef({key: historyWindowKey, cold: !controller.history})
    if (initialHistoryRef.current.key !== historyWindowKey) {
        initialHistoryRef.current = {key: historyWindowKey, cold: !controller.history}
    }
    const actions = useAssistantStoreActions()
    const { settings, updateSettings, preferencesHydrated, preferencesError } = useSettings()
    const projectCatalogState = useAssistantProjectCatalog()
    const requestProjectCreation = useProjectCreation()
    const controlState = useAgentControlState()
    const visibilitySnapshot = useRendererVisibilitySnapshot()
    const composerPaneRef = useRef<HTMLDivElement | null>(null)
    const [zyraProfileOverride, setZyraProfileOverride] = useState<AssistantProductProfile | null>(null)
    const [optimisticPromptStartedAt, setOptimisticPromptStartedAt] = useState<string | null>(null)
    const optimisticPromptStartedAtRef = useRef<string | null>(null)
    const [optimisticPromptSending, setOptimisticPromptSending] = useState(false)
    const [stoppingSessions, setStoppingSessions] = useState<Record<string, boolean>>({})
    const stoppingSessionOwnersRef = useRef(new Set<string>())
    const holdComposerQueueRef = useRef<(sessionId?: string | null) => unknown>(() => undefined)
    const stopEpochRef = useRef<Record<string, number>>({})
    const asyncAnswerQueueRef = useRef<{ held: boolean; send: (prompt: string, files: ComposerContextFile[], options: AssistantComposerSendOptions) => Promise<boolean>; resume: () => unknown } | null>(null)
    const [optimisticPromptBoundary, setOptimisticPromptBoundary] = useState<{
        sessionId: string
        threadId: string | null
        previousUserMessageId: string | null
        submissionId: string
        previousTurnId: string | null
        turnId?: string
        startedAt: string
    } | null>(null)
    const [voicePreferences] = useState(readInstructorVoicePreferences)
    const synchronizedZyraProfile = controller.activeThread?.profile ? normalizeSpeakingStyle(controller.activeThread.profile) : null
    const activeZyraProfile = zyraProfileOverride || synchronizedZyraProfile || settings.assistantProductProfile
    const activeRuntimeZyraProfile = zyraProfileOverride || controller.activeThread?.profile || activeZyraProfile
    const setActiveZyraProfile = useCallback((assistantProductProfile: AssistantProductProfile) => {
        setZyraProfileOverride(assistantProductProfile)
        updateSettings({ assistantProductProfile })
    }, [updateSettings])
    useEffect(() => {
        setZyraProfileOverride(null)
    }, [controller.selectedSession?.id])
    useEffect(() => {
        if (zyraProfileOverride && controller.activeThread?.profile === zyraProfileOverride) {
            setZyraProfileOverride(null)
        }
    }, [controller.activeThread?.profile, zyraProfileOverride])
    useEffect(() => {
        if (!synchronizedZyraProfile || synchronizedZyraProfile === settings.assistantProductProfile) return
        updateSettings({ assistantProductProfile: synchronizedZyraProfile })
    }, [settings.assistantProductProfile, synchronizedZyraProfile, updateSettings])
    const [showScrollToBottom, setShowScrollToBottom] = useState(false)
    const [interactionModeOverride, setInteractionModeOverride] = useState<'default' | null>(null)
    const [implementationToastVisible, setImplementationToastVisible] = useState(false)
    const [pendingProjectSelections, setPendingProjectSelections] = useState<Record<string, PendingProjectSelection>>({})
    const pendingProjectSelectionsRef = useRef(new Map<string, PendingProjectSelection>())
    const projectSaveWorkersRef = useRef(new Set<string>())
    const [composerInsetEnd, setComposerInsetEnd] = useState(0)
    const [attachmentShelfTop, setAttachmentShelfTop] = useState<number | null>(null)
    const [renameTarget, setRenameTarget] = useState<AssistantSession | null>(null)
    const [renameDraft, setRenameDraft] = useState('')
    const [sessionToDelete, setSessionToDelete] = useState<AssistantSession | null>(null)
    const [headerActionPending, setHeaderActionPending] = useState<'rename' | 'project' | 'project-chat' | 'archive' | 'delete' | null>(null)
    const [respondingUserInputRequestId, setRespondingUserInputRequestId] = useState<string | null>(null)
    const respondingUserInputRequestIdRef = useRef<string | null>(null)
    const composerInsetEndRef = useRef(0)
    const composerInsetTargetRef = useRef(0)
    const composerInsetFrameRef = useRef<number | null>(null)
    const composerInsetLastFrameAtRef = useRef(0)
    const handledComposerResumeRevisionRef = useRef(visibilitySnapshot.resumeRevision)
    const showScrollToBottomRef = useRef(false)
    const scrollButtonRafRef = useRef<number | null>(null)
    const pendingVoiceStartRef = useRef<AssistantVoiceExecutionConfiguration | null>(null)
    const voiceExecutionConfigurationRef = useRef<AssistantVoiceExecutionConfiguration | null>(null)

    const isThreadWorking = isAssistantThreadActivelyWorking(controller.activeThread)
    const compaction = useMemo(() => activeAssistantCompaction(controller.activeThread?.activities || []), [controller.activeThread?.activities])
    const threadCompacting = Boolean(compaction)
    const settlementHasPendingControl = [...(controlState?.pendingGrants || []), ...(controlState?.pendingActionApprovals || [])].some(request => controller.selectedSession?.threads.some(thread => isControlPrincipalForThread(request.principal, thread.id)))
    const pinnedChatIds = usePinnedSessionIds()
    const [chatSettlementOverrides] = useAssistantSettlementOverrides()
    const chatPinned = Boolean(controller.selectedSession && pinnedChatIds.has(controller.selectedSession.id))
    const chatSettlement = controller.selectedSession ? resolveChatMenuSettlement(controller.selectedSession, chatSettlementOverrides, chatPinned, controller.activeThread?.id || null, optimisticPromptSending || settlementHasPendingControl) : null
    const chatSettled = chatSettlement?.settled ?? false
    const settlementDisabled = !chatSettlement || chatSettlement.priority
    const showChatActionToast = useCallback((input: AssistantToastInput) => props.onShowToast?.(input.message, input.tone, input.action), [props.onShowToast])
    const regenerateChatTitle = useAssistantRailTitleRegeneration(showChatActionToast)
    const handleRegenerateChatTitle = useCallback(() => { if (controller.selectedSession) return regenerateChatTitle(controller.selectedSession) }, [controller.selectedSession, regenerateChatTitle])
    const handleToggleChatPinned = useCallback(() => {
        if (!controller.selectedSession) return
        const pinned = toggleChatPinned(controller.selectedSession.id)
        props.onShowToast?.(pinned ? 'Pinned chat' : 'Unpinned chat', 'success')
    }, [controller.selectedSession, props.onShowToast])
    const handleToggleChatSettlement = useCallback(() => {
        const session = controller.selectedSession
        if (!session || settlementDisabled) return
        void setChatSettlement(session, !chatSettled)
            .then(() => showChatActionToast(createChatSettlementToast(session, !chatSettled)))
            .catch(error => showChatActionToast({ message: error.message, tone: 'error' }))
    }, [controller.selectedSession, settlementDisabled, chatSettled, showChatActionToast])
    const selectedSessionId = controller.selectedSession?.id || null
    const activeThreadId = controller.activeThread?.id || null
    const pendingMessages = useAssistantPendingMessages(selectedSessionId, activeThreadId, controller.timelineMessages, !controller.history?.pageInfo.hasNewer)
    const handleLoadOlderHistory = useCallback((turnLimit = 1, readViewport?: ReadAssistantHistoryViewport) => actions.loadOlderHistory(activeThreadId || undefined, turnLimit, readViewport), [actions, activeThreadId])
    const handleLoadNewerHistory = useCallback((turnLimit = 1, readViewport?: ReadAssistantHistoryViewport) => actions.loadNewerHistory(activeThreadId || undefined, turnLimit, readViewport), [actions, activeThreadId])
    const canonicalVoiceBinding = useMemo(() => (
        selectedSessionId && controller.activeThread?.id
            ? { conversationId: controller.activeThread.id, sessionId: selectedSessionId }
            : undefined
    ), [controller.activeThread?.id, selectedSessionId])
    const voice = useAppVoiceSession(canonicalVoiceBinding, controller.selectedSession?.title || 'Voice chat')
    const voiceVisible = voice.status !== 'idle'
    const voiceTimelineAnchorsRef = useRef<{ key: string; anchors: Map<string, number> }>({
        key: '',
        anchors: new Map()
    })
    const selectedSessionIsDraft = Boolean(controller.selectedSession && isAssistantDraftSession(controller.selectedSession))
    const selectedSessionUsesNewChatSurface = Boolean(selectedSessionIsDraft && !controller.selectedSession?.pendingLabRequest)
    const pendingCreateSessionInput = controller.pendingCreateSessionInput
    const isCreatingFreshChat = Boolean(pendingCreateSessionInput)
    // Creation already owns the launch choices. Keep its local draft detached
    // from the outgoing session only until the store commits the selection.
    const newChatHandoffActive = isCreatingFreshChat
    const activeComposerSessionId = newChatHandoffActive ? null : selectedSessionId
    useEffect(() => {
        if (optimisticPromptBoundary?.sessionId === selectedSessionId || (optimisticPromptSending && !optimisticPromptBoundary)) return
        optimisticPromptStartedAtRef.current = null
        setOptimisticPromptSending(false)
        setOptimisticPromptStartedAt(null)
        setOptimisticPromptBoundary(null)
    }, [activeComposerSessionId, optimisticPromptBoundary?.sessionId, optimisticPromptSending, selectedSessionId])
    const queueSessionStates = useAssistantStoreSelector((state) => (
        state.snapshot.sessions.map((session) => {
            const activeThread = session.threads.find((thread) => thread.id === session.activeThreadId) || null
            return {
                sessionId: session.id,
                threadState: activeThread?.state || 'idle',
                latestTurnState: activeThread?.latestTurn?.state || null,
                latestTurnId: activeThread?.latestTurn?.id || null,
                compacting: hasActiveAssistantCompaction(activeThread?.activities || []),
                pendingApprovalCount: activeThread?.pendingApprovals.filter((approval) => approval.status === 'pending').length || 0,
                pendingUserInputCount: activeThread?.pendingUserInputs.filter((input) => input.status === 'pending' && input.mode !== 'async').length || 0
            }
        })
    ), areQueuedComposerSessionStatesEqual)
    const selectedProjectPath = controller.selectedSession ? resolveSessionProjectPath(controller.selectedSession) : ''
    const selectedProjectId = controller.selectedSession?.projectId || null
    const visiblePendingProjectSelection = selectedSessionId ? pendingProjectSelections[selectedSessionId] || null : null
    useEffect(() => {
        if (!selectedSessionId || !visiblePendingProjectSelection || visiblePendingProjectSelection.saving) return
        if (selectedProjectId !== visiblePendingProjectSelection.projectId) return
        if (pendingProjectSelectionsRef.current.get(selectedSessionId) !== visiblePendingProjectSelection) return
        pendingProjectSelectionsRef.current.delete(selectedSessionId)
        setPendingProjectSelections((current) => {
            const next = { ...current }
            delete next[selectedSessionId]
            return next
        })
    }, [selectedProjectId, selectedSessionId, visiblePendingProjectSelection])
    const pendingCreateProjectPath = pendingCreateSessionInput ? resolveAssistantSessionProjectPath(pendingCreateSessionInput) : ''
    const pendingCreateProjectId = pendingCreateSessionInput?.projectId?.trim() || null
    const lastResolvedProjectPathBySessionRef = useRef<Record<string, string>>({})
    const selectedSessionMode = 'work' as const
    const selectedProjectPresentation = useMemo(() => controller.selectedSession
        ? groupSessionsByProject([controller.selectedSession], {}, projectCatalogState.catalog.projects)[0]
        : null, [controller.selectedSession, projectCatalogState.catalog.projects])
    const presentedProjectPath = selectedProjectPresentation?.path ?? selectedProjectPath
    const presentedProjectId = selectedProjectPresentation
        ? selectedProjectPresentation.key.startsWith('project:') ? selectedProjectPresentation.key.slice('project:'.length) : null
        : selectedProjectId
    const displayProjectPath = isCreatingFreshChat ? pendingCreateProjectPath : visiblePendingProjectSelection?.projectPath ?? (presentedProjectPath || (
        (controller.commandPending || controller.loading) && selectedSessionId && !controller.selectedSession
            ? lastResolvedProjectPathBySessionRef.current[selectedSessionId] || ''
            : ''
    ))
    const displayProjectId = isCreatingFreshChat ? pendingCreateProjectId : visiblePendingProjectSelection ? visiblePendingProjectSelection.projectId : presentedProjectId
    const chatWorkingProjectPath = isCreatingFreshChat ? displayProjectPath : selectedProjectPath || displayProjectPath
    const selectedProjectRecord = projectCatalogState.catalog.projects.find((project) => project.id === displayProjectId)
        || (visiblePendingProjectSelection?.projectId === displayProjectId ? visiblePendingProjectSelection.project : null)
    const displayProjectName = selectedProjectRecord?.name || null
    const selectedSessionTitle = controller.selectedSession ? getSessionDisplayTitle(controller.selectedSession) : 'Assistant'
    const activeThreadHasAgentOrigin = controller.activeThread?.source === 'subagent' || Boolean(controller.activeThread?.agentNickname)
    const activeThreadLabel = controller.activeThread ? getAssistantThreadDisplayTitle(controller.activeThread) : null
    const selectedProjectTooltip = displayProjectPath || (
        'Select a project when this chat needs files.'
    )
    const latestProjectLabel = resolveAssistantProjectLabel(displayProjectName, displayProjectId, displayProjectPath) || 'No project'
    const newChatProjectChoices = useMemo(() => buildAssistantProjectChoices(projectCatalogState.catalog.projects), [projectCatalogState.catalog.projects])
    const projectIconSourcePath = getAssistantProjectIconSourcePath(selectedProjectRecord)
    const composerProjectRoots = useMemo<AssistantChatScopeRoot[]>(() => {
        if (!isCreatingFreshChat) {
            const revisionedRoots = controller.selectedSession?.chatScope?.roots || []
            if (revisionedRoots.length > 0) return revisionedRoots
            return chatWorkingProjectPath ? [{
                id: `working-root:${chatWorkingProjectPath}`,
                kind: 'project-home',
                path: chatWorkingProjectPath,
                label: displayProjectName || latestProjectLabel,
                access: 'read-write'
            }] : []
        }
        if (!selectedProjectRecord) return displayProjectPath ? [{
            id: `working-root:${displayProjectPath}`,
            kind: 'project-home',
            path: displayProjectPath,
            label: displayProjectName || latestProjectLabel,
            access: 'read-write'
        }] : []
        return [
            {
                id: `project-home:${selectedProjectRecord.id}`,
                kind: 'project-home',
                path: selectedProjectRecord.homePath,
                label: selectedProjectRecord.name,
                access: 'read-write'
            },
            ...selectedProjectRecord.folders.filter((folder) => folder.available).map((folder) => ({
                id: folder.folderId,
                kind: 'associated-folder' as const,
                path: folder.path,
                label: folder.label,
                access: folder.access
            }))
        ]
    }, [chatWorkingProjectPath, controller.selectedSession?.chatScope?.roots, displayProjectName, displayProjectPath, isCreatingFreshChat, latestProjectLabel, selectedProjectRecord])
    const assistantMessageFilePath = useMemo(
        () => getAssistantLinkBaseFilePath(resolveAssistantWorkingDirectory({
            workingRoot: controller.selectedSession?.workingRoot,
            projectPath: chatWorkingProjectPath,
            cwd: controller.activeThread?.cwd
        }, settings.projectsFolder)),
        [chatWorkingProjectPath, controller.selectedSession?.workingRoot, controller.activeThread?.cwd, settings.projectsFolder]
    )
    const availableModels = useMemo(() => {
        // A saved ID can supply the label while loading, but an empty catalog
        // must not make an unavailable remembered route selectable in a draft.
        if (controller.knownModels.length > 0 || (!controller.modelsLoading && (selectedSessionIsDraft || pendingCreateSessionInput))) return controller.knownModels
        const activeModel = String((pendingCreateSessionInput ? pendingCreateSessionInput.composer?.model : controller.activeThread?.model) || '').trim()
        return activeModel ? [{ id: activeModel, label: activeModel }] : []
    }, [controller.activeThread?.model, controller.knownModels, controller.modelsLoading, pendingCreateSessionInput, selectedSessionIsDraft])
    const { sessionTurnUsage } = useAssistantSessionTurnUsage({
        sessionId: activeComposerSessionId,
        enabled: Boolean(activeComposerSessionId),
        refreshKey: `${controller.activeThread?.latestTurn?.id || ''}:${controller.activeThread?.latestTurn?.completedAt || ''}:${controller.activeThread?.latestTurn?.state || ''}`
    })
    const turnUsageById = useMemo(
        () => buildAssistantTurnUsageIndex(
            controller.timelineMessages,
            sessionTurnUsage?.turns || [],
            selectedSessionId && controller.activeThread?.latestTurn
                ? {
                    sessionId: selectedSessionId,
                    threadId: controller.activeThread.id,
                    model: controller.activeThread.model,
                    latestTurn: controller.activeThread.latestTurn
                }
                : null
        ),
        [
            controller.activeThread?.id,
            controller.activeThread?.latestTurn,
            controller.activeThread?.model,
            controller.timelineMessages,
            selectedSessionId,
            sessionTurnUsage?.turns
        ]
    )
    const composerContextUsage = useMemo(() => controller.selectionHydrating
        ? null
        : resolveAssistantComposerContextUsage({
            liveUsage: controller.activeThread?.latestTurn?.usage,
            sessionTurns: sessionTurnUsage?.turns,
            threadId: controller.activeThread?.id
        }), [controller.activeThread?.id, controller.activeThread?.latestTurn?.usage, controller.selectionHydrating, sessionTurnUsage?.turns])

    const timelineIsWorking = (isThreadWorking || optimisticPromptSending || threadCompacting)
        && !voiceVisible
        && !controller.history?.pageInfo.hasNewer
    const latestCanonicalUserMessageId = [...controller.timelineMessages].reverse().find((message) => message.role === 'user')?.id || null
    const optimisticBoundaryBelongsToThread = Boolean(
        optimisticPromptBoundary
        && optimisticPromptBoundary.sessionId === selectedSessionId
        && optimisticPromptBoundary.threadId === activeThreadId
    )
    const submittedTurnId = optimisticPromptBoundary?.turnId || (optimisticPromptBoundary ? controller.timelineMessages.find(message => message.id === optimisticPromptBoundary.submissionId)?.turnId : null)
    const canonicalTurnId = controller.activeThread?.latestTurn?.id
    const optimisticBoundaryOwnsCurrentTurn = optimisticBoundaryBelongsToThread && (!submittedTurnId || !canonicalTurnId
        || canonicalTurnId === submittedTurnId || canonicalTurnId === optimisticPromptBoundary?.previousTurnId)
    const optimisticPromptAwaitingUserMessage = Boolean(
        optimisticBoundaryOwnsCurrentTurn
        && latestCanonicalUserMessageId === optimisticPromptBoundary?.previousUserMessageId
    )
    const timelinePresentationIsWorking = timelineIsWorking && (!optimisticPromptAwaitingUserMessage || pendingMessages.messages.some(isPendingAssistantUserMessage))
    const shouldShowWorkingIndicator = timelinePresentationIsWorking
        && !controller.timelineMessages.some((message) => message.role === 'assistant' && message.streaming)
    const canonicalLatestTurnStartedAt = controller.activeThread?.latestTurn?.startedAt || null
    const effectiveLatestTurnStartedAt = resolveAssistantTurnPresentationStartedAt(
        optimisticBoundaryOwnsCurrentTurn && optimisticPromptBoundary ? optimisticPromptBoundary.startedAt : null,
        canonicalLatestTurnStartedAt || optimisticPromptStartedAt
    )
    const displayedTimelineMessages = useMemo((): AssistantMessage[] => {
        const canonicalMessages = reconcileAssistantMessageReplays(pendingMessages.messages)
        if (!voiceVisible || voice.transcript.length === 0) return canonicalMessages
        const anchorKey = `${controller.activeThread?.id || 'no-thread'}:${voice.startedAt || 'not-started'}`
        if (voiceTimelineAnchorsRef.current.key !== anchorKey) {
            voiceTimelineAnchorsRef.current = { key: anchorKey, anchors: new Map() }
        }
        const projection = projectVoiceLiveTimelineMessages({
            transcript: voice.transcript,
            canonicalMessages,
            activities: controller.activityFeed,
            proposedPlans: controller.activeThread?.proposedPlans || [],
            voiceStartedAt: voice.startedAt,
            previousAnchors: voiceTimelineAnchorsRef.current.anchors
        })
        voiceTimelineAnchorsRef.current.anchors = projection.anchors
        return projection.messages.length > 0
            ? [...canonicalMessages, ...projection.messages]
            : canonicalMessages
    }, [
        controller.activeThread?.id,
        controller.activeThread?.proposedPlans,
        controller.activityFeed,
        pendingMessages.messages,
        voice.startedAt,
        voice.transcript,
        voiceVisible
    ])
    const lastTimelineMessage = displayedTimelineMessages[displayedTimelineMessages.length - 1] || null
    const latestTimelineActivity = controller.activityFeed[0] || null
    const selectedThreadHasHistoricalContent = hasAssistantPersistedThreadContent(controller.activeThread)
    const projectDirectoryLocked = isAssistantSessionProjectLocked(controller.selectedSession)
    const connectionRecovery = useAssistantConnectionRecovery({
        selectedSessionId: activeComposerSessionId,
        activeThreadId: newChatHandoffActive ? null : controller.activeThread?.id || null,
        threadState: newChatHandoffActive ? null : controller.activeThread?.state || null,
        threadWorking: !newChatHandoffActive && isThreadWorking,
        latestTurnId: newChatHandoffActive ? null : controller.activeThread?.latestTurn?.id || null,
        latestTurnCompletedAt: !newChatHandoffActive && controller.activeThread?.latestTurn?.state === 'completed' ? controller.activeThread.latestTurn.completedAt : null,
        loading: controller.loading,
        connected: controller.connected,
        commandPending: newChatHandoffActive ? false : controller.commandPending,
        deferUntilFirstPrompt: selectedSessionUsesNewChatSurface,
        threadLastError: controller.activeThread?.lastError || null,
        commandError: controller.commandError,
        activities: newChatHandoffActive ? [] : controller.activityFeed,
        connectResult: (sessionId) => actions.connectResult(sessionId),
        disconnect: (sessionId) => actions.disconnect(sessionId)
    })
    const isReconnectPending = !newChatHandoffActive && (
        connectionRecovery.reconnectPending || (controller.commandPending && !controller.connected && !isThreadWorking)
    )
    const isThreadConnecting = controller.phase.key === 'starting' || isReconnectPending
    const selectedCompacting = queueSessionStates.find(state => state.sessionId === selectedSessionId)?.compacting === true
    const liveTurn = controller.activeThread?.latestTurn
    const submittingHere = optimisticPromptSending && optimisticBoundaryOwnsCurrentTurn
    const workStartedAt = liveTurn?.state === 'running' ? liveTurn.startedAt || liveTurn.requestedAt
        : compaction?.createdAt || (submittingHere ? optimisticPromptBoundary?.startedAt : null)
    const activeStatusLabel = assistantWorkStatus({
        thread: newChatHandoffActive ? null : controller.activeThread,
        connecting: isThreadConnecting,
        reconnecting: isReconnectPending && (connectionRecovery.reconnectPending || controller.phase.key !== 'starting'),
        compacting: threadCompacting || selectedCompacting,
        submitting: submittingHere
    })
    const composerConnectionPresentation = resolveAssistantComposerConnectionPresentation({
        connected: controller.connected,
        hasComposerSession: Boolean(activeComposerSessionId),
        newChatHandoffActive,
        selectedSessionUsesNewChatSurface,
        connecting: isThreadConnecting,
        reconnectPending: connectionRecovery.reconnectPending
    })
    const { timelineContentRef, timelineScrollRef, onScrollTimeline, onScrollToBottom } = useAssistantPageTimelineScroll({
        sessionId: activeComposerSessionId,
        threadId: newChatHandoffActive ? null : controller.activeThread?.id || null,
        loading: controller.loading,
        timelineMessageCount: displayedTimelineMessages.length,
        lastTimelineMessageId: lastTimelineMessage?.id || null,
        lastTimelineMessageUpdatedAt: lastTimelineMessage?.updatedAt || null,
        activityFeedCount: controller.activityFeed.length,
        latestTimelineActivityId: latestTimelineActivity?.id || null,
        latestTimelineActivityCreatedAt: latestTimelineActivity?.createdAt || null,
        shouldShowWorkingIndicator,
        latestTurnStartedAt: effectiveLatestTurnStartedAt,
        latestTurnState: controller.activeThread?.latestTurn?.state || null,
        threadState: controller.activeThread?.state || null
    })
    const followTimelineEnd = useCallback((animated: boolean) => {
        showScrollToBottomRef.current = false
        setShowScrollToBottom(false)
        onScrollToBottom(animated)
    }, [onScrollToBottom])
    const latestNavigation = useAssistantTimelineLatestNavigation({ threadId: activeThreadId || null, hasNewer: controller.history?.pageInfo.hasNewer === true, scrollRef: timelineScrollRef, loadLatestHistory: actions.loadLatestHistory, onFollowEnd: followTimelineEnd, loadError: controller.history?.loadNewerError })
    const isLoadingSelectedChat = Boolean(
        !newChatHandoffActive
        && !selectedSessionUsesNewChatSurface
        && !isThreadConnecting
        && controller.selectedSession
        && controller.timelineMessages.length === 0
        && controller.activityFeed.length === 0
        && shouldShowAssistantThreadHistoryLoader({
            selectionHydrating: controller.selectionHydrating,
            snapshotLoading: controller.loading,
            historyLoaded: Boolean(controller.history),
            historyLoadFailed: Boolean(controller.commandError),
            hasPersistedContent: selectedThreadHasHistoricalContent
        })
    )
    const showPlaygroundRootOnboarding = false
    const showWorkProjectOnboarding = false
    const showPlaygroundDetachedOnboarding = false
    const showChatOnboardingOverlay = showPlaygroundRootOnboarding || showWorkProjectOnboarding || showPlaygroundDetachedOnboarding
    const connectionBelongsToSelectedChat = Boolean(activeComposerSessionId) && isThreadConnecting && !selectedSessionUsesNewChatSurface
    const effectivePendingApprovals = newChatHandoffActive
        ? []
        : controller.activeThread?.pendingApprovals.filter((approval) => approval.status === 'pending') || []
    const permissionThreadId = newChatHandoffActive ? null : controller.activeThread?.id || null
    const pendingControlGrants = controlState?.pendingGrants.filter((request) => isControlPrincipalForThread(request.principal, permissionThreadId)) || []
    const pendingControlActions = (controlState?.pendingActionApprovals || []).filter((request) => isControlPrincipalForThread(request.principal, permissionThreadId))
    const hasPendingControlApproval = pendingControlGrants.length > 0 || pendingControlActions.length > 0
    const effectivePendingUserInputs = newChatHandoffActive ? [] : controller.pendingUserInputs
    const conversationSurfaceMode = deriveAssistantConversationSurfaceMode({
        newChatHandoffActive,
        selectedSessionUsesNewChatSurface,
        showChatOnboardingOverlay,
        selectedThreadHasHistoricalContent,
        timelineMessageCount: controller.timelineMessages.length,
        activityCount: controller.activityFeed.length,
        proposedPlanCount: controller.activeThread?.proposedPlans.length || 0,
        isThreadWorking,
        connectionBelongsToSelectedChat,
        isLoadingSelectedChat,
        pendingApprovalCount: effectivePendingApprovals.length + pendingControlGrants.length + pendingControlActions.length,
        pendingInputCount: effectivePendingUserInputs.length,
        hasPendingLabRequest: Boolean(controller.selectedSession?.pendingLabRequest)
    })
    const composerIsCentered = conversationSurfaceMode === 'centered-composer' && !voiceVisible
    const bottomComposerOverlayActive = !composerIsCentered
    const effectiveComposerInsetEnd = resolveAssistantStableComposerInsetEnd(
        composerInsetEnd,
        bottomComposerOverlayActive
    )
    const draftOwner = useRef<{ session: string; thread: string } | null>(null)
    const promotingDraft = Boolean(activeComposerSessionId && activeThreadId && draftOwner.current?.session === activeComposerSessionId
        && draftOwner.current?.thread === activeThreadId && !selectedSessionIsDraft)
    useLayoutEffect(() => {
        if (selectedSessionIsDraft && activeComposerSessionId && activeThreadId) {
            draftOwner.current = { session: activeComposerSessionId, thread: activeThreadId }
        } else if (!promotingDraft || controller.activeThread?.codexServiceTier || controller.activeThread?.latestTurn) {
            draftOwner.current = null
        }
    }, [activeComposerSessionId, activeThreadId, selectedSessionIsDraft, promotingDraft, controller.activeThread?.codexServiceTier, controller.activeThread?.latestTurn])
    const activeComposerConfiguration = resolveAssistantComposerLaunchConfiguration({
        useSettingsDefaults: selectedSessionIsDraft || newChatHandoffActive,
        settings,
        thread: newChatHandoffActive ? null : controller.activeThread,
        launchChoices: pendingCreateSessionInput?.composer,
        fallbackModel: availableModels[0]?.id,
        interactionModeOverride
    })
    const selectionRequestId = useAssistantStoreSelector(state => state.selectionRequestId)
    useLayoutEffect(() => {
        if (!activeComposerSessionId || !activeThreadId) return
        return () => assistantStore.releaseSelectedConfiguration(activeComposerSessionId, activeThreadId, selectionRequestId)
    }, [activeComposerSessionId, activeThreadId, selectionRequestId])
    // An acknowledged selection owns its settings even while history is paging.
    const selectingChat = useAssistantStoreSelector(state => Boolean(activeComposerSessionId
        && state.selectionRequestSessionId === activeComposerSessionId && state.selectionShellRequestId !== state.selectionRequestId))
    const acknowledgedSequence = useAssistantStoreSelector(state => {
        const confirmed = state.selectionConfiguration
        return confirmed?.requestId === state.selectionRequestId && confirmed.sessionId === activeComposerSessionId
            && confirmed.threadId === activeThreadId ? confirmed.sequence : undefined
    })
    const configurationSequence = useComposerConfigurationSequence(
        // Warm the acknowledgement during drafting. First Send does not
        // navigate, so it must not restart this request or blank the toolbar.
        activeComposerSessionId,
        activeThreadId || null, selectionRequestId, selectingChat,
        window.devscope.assistant.selectedConfigurationSequence && assistantStore.confirmSelectedConfiguration,
        acknowledgedSequence
    )
    const awaitingConfiguration = useAssistantStoreSelector(state => !(selectedSessionIsDraft && !selectingChat)
        && (configurationSequence === null || state.snapshot.snapshotSequence < configurationSequence))
    const configurationLoading = awaitingConfiguration || (selectedSessionIsDraft || newChatHandoffActive || !activeComposerSessionId
        ? !preferencesHydrated && !preferencesError || (!newChatHandoffActive && controller.loading)
        : (isLoadingSelectedChat || controller.selectionHydrating || isThreadConnecting)
            && (!controller.activeThread?.model || !activeComposerConfiguration.activeEffort))
    const resetComposerStateToken = isCreatingFreshChat ? 'creating-chat' : null
    const emptyComposerProjectLabel = resolveAssistantProjectLabel(displayProjectName, displayProjectId, displayProjectPath)
    const emptyComposerPrompt = useMemo(() => getAssistantNewChatGreeting(emptyComposerProjectLabel), [emptyComposerProjectLabel])

    const getDistanceFromBottom = useCallback((element: HTMLDivElement) => {
        return Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight)
    }, [])

    const syncScrollButtonVisibility = useCallback((element: HTMLDivElement) => {
        if (element !== timelineScrollRef.current || element.style.visibility === 'hidden') return
        const distanceFromBottom = getDistanceFromBottom(element)
        const hasNewer = controller.history?.pageInfo.hasNewer === true
        latestNavigation.measure(element)
        const shouldShowButton = hasNewer || (showScrollToBottomRef.current
            ? distanceFromBottom > TIMELINE_HIDE_SCROLL_BUTTON_THRESHOLD_PX
            : distanceFromBottom > TIMELINE_SHOW_SCROLL_BUTTON_THRESHOLD_PX)

        if (showScrollToBottomRef.current !== shouldShowButton) {
            showScrollToBottomRef.current = shouldShowButton
            setShowScrollToBottom(shouldShowButton)
        }
    }, [getDistanceFromBottom, controller.history?.pageInfo.hasNewer, latestNavigation.measure, timelineScrollRef])

    const handleTimelineScrollEvent = useCallback((element: HTMLDivElement) => {
        onScrollTimeline(element)
        if (scrollButtonRafRef.current !== null) {
            window.cancelAnimationFrame(scrollButtonRafRef.current)
        }
        scrollButtonRafRef.current = window.requestAnimationFrame(() => {
            scrollButtonRafRef.current = null
            syncScrollButtonVisibility(element)
        })
    }, [onScrollTimeline, syncScrollButtonVisibility])

    const updateComposerInsetEnd = useCallback((nextInsetEnd: number, immediate = false) => {
        const target = Math.max(0, nextInsetEnd)
        const current = composerInsetEndRef.current
        const visibility = rendererVisibility.getSnapshot()
        const startsFromEmpty = current === 0 && composerInsetTargetRef.current === 0
        composerInsetTargetRef.current = target

        const commit = (value: number) => {
            composerInsetEndRef.current = value
            setComposerInsetEnd(value)
        }
        const shouldReduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
        if (
            immediate
            || startsFromEmpty
            || shouldSnapRendererPresentation(visibility, visibility.resumeRevision)
            || shouldReduceMotion
            || Math.abs(target - current) < 0.35
        ) {
            if (composerInsetFrameRef.current !== null) window.cancelAnimationFrame(composerInsetFrameRef.current)
            composerInsetFrameRef.current = null
            commit(target)
            return
        }
        if (composerInsetFrameRef.current !== null) return

        composerInsetLastFrameAtRef.current = window.performance.now()
        const animate = (now: number) => {
            composerInsetFrameRef.current = null
            const elapsed = Math.max(1, Math.min(40, now - composerInsetLastFrameAtRef.current))
            composerInsetLastFrameAtRef.current = now
            const frameTarget = composerInsetTargetRef.current
            const frameCurrent = composerInsetEndRef.current
            const blend = 1 - Math.exp(-elapsed / 68)
            const next = frameCurrent + (frameTarget - frameCurrent) * blend

            if (Math.abs(frameTarget - next) < 0.35) {
                commit(frameTarget)
                return
            }

            commit(Math.round(next * 10) / 10)
            composerInsetFrameRef.current = window.requestAnimationFrame(animate)
        }
        composerInsetFrameRef.current = window.requestAnimationFrame(animate)
    }, [])

    const handleAttachmentShelfBoundsChange = useCallback((bounds: AssistantElementBounds | null) => {
        const nextTop = bounds ? Math.floor(bounds.top) : null
        setAttachmentShelfTop((current) => current === nextTop ? current : nextTop)
    }, [])

    const measureComposerInsetEnd = useCallback((immediate = false) => {
        if (!bottomComposerOverlayActive) {
            updateComposerInsetEnd(0, true)
            return
        }
        const element = composerPaneRef.current
        if (!element) return
        const paneRect = element.getBoundingClientRect()
        const insetEnd = resolveAssistantComposerInsetEnd({
            paneTop: paneRect.top,
            paneBottom: paneRect.bottom,
            attachmentShelfTop,
            contentTopInset: ASSISTANT_COMPOSER_OVERLAY_TOP_PADDING_PX
        })
        updateComposerInsetEnd(insetEnd, immediate)
    }, [attachmentShelfTop, bottomComposerOverlayActive, updateComposerInsetEnd])

    useLayoutEffect(() => {
        const shouldSnap = shouldSnapRendererPresentation(
            visibilitySnapshot,
            handledComposerResumeRevisionRef.current
        )
        handledComposerResumeRevisionRef.current = visibilitySnapshot.resumeRevision
        if (!shouldSnap) return
        measureComposerInsetEnd(true)
    }, [
        measureComposerInsetEnd,
        visibilitySnapshot.resumeRevision,
        visibilitySnapshot.visible
    ])

    useLayoutEffect(() => {
        const element = composerPaneRef.current
        measureComposerInsetEnd(true)
        if (!bottomComposerOverlayActive || !element) return
        const observer = typeof ResizeObserver !== 'undefined'
            ? new ResizeObserver(() => measureComposerInsetEnd())
            : null
        observer?.observe(element)
        return () => observer?.disconnect()
    }, [historyWindowKey, bottomComposerOverlayActive, effectivePendingUserInputs.length, measureComposerInsetEnd])

    useEffect(() => {
        if (!selectedSessionId || !selectedProjectPath) return
        lastResolvedProjectPathBySessionRef.current[selectedSessionId] = selectedProjectPath
    }, [selectedProjectPath, selectedSessionId])

    useLayoutEffect(() => {
        const element = timelineScrollRef.current
        showScrollToBottomRef.current = false
        setShowScrollToBottom(false)
        if (element) syncScrollButtonVisibility(element)
    }, [controller.activeThread?.id, controller.loading, controller.selectedSession?.id, syncScrollButtonVisibility, timelineScrollRef])

    useLayoutEffect(() => {
        const element = timelineScrollRef.current
        if (!element) return
        syncScrollButtonVisibility(element)
    }, [
        controller.activityFeed.length,
        controller.timelineMessages.length,
        isLoadingSelectedChat,
        syncScrollButtonVisibility,
        timelineScrollRef
    ])

    useEffect(() => {
        return () => {
            if (scrollButtonRafRef.current !== null) {
                window.cancelAnimationFrame(scrollButtonRafRef.current)
            }
            if (composerInsetFrameRef.current !== null) {
                window.cancelAnimationFrame(composerInsetFrameRef.current)
            }
        }
    }, [])

    useEffect(() => {
        if (controller.activeThread?.interactionMode === 'default') {
            setInteractionModeOverride(null)
        }
    }, [controller.activeThread?.interactionMode, controller.activeThread?.id])

    useEffect(() => {
        setInteractionModeOverride(null)
        setImplementationToastVisible(false)
        setRenameTarget(null)
        setRenameDraft('')
        setSessionToDelete(null)
    }, [controller.activeThread?.id, selectedSessionId])

    useEffect(() => {
        if (!implementationToastVisible) return
        const timeoutId = window.setTimeout(() => setImplementationToastVisible(false), IMPLEMENT_MODE_TOAST_MS)
        return () => window.clearTimeout(timeoutId)
    }, [implementationToastVisible])

    const handleScrollToBottomClick = latestNavigation.onNavigate

    const handleComposerOverflowWheel = useCallback((deltaY: number) => {
        if (deltaY === 0) return
        const element = timelineScrollRef.current
        if (!element) return
        forwardAssistantComposerWheel(element, deltaY)
        handleTimelineScrollEvent(element)
    }, [handleTimelineScrollEvent, timelineScrollRef])

    const handleRespondApproval = useCallback(async (requestId: string, decision: AssistantApprovalDecision) => {
        await actions.respondApproval(requestId, decision)
    }, [actions])

    const handleRespondUserInput = useCallback(async (requestId: string, answers: Record<string, string | string[]>, files?: import('./assistant-composer-types').ComposerContextFile[]) => {
        if (respondingUserInputRequestIdRef.current) return
        respondingUserInputRequestIdRef.current = requestId
        setRespondingUserInputRequestId(requestId)
        try {
            const question = controller.pendingUserInputs.find(input => input.requestId === requestId)
            if (question?.mode === 'async' && !requestId.startsWith('permission:')) {
                const queue = asyncAnswerQueueRef.current
                if (!queue) throw new Error('The answer queue is not ready. Your answer stays here.')
                const wasHeld = queue.held
                const answerSessionId = controller.selectedSession?.id
                if (!answerSessionId) throw new Error('The answer Chat is unavailable.')
                const epoch = stopEpochRef.current[answerSessionId] || 0
                holdComposerQueueRef.current(answerSessionId)
                const prompt = formatAssistantUserInputContinuationPrompt(question.questions, answers)
                const execution = resolveAssistantQuestionExecution(controller.activeThread, question)
                const accepted = await queue.send(prompt, files || [], {
                    ...execution,
                    answerRequestId: requestId,
                    effort: execution.effort ?? 'medium',
                    runtimeMode: controller.activeThread?.runtimeMode || 'approval-required', interactionMode: 'default',
                    dispatchMode: controller.activeThread?.latestTurn?.state === 'running' ? 'steer' : 'queue'
                })
                if (!accepted) throw new Error('Could not save your answer. It has not been submitted.')
                await actions.respondUserInput(requestId, answers, { deferContinuation: true })
                if (!wasHeld && epoch === (stopEpochRef.current[answerSessionId] || 0)) queue.resume()
                return
            }
            await actions.respondUserInput(requestId, answers, files?.length ? {
                contextText: buildPromptWithContextFiles(ASSISTANT_USER_INPUT_CONTEXT_HEADING, files),
                images: buildPromptImageInputs(files)
            } : undefined)
        } finally {
            if (respondingUserInputRequestIdRef.current === requestId) respondingUserInputRequestIdRef.current = null
            setRespondingUserInputRequestId((current) => current === requestId ? null : current)
        }
    }, [actions, controller.pendingUserInputs, controller.activeThread, controller.selectedSession?.id])

    const handleDismissUserInput = useCallback(async (requestId: string) => {
        await actions.respondUserInput(requestId, {}, { cancelled: true })
    }, [actions])

    const handleApprovePendingPlaygroundLabRequest = useCallback(async (input: { title?: string; source: 'empty' | 'git-clone'; repoUrl?: string }) => {
        const sessionId = controller.selectedSession?.id
        if (!sessionId) return
        await actions.approvePendingPlaygroundLabRequest({
            sessionId,
            source: input.source,
            title: input.title,
            repoUrl: input.repoUrl
        })
    }, [actions, controller.selectedSession?.id])

    const handleDeclinePendingPlaygroundLabRequest = useCallback(async () => {
        const sessionId = controller.selectedSession?.id
        if (!sessionId) return
        await actions.declinePendingPlaygroundLabRequest({ sessionId })
    }, [actions, controller.selectedSession?.id])

    const showStopToast = props.onShowToast
    const handleStopTurn = useCallback(async (requested?: { sessionId: string; turnId?: string }) => {
        const sessionId = requested?.sessionId || selectedSessionId
        if (!sessionId || stoppingSessionOwnersRef.current.has(sessionId)) return { success: false as const, error: 'Stop is already pending or the Chat is unavailable.' }
        stoppingSessionOwnersRef.current.add(sessionId)
        const target = getPendingPromptTarget(sessionId)
        const turnId = requested ? requested.turnId : target?.turnId
        stopEpochRef.current[sessionId] = (stopEpochRef.current[sessionId] || 0) + 1
        holdComposerQueueRef.current(sessionId)
        setStoppingSessions(current => ({ ...current, [sessionId]: true }))
        try {
            const result = await actions.interruptTurnResult(turnId, sessionId)
            if (!result.success) showStopToast?.(result.error || 'Could not confirm Stop. Your queue is held.', 'error')
            const confirmationTurnId = turnId || getPendingPromptTarget(sessionId)?.turnId
            if (result.success && target && confirmationTurnId) await waitForAssistantStopConfirmation({
                turnId: confirmationTurnId, subscribe: assistantStore.subscribe,
                readTurn: () => assistantStore.getState().snapshot.sessions.find(session => session.id === sessionId)?.threads.find(thread => thread.id === target.threadId)?.latestTurn || null
            })
            return result
        } catch (reason) {
            const error = reason instanceof Error ? reason.message : 'Could not confirm Stop. Your queue is held.'
            showStopToast?.(error, 'error')
            return { success: false as const, error }
        } finally {
            stoppingSessionOwnersRef.current.delete(sessionId)
            setStoppingSessions(current => ({ ...current, [sessionId]: false }))
        }
    }, [actions, selectedSessionId, showStopToast])

    useEffect(() => registerAppStopOwner(async (sessionId, turnId) => {
        const result = await handleStopTurn({ sessionId, turnId })
        if (!result.success) throw new Error(result.error || 'Stop could not be confirmed; the queue remains held.')
        return { stopped: true, sessionId, turnId, queueHeld: true }
    }), [handleStopTurn])

    const handleStopActiveTurnRecovery = useCallback(async () => {
        if (!selectedSessionId) throw new Error('Select a chat before stopping work.')
        // Recovery deliberately observes the canonical active turn instead of
        // pinning the stale local turn which exposed the recovery control.
        const result = await handleStopTurn({ sessionId: selectedSessionId })
        if (!result.success) throw new Error(result.error || 'Could not stop the active turn.')
    }, [handleStopTurn, selectedSessionId])

    const handleReconnectAssistant = useCallback(() => {
        connectionRecovery.reconnect()
    }, [connectionRecovery])

    const handleComposerSendingChange = useCallback((sending: boolean) => {
        setOptimisticPromptSending(sending)
        if (sending) optimisticPromptStartedAtRef.current ||= new Date().toISOString()
        else optimisticPromptStartedAtRef.current = null
        setOptimisticPromptStartedAt(optimisticPromptStartedAtRef.current)
    }, [])

    const canDispatchPrompt = useCallback((sessionId: string) => {
        if (!pendingProjectSelectionsRef.current.get(sessionId)?.saving) return true
        props.onShowToast?.('Project change is still saving. Try sending again in a moment.', 'error')
        return false
    }, [props.onShowToast])

    const handleDispatchPrompt = useCallback(async (
        sessionId: string,
        prompt: string,
        contextFiles: ComposerContextFile[],
        options: AssistantComposerSendOptions,
        canSubmit: () => boolean = () => true
    ) => {
        if (!sessionId || !canSubmit()) return false
        if (pendingProjectSelectionsRef.current.get(sessionId)?.saving) {
            props.onShowToast?.('Project change is still saving. Try sending again in a moment.', 'error')
            return false
        }
        const target = getPendingPromptTarget(sessionId)
        if (!target) return false
        const expectedThreadId = options.expectedThreadId || target.threadId
        const canSubmitToTarget = () => canSubmit() && getPendingPromptTarget(sessionId)?.threadId === expectedThreadId
        if (!canSubmitToTarget()) return false
        const startedAt = new Date().toISOString()
        const pending = createPendingAssistantUserMessage({ sessionId, threadId: target.threadId, prompt, files: contextFiles,
            queueEntryId: options.queueEntryId, targetTurnId: options.dispatchMode === 'steer' ? options.targetTurnId || target.turnId : undefined, startedAt })
        pendingMessages.begin(pending, sessionId === selectedSessionId)
        if (options.dispatchMode !== 'steer' && sessionId === selectedSessionId) {
            const previousUserMessageId = latestCanonicalUserMessageId
            setOptimisticPromptBoundary({ sessionId, threadId: target.threadId, previousUserMessageId, previousTurnId: target.turnId || null, submissionId: pending.message.id, startedAt })
            setOptimisticPromptStartedAt(startedAt)
        }
        let accepted = false
        try {
            const browserPrompt = await withExtensionTabContext(pending.message.text)
            if (!canSubmitToTarget()) return false
            if (pendingProjectSelectionsRef.current.get(sessionId)?.saving) {
                props.onShowToast?.('Project change is still saving. Try sending again in a moment.', 'error')
                return false
            }
            const images = buildPromptImageInputs(contextFiles)
            const result = await actions.sendPromptResult(browserPrompt, {
                sessionId, userMessageId: pending.message.id, expectedThreadId,
                queueEntryId: options.queueEntryId,
                dispatchMode: options.dispatchMode === 'steer' ? 'steer' : 'immediate',
                targetTurnId: options.dispatchMode === 'steer' ? options.targetTurnId : undefined,
                startInNewWorktree: options.startInNewWorktree, model: options.model,
                runtimeMode: options.runtimeMode, interactionMode: options.interactionMode, effort: options.effort,
                serviceTier: options.serviceTier, profile: options.profile || activeRuntimeZyraProfile,
                images: images.length > 0 ? images : undefined
            }, canSubmitToTarget)
            accepted = result.success
            if (result.success) {
                pendingMessages.accept(pending.message.id, result.turnId)
                setOptimisticPromptBoundary(current => current?.submissionId === pending.message.id ? { ...current, turnId: result.turnId } : current)
                if (result.threadId !== target.threadId || assistantStore.getState().snapshot.selectedSessionId !== sessionId || getPendingPromptTarget(sessionId)?.threadId !== target.threadId) pendingMessages.remove(pending.message.id)
            }
            if (!result.success && options.queueEntryId && options.dispatchMode === 'steer' && canSubmitToTarget()
                && isRejectedSteerTarget(result.error)) return 'wait-for-turn' as const
            if (!result.success) props.onShowToast?.(result.error || 'Could not send. Your message is preserved.', 'error')
            return accepted
        } catch (reason) {
            props.onShowToast?.(reason instanceof Error ? reason.message : 'Could not send. Your message is preserved.', 'error')
            return false
        } finally {
            if (!accepted) {
                pendingMessages.remove(pending.message.id)
                setOptimisticPromptBoundary(current => current?.submissionId === pending.message.id ? null : current)
            }
        }
    }, [actions, activeRuntimeZyraProfile, latestCanonicalUserMessageId, pendingMessages.begin, pendingMessages.accept, pendingMessages.remove, props.onShowToast, selectedSessionId])
    const composerTurnActive = isAssistantComposerTurnActive({
        newChatHandoffActive,
        selectedSessionIsDraft,
        isThreadWorking,
        optimisticPromptSending,
        optimisticPromptAwaitingUserMessage
    })
    const isAssistantBusy = !newChatHandoffActive && (controller.commandPending || composerTurnActive)
    const {
        sendingComposerPrompt,
        queuedComposerMessageCount,
        queuedComposerMessageItems,
        handleSendPrompt,
        handleForceQueuedMessage,
        handleDeleteQueuedMessage,
        handleMoveQueuedMessage,
        handleUpdateQueuedMessage,
        handleHoldQueue,
        handleResumeQueue,
        queueHeld,
        queuePersistenceError
    } = useAssistantQueuedComposer({
        selectedSessionId: activeComposerSessionId,
        activeThreadId,
        sessionStates: queueSessionStates,
        isAssistantBusy,
        commandPending: !newChatHandoffActive && controller.commandPending,
        isThreadWorking: !newChatHandoffActive && isThreadWorking,
        activeTurnId: newChatHandoffActive ? null : controller.activeThread?.latestTurn?.id || null,
        busyMessageMode: settings.assistantBusyMessageMode,
        dispatchProfile: activeRuntimeZyraProfile,
        onSendingChange: handleComposerSendingChange,
        canDispatchPrompt,
        dispatchPrompt: handleDispatchPrompt,
        interruptTurn: async (turnId, sessionId) => {
            const result = await actions.interruptTurnResult(turnId, sessionId)
            if (!result.success) throw new Error(result.error || 'Could not interrupt the current turn.')
        }
    })
    useEffect(() => { if (queuePersistenceError) props.onShowToast?.(queuePersistenceError, 'error') }, [queuePersistenceError, props.onShowToast])
    holdComposerQueueRef.current = handleHoldQueue
    asyncAnswerQueueRef.current = { held: queueHeld, send: handleSendPrompt, resume: handleResumeQueue }
    const handleImplementProposedPlan = useCallback(async (plan: AssistantProposedPlan) => {
        const planMarkdown = String(plan.planMarkdown || '').trim()
        if (!planMarkdown) return

        setInteractionModeOverride('default')
        setImplementationToastVisible(true)
        const lastTier = controller.activeThread?.latestTurn?.serviceTier
        const modelInfo = controller.knownModels.find(model => model.id === controller.activeThread?.model)
        await actions.sendPromptResult(
            `Implement the approved plan below. Do not re-plan unless you hit a real blocking contradiction. Start executing now.\n\n<approved_plan>\n${planMarkdown}\n</approved_plan>`,
            {
                sessionId: selectedSessionId || undefined,
                model: controller.activeThread?.model || undefined,
                runtimeMode: controller.activeThread?.runtimeMode || 'approval-required',
                interactionMode: 'default',
                effort: controller.activeThread?.latestTurn?.effort || undefined,
                serviceTier: composerServiceTier(resolveComposerSpeed(modelInfo, lastTier === 'ultrafast' ? lastTier : lastTier === 'fast')),
                profile: activeRuntimeZyraProfile
            }
        )
    }, [
        actions,
        controller.activeThread?.latestTurn?.effort,
        controller.activeThread?.latestTurn?.serviceTier,
        controller.knownModels,
        controller.activeThread?.model,
        controller.activeThread?.runtimeMode,
        activeRuntimeZyraProfile,
        selectedSessionId
    ])

    const handleCreateThread = useCallback(() => {
        void actions.newThread(controller.selectedSession?.id || undefined)
    }, [actions, controller.selectedSession?.id])

    const handleOpenRenameChat = useCallback(() => {
        const session = controller.selectedSession
        if (!session || headerActionPending) return
        setRenameTarget(session)
        setRenameDraft(getSessionDisplayTitle(session))
    }, [controller.selectedSession, headerActionPending])

    const handleCloseRenameChat = useCallback(() => {
        if (headerActionPending === 'rename') return
        setRenameTarget(null)
        setRenameDraft('')
    }, [headerActionPending])

    const handleSubmitRenameChat = useCallback(async () => {
        if (!renameTarget || headerActionPending) return
        const title = renameDraft.replace(/\s+/g, ' ').trim().slice(0, 60)
        if (!title) return
        if (title === getSessionDisplayTitle(renameTarget)) {
            handleCloseRenameChat()
            return
        }

        setHeaderActionPending('rename')
        try {
            const result = await actions.renameSessionResult(renameTarget.id, title)
            if (!result.success) {
                props.onShowToast?.(`Could not rename chat: ${result.error}`, 'error')
                return
            }
            setRenameTarget(null)
            setRenameDraft('')
            props.onShowToast?.('Chat renamed', 'success')
        } finally {
            setHeaderActionPending(null)
        }
    }, [actions, handleCloseRenameChat, headerActionPending, props.onShowToast, renameDraft, renameTarget])

    const handleChooseHeaderProject = useCallback(async () => {
        const session = controller.selectedSession
        if (!session || projectDirectoryLocked || headerActionPending) return
        setHeaderActionPending('project')
        try {
            const selection = await chooseProjectFolder(requestProjectCreation)
            if (!selection) return
            const result = await actions.setSessionProjectResult(session.id, { projectId: selection.project.id, workingRoot: selection.workingRoot })
            if (!result.success) throw new Error(result.error)
            await projectCatalogState.refresh()
            props.onShowToast?.(session.projectPath ? 'Project changed' : 'Project attached', 'success')
        } catch (error) {
            props.onShowToast?.(error instanceof Error ? error.message : 'Could not update Project.', 'error')
        } finally {
            setHeaderActionPending(null)
        }
    }, [actions, controller.selectedSession, headerActionPending, projectCatalogState, projectDirectoryLocked, props.onShowToast, requestProjectCreation])

    const handleCreateHeaderProjectChat = useCallback(async () => {
        const projectPath = selectedProjectPath.trim()
        if (!projectPath || headerActionPending || controller.commandPending) return
        setHeaderActionPending('project-chat')
        try {
            const result = await actions.createSessionResult({
                mode: 'work',
                projectPath,
                projectId: selectedProjectId || undefined,
                workingRoot: projectPath
            })
            if (!result.success) {
                props.onShowToast?.(`Could not create project chat: ${result.error}`, 'error')
            }
        } finally {
            setHeaderActionPending(null)
        }
    }, [actions, controller.commandPending, headerActionPending, props.onShowToast, selectedProjectId, selectedProjectPath])

    const handleArchiveChat = useCallback(async () => {
        const session = controller.selectedSession
        if (!session || headerActionPending) return
        setHeaderActionPending('archive')
        try {
            const result = await actions.archiveSessionResult(session.id, true)
            if (!result.success) {
                props.onShowToast?.(`Could not archive chat: ${result.error}`, 'error')
                return
            }
            props.onShowToast?.('Chat archived', 'success')
        } finally {
            setHeaderActionPending(null)
        }
    }, [actions, controller.selectedSession, headerActionPending, props.onShowToast])

    const handleOpenDeleteChat = useCallback(() => {
        const session = controller.selectedSession
        if (!session || headerActionPending) return
        setSessionToDelete(session)
    }, [controller.selectedSession, headerActionPending])

    const handleCancelDeleteChat = useCallback(() => {
        if (headerActionPending === 'delete') return
        setSessionToDelete(null)
    }, [headerActionPending])

    const handleConfirmDeleteChat = useCallback(async () => {
        if (!sessionToDelete || headerActionPending) return
        setHeaderActionPending('delete')
        try {
            const result = await actions.deleteSessionResult(sessionToDelete.id)
            if (!result.success) {
                props.onShowToast?.(`Could not delete chat: ${result.error}`, 'error')
                return
            }
            setSessionToDelete(null)
            props.onShowToast?.('Chat deleted', 'success')
        } finally {
            setHeaderActionPending(null)
        }
    }, [actions, headerActionPending, props.onShowToast, sessionToDelete])

    const handleChooseProjectForWorkChat = useCallback(async () => {
        if (controller.commandPending) return
        try {
            const selection = await chooseProjectFolder(requestProjectCreation)
            if (!selection) return
            const { project, workingRoot } = selection
            const result = controller.selectedSession?.id
                ? await actions.setSessionProjectResult(controller.selectedSession.id, { projectId: project.id, workingRoot })
                : await actions.createSessionResult({ mode: 'work', projectId: project.id, projectPath: workingRoot, workingRoot })
            if (!result.success) throw new Error(result.error)
            await projectCatalogState.refresh()
        } catch (error) {
            props.onShowToast?.(error instanceof Error ? error.message : 'Could not open Project.', 'error')
        }
    }, [actions, controller.commandPending, controller.selectedSession?.id, projectCatalogState, props.onShowToast, requestProjectCreation])

    const startProjectSaveWorker = useCallback((sessionId: string) => {
        if (projectSaveWorkersRef.current.has(sessionId)) return
        projectSaveWorkersRef.current.add(sessionId)
        void (async () => {
            try {
                await runLatestProjectSave({
                    getLatest: () => {
                        const selection = pendingProjectSelectionsRef.current.get(sessionId)
                        return selection?.saving ? selection : null
                    },
                    save: (selection) => actions.setSessionProjectResult(sessionId, { projectId: selection.projectId }),
                    settle: (selection, result) => {
                        if (!result.success) {
                            pendingProjectSelectionsRef.current.delete(sessionId)
                            setPendingProjectSelections((current) => {
                                const next = { ...current }
                                delete next[sessionId]
                                return next
                            })
                            props.onShowToast?.(`Could not update Project: ${result.error}`, 'error')
                            void actions.refresh()
                            return
                        }
                        const savedSelection = { ...selection, saving: false }
                        pendingProjectSelectionsRef.current.set(sessionId, savedSelection)
                        setPendingProjectSelections((current) => ({ ...current, [sessionId]: savedSelection }))
                    }
                })
            } finally {
                projectSaveWorkersRef.current.delete(sessionId)
                if (pendingProjectSelectionsRef.current.get(sessionId)?.saving) startProjectSaveWorker(sessionId)
            }
        })()
    }, [actions, props.onShowToast])

    const commitNewChatProject = useCallback((projectId: string | null, project?: AssistantProject) => {
        const session = controller.selectedSession
        const unavailableReason = getNewChatProjectUnavailableReason({
            hasSession: Boolean(session),
            isDraft: selectedSessionIsDraft,
            projectLocked: projectDirectoryLocked || optimisticPromptSending || optimisticPromptAwaitingUserMessage,
            commandPending: controller.commandPending,
            catalogLoading: projectCatalogState.loading && projectCatalogState.catalog.projects.length === 0
                && !pendingProjectSelectionsRef.current.has(session?.id || '')
        })
        if (unavailableReason) {
            props.onShowToast?.(unavailableReason, 'error')
            return
        }
        if (!session) return
        const pendingSelection = pendingProjectSelectionsRef.current.get(session.id)
        const currentProjectId = pendingSelection ? pendingSelection.projectId : session.projectId || null
        if (projectId === currentProjectId) return
        const selectedProject = project || projectCatalogState.catalog.projects.find((candidate) => candidate.id === projectId)
        if (projectId && (!selectedProject || selectedProject.archived)) {
            props.onShowToast?.('That project is no longer available. Refresh the project list and try again.', 'error')
            return
        }
        const projectPath = selectedProject ? getOptimisticProjectWorkingRoot(selectedProject) : ''
        const selection = { sessionId: session.id, projectId, projectPath, project: selectedProject || null, saving: true }
        pendingProjectSelectionsRef.current.set(session.id, selection)
        setPendingProjectSelections((current) => ({ ...current, [session.id]: selection }))
        startProjectSaveWorker(session.id)
    }, [controller.commandPending, controller.selectedSession, optimisticPromptAwaitingUserMessage, optimisticPromptSending, projectCatalogState.catalog.projects, projectCatalogState.loading, projectDirectoryLocked, props.onShowToast, selectedSessionIsDraft, startProjectSaveWorker])

    const handleSelectNewChatProject = useCallback(async (projectId: string | null) => {
        await commitNewChatProject(projectId)
    }, [commitNewChatProject])

    const projectContextUnavailableReason = getNewChatProjectUnavailableReason({
        hasSession: Boolean(controller.selectedSession) && !newChatHandoffActive,
        isDraft: selectedSessionIsDraft,
        projectLocked: projectDirectoryLocked || optimisticPromptSending || optimisticPromptAwaitingUserMessage,
        commandPending: controller.commandPending,
        catalogLoading: projectCatalogState.loading && projectCatalogState.catalog.projects.length === 0
            && !pendingProjectSelectionsRef.current.has(selectedSessionId || '')
    })
    const handleProjectContextUnavailable = useCallback((reason: string) => {
        props.onShowToast?.(reason, 'error')
    }, [props.onShowToast])

    const handleCreateNewChatProject = useCallback(async () => {
        const session = controller.selectedSession
        const unavailableReason = getNewChatProjectUnavailableReason({
            hasSession: Boolean(session),
            isDraft: selectedSessionIsDraft,
            projectLocked: projectDirectoryLocked || optimisticPromptSending || optimisticPromptAwaitingUserMessage,
            commandPending: controller.commandPending,
            catalogLoading: projectCatalogState.loading && projectCatalogState.catalog.projects.length === 0
                && !pendingProjectSelectionsRef.current.has(session?.id || '')
        })
        if (unavailableReason) {
            props.onShowToast?.(unavailableReason, 'error')
            return
        }
        const project = await requestProjectCreation()
        if (!project) return
        await commitNewChatProject(project.id, project)
        await projectCatalogState.refresh()
    }, [commitNewChatProject, controller.commandPending, controller.selectedSession, optimisticPromptAwaitingUserMessage, optimisticPromptSending, projectCatalogState, projectDirectoryLocked, props.onShowToast, requestProjectCreation, selectedSessionIsDraft])

    const handleToggleDetailsPanel = useCallback(() => {
        props.onToggleRightSidebar()
    }, [props.onToggleRightSidebar])

    const canonicalVoiceDisabled = settings.assistantChatGptVoiceEnabled !== true || !canonicalVoiceBinding
        || controller.activeThread?.source === 'subagent'
        || isThreadWorking
        || controller.commandPending
    const handlePrepareCanonicalVoice = useCallback((executionConfiguration: AssistantVoiceExecutionConfiguration) => {
        if (canonicalVoiceDisabled || (voice.status !== 'idle' && voice.status !== 'error')) return
        voiceExecutionConfigurationRef.current = executionConfiguration
        actions.warmSelectedSessionConnection(executionConfiguration)
    }, [actions, canonicalVoiceDisabled, voice.status])
    const handleStartCanonicalVoice = useCallback((executionConfiguration?: AssistantVoiceExecutionConfiguration) => {
        if (canonicalVoiceDisabled || (voice.status !== 'idle' && voice.status !== 'error')) return
        const selectedConfiguration = executionConfiguration || voiceExecutionConfigurationRef.current
        if (!selectedConfiguration) return
        voiceExecutionConfigurationRef.current = selectedConfiguration
        void voice.start({ ...voicePreferences, executionConfiguration: selectedConfiguration })
    }, [canonicalVoiceDisabled, voice.start, voice.status, voicePreferences])

    const acceptNewChatDraft = selectedSessionUsesNewChatSurface && Boolean(activeThreadId)
        && !controller.commandError && !newChatHandoffActive && !controller.commandPending
    useEffect(() => {
        if (newChatHandoffActive) return
        const pending = pendingVoiceStartRef.current
        pendingVoiceStartRef.current = null
        if (pending && acceptNewChatDraft && assistantStore.getState().snapshot.selectedSessionId === selectedSessionId) {
            handleStartCanonicalVoice(pending)
        }
    }, [acceptNewChatDraft, handleStartCanonicalVoice, newChatHandoffActive, selectedSessionId])

    const [chatCallId, setChatCallId] = useState<string | null>(null)
    const needsResponse = hasPendingControlApproval || effectivePendingApprovals.length > 0 || effectivePendingUserInputs.length > 0
    const canFocusVoice = Boolean(voice.callId && voiceVisible && !needsResponse)
    const voiceFocused = canFocusVoice && chatCallId !== voice.callId
    const toggleVoiceView = useCallback(() => {
        setChatCallId(current => current === voice.callId ? null : voice.callId)
    }, [voice.callId])
    // Keep the editor mounted across navigation between the transcript and live view.
    // Meter frames only belong to the strand, never the model picker or text editor.
    const callRef = useRef(voice)
    callRef.current = voice
    const retryRef = useRef(handleStartCanonicalVoice)
    retryRef.current = handleStartCanonicalVoice
    const voiceDock = useMemo(() => voiceVisible ? {
        callId: voice.callId, status: voice.status, microphoneMuted: voice.microphoneMuted, speakerMuted: voice.speakerMuted, error: voice.error,
        stop: () => callRef.current.stop(),
        retry: () => retryRef.current(),
        toggleSpeaker: () => callRef.current.toggleSpeaker(),
        toggleMicrophone: () => callRef.current.toggleMicrophone(),
        sendMessage: (input: Parameters<typeof voice.sendMessage>[0]) => callRef.current.sendMessage(input)
    } : null, [voiceVisible, voice.callId, voice.status, voice.microphoneMuted, voice.speakerMuted, voice.error])
    const titleBarContent = useMemo(() => !composerIsCentered ? (
        <AssistantConversationHeader
            voiceFocused={voiceFocused}
            onToggleTranscript={canFocusVoice ? toggleVoiceView : undefined}
            displayMode={settings.assistantChatDisplayMode}
            rightPanelOpen={props.rightPanelOpen}
            rightPanelMode={props.rightPanelMode}
            showRightSidebarToggle={props.showRightSidebarToggle}
            latestProjectLabel={latestProjectLabel}
            selectedSessionTitle={selectedSessionTitle}
            titleGenerating={controller.selectedSession?.titleGenerating === true}
            settled={chatSettled}
            pinned={chatPinned}
            settlementDisabled={settlementDisabled}
            onTogglePinned={handleToggleChatPinned}
            onToggleSettlement={handleToggleChatSettlement}
            onRegenerateTitle={handleRegenerateChatTitle}
            canonicalThreadId={controller.activeThread?.providerThreadId || controller.activeThread?.id || null}
            canonicalPresence={settings.assistantShowStatusDetails || settings.assistantShowDiagnostics ? controller.activeThread?.canonicalPresence : null}
            mobileVoice={controller.activeThread?.mobileVoice}
            showPresenceBadge={settings.assistantShowStatusDetails}
            showDiagnostics={settings.assistantShowDiagnostics}
            activeThreadIsSubagent={activeThreadHasAgentOrigin}
            activeThreadLabel={activeThreadLabel}
            selectedProjectTooltip={selectedProjectTooltip}
            selectedProjectPath={displayProjectPath || null}
            projectDirectoryLocked={projectDirectoryLocked}
            actionsDisabled={Boolean(headerActionPending) || controller.commandPending}
            onCreateThread={handleCreateThread}
            onRenameChat={handleOpenRenameChat}
            onCreateProjectChat={handleCreateHeaderProjectChat}
            onChooseProject={handleChooseHeaderProject}
            onArchiveChat={handleArchiveChat}
            onDeleteChat={handleOpenDeleteChat}
            onStopActiveTurn={handleStopActiveTurnRecovery}
            onToggleRightSidebar={handleToggleDetailsPanel}
            onShowToast={props.onShowToast}
        />
    ) : null, [
        activeThreadHasAgentOrigin,
        activeThreadLabel,
        canFocusVoice, voiceFocused, toggleVoiceView,
        composerIsCentered,
        chatSettled,
        chatPinned,
        settlementDisabled,
        handleToggleChatPinned,
        handleToggleChatSettlement,
        handleRegenerateChatTitle,
        controller.activeThread?.canonicalPresence,
        controller.activeThread?.mobileVoice,
        controller.activeThread?.id,
        controller.activeThread?.providerThreadId,
        controller.commandPending,
        controller.selectedSession?.titleGenerating,
        displayProjectPath,
        handleArchiveChat,
        handleChooseHeaderProject,
        handleCreateHeaderProjectChat,
        handleCreateThread,
        handleOpenDeleteChat,
        handleOpenRenameChat,
        handleStopActiveTurnRecovery,
        handleToggleDetailsPanel,
        headerActionPending,
        latestProjectLabel,
        projectDirectoryLocked,
        props.onShowToast,
        props.rightPanelMode,
        props.rightPanelOpen,
        props.showRightSidebarToggle,
        selectedProjectTooltip,
        selectedSessionTitle,
        settings.assistantChatDisplayMode,
        settings.assistantShowDiagnostics,
        settings.assistantShowStatusDetails
    ])
    usePublishAssistantTitleBarContent(titleBarContent)

    const effectiveInteractionMode = activeComposerConfiguration.interactionMode

    return (
        <section
            className="assistant-conversation-pane relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
            data-assistant-chat-display={settings.assistantChatDisplayMode}
        >
            {voice.handoff ? <VoiceHandoffDialog
                currentTitle={voice.handoff.previous.launch?.title || 'another chat'}
                nextTitle={voice.handoff.launch.title}
                onReturn={voice.returnToCall} onSwitch={voice.confirmHandoff} onCancel={voice.cancelHandoff}
            /> : null}
            <div className={cn(
                'flex min-h-0 flex-1 flex-col transition-[filter,opacity] duration-200',
                showChatOnboardingOverlay && 'pointer-events-none select-none blur-[2px] opacity-55'
            )}>
                <div className={cn(
                    'relative flex min-h-0 flex-1 flex-col',
                    composerIsCentered && 'justify-center'
                )}>
                    {controller.selectedSession?.forkOrigin ? <AssistantForkOriginNote origin={controller.selectedSession.forkOrigin} /> : null}
                    {connectionRecovery.showBanner && connectionRecovery.issue ? (
                        <AssistantConnectionRecoveryBanner
                            issue={connectionRecovery.issue}
                            reconnectPending={connectionRecovery.reconnectPending}
                            reconnectAttempt={connectionRecovery.reconnectAttempt}
                            reconnectMaxAttempts={connectionRecovery.reconnectMaxAttempts}
                            reconnectExhausted={connectionRecovery.reconnectExhausted}
                            onReconnect={handleReconnectAssistant}
                        />
                    ) : null}
                    {!composerIsCentered ? (
                        <AssistantConversationTimelinePane
                            threadId={controller.activeThread?.id}
                            loading={controller.loading}
                            timelineContentRef={timelineContentRef}
                            timelineScrollRef={timelineScrollRef}
                            messages={displayedTimelineMessages}
                            activities={controller.activityFeed}
                            proposedPlans={controller.activeThread?.proposedPlans || []}
                            userInputs={controller.activeThread?.pendingUserInputs || []}
                            sessionMode={selectedSessionMode}
                            latestProjectLabel={latestProjectLabel}
                            projectTitle={displayProjectPath || null}
                            assistantMessageFilePath={assistantMessageFilePath}
                            windowKey={`${controller.selectedSession?.id || 'no-session'}:${controller.activeThread?.id || 'no-thread'}`}
                            isWorking={timelinePresentationIsWorking}
                            waitingForCompaction={selectedCompacting && queuedComposerMessageCount > 0}
                            activeStatusLabel={activeStatusLabel}
                            isConnecting={isThreadConnecting && !voiceVisible}
                            behindVoice={voiceFocused}
                            suppressEmptyProjectBadge={voiceVisible}
                            activeWorkStartedAt={effectiveLatestTurnStartedAt}
                            latestAssistantMessageId={controller.activeThread?.latestTurn?.assistantMessageId || null}
                            latestTurnStartedAt={effectiveLatestTurnStartedAt}
                            turnUsageById={turnUsageById}
                            deletingMessageId={props.deletingMessageId}
                            focusMessageId={props.focusMessageId}
                            followLatestRequestKey={pendingMessages.followRequestKey || (optimisticBoundaryBelongsToThread && optimisticPromptBoundary ? `${optimisticPromptBoundary.sessionId}:${optimisticPromptBoundary.startedAt}` : null)}
                            loadingChats={isLoadingSelectedChat}
                            selectionHydrating={controller.selectionHydrating}
                            coldStart={initialHistoryRef.current.cold}
                            assistantTextStreamingMode={settings.assistantTextStreamingMode}
                            assistantToolOutputDefaultMode={settings.assistantToolOutputDefaultMode}
                            assistantChatDisplayMode={settings.assistantChatDisplayMode}
                            bottomComposerOverlayActive={bottomComposerOverlayActive}
                            contentInsetEndAdjustment={Math.max(
                                effectiveComposerInsetEnd,
                                voiceVisible ? VOICE_TIMELINE_RESERVE_PX : 0
                            )}
                            scrollButtonBottomOverride={voiceVisible ? Math.max(VOICE_SCROLL_BUTTON_BOTTOM_PX, effectiveComposerInsetEnd) : undefined}
                            hasOlder={controller.history?.pageInfo.hasOlder || false}
                            hasNewer={controller.history?.pageInfo.hasNewer || false}
                            loadingOlder={controller.history?.loadingOlder || false}
                            loadingNewer={controller.history?.loadingNewer || false}
                            loadOlderError={controller.history?.loadOlderError || null}
                            loadNewerError={controller.history?.loadNewerError || null}
                            onLoadOlder={handleLoadOlderHistory}
                            onLoadNewer={handleLoadNewerHistory}
                            showScrollToBottom={showScrollToBottom}
                            scrollToBottomLabel={latestNavigation.label}
                            scrollToBottomPending={latestNavigation.pending}
                            elevateScrollToBottom={bottomComposerOverlayActive}
                            onScrollTimeline={handleTimelineScrollEvent}
                            onScrollToBottom={handleScrollToBottomClick}
                            onRequestDeleteUserMessage={props.onRequestDeleteUserMessage}
                            onImplementProposedPlan={handleImplementProposedPlan}
                            onShowPlanPanel={undefined}
                            onOpenAssistantLink={props.onOpenAssistantLink}
                            onLinkNotice={props.onShowToast}
                            onOpenEditedFile={props.onOpenEditedFile}
                            onViewDiff={props.onViewDiff}
                        />
                    ) : null}
                    {voiceFocused && <AssistantCanonicalVoiceStage voice={voice} preferences={voicePreferences} inset={effectiveComposerInsetEnd}/>}
                    <VoiceDockContext.Provider value={voiceDock}>
                    <AssistantConversationComposerPane
                        paneRef={composerPaneRef}
                        placement={composerIsCentered ? 'center' : 'bottom'}
                        newChatPrompt={emptyComposerPrompt}
                        pendingPlaygroundLabRequest={null}
                        pendingApprovals={effectivePendingApprovals}
                        pendingControlActions={pendingControlActions}
                        pendingControlGrants={pendingControlGrants}
                        controlTargets={controlState?.targets || []}
                        pendingUserInputs={effectivePendingUserInputs}
                        userInputResponding={Boolean(
                            respondingUserInputRequestId
                            && effectivePendingUserInputs.some((input) => input.requestId === respondingUserInputRequestId)
                        )}
                        commandPending={!newChatHandoffActive && controller.commandPending}
                        creatingChat={newChatHandoffActive}
                        acceptNewChatDraft={acceptNewChatDraft}
                        sending={sendingComposerPrompt}
                        thinking={composerTurnActive}
                        queuedMessageCount={queuedComposerMessageCount}
                        queuedMessages={queuedComposerMessageItems.filter(entry => entry.status !== 'sending')}
                        onForceQueuedMessage={handleForceQueuedMessage}
                        onDeleteQueuedMessage={handleDeleteQueuedMessage}
                        onMoveQueuedMessage={handleMoveQueuedMessage}
                        selectedSessionId={activeComposerSessionId}
                        configurationThreadId={newChatHandoffActive ? null : activeThreadId}
                        chatMemory={activeComposerSessionId && controller.activeThread && controller.activeThread.source !== 'subagent'
                            && window.devscope.assistant.updateChatMemory ? {
                                sessionId: activeComposerSessionId, threadId: controller.activeThread.id,
                                memoryUse: controller.activeThread.memoryUse, memoryContribute: controller.activeThread.memoryContribute
                            } : undefined}
                        configurationLoading={configurationLoading}
                        questionThread={controller.activeThread}
                        useSettingsDefaults={(selectedSessionIsDraft && !voiceVisible) || newChatHandoffActive}
                        resetComposerStateToken={resetComposerStateToken}
                        selectedSessionMode={selectedSessionMode}
                        assistantAvailable={controller.available}
                        assistantConnected={composerConnectionPresentation.connected}
                        selectedProjectId={displayProjectId}
                        selectedProjectPath={displayProjectPath || null}
                        selectedProjectName={displayProjectName}
                        projectIconSourcePath={projectIconSourcePath}
                        projectRoots={composerProjectRoots}
                        projectChoices={composerIsCentered ? newChatProjectChoices : undefined}
                        projectContextUnavailableReason={projectContextUnavailableReason}
                        onProjectContextUnavailable={handleProjectContextUnavailable}
                        onSelectProject={composerIsCentered ? handleSelectNewChatProject : undefined}
                        onCreateProject={composerIsCentered ? handleCreateNewChatProject : undefined}
                        availableModels={availableModels}
                        activeModel={activeComposerConfiguration.activeModel}
                        activeEffort={activeComposerConfiguration.activeEffort}
                        activeFastModeEnabled={promotingDraft && !controller.activeThread?.codexServiceTier && !controller.activeThread?.latestTurn
                            ? undefined : activeComposerConfiguration.activeFastModeEnabled}
                        modelsLoading={controller.modelsLoading}
                        latestTurnUsage={newChatHandoffActive ? null : composerContextUsage}
                        runtimeMode={activeComposerConfiguration.runtimeMode}
                        interactionMode={effectiveInteractionMode}
                        activeProfile={activeComposerConfiguration.activeProfile}
                        zyraProfile={newChatHandoffActive ? settings.assistantProductProfile : activeZyraProfile}
                        onZyraProfileChange={setActiveZyraProfile}
                        activeStatusLabel={activeStatusLabel}
                        workStartedAt={workStartedAt}
                        showWorkStatus={!newChatHandoffActive && !voiceVisible && (isThreadWorking || submittingHere || threadCompacting || selectedCompacting || isThreadConnecting
                            || hasPendingControlApproval || effectivePendingApprovals.length > 0 || effectivePendingUserInputs.some(request => request.mode !== 'async')
                            || Boolean(stoppingSessions[activeComposerSessionId || '']))}
                        isConnecting={composerConnectionPresentation.connecting}
                        reconnectPending={composerConnectionPresentation.reconnectPending}
                        onOverflowWheel={handleComposerOverflowWheel}
                        modelProgressTurnId={controller.activeThread?.latestTurn?.state === 'running' ? controller.activeThread.latestTurn.id : null}
                        modelRequestProgress={controller.activeThread?.latestTurn?.state === 'running'
                            && controller.activeThread.modelRequestProgress?.turnId === controller.activeThread.latestTurn.id
                            && !controller.activeThread.latestTurn.runtimeRecoveryPending
                            ? controller.activeThread.modelRequestProgress : null}
                        onPingModel={async (requestId) => {
                            const sessionId = controller.selectedSession?.id
                            const turnId = controller.activeThread?.latestTurn?.id
                            const ping = window.devscope.assistant.pingModel
                            if (!sessionId || !turnId || !ping) throw new Error('Ping is unavailable. Reconnect to an updated agent.')
                            const result = await ping({ sessionId, turnId, requestId })
                            if (!result.success) throw new Error(result.error || 'Could not ping the model.')
                        }}
                        onStop={async () => { await handleStopTurn() }}
                        isStopping={Boolean(stoppingSessions[activeComposerSessionId || ''])}
                        canContinue={!newChatHandoffActive && !isThreadWorking && !threadCompacting && controller.activeThread?.latestTurn?.state === 'interrupted'}
                        queueHeld={queueHeld}
                        onHoldQueue={() => handleHoldQueue()}
                        onResumeQueue={() => handleResumeQueue()}
                        onUpdateQueuedMessage={handleUpdateQueuedMessage}
                        onReconnect={handleReconnectAssistant}
                        onPrepareRealtimeVoice={newChatHandoffActive ? undefined : handlePrepareCanonicalVoice}
                        onStartRealtimeVoice={newChatHandoffActive
                            ? configuration => { pendingVoiceStartRef.current = configuration }
                            : handleStartCanonicalVoice}
                        realtimeVoiceDisabled={!newChatHandoffActive && canonicalVoiceDisabled}
                        onBlockedSend={(message) => props.onShowToast?.(message, 'info')}
                        onAttachmentShelfBoundsChange={handleAttachmentShelfBoundsChange}
                        onDraftStarted={newChatHandoffActive ? undefined : actions.warmDraftConnection}
                        sendPrompt={newChatHandoffActive ? async () => false : handleSendPrompt}
                        respondApproval={handleRespondApproval}
                        respondUserInput={handleRespondUserInput}
                        onDismissUserInput={handleDismissUserInput}
                        setPlaygroundTerminalAccess={props.onPlaygroundTerminalAccessChange}
                        setPlaygroundTerminalAccessRequestMuted={props.onPlaygroundTerminalAccessRequestMutedChange}
                        approvePendingPlaygroundLabRequest={handleApprovePendingPlaygroundLabRequest}
                        declinePendingPlaygroundLabRequest={handleDeclinePendingPlaygroundLabRequest}
                    />
                    </VoiceDockContext.Provider>
                </div>
            </div>
            {showPlaygroundRootOnboarding ? (
                <AssistantChatOnboardingOverlay
                    mode="playground-root"
                    busy={controller.commandPending}
                    onChoosePlaygroundRoot={props.onChoosePlaygroundRoot}
                />
            ) : null}
            {showWorkProjectOnboarding ? (
                <AssistantChatOnboardingOverlay
                    mode="work-project"
                    busy={controller.commandPending}
                    hasSession={Boolean(controller.selectedSession)}
                    onChooseProject={handleChooseProjectForWorkChat}
                    playgroundRootConfigured={!props.playgroundRootMissing}
                    onChoosePlaygroundRoot={props.onChoosePlaygroundRoot}
                    onStartDetachedPlaygroundChat={props.onStartDetachedPlaygroundChat}
                />
            ) : null}
            {showPlaygroundDetachedOnboarding ? (
                <AssistantChatOnboardingOverlay
                    mode="playground-chat"
                    busy={controller.commandPending}
                    onStartDetachedPlaygroundChat={props.onStartDetachedPlaygroundChat}
                />
            ) : null}
            <RenameSessionModal
                renameTarget={renameTarget}
                renameDraft={renameDraft}
                saving={headerActionPending === 'rename'}
                onChangeDraft={setRenameDraft}
                onClose={handleCloseRenameChat}
                onSubmit={() => void handleSubmitRenameChat()}
            />
            <SessionDeleteModal
                sessionToDelete={sessionToDelete}
                deleting={headerActionPending === 'delete'}
                onConfirm={() => void handleConfirmDeleteChat()}
                onCancel={handleCancelDeleteChat}
            />
            <div className="pointer-events-none absolute inset-x-0 bottom-24 z-30 flex justify-center px-4">
                <div
                    className={cn(
                        'inline-flex items-center gap-2 rounded-full border border-white/10 bg-sparkle-card/95 px-3 py-2 text-[12px] font-medium text-sparkle-text-secondary shadow-[0_16px_40px_rgba(0,0,0,0.28)] backdrop-blur-xl transition-all duration-200',
                        implementationToastVisible ? 'translate-y-0 opacity-100' : 'translate-y-2 opacity-0'
                    )}
                >
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-300/80" />
                    <span>Moving to implementation. Switching from Plan to Chat.</span>
                </div>
            </div>
        </section>
    )
}
