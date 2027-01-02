import { getSharedProviderWorkerClient } from '../../setup/provider-worker-client'
import { createClaudeCodeSetup } from '../../setup/claude-code-setup'
import { createLocalAgentSetup, requireProviderWindow } from '../../setup/local-agent-setup'
import { peekAssistantService } from '../../assistant'
import type { ModelHarnessConnectInput, ModelProviderInput } from '../../../shared/onboarding/contracts'
import { BrowserWindow } from 'electron'
import {
    CLAUDE_CODE_PROVIDER_ID,
    HARNESS_PROVIDER_ID,
    ONBOARDING_IPC,
    isLocalAgentId,
    type AccountConnectionAnalyticsInput,
    type ChatGptAccountsUpdate,
    type AccountConnectionStatusInput,
    type BeginOnboardingReviewInput,
    type CancelOnboardingReviewInput,
    type CommitOnboardingStepInput,
    type DisconnectOpenAIInput,
    type NavigateOnboardingInput,
    type OnboardingSnapshot,
    type UpdateOnboardingAppearanceInput
} from '../../../shared/onboarding/contracts'
import {
    DEVICE_PREFERENCES_IPC,
    type GetDevicePreferencesInput,
    type UpdateDevicePreferencesInput
} from '../../../shared/preferences/contracts'
import {
    DEVICE_SECRETS_IPC,
    type UpdateBrowserIntegrationSecretsInput,
    type UpdateHostedAiSecretsInput
} from '../../../shared/preferences/secrets-contracts'
import type { DesktopSetupServices } from '../../setup'
import { ANALYTICS_IPC, normalizeAnalyticsOnboardingStep } from '../../../shared/analytics/contracts'
import { RESPONSE_TIMING_IPC } from '../../../shared/response-timing'
import { classifyAnalyticsErrorCode as analyticsErrorCode } from '../../../shared/analytics/error-code'
import { createOnboardingGatedIpcMain } from '../onboarding-ipc-gate'
import { ipcMain as trustedIpcMain } from '../trusted-ipc'

const PRE_ONBOARDING_SETUP_CHANNELS = new Set<string>([
    DEVICE_PREFERENCES_IPC.get,
    DEVICE_SECRETS_IPC.migrateLegacyHostedAiKeys,
    ONBOARDING_IPC.getState,
    ONBOARDING_IPC.connectModelProvider,
    ONBOARDING_IPC.connectLocalAgent,
    ONBOARDING_IPC.detectClaudeCode,
    ONBOARDING_IPC.connectClaudeCode,
    ONBOARDING_IPC.cancelClaudeCode,
    ONBOARDING_IPC.listModelProviders,
    ONBOARDING_IPC.getAuthStatus,
    ONBOARDING_IPC.connectChatGpt,
    ONBOARDING_IPC.cancelChatGpt,
    ONBOARDING_IPC.connectApiKey,
    ONBOARDING_IPC.updateAppearance,
    ONBOARDING_IPC.commitStep,
    ONBOARDING_IPC.navigate,
    ANALYTICS_IPC.getStatus,
    ANALYTICS_IPC.setEnabled
])

function errorPayload(error: unknown) {
    return {
        success: false as const,
        error: error instanceof Error ? error.message : 'Setup request failed.',
        ...(
            error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
                ? { code: (error as { code: string }).code }
                : {}
        )
    }
}

async function result<T>(work: () => Promise<T> | T) {
    try {
        return { success: true as const, ...(await work() as object) }
    } catch (error) {
        return errorPayload(error)
    }
}

async function analyticsResult<T>(work: () => Promise<T> | T) {
    try {
        return { success: true as const, ...(await work() as object) }
    } catch {
        return { success: false as const, error: 'Product analytics could not be updated.', code: 'ANALYTICS_ERROR' as const }
    }
}

function broadcast(channel: string, payload: unknown): void {
    for (const window of BrowserWindow.getAllWindows()) {
        try {
            if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send(channel, payload)
        } catch {
            // A closing window cannot turn a successful persisted update into an IPC failure.
        }
    }
}

