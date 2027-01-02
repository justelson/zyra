import log from 'electron-log'
import type {
    AssistantApprovalResponseInput,
    AssistantApprovePendingPlaygroundLabRequestInput,
    AssistantAssociateProjectFolderInput,
    AssistantAttachSessionToPlaygroundLabInput,
    AssistantClearLogsInput,
    AssistantConnectOptions,
    AssistantCreatePlaygroundLabInput,
    AssistantCreateProjectInput,
    AssistantCreateSessionInput,
    AssistantDeclinePendingPlaygroundLabRequestInput,
    AssistantDeletePlaygroundLabInput,
    AssistantDeleteMessageInput,
    AssistantDismissProjectCandidateInput,
    AssistantGetHistoryPageInput,
    AssistantGetHistoryAroundMessageInput,
    AssistantHydrateHistoryBodyInput,
    AssistantGetReviewIndexInput,
    AssistantGetSessionTurnUsageInput,
    AssistantGetTurnDetailInput,
    AssistantIngestRealtimeVoiceEventInput,
    AssistantCreatePluginChatInput,
    AssistantPluginDownloadInput,
    AssistantStartPluginDownloadInput,
    AssistantInspectLocalPluginInput,
    AssistantInstallInspectedPluginInput,
    AssistantPersistClipboardImageInput,
    AssistantRedeemAccountResetInput,
    AssistantResolveClipboardAttachmentInput,
    AssistantRemoveProjectFolderInput,
    AssistantRefreshChatPluginScopeInput,
    AssistantRollbackPluginInput,
    AssistantSearchChatsInput,
    AssistantSearchTurnsInput,
    AssistantSendPromptOptions,
    AssistantSendRealtimeVoiceMessageInput,
    AssistantSelectThreadInput,
    AssistantSkillSourceSettings,
    AssistantStartRealtimeVoiceInput,
    AssistantSetPlaygroundRootInput,
    AssistantSetPluginSetInput,
    AssistantSetPluginStateInput,
    AssistantSetPluginAppViewSettingsInput,
    AssistantReadPluginAppViewInput,
    AssistantCallPluginAppViewToolInput,
    AssistantSetSessionProjectInput,
    AssistantUpdateChatMemoryInput,
    AssistantUpdateSessionConfigurationInput,
    AssistantTranscribeVoiceInput,
    AssistantSaveVoiceHistoryInput,
    AssistantDictationFinal,
    AssistantUpdateProjectInput,
    AssistantUserInputResponseInput,
    FleetOperationInput
} from '../../../shared/assistant/contracts'
import { getAssistantService } from '../../assistant'
import { reportDesktopThreadView } from '../../assistant/thread-view-window'
import { hasActiveBrowserAssistantClient } from '../../assistant/browser-client-lease'
import { persistAssistantClipboardImage, resolveAssistantClipboardAttachment } from '../../assistant/clipboard-attachments'
import { getCodexVoiceTranscriptionState } from '../../assistant/codex-voice-transcription'
import { VoiceTranscriptionJobs } from '../../assistant/voice-transcription-jobs'
import { createChatGptDictationOffer } from '../../assistant/codex-realtime-voice'
import { chatGptVoiceAccess } from '../../assistant/voice/chatgpt-voice-access'
import { deleteVoiceHistory, getFailedVoiceRecording, listVoiceHistory, saveCompletedDictation, saveFailedDictation, saveVoiceHistory, transcribeVoiceAndSave } from '../../assistant/voice-history'

async function withAssistantResult<T>(work: () => Promise<T> | T): Promise<T | { success: false; error: string }> {
    try {
        return await work()
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Assistant request failed.'
        log.error('Assistant IPC failed:', error)
        return { success: false as const, error: message }
    }
}

function withDesktopAssistantSelectionLease<T>(work: () => Promise<T> | T) {
    if (hasActiveBrowserAssistantClient()) {
        return Promise.resolve({
            success: false as const,
            error: 'The browser app is currently controlling Assistant chat selection.'
        })
    }
    return withAssistantResult(work)
}

export function handleAssistantSubscribe(event: Electron.IpcMainInvokeEvent) {
    log.info('IPC: assistant:subscribe', { senderId: event.sender.id })
    return withAssistantResult(() => getAssistantService().subscribe(event.sender.id))
}

