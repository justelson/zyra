import { app, safeStorage, shell } from 'electron'
import { join } from 'node:path'
import { DevicePreferencesService } from './device-preferences-service'
import { DeviceSecretsService } from './device-secrets-service'
import { OnboardingService } from './onboarding-service'
import { getSharedProviderWorkerClient } from './provider-worker-client'
import { OpenAIConnectionService } from './openai-connection-service'
import { DesktopAnalyticsService } from '../analytics/service'
import { ResponseTimingRecorder } from '../diagnostics/response-timing-recorder'
import { peekAssistantService } from '../assistant'

export type DesktopSetupServices = {
    preferences: DevicePreferencesService
    secrets: DeviceSecretsService
    auth: OpenAIConnectionService
    onboarding: OnboardingService
    analytics: DesktopAnalyticsService
    responseTiming: ResponseTimingRecorder
}

export function createDesktopSetupServices(userDataPath: string): DesktopSetupServices {
    const setupDirectory = join(userDataPath, 'setup')
    const preferences = new DevicePreferencesService(
        join(setupDirectory, 'device-preferences.json'), undefined, join(app.getPath('documents'), 'Zyra')
    )
    try {
        const stopSharing = preferences.shareComposerDefaults(join(userDataPath, 'assistant', 'agent-server'))
        app.once('will-quit', stopSharing)
    } catch { console.warn('New chat preference sharing is unavailable.') }
    const secrets = new DeviceSecretsService(join(setupDirectory, 'device-secrets.bin'), {
        isAvailable: () => safeStorage.isEncryptionAvailable(),
        encrypt: (value) => safeStorage.encryptString(value),
        decrypt: (value) => safeStorage.decryptString(value)
    })
    const authWorker = getSharedProviderWorkerClient()
    const auth = new OpenAIConnectionService({
        openExternal: (url) => shell.openExternal(url),
        loadSdk: async () => authWorker.sdk,
        loadAccount: async () => authWorker.account,
        prewarm: () => authWorker.warm(),
        dispose: () => authWorker.dispose(),
        getAssistantDefaultModel: async () => String(
            (await preferences.get({ surface: 'desktop' })).settings.assistantDefaultModel || ''
        ),
        setAssistantDefaultModel: async (assistantDefaultModel) => {
            await preferences.updateSharedFromMain({ assistantDefaultModel })
        },
        onCredentialChanged: async (provider) => {
            await peekAssistantService()?.refreshAuthProvider(provider)
        }
    })
    const onboarding = new OnboardingService(
        join(setupDirectory, 'onboarding.json'),
        preferences,
        auth,
        undefined,
        undefined,
        () => authWorker.providers.list()
    )
    const analytics = new DesktopAnalyticsService(userDataPath)
    const responseTiming = new ResponseTimingRecorder(join(userDataPath, 'diagnostics'), input => analytics.capture(input))
    return { preferences, secrets, auth, onboarding, analytics, responseTiming }
}
