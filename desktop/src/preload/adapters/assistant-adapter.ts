import { ipcRenderer, webUtils } from 'electron'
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
    AssistantEventStreamPayload,
    AssistantGetHistoryPageInput,
    AssistantGetHistoryAroundMessageInput,
    AssistantHydrateHistoryBodyInput,
    AssistantGetReviewIndexInput,
    AssistantGetTurnDetailInput,
    AssistantIngestRealtimeVoiceEventInput,
    AssistantCreatePluginChatInput,
    AssistantPluginDownloadInput,
    AssistantStartPluginDownloadInput,
    AssistantInspectLocalPluginInput,
    AssistantInstallInspectedPluginInput,
    AssistantPersistClipboardImageInput,
    AssistantRealtimeVoiceEvent,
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
    AssistantThreadViewInput,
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
} from '../../shared/assistant/contracts'
import { ASSISTANT_IPC, assertAssistantIpcContract } from '../../shared/assistant/contracts'

export function createAssistantAdapter() {
    assertAssistantIpcContract()
    // Main owns one subscription per WebContents, while this renderer can have
    // multiple consumers (Chat and the settings model catalog). A consumer's
    // cleanup must not disconnect the others from the shared native stream.
    let eventSubscriberCount = 0

    return {
        assistant: {
            subscribe: () => ipcRenderer.invoke(ASSISTANT_IPC.subscribe),
            unsubscribe: () => ipcRenderer.invoke(ASSISTANT_IPC.unsubscribe),
            bootstrap: () => ipcRenderer.invoke(ASSISTANT_IPC.bootstrap),
            getSnapshot: () => ipcRenderer.invoke(ASSISTANT_IPC.getSnapshot),
            permissionCommands: (threadId: string, forgetId?: string) => ipcRenderer.invoke(ASSISTANT_IPC.permissionCommands, threadId, forgetId),
            selectedConfigurationSequence: (sessionId: string, threadId: string) => ipcRenderer.invoke(ASSISTANT_IPC.selectedConfigurationSequence, sessionId, threadId),
            listVisualizations: (input: import('../../shared/visualization-resources').ListVisualizationsInput) => ipcRenderer.invoke(ASSISTANT_IPC.listVisualizations, input),
            reviseVisualization: (input: import('../../shared/visualization-resources').ReviseVisualizationInput) => ipcRenderer.invoke(ASSISTANT_IPC.reviseVisualization, input),
            getVisualization: (input: import('../../shared/visualization-resources').GetVisualizationInput) => ipcRenderer.invoke(ASSISTANT_IPC.getVisualization, input),
            getFleetSnapshot: (threadId: string) => ipcRenderer.invoke(ASSISTANT_IPC.getFleetSnapshot, threadId),
            agentAction: (input: FleetOperationInput) => ipcRenderer.invoke(ASSISTANT_IPC.agentAction, input),
            workflowAction: (input: FleetOperationInput) => ipcRenderer.invoke(ASSISTANT_IPC.workflowAction, input),
            getStatus: () => ipcRenderer.invoke(ASSISTANT_IPC.getStatus),
            getAccountOverview: (forceRefresh = false, accountId?: string) => ipcRenderer.invoke(ASSISTANT_IPC.getAccountOverview, forceRefresh, accountId),
            redeemAccountReset: (input: AssistantRedeemAccountResetInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.redeemAccountReset, input),
            getUsageSummary: (input?: import('../../shared/assistant/usage-summary').UsageSummaryInput) => ipcRenderer.invoke(ASSISTANT_IPC.getUsageSummary, input),
            getSessionTurnUsage: (input?: { sessionId?: string }) => ipcRenderer.invoke(ASSISTANT_IPC.getSessionTurnUsage, input),
            listModels: (forceRefresh = false) => ipcRenderer.invoke(ASSISTANT_IPC.listModels, forceRefresh),
            listProjects: () => ipcRenderer.invoke(ASSISTANT_IPC.listProjects),
            getPluginCatalog: () => ipcRenderer.invoke(ASSISTANT_IPC.getPluginCatalog),
            getPluginMcpConnections: (pluginId: string) => ipcRenderer.invoke(ASSISTANT_IPC.getPluginMcpConnections, pluginId),
            connectPluginMcp: (pluginId: string, serverName: string) => ipcRenderer.invoke(ASSISTANT_IPC.connectPluginMcp, pluginId, serverName),
            disconnectPluginMcp: (pluginId: string, serverName: string) => ipcRenderer.invoke(ASSISTANT_IPC.disconnectPluginMcp, pluginId, serverName),
            startPluginDownload: (input: AssistantStartPluginDownloadInput) => ipcRenderer.invoke(ASSISTANT_IPC.startPluginDownload, input),
            getPluginDownload: (input: AssistantPluginDownloadInput) => ipcRenderer.invoke(ASSISTANT_IPC.getPluginDownload, input),
            cancelPluginDownload: (input: AssistantPluginDownloadInput) => ipcRenderer.invoke(ASSISTANT_IPC.cancelPluginDownload, input),
            createPluginChat: (input: AssistantCreatePluginChatInput) => ipcRenderer.invoke(ASSISTANT_IPC.createPluginChat, input),
            inspectLocalPlugin: (input: AssistantInspectLocalPluginInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.inspectLocalPlugin, input),
            installInspectedPlugin: (input: AssistantInstallInspectedPluginInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.installInspectedPlugin, input),
            setPluginSet: (input: AssistantSetPluginSetInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.setPluginSet, input),
            refreshChatPluginScope: (input: AssistantRefreshChatPluginScopeInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.refreshChatPluginScope, input),
            setPluginState: (input: AssistantSetPluginStateInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.setPluginState, input),
            setPluginAppViewSettings: (input: AssistantSetPluginAppViewSettingsInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.setPluginAppViewSettings, input),
            readPluginAppView: (input: AssistantReadPluginAppViewInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.readPluginAppView, input),
            callPluginAppViewTool: (input: AssistantCallPluginAppViewToolInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.callPluginAppViewTool, input),
            rollbackPlugin: (input: AssistantRollbackPluginInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.rollbackPlugin, input),
            createProject: (input: AssistantCreateProjectInput, candidateId?: string) =>
                ipcRenderer.invoke(ASSISTANT_IPC.createProject, input, candidateId),
            associateProjectFolder: (input: AssistantAssociateProjectFolderInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.associateProjectFolder, input),
            removeProjectFolder: (input: AssistantRemoveProjectFolderInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.removeProjectFolder, input),
            updateProject: (input: AssistantUpdateProjectInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.updateProject, input),
            dismissProjectCandidate: (input: AssistantDismissProjectCandidateInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.dismissProjectCandidate, input),
            listPromptResources: (projectPath?: string | null, forceRefresh = false) =>
                ipcRenderer.invoke(ASSISTANT_IPC.listPromptResources, projectPath, forceRefresh),
            getSkillSourceOverview: (projectPath?: string | null) =>
                ipcRenderer.invoke(ASSISTANT_IPC.getSkillSourceOverview, projectPath),
            updateSkillSourceSettings: (settings: AssistantSkillSourceSettings, projectPath?: string | null) =>
                ipcRenderer.invoke(ASSISTANT_IPC.updateSkillSourceSettings, settings, projectPath),
            connect: (options?: AssistantConnectOptions) => ipcRenderer.invoke(ASSISTANT_IPC.connect, options),
            disconnect: (sessionId?: string) => ipcRenderer.invoke(ASSISTANT_IPC.disconnect, sessionId),
            createSession: (input?: AssistantCreateSessionInput) => ipcRenderer.invoke(ASSISTANT_IPC.createSession, input),
            selectSession: (sessionId: string, knownSequence?: number) => ipcRenderer.invoke(ASSISTANT_IPC.selectSession, sessionId, knownSequence),
            selectThread: (input: AssistantSelectThreadInput, knownSequence?: number) => ipcRenderer.invoke(ASSISTANT_IPC.selectThread, input, knownSequence),
            setThreadView: (input: AssistantThreadViewInput) => ipcRenderer.invoke(ASSISTANT_IPC.setThreadView, input),
            getThreadDetailBootstrap: (threadId: string) => ipcRenderer.invoke(ASSISTANT_IPC.getThreadDetailBootstrap, threadId),
            getHistoryPage: (input: AssistantGetHistoryPageInput) => ipcRenderer.invoke(ASSISTANT_IPC.getHistoryPage, input),
            getHistoryAroundMessage: (input: AssistantGetHistoryAroundMessageInput) => ipcRenderer.invoke(ASSISTANT_IPC.getHistoryAroundMessage, input),
            hydrateHistoryBody: (input: AssistantHydrateHistoryBodyInput) => ipcRenderer.invoke(ASSISTANT_IPC.hydrateHistoryBody, input),
            getReviewIndex: (input: AssistantGetReviewIndexInput) => ipcRenderer.invoke(ASSISTANT_IPC.getReviewIndex, input),
            getTurnDetail: (input: AssistantGetTurnDetailInput) => ipcRenderer.invoke(ASSISTANT_IPC.getTurnDetail, input),
            searchChats: (input: AssistantSearchChatsInput) => ipcRenderer.invoke(ASSISTANT_IPC.searchChats, input),
            searchTurns: (input: AssistantSearchTurnsInput) => ipcRenderer.invoke(ASSISTANT_IPC.searchTurns, input),
            renameSession: (sessionId: string, title: string) => ipcRenderer.invoke(ASSISTANT_IPC.renameSession, sessionId, title),
            predictNextPrompt: (sessionId: string, threadId: string, turnId: string, feedback?: import('../../shared/assistant/prediction-usage').PredictionFeedback) => ipcRenderer.invoke(ASSISTANT_IPC.predictNextPrompt, sessionId, threadId, turnId, feedback),
            regenerateSessionTitle: (sessionId: string) => ipcRenderer.invoke(ASSISTANT_IPC.regenerateSessionTitle, sessionId),
            archiveSession: (sessionId: string, archived = true) => ipcRenderer.invoke(ASSISTANT_IPC.archiveSession, sessionId, archived),
            settleSession: (sessionId: string, settled: boolean, migrateLegacy = false) => ipcRenderer.invoke(ASSISTANT_IPC.settleSession, sessionId, settled, migrateLegacy),
            deleteSession: (sessionId: string) => ipcRenderer.invoke(ASSISTANT_IPC.deleteSession, sessionId),
            deleteMessage: (input: AssistantDeleteMessageInput) => ipcRenderer.invoke(ASSISTANT_IPC.deleteMessage, input),
            clearLogs: (input?: AssistantClearLogsInput) => ipcRenderer.invoke(ASSISTANT_IPC.clearLogs, input),
            updateSessionConfiguration: (input: AssistantUpdateSessionConfigurationInput) => ipcRenderer.invoke(ASSISTANT_IPC.updateSessionConfiguration, input),
            updateChatMemory: (input: AssistantUpdateChatMemoryInput) => ipcRenderer.invoke(ASSISTANT_IPC.updateChatMemory, input),
            setSessionProject: (sessionId: string, input: AssistantSetSessionProjectInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.setSessionProject, sessionId, input),
            setSessionProjectPath: (sessionId: string, projectPath: string | null) =>
                ipcRenderer.invoke(ASSISTANT_IPC.setSessionProjectPath, sessionId, projectPath),
            setPlaygroundRoot: (input: AssistantSetPlaygroundRootInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.setPlaygroundRoot, input),
            createPlaygroundLab: (input: AssistantCreatePlaygroundLabInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.createPlaygroundLab, input),
            deletePlaygroundLab: (input: AssistantDeletePlaygroundLabInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.deletePlaygroundLab, input),
            attachSessionToPlaygroundLab: (input: AssistantAttachSessionToPlaygroundLabInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.attachSessionToPlaygroundLab, input),
            approvePendingPlaygroundLabRequest: (input: AssistantApprovePendingPlaygroundLabRequestInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.approvePendingPlaygroundLabRequest, input),
            declinePendingPlaygroundLabRequest: (input: AssistantDeclinePendingPlaygroundLabRequestInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.declinePendingPlaygroundLabRequest, input),
            getPathForFile: (file: File) => webUtils.getPathForFile(file),
            persistClipboardImage: (input: AssistantPersistClipboardImageInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.persistClipboardImage, input),
            resolveClipboardAttachment: (input: AssistantResolveClipboardAttachmentInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.resolveClipboardAttachment, input),
            newThread: (sessionId?: string) => ipcRenderer.invoke(ASSISTANT_IPC.newThread, sessionId),
            sendPrompt: (prompt: string, options?: AssistantSendPromptOptions) => ipcRenderer.invoke(ASSISTANT_IPC.sendPrompt, prompt, options),
            pingModel: (input: { sessionId: string; turnId: string; requestId: string }) => ipcRenderer.invoke(ASSISTANT_IPC.pingModel, input),
            interruptTurn: (turnId?: string, sessionId?: string) => ipcRenderer.invoke(ASSISTANT_IPC.interruptTurn, turnId, sessionId),
            listBackgroundProcesses: (input: import('../../shared/assistant/contracts').AssistantBackgroundProcessesInput) => ipcRenderer.invoke(ASSISTANT_IPC.listBackgroundProcesses, input),
            stopBackgroundProcesses: (input: import('../../shared/assistant/contracts').AssistantStopBackgroundProcessesInput) => ipcRenderer.invoke(ASSISTANT_IPC.stopBackgroundProcesses, input),
            respondApproval: (input: AssistantApprovalResponseInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.respondApproval, input),
            respondUserInput: (input: AssistantUserInputResponseInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.respondUserInput, input),
            startRealtimeVoice: (input: AssistantStartRealtimeVoiceInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.startRealtimeVoice, input),
            sendRealtimeVoiceMessage: (input: AssistantSendRealtimeVoiceMessageInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.sendRealtimeVoiceMessage, input),
            ingestRealtimeVoiceEvent: (input: AssistantIngestRealtimeVoiceEventInput) =>
                ipcRenderer.invoke(ASSISTANT_IPC.ingestRealtimeVoiceEvent, input),
            stopRealtimeVoice: () => ipcRenderer.invoke(ASSISTANT_IPC.stopRealtimeVoice),
            onRealtimeVoiceEvent: (callback: (event: AssistantRealtimeVoiceEvent) => void) => {
                const listener = (_event: Electron.IpcRendererEvent, payload: AssistantRealtimeVoiceEvent) => callback(payload)
                ipcRenderer.on(ASSISTANT_IPC.realtimeVoiceEvent, listener)
                void ipcRenderer.invoke(ASSISTANT_IPC.subscribeRealtimeVoice).catch(() => undefined)
                return () => {
                    ipcRenderer.removeListener(ASSISTANT_IPC.realtimeVoiceEvent, listener)
                    void ipcRenderer.invoke(ASSISTANT_IPC.unsubscribeRealtimeVoice).catch(() => undefined)
                }
            },
            getVoiceTranscriptionState: () => ipcRenderer.invoke(ASSISTANT_IPC.getVoiceTranscriptionState),
            openDictation: (id: string, offer: string) => ipcRenderer.invoke(ASSISTANT_IPC.openDictation, id, offer),
            finishDictation: (id: string, final?: AssistantDictationFinal) => ipcRenderer.invoke(ASSISTANT_IPC.finishDictation, id, final),
            transcribeVoice: (input: AssistantTranscribeVoiceInput) => ipcRenderer.invoke(ASSISTANT_IPC.transcribeVoice, input),
            cancelVoiceTranscription: (requestId: string) => ipcRenderer.invoke(ASSISTANT_IPC.cancelVoiceTranscription, requestId),
            saveVoiceHistory: (input: AssistantSaveVoiceHistoryInput) => ipcRenderer.invoke(ASSISTANT_IPC.saveVoiceHistory, input),
            listVoiceHistory: (input?: { page?: number }) => ipcRenderer.invoke(ASSISTANT_IPC.listVoiceHistory, input),
            getFailedVoiceRecording: (id: string) => ipcRenderer.invoke(ASSISTANT_IPC.getFailedVoiceRecording, id),
            deleteVoiceHistory: (id: string) => ipcRenderer.invoke(ASSISTANT_IPC.deleteVoiceHistory, id),
            onEvent: (callback: (payload: AssistantEventStreamPayload) => void) => {
                const listener = (_event: Electron.IpcRendererEvent, payload: AssistantEventStreamPayload) => {
                    callback(payload)
                }
                ipcRenderer.on(ASSISTANT_IPC.eventStream, listener)
                if (eventSubscriberCount++ === 0) {
                    void ipcRenderer.invoke(ASSISTANT_IPC.subscribe).catch(() => undefined)
                }
                let disposed = false
                return () => {
                    if (disposed) return
                    disposed = true
                    ipcRenderer.removeListener(ASSISTANT_IPC.eventStream, listener)
                    if (--eventSubscriberCount === 0) {
                        void ipcRenderer.invoke(ASSISTANT_IPC.unsubscribe).catch(() => undefined)
                    }
                }
            }
        }
    }
}