export function handleAssistantUnsubscribe(event: Electron.IpcMainInvokeEvent) {
    log.info('IPC: assistant:unsubscribe', { senderId: event.sender.id })
    return withAssistantResult(() => getAssistantService().unsubscribe(event.sender.id))
}

export function handleAssistantSubscribeRealtimeVoice(event: Electron.IpcMainInvokeEvent) {
    return withAssistantResult(() => getAssistantService().subscribeRealtimeVoice(event.sender.id))
}

export function handleAssistantUnsubscribeRealtimeVoice(event: Electron.IpcMainInvokeEvent) {
    return withAssistantResult(() => getAssistantService().unsubscribeRealtimeVoice(event.sender.id))
}

export async function handleAssistantBootstrap() {
    return getAssistantService().getBootstrap()
}

export function handleAssistantPermissionCommands(_event: Electron.IpcMainInvokeEvent, threadId: string, forgetId?: string) {
    return getAssistantService().permissionCommands(threadId, forgetId)
}

export function handleAssistantSelectedConfigurationSequence(_event: Electron.IpcMainInvokeEvent, sessionId: string, threadId: string) {
    return getAssistantService().selectedConfigurationSequence(sessionId, threadId)
}

export async function handleAssistantGetSnapshot() {
    return getAssistantService().getSnapshot()
}

export function handleAssistantListVisualizations(_event: Electron.IpcMainInvokeEvent, input: import('../../../shared/visualization-resources').ListVisualizationsInput) {
    return withAssistantResult(() => getAssistantService().listVisualizations(input))
}

export function handleAssistantReviseVisualization(_event: Electron.IpcMainInvokeEvent, input: import('../../../shared/visualization-resources').ReviseVisualizationInput) {
    return withAssistantResult(() => getAssistantService().reviseVisualization(input))
}

export function handleAssistantGetVisualization(_event: Electron.IpcMainInvokeEvent, input: import('../../../shared/visualization-resources').GetVisualizationInput) {
    return withAssistantResult(() => getAssistantService().getVisualization(input))
}

export async function handleAssistantGetStatus() {
    return getAssistantService().getStatus()
}

export function handleAssistantGetFleetSnapshot(_event: Electron.IpcMainInvokeEvent, threadId: string) {
    return withAssistantResult(() => getAssistantService().getFleetSnapshot(threadId))
}

export function handleAssistantAgentAction(_event: Electron.IpcMainInvokeEvent, input: FleetOperationInput) {
    return withAssistantResult(() => getAssistantService().runFleetOperation('agents', input))
}

export function handleAssistantWorkflowAction(_event: Electron.IpcMainInvokeEvent, input: FleetOperationInput) {
    return withAssistantResult(() => getAssistantService().runFleetOperation('workflows', input))
}

export function handleAssistantGetAccountOverview(_event: Electron.IpcMainInvokeEvent, forceRefresh?: boolean, accountId?: string) {
    return withAssistantResult(() => getAssistantService().getAccountOverview(Boolean(forceRefresh), accountId))
}

export function handleAssistantRedeemAccountReset(_event: Electron.IpcMainInvokeEvent, input: AssistantRedeemAccountResetInput) {
    return withAssistantResult(() => getAssistantService().redeemAccountReset(input))
}

export function handleAssistantGetUsageSummary(_event: Electron.IpcMainInvokeEvent, input?: import('../../../shared/assistant/usage-summary').UsageSummaryInput) {
    return withAssistantResult(() => getAssistantService().getUsageSummary(input))
}

export function handleAssistantGetSessionTurnUsage(_event: Electron.IpcMainInvokeEvent, input?: AssistantGetSessionTurnUsageInput) {
    log.info('IPC: assistant:getSessionTurnUsage', { sessionId: input?.sessionId })
    return withAssistantResult(() => getAssistantService().getSessionTurnUsage(input, { includeMemorySources: true }))
}

export function handleAssistantListModels(_event: Electron.IpcMainInvokeEvent, forceRefresh?: boolean) {
    log.info('IPC: assistant:listModels', { forceRefresh: Boolean(forceRefresh) })
    return withAssistantResult(() => getAssistantService().listModels(Boolean(forceRefresh)))
}