export function registerSetupIpcHandlers(services: DesktopSetupServices, getMainWindow: () => BrowserWindow | null): void {
    function refreshCatalog(provider: string) {
        void peekAssistantService()?.refreshProviderCatalog(provider).catch(() => {
            console.warn('[Setup] Could not refresh the provider model catalog.')
        })
    }
    const claudeCode = createClaudeCodeSetup(getMainWindow, () => refreshCatalog(CLAUDE_CODE_PROVIDER_ID),
        model => services.onboarding.providerConnected(CLAUDE_CODE_PROVIDER_ID, model))
    const connectLocalAgent = createLocalAgentSetup(getMainWindow, services.onboarding, requireProviderStep, refreshCatalog)
    async function requireProviderStep() {
        if (services.onboarding.isAccessAllowed()) return
        const snapshot = await services.onboarding.getState()
        if (snapshot.blockedReason || snapshot.record?.currentStep !== 'connect-openai') requireOnboardingAccess(services)
    }
    services.preferences.subscribe((event) => broadcast(DEVICE_PREFERENCES_IPC.changed, event))
    services.onboarding.subscribe((snapshot) => broadcast(ONBOARDING_IPC.changed, snapshot))
    services.analytics.subscribeStatus((status) => broadcast(ANALYTICS_IPC.statusChanged, status))

    const ipcMain = createOnboardingGatedIpcMain(trustedIpcMain, {
        isAccessAllowed: () => services.onboarding.isAccessAllowed(),
        allowedBeforeOnboarding: PRE_ONBOARDING_SETUP_CHANNELS,
        blockedResult: onboardingRequiredError
    })
    ipcMain.handle(RESPONSE_TIMING_IPC.read, () => result(async () => services.responseTiming.read()))
    ipcMain.handle(RESPONSE_TIMING_IPC.displayed, (_event, input: unknown) => services.responseTiming.displayed(input))

    ipcMain.handle(DEVICE_PREFERENCES_IPC.get, (_event, input: GetDevicePreferencesInput) => result(async () => ({
        snapshot: await services.preferences.get(input)
    })))
    ipcMain.handle(DEVICE_PREFERENCES_IPC.update, (_event, input: UpdateDevicePreferencesInput) => result(async () => ({
        snapshot: await services.preferences.update(input)
    })))

    ipcMain.handle(ANALYTICS_IPC.getStatus, () => analyticsResult(async () => ({
        status: await services.analytics.refreshStatus()
    })))
    ipcMain.handle(ANALYTICS_IPC.setEnabled, (_event, enabled: unknown) => analyticsResult(async () => {
        if (typeof enabled !== 'boolean') throw new Error('Analytics enabled value must be boolean.')
        return { status: await services.analytics.updateEnabled(enabled) }
    }))
    ipcMain.handle(ANALYTICS_IPC.capture, (_event, input: unknown) => analyticsResult(async () => ({
        accepted: await services.analytics.captureFromRenderer(input)
    })))

    ipcMain.handle(DEVICE_SECRETS_IPC.updateHostedAiKeys, (_event, input: UpdateHostedAiSecretsInput) => result(async () => (
        services.secrets.updateHostedAiKeys(input)
    )))
    ipcMain.handle(DEVICE_SECRETS_IPC.migrateLegacyHostedAiKeys, (_event, input: UpdateHostedAiSecretsInput) => result(async () => (
        services.secrets.migrateLegacyHostedAiKeys(input)
    )))
    ipcMain.handle(DEVICE_SECRETS_IPC.updateBrowserIntegrationSecrets, (_event, input: UpdateBrowserIntegrationSecretsInput) => result(async () => (
        services.secrets.updateBrowserIntegrationSecrets(input)
    )))

    ipcMain.handle(ONBOARDING_IPC.getState, () => result(async () => ({
        snapshot: await services.onboarding.getState()
    })))
    ipcMain.handle(ONBOARDING_IPC.disconnectModelProvider, (event, ...args: unknown[]) => result(async () => {
        const [provider] = args
        if (args.length !== 1 || typeof provider !== 'string') throw new Error('Choose a saved provider.')
        if (provider === CLAUDE_CODE_PROVIDER_ID) return claudeCode.disconnect(event)
        if (isLocalAgentId(provider)) requireProviderWindow(event, getMainWindow())
        else if (provider !== HARNESS_PROVIDER_ID && !/^(opencode|anthropic|custom-[a-z0-9-]+)$/.test(provider)) {
            throw new Error('Choose a saved provider.')
        }
        await getSharedProviderWorkerClient().providers.disconnect(provider)
        refreshCatalog(provider)
        return { provider }
    }))
    ipcMain.handle(ONBOARDING_IPC.getDelegationPreferences, () => result(async () => getSharedProviderWorkerClient().providers.delegationPreferences()))
    ipcMain.handle(ONBOARDING_IPC.saveDelegationPreferences, (_event, input) => result(async () => getSharedProviderWorkerClient().providers.saveDelegationPreferences(input)))
    ipcMain.handle(ONBOARDING_IPC.getAgentRoleModels, () => result(async () => ({ models: await getSharedProviderWorkerClient().providers.roleModels() })))
    ipcMain.handle(ONBOARDING_IPC.setAgentRoleModel, (_event, input) => result(async () => ({ models: await getSharedProviderWorkerClient().providers.saveRoleModel(input) })))
    ipcMain.handle(ONBOARDING_IPC.listModelProviders, (event, ...args: unknown[]) => result(async () => {
        if (args.length) throw new Error('Provider listing does not accept options.')
        requireProviderWindow(event, getMainWindow())
        await requireProviderStep()
        return { connections: await getSharedProviderWorkerClient().providers.list() }
    }))
    ipcMain.handle(ONBOARDING_IPC.connectLocalAgent, (event, ...args: unknown[]) => result(() => connectLocalAgent(event, ...args)))
    ipcMain.handle(ONBOARDING_IPC.connectModelProvider, (_event, input: ModelProviderInput) => result(async () => {
        if (!['opencode', 'anthropic', 'custom'].includes(input?.provider)) throw new Error('Choose a supported API provider.')
        await requireProviderStep()
        const connection = await getSharedProviderWorkerClient().providers.connect(input)
        refreshCatalog(connection.provider)
        await services.onboarding.providerConnected(connection.provider, connection.model)
        return { connection }
    }))
    ipcMain.handle(ONBOARDING_IPC.detectHarness, () => result(async () => await getSharedProviderWorkerClient().providers.detectHarness()))
    ipcMain.handle(ONBOARDING_IPC.connectHarness, (_event, input: ModelHarnessConnectInput) => result(async () => {
        const connection = await getSharedProviderWorkerClient().providers.connectHarness(input ?? {})
        refreshCatalog(HARNESS_PROVIDER_ID)
        return { connection }
    }))
    ipcMain.handle(ONBOARDING_IPC.detectClaudeCode, (event, ...args: unknown[]) => result(async () => {
        if (args.length) throw new Error('Claude Code detection does not accept options.')
        await requireProviderStep()
        return claudeCode.detect(event)
    }))
    ipcMain.handle(ONBOARDING_IPC.connectClaudeCode, (event, ...args: unknown[]) => result(async () => {
        if (args.length !== 1) throw new Error('Expected one Claude Code connection request.')
        await requireProviderStep()
        return claudeCode.connect(event, args[0])
    }))
    ipcMain.handle(ONBOARDING_IPC.cancelClaudeCode, (event, ...args: unknown[]) => result(() => {
        if (args.length) throw new Error('Claude Code cancellation does not accept options.')
        return claudeCode.cancel(event)
    }))
    ipcMain.handle(ONBOARDING_IPC.getAuthStatus, (event) => result(async () => {
        requireProviderWindow(event, getMainWindow())
        await requireProviderStep()
        return { status: await services.onboarding.getAuthStatus() }
    }))
    ipcMain.handle(ONBOARDING_IPC.getConnectionsStatus, (_event, input?: AccountConnectionStatusInput) => result(async () => {
        const retry = input?.analyticsAction === 'retry'
        if (retry) services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action: 'retry', method: 'unknown', outcome: 'started' } })
        try {
            const status = await services.auth.getConnectionsStatus()
            if (retry) services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action: 'retry', method: 'unknown', outcome: 'completed' } })
            return { status }
        } catch (error) {
            if (retry) services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action: 'retry', method: 'unknown', outcome: 'failed', error_code: analyticsErrorCode(error) } })
            throw error
        }
    }))
    ipcMain.handle(ONBOARDING_IPC.getChatGptDeviceCode, () => result(async () => ({ deviceCode: services.auth.getChatGptDeviceCode() })))
    ipcMain.handle(ONBOARDING_IPC.getChatGptAccounts, (_event, input?: { refreshUsage?: boolean }) => result(async () => ({ pool: await services.auth.getChatGptAccounts(input?.refreshUsage === true) })))
    ipcMain.handle(ONBOARDING_IPC.updateChatGptAccounts, (_event, input: ChatGptAccountsUpdate) => result(async () => ({ pool: await services.auth.updateChatGptAccounts(input) })))
    ipcMain.handle(ONBOARDING_IPC.connectChatGpt, (_event, input?: AccountConnectionAnalyticsInput) => result(async () => {
        await requireProviderStep()
        const action = input?.analyticsAction === 'replace' ? 'replace' : 'connect'
        services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action, method: 'subscription', outcome: 'started' } })
        try {
            const status = await services.onboarding.connectChatGpt(input?.signInMethod, input?.accountId)
            services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action, method: 'subscription', outcome: status.verified ? 'completed' : 'failed', ...(status.verified ? {} : { error_code: 'authorization_failed' }) } })
            return { status }
        } catch (error) {
            const cancelled = error && typeof error === 'object' && 'code' in error && error.code === 'ZYRA_OAUTH_CANCELLED'
            services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action, method: 'subscription', outcome: cancelled ? 'cancelled' : 'failed', ...(cancelled ? {} : { error_code: analyticsErrorCode(error) }) } })
            throw error
        }
    }))
    ipcMain.handle(ONBOARDING_IPC.cancelChatGpt, () => result(async () => ({ cancelled: await services.onboarding.cancelChatGpt() })))
    ipcMain.handle(ONBOARDING_IPC.connectApiKey, (_event, apiKey: string, input?: AccountConnectionAnalyticsInput) => result(async () => {
        await requireProviderStep()
        const action = input?.analyticsAction === 'replace' ? 'replace' : 'connect'
        services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action, method: 'api', outcome: 'started' } })
        try {
            const status = await services.onboarding.connectApiKey(apiKey)
            services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action, method: 'api', outcome: status.verified ? 'completed' : 'failed', ...(status.verified ? {} : { error_code: 'authorization_failed' }) } })
            return { status }
        } catch (error) {
            services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action, method: 'api', outcome: 'failed', error_code: analyticsErrorCode(error) } })
            throw error
        }
    }))
    ipcMain.handle(ONBOARDING_IPC.updateAppearance, (_event, input: UpdateOnboardingAppearanceInput) => result(async () => ({
        snapshot: await services.onboarding.updateAppearance(input)
    })))
    ipcMain.handle(ONBOARDING_IPC.disconnectOpenAI, (_event, input: DisconnectOpenAIInput) => result(async () => {
        if (input?.confirmed !== true) {
            throw Object.assign(new Error('Confirm the exact OpenAI connection before disconnecting it.'), {
                code: 'CONFIRMATION_REQUIRED'
            })
        }
        const method = input.method === 'api-key' ? 'api' : 'subscription'
        try {
            const status = await services.auth.disconnect(input.method)
            services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action: 'disconnect', method, outcome: 'completed' } })
            return { status }
        } catch (error) {
            services.analytics.capture({ event: 'zyra_v1_account_connection', properties: { action: 'disconnect', method, outcome: 'failed', error_code: analyticsErrorCode(error) } })
            throw error
        }
    }))
    ipcMain.handle(ONBOARDING_IPC.commitStep, (event, input: CommitOnboardingStepInput) => result(async () => {
        if (input?.step === 'connect-openai' && input.skipProvider === true) requireProviderWindow(event, getMainWindow())
        const snapshot = await services.onboarding.commitStep(input)
        services.analytics.capture({
            event: 'zyra_v1_onboarding',
            properties: {
                action: snapshot.accessAllowed ? 'completed' : 'step_completed',
                step: normalizeAnalyticsOnboardingStep(input?.step),
                outcome: 'completed'
            }
        })
        if (!snapshot.accessAllowed && snapshot.record) {
            services.analytics.capture({
                event: 'zyra_v1_onboarding',
                properties: { action: 'step_started', step: normalizeAnalyticsOnboardingStep(snapshot.record.currentStep), outcome: 'started' }
            })
        }
        return { snapshot }
    }))
    ipcMain.handle(ONBOARDING_IPC.navigate, (_event, input: NavigateOnboardingInput) => result(async () => {
        const snapshot = await services.onboarding.navigate(input)
        services.analytics.capture({ event: 'zyra_v1_onboarding', properties: { action: 'step_back', step: normalizeAnalyticsOnboardingStep(input?.step), outcome: 'completed' } })
        if (snapshot.record) {
            services.analytics.capture({ event: 'zyra_v1_onboarding', properties: { action: 'step_started', step: normalizeAnalyticsOnboardingStep(snapshot.record.currentStep), outcome: 'started' } })
        }
        return { snapshot }
    }))
    ipcMain.handle(ONBOARDING_IPC.beginReview, (_event, input: BeginOnboardingReviewInput) => result(async () => {
        const snapshot = await services.onboarding.beginReview(input)
        services.analytics.capture({ event: 'zyra_v1_onboarding', properties: { action: 'review_started', outcome: 'completed' } })
        return { snapshot }
    }))
    ipcMain.handle(ONBOARDING_IPC.cancelReview, (_event, input: CancelOnboardingReviewInput) => result(async () => {
        const snapshot = await services.onboarding.cancelReview(input)
        services.analytics.capture({ event: 'zyra_v1_onboarding', properties: { action: 'review_exited', outcome: 'completed' } })
        return { snapshot }
    }))
}

export function onboardingRequiredError(): { success: false; error: string; code: 'ONBOARDING_REQUIRED' } {
    return {
        success: false,
        error: 'Finish setup in Zyra Desktop before using Assistant.',
        code: 'ONBOARDING_REQUIRED'
    }
}

export function requireOnboardingAccess(services: DesktopSetupServices): void {
    if (services.onboarding.isAccessAllowed()) return
    const error = new Error('Finish setup in Zyra Desktop before using Assistant.') as Error & { code?: string }
    error.code = 'ONBOARDING_REQUIRED'
    throw error
}

export type { OnboardingSnapshot }
