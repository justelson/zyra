import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { mock } from 'bun:test'
import { DevicePreferencesService } from '../src/main/setup/device-preferences-service'
import { OnboardingService } from '../src/main/setup/onboarding-service'
import { OpenAIConnectionService } from '../src/main/setup/openai-connection-service'
import { isBrowserDevscopeBridgePath } from '../src/shared/browser-assistant-bridge'
import { ONBOARDING_IPC, type OnboardingSnapshot } from '../src/shared/onboarding/contracts'
import { createOnboardingGatedIpcMain } from '../src/main/ipc/onboarding-ipc-gate'

const registered = new Map<string, (...args: unknown[]) => unknown>()
const target = {
    marker: 'bound',
    handle(channel: string, handler: (...args: unknown[]) => unknown) {
        registered.set(channel, handler)
    },
    readMarker() {
        return this.marker
    }
}
let accessAllowed = false
const gated = createOnboardingGatedIpcMain(target, {
    isAccessAllowed: () => accessAllowed,
    allowedBeforeOnboarding: new Set(['setup:allowed']),
    blockedResult: () => ({ success: false, code: 'ONBOARDING_REQUIRED' })
})

gated.handle('setup:allowed', () => 'setup-result')
gated.handle('project:read', (_event, value) => `protected:${value}`)
assert.equal(registered.get('setup:allowed')?.(), 'setup-result')
assert.deepEqual(registered.get('project:read')?.({}, 'private'), {
    success: false,
    code: 'ONBOARDING_REQUIRED'
})
accessAllowed = true
assert.equal(registered.get('project:read')?.({}, 'private'), 'protected:private')
assert.equal(gated.readMarker(), 'bound', 'non-handle Electron methods must retain their receiver')