export function handleAssistantListProjects() {
    return withAssistantResult(() => getAssistantService().listProjects())
}

export function handleAssistantGetPluginCatalog() {
    return withAssistantResult(() => getAssistantService().getPluginCatalog())
}

export function handleAssistantGetPluginMcpConnections(_event: Electron.IpcMainInvokeEvent, pluginId: string) {
    return withAssistantResult(() => getAssistantService().getPluginMcpConnections(pluginId))
}

export function handleAssistantConnectPluginMcp(_event: Electron.IpcMainInvokeEvent, pluginId: string, serverName: string) {
    return withAssistantResult(() => getAssistantService().connectPluginMcp(pluginId, serverName))
}

export function handleAssistantDisconnectPluginMcp(_event: Electron.IpcMainInvokeEvent, pluginId: string, serverName: string) {
    return withAssistantResult(() => getAssistantService().disconnectPluginMcp(pluginId, serverName))
}

const pluginDownloadOwners = new WeakSet<Electron.WebContents>()

export function handleAssistantStartPluginDownload(event: Electron.IpcMainInvokeEvent, input: AssistantStartPluginDownloadInput) {
    const service = getAssistantService()
    const ownerId = event.sender.id
    if (!pluginDownloadOwners.has(event.sender)) {
        pluginDownloadOwners.add(event.sender)
        event.sender.once('destroyed', () => { void service.cancelPluginDownloadsForOwner(ownerId).catch(() => undefined) })
    }
    return withAssistantResult(() => service.startPluginDownload(input?.name, ownerId))
}

export function handleAssistantGetPluginDownload(event: Electron.IpcMainInvokeEvent, input: AssistantPluginDownloadInput) {
    return withAssistantResult(() => getAssistantService().getPluginDownload(input?.id, event.sender.id))
}

export function handleAssistantCancelPluginDownload(event: Electron.IpcMainInvokeEvent, input: AssistantPluginDownloadInput) {
    return withAssistantResult(() => getAssistantService().cancelPluginDownload(input?.id, event.sender.id))
}

export function handleAssistantCreatePluginChat(_event: Electron.IpcMainInvokeEvent, input: AssistantCreatePluginChatInput) {
    return withDesktopAssistantSelectionLease(() => getAssistantService().createPluginChat(input))
}

export function handleAssistantInspectLocalPlugin(
    event: Electron.IpcMainInvokeEvent,
    input: AssistantInspectLocalPluginInput
) {
    return withAssistantResult(() => getAssistantService().inspectLocalPlugin(input, event.sender.id))
}

export function handleAssistantInstallInspectedPlugin(
    event: Electron.IpcMainInvokeEvent,
    input: AssistantInstallInspectedPluginInput
) {
    return withAssistantResult(() => getAssistantService().installInspectedPlugin(input, event.sender.id))
}

export function handleAssistantSetPluginSet(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantSetPluginSetInput
) {
    return withAssistantResult(() => getAssistantService().setPluginSet(input))
}

export function handleAssistantRefreshChatPluginScope(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantRefreshChatPluginScopeInput
) {
    return withAssistantResult(() => getAssistantService().refreshChatPluginScope(input))
}

export function handleAssistantSetPluginState(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantSetPluginStateInput
) {
    return withAssistantResult(() => getAssistantService().setPluginState(input.pluginId, input.state, input.expectedCatalogRevision))
}

export function handleAssistantSetPluginAppViewSettings(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantSetPluginAppViewSettingsInput
) {
    return withAssistantResult(() => getAssistantService().setPluginAppViewSettings(input))
}

export function handleAssistantReadPluginAppView(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantReadPluginAppViewInput
) {
    return withAssistantResult(() => getAssistantService().readPluginAppView(input))
}

export function handleAssistantCallPluginAppViewTool(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantCallPluginAppViewToolInput
) {
    return withAssistantResult(() => getAssistantService().callPluginAppViewTool(input))
}

export function handleAssistantRollbackPlugin(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantRollbackPluginInput
) {
    return withAssistantResult(() => getAssistantService().rollbackPlugin(input.pluginId, input.releaseId, input.confirmed, input.expectedCatalogRevision))
}

export function handleAssistantCreateProject(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantCreateProjectInput,
    candidateId?: string
) {
    return withAssistantResult(() => getAssistantService().createProject(input, candidateId))
}

export function handleAssistantAssociateProjectFolder(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantAssociateProjectFolderInput
) {
    return withAssistantResult(() => getAssistantService().associateProjectFolder(input))
}

export function handleAssistantRemoveProjectFolder(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantRemoveProjectFolderInput
) {
    return withAssistantResult(() => getAssistantService().removeProjectFolder(input))
}

export function handleAssistantUpdateProject(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantUpdateProjectInput
) {
    return withAssistantResult(() => getAssistantService().updateProject(input))
}

export function handleAssistantDismissProjectCandidate(
    _event: Electron.IpcMainInvokeEvent,
    input: AssistantDismissProjectCandidateInput
) {
    return withAssistantResult(() => getAssistantService().dismissProjectCandidate(input))
}

export function handleAssistantListPromptResources(
    _event: Electron.IpcMainInvokeEvent,
    projectPath?: string | null,
    forceRefresh = false
) {
    return withAssistantResult(() => getAssistantService().listPromptResources(projectPath, forceRefresh === true))
}

export function handleAssistantGetSkillSourceOverview(
    _event: Electron.IpcMainInvokeEvent,
    projectPath?: string | null
) {
    return withAssistantResult(() => getAssistantService().getSkillSourceOverview(projectPath))
}

export function handleAssistantUpdateSkillSourceSettings(
    _event: Electron.IpcMainInvokeEvent,
    settings: AssistantSkillSourceSettings,
    projectPath?: string | null
) {
    return withAssistantResult(() => getAssistantService().updateSkillSourceSettings(settings, projectPath))
}

export function handleAssistantConnect(_event: Electron.IpcMainInvokeEvent, options?: AssistantConnectOptions) {
    log.info('IPC: assistant:connect', { options })
    return withDesktopAssistantSelectionLease(() => getAssistantService().connect(options))
}

export function handleAssistantDisconnect(_event: Electron.IpcMainInvokeEvent, sessionId?: string) {
    log.info('IPC: assistant:disconnect', { sessionId })
    return withDesktopAssistantSelectionLease(() => getAssistantService().disconnect(sessionId))
}

export function handleAssistantCreateSession(_event: Electron.IpcMainInvokeEvent, input?: AssistantCreateSessionInput) {
    log.info('IPC: assistant:createSession', { input })
    return withDesktopAssistantSelectionLease(() => getAssistantService().createSession(input))
}

export function handleAssistantSelectSession(_event: Electron.IpcMainInvokeEvent, sessionId: string, knownSequence?: number) {
    log.info('IPC: assistant:selectSession', { sessionId })
    return withDesktopAssistantSelectionLease(() => getAssistantService().selectSession(sessionId, knownSequence))
}

export function handleAssistantSelectThread(_event: Electron.IpcMainInvokeEvent, input: AssistantSelectThreadInput, knownSequence?: number) {
    log.info('IPC: assistant:selectThread', { sessionId: input?.sessionId, threadId: input?.threadId })
    return withDesktopAssistantSelectionLease(() => getAssistantService().selectThread(input.sessionId, input.threadId, knownSequence))
}

export function handleAssistantSetThreadView(event: Electron.IpcMainInvokeEvent, input: import('../../../shared/assistant/contracts').AssistantThreadViewInput) {
    return withAssistantResult(() => reportDesktopThreadView(event.sender, input, (id, report) => getAssistantService().setThreadView(id, report)))
}

export function handleAssistantGetThreadDetailBootstrap(_event: Electron.IpcMainInvokeEvent, threadId: string) {
    log.info('IPC: assistant:getThreadDetailBootstrap', { threadId })
    return withAssistantResult(() => getAssistantService().getThreadDetailBootstrap(threadId))
}

export function handleAssistantGetHistoryPage(_event: Electron.IpcMainInvokeEvent, input: AssistantGetHistoryPageInput) {
    log.info('IPC: assistant:getHistoryPage', { threadId: input?.threadId, hasCursor: Boolean(input?.before) })
    return withAssistantResult(() => getAssistantService().getHistoryPage(input))
}