const registrySource = readFileSync(resolve(import.meta.dirname, '../src/main/ipc/handlers.ts'), 'utf8')
const setupHandlersSource = readFileSync(resolve(import.meta.dirname, '../src/main/ipc/handlers/setup-handlers.ts'), 'utf8')
assert.match(registrySource, /ipcMain as trustedIpcMain/, 'the normal registry starts from the trusted-sender IPC boundary')
assert.match(registrySource, /const ipcMain = createOnboardingGatedIpcMain\(trustedIpcMain,/)
assert.match(registrySource, /registerMemoryHandlers\(ipcMain, app\.getPath\('userData'\)\)/,
    'memory receives the sender-validated, onboarding-gated facade and the host-owned path')
assert.match(registrySource, /createOnboardingGatedIpcMain\(trustedIpcMain/, 'onboarding access wraps the trusted IPC boundary')
assert.match(registrySource, /'devscope:selectFolder',[\s\S]*'window:isMaximized',[\s\S]*'window:getRuntimeInfo'/)
assert.doesNotMatch(
    registrySource.split('PRE_ONBOARDING_ALLOWED_INVOKE_CHANNELS')[1]?.split('])')[0] || '',
    /assistant|projectDetails|readFile|terminal|Git|agent/i,
    'normal Assistant, filesystem, terminal, Git, and control channels must fail closed'
)
assert.match(setupHandlersSource, /ipcMain as trustedIpcMain/, 'setup handlers also require a trusted renderer sender')
assert.match(setupHandlersSource, /createOnboardingGatedIpcMain\(trustedIpcMain/, 'the setup allowlist wraps trusted IPC rather than raw Electron IPC')
const preOnboardingSetupAllowlist = setupHandlersSource
    .split('PRE_ONBOARDING_SETUP_CHANNELS')[1]
    ?.split('])')[0] || ''
for (const required of [
    'DEVICE_PREFERENCES_IPC.get',
    'DEVICE_SECRETS_IPC.migrateLegacyHostedAiKeys',
    'ONBOARDING_IPC.getState',
    'ONBOARDING_IPC.connectChatGpt',
    'ONBOARDING_IPC.connectApiKey',
    'ONBOARDING_IPC.updateAppearance',
    'ONBOARDING_IPC.commitStep',
    'ANALYTICS_IPC.getStatus',
    'ANALYTICS_IPC.setEnabled'
]) {
    assert.ok(preOnboardingSetupAllowlist.includes(required), `${required} must remain available to mandatory setup`)
}
assert.doesNotMatch(
    preOnboardingSetupAllowlist,
    /DEVICE_PREFERENCES_IPC\.update|DEVICE_SECRETS_IPC\.updateHostedAiKeys|ONBOARDING_IPC\.getConnectionsStatus|ONBOARDING_IPC\.disconnectOpenAI|ANALYTICS_IPC\.capture/,
    'pre-onboarding renderers must not mutate normal preferences, replace secrets, inspect the account, or disconnect credentials'
)
assert.match(setupHandlersSource, /input\?\.confirmed !== true/)
assert.match(setupHandlersSource, /CONFIRMATION_REQUIRED/)

// Exercise the actual adapter, trusted handlers, persistence and gate with an in-memory Electron transport.
const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke: async (channel: string, ...args: unknown[]) => registered.get(channel)!({ sender, senderFrame: sender.mainFrame }, ...structuredClone(args))
})
const sender = Object.assign(new EventEmitter(), {
    id: 1, mainFrame: { url: 'file:///fixture/index.html' }, isDestroyed: () => false,
    send(channel: string, payload: unknown) { ipcRenderer.emit(channel, {}, structuredClone(payload)) }
})
const mainWindow = { webContents: sender, isDestroyed: () => false }
mock.module('electron', () => ({ ipcMain: target, ipcRenderer, BrowserWindow: { getAllWindows: () => [mainWindow] } }))
mock.module('../src/main/assistant', () => ({ peekAssistantService: () => null }))
const unexpected = () => { throw new Error('Unexpected provider operation') }
mock.module('../src/main/setup/provider-worker-client', () => ({ getSharedProviderWorkerClient: unexpected }))
const { registerTrustedIpcSender } = await import('../src/main/ipc/trusted-ipc')
const { registerSetupIpcHandlers } = await import('../src/main/ipc/handlers/setup-handlers')
const { createSetupAdapter } = await import('../src/preload/adapters/setup-adapter')
const root = await mkdtemp(join(tmpdir(), 'zyra-onboarding-ipc-'))
try {
    let configured = false
    let providerReads = 0
    const model = 'openai/fixture'
    const auth = new OpenAIConnectionService({
        openExternal: unexpected,
        loadAccount: async () => ({ buildChatGptAccountStatus: async () => { providerReads++; return { status: { configured: false } } } }),
        loadSdk: async () => ({
            loginZyraAuth: unexpected, removeZyraAuth: unexpected,
            getZyraAuthStatus: async () => { providerReads++; return { status: { configured } } },
            configureZyraOpenAIApiKey: async () => { configured = true; return { model } },
            verifyZyraOpenAIApiAuth: async () => ({ model })
        })
    })
    const preferences = new DevicePreferencesService(join(root, 'preferences.json'), undefined, join(root, 'workspace'))
    const onboarding = new OnboardingService(join(root, 'setup.json'), preferences, auth)
    registerSetupIpcHandlers({ onboarding, preferences, auth, analytics: { subscribeStatus() {}, capture() {} } } as any, () => mainWindow as any)
    const api = createSetupAdapter().onboarding
    const events: OnboardingSnapshot[] = []
    const unsubscribe = api.onChanged(snapshot => events.push(snapshot))
    const skip = { expectedRevision: 1, step: 'connect-openai', skipProvider: true } as const
    assert.equal(isBrowserDevscopeBridgePath(['onboarding', 'commitStep']), false)
    await assert.rejects(api.commitStep(skip), /untrusted renderer/)
    registerTrustedIpcSender(sender as any, url => url === sender.mainFrame.url)
    assert.ok((await api.commitStep({ expectedRevision: 0, step: 'welcome' })).success)
    const accessory = Object.assign(new EventEmitter(), { id: 2, mainFrame: sender.mainFrame, isDestroyed: () => false })
    registerTrustedIpcSender(accessory as any, url => url === sender.mainFrame.url)
    const other = await registered.get(ONBOARDING_IPC.commitStep)!({ sender: accessory, senderFrame: accessory.mainFrame }, skip)
    assert.equal((other as { success: boolean }).success, false, 'only the main setup window can defer a provider')
    assert.ok((await api.commitStep(skip)).success)
    assert.equal(events.at(-1)?.record?.data.providerSkipped, true)
    assert.equal((await api.getConnectionsStatus()).success, false)
    assert.equal((await api.connectApiKey('fixture')).success, false, 'skip cannot unlock provider changes on Appearance')
    assert.equal((await api.beginReview({ expectedRevision: 2 })).success, false)
    assert.ok((await api.commitStep({ expectedRevision: 2, step: 'appearance', selection: {
        appearanceThemeMode: 'system', appearanceLightTheme: 'light', appearanceDarkTheme: 'vercel',
        appearanceUiFont: 'hanken', appearanceCodeFont: 'system-mono', accessibilityReduceMotion: false
    } })).success)
    assert.ok((await api.commitStep({ expectedRevision: 3, step: 'projects', selection: { projectsFolder: '' } })).success)
    assert.equal((await api.getConnectionsStatus()).success, false)
    const opened = await api.commitStep({ expectedRevision: 4, step: 'review' })
    assert.ok(opened.success && opened.snapshot.accessAllowed && !opened.snapshot.showOnboarding)
    assert.deepEqual(events.map(event => event.accessAllowed), [false, false, false, false, true])
    assert.equal(providerReads, 0)
    const before = await api.getConnectionsStatus()
    assert.ok(before.success && !before.status.apiKey.configured && !before.status.chatgpt.configured)
    const linked = await api.connectApiKey('fixture')
    assert.ok(linked.success && linked.status.verified)
    const after = await api.getConnectionsStatus()
    assert.ok(after.success && after.status.apiKey.verified)
    assert.equal((await preferences.getNewChatWebDefaults()).model, '', 'Settings sign-in never seeds the composer')
    assert.ok((await api.beginReview({ expectedRevision: 5 })).success)
    assert.ok((await api.commitStep({ expectedRevision: 6, step: 'welcome' })).success)
    const verified = await api.commitStep({ expectedRevision: 7, step: 'connect-openai' })
    assert.ok(verified.success && verified.snapshot.record?.data.auth?.provider === 'openai')
    assert.equal(verified.snapshot.record.data.providerSkipped, undefined)
    assert.ok((await api.cancelReview({ expectedRevision: 8 })).success)
    assert.equal(events.at(-1)?.showOnboarding, false)
    assert.equal(events.at(-1)?.record?.data.auth?.provider, 'openai')
    unsubscribe()
} finally {
    await rm(root, { recursive: true, force: true })
}

console.log('onboarding main-process IPC gate: ok')