export function handleAssistantGetHistoryAroundMessage(_event: Electron.IpcMainInvokeEvent, input: AssistantGetHistoryAroundMessageInput) {
    log.info('IPC: assistant:getHistoryAroundMessage', { threadId: input?.threadId, messageId: input?.messageId })
    return withAssistantResult(() => getAssistantService().getHistoryAroundMessage(input.threadId, input.messageId, input.turnLimit))
}

export function handleAssistantHydrateHistoryBody(_event: Electron.IpcMainInvokeEvent, input: AssistantHydrateHistoryBodyInput) {
    log.info('IPC: assistant:hydrateHistoryBody', { activityId: input?.activityId })
    return withAssistantResult(() => getAssistantService().hydrateHistoryBody(input))
}

export function handleAssistantGetReviewIndex(_event: Electron.IpcMainInvokeEvent, input: AssistantGetReviewIndexInput) {
    log.info('IPC: assistant:getReviewIndex', { threadId: input?.threadId })
    return withAssistantResult(() => getAssistantService().getReviewIndex(input.threadId))
}

export function handleAssistantGetTurnDetail(_event: Electron.IpcMainInvokeEvent, input: AssistantGetTurnDetailInput) {
    log.info('IPC: assistant:getTurnDetail', { threadId: input?.threadId, turnId: input?.turnId })
    return withAssistantResult(() => getAssistantService().getTurnDetail(input.threadId, input.turnId))
}

export function handleAssistantSearchChats(_event: Electron.IpcMainInvokeEvent, input: AssistantSearchChatsInput) {
    log.info('IPC: assistant:searchChats', { queryLength: input?.query?.length || 0, scope: input?.scope })
    return withAssistantResult(() => getAssistantService().searchChats(input))
}

export function handleAssistantSearchTurns(_event: Electron.IpcMainInvokeEvent, input: AssistantSearchTurnsInput) {
    log.info('IPC: assistant:searchTurns', { threadId: input?.threadId, queryLength: input?.query?.length || 0 })
    return withAssistantResult(() => getAssistantService().searchTurns(input.threadId, input.query, input.limit))
}

export function handleAssistantRenameSession(_event: Electron.IpcMainInvokeEvent, sessionId: string, title: string) {
    log.info('IPC: assistant:renameSession', { sessionId })
    return withAssistantResult(() => getAssistantService().renameSession(sessionId, title))
}

export function handleAssistantPredictNextPrompt(_event: Electron.IpcMainInvokeEvent, sessionId: string, threadId: string, turnId: string, feedback?: import('../../../shared/assistant/prediction-usage').PredictionFeedback) {
    return withAssistantResult(() => getAssistantService().predictNextPrompt(sessionId, threadId, turnId, feedback))
}

export function handleAssistantRegenerateSessionTitle(_event: Electron.IpcMainInvokeEvent, sessionId: string) {
    log.info('IPC: assistant:regenerateSessionTitle', { sessionId })
    return withAssistantResult(() => getAssistantService().regenerateSessionTitle(sessionId))
}

export function handleAssistantArchiveSession(_event: Electron.IpcMainInvokeEvent, sessionId: string, archived?: boolean) {
    log.info('IPC: assistant:archiveSession', { sessionId, archived: archived !== false })
    return withAssistantResult(() => getAssistantService().archiveSession(sessionId, archived))
}

export function handleAssistantSettleSession(_event: Electron.IpcMainInvokeEvent, sessionId: string, settled: boolean, migrateLegacy?: boolean) {
    return withAssistantResult(() => getAssistantService().setSessionSettled(sessionId, settled, migrateLegacy))
}

export function handleAssistantDeleteSession(_event: Electron.IpcMainInvokeEvent, sessionId: string) {
    log.info('IPC: assistant:deleteSession', { sessionId })
    return withAssistantResult(() => getAssistantService().deleteSession(sessionId))
}

export function handleAssistantDeleteMessage(_event: Electron.IpcMainInvokeEvent, input: AssistantDeleteMessageInput) {
    log.info('IPC: assistant:deleteMessage', { sessionId: input?.sessionId, messageId: input?.messageId })
    return withAssistantResult(() => getAssistantService().deleteMessage(input))
}

export function handleAssistantClearLogs(_event: Electron.IpcMainInvokeEvent, input?: AssistantClearLogsInput) {
    log.info('IPC: assistant:clearLogs', { sessionId: input?.sessionId })
    return withAssistantResult(() => getAssistantService().clearLogs(input))
}

export function handleAssistantUpdateChatMemory(_event: Electron.IpcMainInvokeEvent, input: AssistantUpdateChatMemoryInput) {
    return withAssistantResult(() => getAssistantService().updateChatMemory(input))
}

export function handleAssistantUpdateSessionConfiguration(_event: Electron.IpcMainInvokeEvent, input: AssistantUpdateSessionConfigurationInput) {
    return withAssistantResult(() => getAssistantService().updateSessionConfiguration(input))
}

export function handleAssistantSetSessionProject(
    _event: Electron.IpcMainInvokeEvent,
    sessionId: string,
    input: AssistantSetSessionProjectInput
) {
    log.info('IPC: assistant:setSessionProject', { sessionId, projectId: input?.projectId || null })
    return withAssistantResult(() => getAssistantService().setSessionProject(sessionId, input))
}

export function handleAssistantSetSessionProjectPath(_event: Electron.IpcMainInvokeEvent, sessionId: string, projectPath: string | null) {
    log.info('IPC: assistant:setSessionProjectPath', { sessionId, hasProjectPath: Boolean(projectPath) })
    return withAssistantResult(() => getAssistantService().setSessionProjectPath(sessionId, projectPath))
}

export function handleAssistantSetPlaygroundRoot(_event: Electron.IpcMainInvokeEvent, input: AssistantSetPlaygroundRootInput) {
    log.info('IPC: assistant:setPlaygroundRoot', { hasRootPath: Boolean(input?.rootPath) })
    return withAssistantResult(() => getAssistantService().setPlaygroundRoot(input))
}

export function handleAssistantCreatePlaygroundLab(_event: Electron.IpcMainInvokeEvent, input: AssistantCreatePlaygroundLabInput) {
    log.info('IPC: assistant:createPlaygroundLab', { source: input?.source, openSession: input?.openSession === true })
    return withAssistantResult(() => getAssistantService().createPlaygroundLab(input))
}

export function handleAssistantDeletePlaygroundLab(_event: Electron.IpcMainInvokeEvent, input: AssistantDeletePlaygroundLabInput) {
    log.info('IPC: assistant:deletePlaygroundLab', { labId: input?.labId })
    return withAssistantResult(() => getAssistantService().deletePlaygroundLab(input))
}

export function handleAssistantAttachSessionToPlaygroundLab(_event: Electron.IpcMainInvokeEvent, input: AssistantAttachSessionToPlaygroundLabInput) {
    log.info('IPC: assistant:attachSessionToPlaygroundLab', { sessionId: input?.sessionId, labId: input?.labId })
    return withAssistantResult(() => getAssistantService().attachSessionToPlaygroundLab(input))
}

export function handleAssistantApprovePendingPlaygroundLabRequest(_event: Electron.IpcMainInvokeEvent, input: AssistantApprovePendingPlaygroundLabRequestInput) {
    log.info('IPC: assistant:approvePendingPlaygroundLabRequest', { sessionId: input?.sessionId, source: input?.source })
    return withAssistantResult(() => getAssistantService().approvePendingPlaygroundLabRequest(input))
}

export function handleAssistantDeclinePendingPlaygroundLabRequest(_event: Electron.IpcMainInvokeEvent, input: AssistantDeclinePendingPlaygroundLabRequestInput) {
    log.info('IPC: assistant:declinePendingPlaygroundLabRequest', { sessionId: input?.sessionId })
    return withAssistantResult(() => getAssistantService().declinePendingPlaygroundLabRequest(input))
}

export function handleAssistantPersistClipboardImage(_event: Electron.IpcMainInvokeEvent, input: AssistantPersistClipboardImageInput) {
    return withAssistantResult(async () => ({
        success: true as const,
        path: await persistAssistantClipboardImage(input)
    }))
}

export function handleAssistantResolveClipboardAttachment(_event: Electron.IpcMainInvokeEvent, input: AssistantResolveClipboardAttachmentInput) {
    return withAssistantResult(async () => ({
        success: true as const,
        path: await resolveAssistantClipboardAttachment(input.reference)
    }))
}

export function handleAssistantNewThread(_event: Electron.IpcMainInvokeEvent, sessionId?: string) {
    log.info('IPC: assistant:newThread', { sessionId })
    return withDesktopAssistantSelectionLease(() => getAssistantService().newThread(sessionId))
}

export function handleAssistantSendPrompt(_event: Electron.IpcMainInvokeEvent, prompt: string, options?: AssistantSendPromptOptions) {
    log.info('IPC: assistant:sendPrompt', { sessionId: options?.sessionId, model: options?.model })
    return withAssistantResult(() => getAssistantService().sendPrompt(prompt, options))
}

export function handleAssistantListBackgroundProcesses(_event: Electron.IpcMainInvokeEvent, input: import('../../../shared/assistant/contracts').AssistantBackgroundProcessesInput) {
    return withAssistantResult(() => getAssistantService().listBackgroundProcesses(input))
}

export function handleAssistantStopBackgroundProcesses(_event: Electron.IpcMainInvokeEvent, input: import('../../../shared/assistant/contracts').AssistantStopBackgroundProcessesInput) {
    return withAssistantResult(() => getAssistantService().stopBackgroundProcesses(input))
}

export function handleAssistantPingModel(_event: Electron.IpcMainInvokeEvent, input: { sessionId: string; turnId: string; requestId: string }) {
    return withAssistantResult(() => getAssistantService().pingModel(input))
}

export function handleAssistantInterruptTurn(_event: Electron.IpcMainInvokeEvent, turnId?: string, sessionId?: string) {
    log.info('IPC: assistant:interruptTurn', { turnId, sessionId })
    return withAssistantResult(() => getAssistantService().interruptTurn(turnId, sessionId))
}

export function handleAssistantRespondApproval(_event: Electron.IpcMainInvokeEvent, input: AssistantApprovalResponseInput) {
    log.info('IPC: assistant:respondApproval', { requestId: input?.requestId, decision: input?.decision })
    return withAssistantResult(() => getAssistantService().respondApproval(input))
}

export function handleAssistantRespondUserInput(_event: Electron.IpcMainInvokeEvent, input: AssistantUserInputResponseInput) {
    log.info('IPC: assistant:respondUserInput', { requestId: input?.requestId })
    return withAssistantResult(() => getAssistantService().respondUserInput(input))
}

export function handleAssistantStartRealtimeVoice(event: Electron.IpcMainInvokeEvent, input: AssistantStartRealtimeVoiceInput) {
    log.info('IPC: assistant:realtimeVoice:start', {
        sdpLength: input?.sdp?.length || 0,
        instructionsLength: input?.instructions?.length || 0,
        voice: input?.voice,
        outputModality: input?.outputModality,
        selectedModel: input?.executionConfiguration?.model,
        selectedRuntimeMode: input?.executionConfiguration?.runtimeMode
    })
    return withAssistantResult(() => getAssistantService().startRealtimeVoice(input, event.sender.id))
}

export function handleAssistantSendRealtimeVoiceMessage(
    event: Electron.IpcMainInvokeEvent,
    input: AssistantSendRealtimeVoiceMessageInput
) {
    log.info('IPC: assistant:realtimeVoice:sendMessage', {
        textLength: input?.text?.length || 0,
        imageCount: input?.images?.length || 0
    })
    return withAssistantResult(() => getAssistantService().sendRealtimeVoiceMessage(input, event.sender.id, { desktopAttachments: true }))
}

export function handleAssistantIngestRealtimeVoiceEvent(
    event: Electron.IpcMainInvokeEvent,
    input: AssistantIngestRealtimeVoiceEventInput
) {
    return withAssistantResult(() => getAssistantService().ingestRealtimeVoiceEvent(input, event.sender.id))
}

export function handleAssistantStopRealtimeVoice(event: Electron.IpcMainInvokeEvent) {
    log.info('IPC: assistant:realtimeVoice:stop')
    return withAssistantResult(() => getAssistantService().stopRealtimeVoice(event.sender.id))
}

export function handleAssistantGetVoiceTranscriptionState() {
    return withAssistantResult(async () => ({
        success: true as const,
        state: await getCodexVoiceTranscriptionState()
    }))
}

const dictations = new Map<string, { close: () => void; ready: boolean }>()

export function handleAssistantOpenDictation(event: Electron.IpcMainInvokeEvent, id: string, offer: string) {
    return withAssistantResult(async () => {
        const grant = chatGptVoiceAccess.requireSignal()
        const key = `${event.sender.id}:${id}`
        if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id) || dictations.has(key) || dictations.size >= 4) {
            throw new Error('Cannot open another live dictation right now.')
        }
        const controller = new AbortController()
        const close = () => {
            clearTimeout(expiry)
            controller.abort()
            grant.removeEventListener('abort', close)
            event.sender.removeListener('destroyed', close)
            dictations.delete(key)
        }
        const expiry = setTimeout(close, 9 * 60_000)
        grant.addEventListener('abort', close, { once: true })
        event.sender.once('destroyed', close)
        const session = { close, ready: false }
        dictations.set(key, session)
        try {
            const sdp = await createChatGptDictationOffer(offer, controller.signal)
            controller.signal.throwIfAborted()
            session.ready = true
            return { success: true as const, sdp }
        } catch (error) {
            if (dictations.get(key) === session) close()
            throw error
        }
    })
}

export function handleAssistantFinishDictation(event: Electron.IpcMainInvokeEvent, id: string, final?: AssistantDictationFinal) {
    return withAssistantResult(async () => {
        const session = dictations.get(`${event.sender.id}:${id}`)
        session?.close()
        if (final) {
            if (!session?.ready) throw new Error('No active dictation for this window.')
            await saveCompletedDictation(final)
        }
        return { success: true as const }
    })
}

const voiceTranscriptionJobs = new VoiceTranscriptionJobs(transcribeVoiceAndSave,
    (recording, error) => saveVoiceHistory({ engine: 'codex', recording, error: error.message }))

export function handleAssistantCancelVoiceTranscription(event: Electron.IpcMainInvokeEvent, requestId: string) {
    return { success: true as const, cancelled: voiceTranscriptionJobs.cancel(`desktop:${event.sender.id}`, requestId) }
}

export function handleAssistantTranscribeVoice(event: Electron.IpcMainInvokeEvent, input: AssistantTranscribeVoiceInput) {
    log.info('IPC: assistant:transcribeVoice', {
        durationMs: Number(input?.durationMs) || 0,
        encodedLength: typeof input?.audioBase64 === 'string' ? input.audioBase64.length : 0
    })
    return withAssistantResult(async () => {
        const owner = `desktop:${event.sender.id}`
        const onDestroyed = () => voiceTranscriptionJobs.cancelOwner(owner)
        event.sender.once('destroyed', onDestroyed)
        try { return { success: true as const, text: await voiceTranscriptionJobs.run(owner, input) } }
        finally { event.sender.removeListener('destroyed', onDestroyed) }
    })
}

export function handleAssistantSaveVoiceHistory(_event: Electron.IpcMainInvokeEvent, input: AssistantSaveVoiceHistoryInput) {
    return withAssistantResult(async () => {
        if (input?.engine === 'codex' && input.failed === true) await saveFailedDictation(input.recording)
        else if (input?.engine === 'browser') await saveVoiceHistory(input)
        else throw new Error('Invalid voice history engine.')
        return { success: true as const }
    })
}

export function handleAssistantListVoiceHistory(_event: Electron.IpcMainInvokeEvent, input?: { page?: number }) {
    return withAssistantResult(async () => ({ success: true as const, ...await listVoiceHistory(input || {}) }))
}

export function handleAssistantGetFailedVoiceRecording(_event: Electron.IpcMainInvokeEvent, id: string) {
    return withAssistantResult(async () => ({ success: true as const, audioBase64: await getFailedVoiceRecording(id) }))
}

export function handleAssistantDeleteVoiceHistory(_event: Electron.IpcMainInvokeEvent, id: string) {
    return withAssistantResult(async () => {
        await deleteVoiceHistory(id)
        return { success: true as const }
    })
}
