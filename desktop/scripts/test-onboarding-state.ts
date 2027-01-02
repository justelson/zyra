import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { DevicePreferencesService } from '../src/main/setup/device-preferences-service'
import { OnboardingService, validateOnboardingProjectsFolder } from '../src/main/setup/onboarding-service'
import { OpenAIConnectionService } from '../src/main/setup/openai-connection-service'
import type { CommitOnboardingStepInput, OnboardingSnapshot } from '../src/shared/onboarding/contracts'

const root = await mkdtemp(join(tmpdir(), 'zyra-onboarding-test-'))
const onboardingPath = join(root, 'setup', 'onboarding.json')
const preferencesPath = join(root, 'setup', 'device-preferences.json')
const projectsPath = join(root, 'projects')
await mkdir(projectsPath)
let connected = true
let tick = Date.parse('2026-08-14T10:00:00.000Z')
const now = () => new Date(tick += 1_000)
const appearanceSelection = {
    appearanceThemeMode: 'system' as const,
    appearanceLightTheme: 'light',
    appearanceDarkTheme: 'vercel',
    appearanceUiFont: 'hanken',
    appearanceCodeFont: 'system-mono',
    accessibilityReduceMotion: false
}

async function verifyOpenAiConnectionContract() {
    let apiConfigured = false
    let subscriptionConfigured = true
    let verifiedApiKey: string | null = null
    let verificationCalls = 0
    const defaultPreferences = new DevicePreferencesService(join(root, 'setup', 'api-default-preferences.json'), now)
    const readDefaultModel = async () => String((await defaultPreferences.get({ surface: 'desktop' })).settings.assistantDefaultModel || '')
    const apiAuth = new OpenAIConnectionService({
        now,
        openExternal: () => undefined,
        loadAccount: async () => ({
            // A pre-existing subscription must not let an unverified API-key action pass.
            buildChatGptAccountStatus: async () => ({ provider: 'openai-codex', status: { configured: subscriptionConfigured }, usage: subscriptionConfigured ? {} : undefined })
        }),
        loadSdk: async () => ({
            loginZyraAuth: async () => undefined,
            configureZyraOpenAIApiKey: async (key: string) => {
                apiConfigured = true
                verifiedApiKey = key
                verificationCalls += 1
                return { ok: true, model: 'openai/gpt-5.6-luna' }
            },
            verifyZyraOpenAIApiAuth: async () => ({ ok: true, model: 'openai/gpt-5.6-luna' }),
            getZyraAuthStatus: async () => ({ provider: 'openai', status: { configured: apiConfigured } }),
            removeZyraAuth: async (method: 'subscription' | 'api') => {
                if (method === 'api') apiConfigured = false
                if (method === 'subscription') subscriptionConfigured = false
            }
        })
    })
    const apiPath = join(root, 'setup', 'api-setup.json')
    const apiSetup = new OnboardingService(apiPath, defaultPreferences, apiAuth, now)
    await apiSetup.commitStep({ expectedRevision: 0, step: 'welcome' })
    assert.equal((await apiSetup.getAuthStatus()).method, 'chatgpt')
    const connectingApi = apiSetup.connectApiKey('test-openai-key')
    await assert.rejects(apiSetup.connectChatGpt(), /Wait for the current OpenAI connection action/)
    const apiStatus = await connectingApi
    assert.equal(verifiedApiKey, 'test-openai-key')
    assert.equal(verificationCalls, 1, 'API-key onboarding must execute Pi’s provider verification call')
    assert.equal(apiStatus.method, 'api-key')
    assert.equal(apiStatus.verified, true)
    assert.equal(await readDefaultModel(), 'openai/gpt-5.6-luna', 'API-only onboarding persists a verified API-backed model for the first chat')
    const connectedMethods = await apiAuth.getConnectionsStatus()
    assert.equal(connectedMethods.apiKey.verified, true)
    assert.equal(connectedMethods.chatgpt.verified, true)
    tick += 65_000
    assert.equal((await apiSetup.getAuthStatus()).provider, 'openai', 'API setup survives the ChatGPT-first cache expiring')
    assert.equal((await apiAuth.getStatus('openai-codex')).provider, 'openai-codex')
    assert.equal((await apiSetup.getAuthStatus()).provider, 'openai', 'a cached subscription cannot override the selected API route')
    const disconnectedMethods = await apiAuth.disconnect('api-key')
    assert.equal(disconnectedMethods.apiKey.configured, false)
    assert.equal(await readDefaultModel(), 'openai/gpt-5.6-luna', 'disconnecting the selected API route never opts into ChatGPT')
    assert.equal((await apiSetup.getAuthStatus()).verified, false, 'a different connected account cannot validate the selected route')

    await defaultPreferences.updateSharedFromMain({ assistantDefaultModel: 'openai/missing' })
    await apiSetup.connectApiKey('replacement-openai-key')
    assert.equal(await readDefaultModel(), 'openai/missing', 'replacement cannot replace a missing model on the same provider')
    await apiSetup.connectChatGpt()
    assert.equal((await apiSetup.getAuthStatus()).provider, 'openai-codex')
    assert.equal(await readDefaultModel(), 'openai/missing', 'subscription sign-in keeps the explicit API choice')
    await defaultPreferences.updateSharedFromMain({ assistantDefaultModel: 'openai-codex/missing' })
    const beforeChanges = await defaultPreferences.get({ surface: 'desktop' })
    await apiAuth.disconnect('chatgpt')
    await apiSetup.connectApiKey('stale-default-replacement-key')
    assert.equal((await apiSetup.getAuthStatus()).provider, 'openai')
    await apiAuth.disconnect('api-key')
    assert.equal(await readDefaultModel(), 'openai-codex/missing', 'disconnect, replacement and last removal preserve the exact unavailable ID')
    assert.deepEqual(await defaultPreferences.get({ surface: 'desktop' }), beforeChanges, 'no temporary fallback writes or preference events')

    let releaseRemoval: (() => void) | null = null
    let removalStarted: (() => void) | null = null
    const removalStartedPromise = new Promise<void>((resolve) => { removalStarted = resolve })
    const serializedDisconnect = new OpenAIConnectionService({
        now,
        openExternal: () => undefined,
        loadAccount: async () => ({
            buildChatGptAccountStatus: async () => ({ provider: 'openai-codex', status: { configured: false } })
        }),
        loadSdk: async () => ({
            loginZyraAuth: async () => undefined,
            configureZyraOpenAIApiKey: async () => ({ model: 'openai/gpt-5.6-luna' }),
            verifyZyraOpenAIApiAuth: async () => ({ model: 'openai/gpt-5.6-luna' }),
            getZyraAuthStatus: async () => ({ provider: 'openai', status: { configured: false } }),
            removeZyraAuth: async () => {
                removalStarted?.()
                await new Promise<void>((resolve) => { releaseRemoval = resolve })
            }
        })
    })
    const firstDisconnect = serializedDisconnect.disconnect('api-key')
    await removalStartedPromise
    await assert.rejects(serializedDisconnect.disconnect('chatgpt'), /Wait for the current OpenAI connection action/)
    releaseRemoval?.()
    await firstDisconnect

    let removalCalls = 0
    const failedRemoval = new OpenAIConnectionService({
        now,
        openExternal: () => undefined,
        loadAccount: async () => ({
            buildChatGptAccountStatus: async () => ({ provider: 'openai-codex', status: { configured: true }, usage: {} })
        }),
        loadSdk: async () => ({
            loginZyraAuth: async () => undefined,
            configureZyraOpenAIApiKey: async () => ({ model: 'openai/gpt-5.6-luna' }),
            verifyZyraOpenAIApiAuth: async () => ({ model: 'openai/gpt-5.6-luna' }),
            getZyraAuthStatus: async () => ({ provider: 'openai', status: { configured: true } }),
            removeZyraAuth: async () => { removalCalls += 1; throw new Error('removal failed') }
        })
    })
    await assert.rejects(failedRemoval.disconnect('api-key'), /removal failed/)
    assert.equal(removalCalls, 1, 'a failed removal surfaces once without a fallback or retry')

    let chatConnected = false
    let openedUrl: string | null = null
    let chatStatusCalls = 0
    let chatStatusOptions: { includeUsage?: boolean; refreshCredential?: boolean } | undefined
    const chatAuth = new OpenAIConnectionService({
        now,
        openExternal: (url) => { openedUrl = url },
        loadAccount: async () => ({
            buildChatGptAccountStatus: async (_provider?: string, options?: { includeUsage?: boolean; refreshCredential?: boolean }) => {
                chatStatusCalls += 1
                chatStatusOptions = options
                return chatConnected
                    ? { provider: 'openai-codex', status: { configured: true }, usage: {} }
                    : { provider: 'openai-codex', status: { configured: false } }
            }
        }),
        loadSdk: async () => ({
            loginZyraAuth: async (_provider: string, options: Record<string, unknown>) => {
                const onAuth = options.onAuth as (info: { url: string }) => void
                onAuth({ url: 'https://auth.openai.test/' })
                chatConnected = true
            },
            configureZyraOpenAIApiKey: async () => undefined,
            verifyZyraOpenAIApiAuth: async () => ({ ok: true }),
            getZyraAuthStatus: async () => ({ provider: 'openai', status: { configured: false } }),
            removeZyraAuth: async () => undefined
        })
    })
    const chatStatus = await chatAuth.connectChatGpt()
    assert.equal(openedUrl, 'https://auth.openai.test/')
    assert.equal(chatStatus.method, 'chatgpt')
    assert.equal(chatStatus.verified, true)
    assert.deepEqual(chatStatusOptions, { includeUsage: false, refreshCredential: false })
    const callsAfterConnect = chatStatusCalls
    assert.equal((await chatAuth.getStatus()).verified, true)
    assert.equal(chatStatusCalls, callsAfterConnect, 'a just-verified connection must make the Continue checkpoint instant')

    let resolveLoginStarted!: () => void
    const loginStarted = new Promise<void>(resolve => { resolveLoginStarted = resolve })
    let cancelledLoginWrites = 0
    let cancelledLoginCalls = 0
    const cancellableAuth = new OpenAIConnectionService({
        now,
        openExternal: () => undefined,
        loadAccount: async () => ({
            buildChatGptAccountStatus: async () => ({ provider: 'openai-codex', status: { configured: cancelledLoginWrites > 0 }, usage: cancelledLoginWrites > 0 ? {} : undefined })
        }),
        loadSdk: async () => ({
            loginZyraAuth: async (_provider: string, options: Record<string, unknown>) => {
                cancelledLoginCalls += 1
                if (cancelledLoginCalls === 1) {
                    const signal = options.signal as AbortSignal
                    resolveLoginStarted()
                    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
                }
                cancelledLoginWrites += 1
            },
            configureZyraOpenAIApiKey: async () => ({ model: 'openai/gpt-5.6-luna' }),
            verifyZyraOpenAIApiAuth: async () => ({ model: 'openai/gpt-5.6-luna' }),
            getZyraAuthStatus: async () => ({ provider: 'openai-codex', status: { configured: cancelledLoginWrites > 0 } }),
            removeZyraAuth: async () => undefined
        })
    })
    const cancelledAttempt = cancellableAuth.connectChatGpt('device-code')
    const rejectedAttempt = assert.rejects(cancelledAttempt, (failure: unknown) => Boolean(failure && typeof failure === 'object' && 'code' in failure && failure.code === 'ZYRA_OAUTH_CANCELLED'))
    await loginStarted
    const blockedKey = assert.rejects(cancellableAuth.connectApiKey('fixture'), /Wait for the current OpenAI connection action/)
    assert.equal(await cancellableAuth.cancelChatGpt(), true)
    await blockedKey
    await rejectedAttempt
    assert.equal(cancelledLoginWrites, 0)
    assert.equal(cancellableAuth.getChatGptDeviceCode(), null)
    assert.equal((await cancellableAuth.connectChatGpt()).verified, true, 'a new sign-in can start after cancellation')
    assert.equal(cancelledLoginWrites, 1)

    const usageFallback = new OpenAIConnectionService({
        now,
        openExternal: () => undefined,
        loadAccount: async () => ({
            buildChatGptAccountStatus: async () => ({
                provider: 'openai-codex',
                status: { configured: true },
                usageError: 'temporarily unavailable',
                tokenExpiresAt: '2099-08-15T10:00:00.000Z'
            })
        }),
        loadSdk: async () => ({
            loginZyraAuth: async () => undefined,
            configureZyraOpenAIApiKey: async () => undefined,
            verifyZyraOpenAIApiAuth: async () => ({ ok: true }),
            getZyraAuthStatus: async () => ({ provider: 'openai', status: { configured: false } }),
            removeZyraAuth: async () => undefined
        })
    })
    assert.equal((await usageFallback.getStatus()).verified, true, 'a valid token survives a temporary usage lookup failure')
}

function createAuth() {
    return new OpenAIConnectionService({
        now,
        openExternal: () => undefined,
        loadAccount: async () => ({
            buildChatGptAccountStatus: async () => connected
                ? { provider: 'openai-codex', status: { configured: true }, usage: {} }
                : { provider: 'openai-codex', status: { configured: false } }
        }),
        loadSdk: async () => ({
            loginZyraAuth: async () => undefined,
            configureZyraOpenAIApiKey: async () => undefined,
            verifyZyraOpenAIApiAuth: async () => ({ ok: true }),
            getZyraAuthStatus: async () => ({ provider: 'openai', status: { configured: false } }),
            removeZyraAuth: async () => undefined
        })
    })
}

async function verifySetupRoutes() {
    const path = join(root, 'setup', 'local-agent.json')
    const preferences = new DevicePreferencesService(join(root, 'setup', 'route-preferences.json'), now)
    const remembered = 'openai-codex/unavailable'
    const agent = { provider: 'muse', label: 'Meta Muse Code', verified: true, accountVerified: false, model: 'muse/family/model' }
    const routes = [
        { provider: 'anthropic', label: 'Claude API', verified: true },
        { provider: 'grok-build', label: 'Grok Build', verified: true },
        agent
    ]
    const create = () => new OnboardingService(path, preferences, createAuth(), now, undefined, async () => routes)
    const setup = create()
    await setup.commitStep({ expectedRevision: 0, step: 'welcome' })
    assert.equal((await setup.getAuthStatus()).method, 'chatgpt')
    const choice = preferences.updateSharedFromMain({ assistantDefaultModel: remembered })
    await Promise.all([choice, setup.providerConnected(agent.provider, agent.model)])
    assert.equal((await preferences.getNewChatWebDefaults()).model, remembered, 'an earlier queued composer selection wins')
    const status = await setup.getAuthStatus()
    assert.equal(status.provider, agent.provider)
    assert.equal(status.verified, true, 'model discovery does not require account verification')
    assert.equal(status.method, 'local-agent')
    assert.equal(status.label, 'Meta Muse Code connected')
    await setup.commitStep({ expectedRevision: 1, step: 'connect-openai' })
    await setup.commitStep({ expectedRevision: 2, step: 'appearance', selection: appearanceSelection })
    await setup.commitStep({ expectedRevision: 3, step: 'projects', selection: { projectsFolder: projectsPath } })
    const review = create()
    assert.equal((await review.initialize()).record?.data.auth?.method, 'local-agent')
    assert.equal((await review.getAuthStatus()).provider, agent.provider)
    agent.verified = false
    await assert.rejects(review.commitStep({ expectedRevision: 4, step: 'review' }), /Reconnect the selected provider/)
    agent.verified = true
    const complete = await review.commitStep({ expectedRevision: 4, step: 'review' })
    assert.equal(complete.record?.data.auth?.provider, agent.provider, 'review must not fall back to ChatGPT or the first listed provider')
    assert.equal((await create().initialize()).accessAllowed, true)
    assert.equal((await preferences.getNewChatWebDefaults()).model, remembered)
    await preferences.updateSharedFromMain({ assistantDefaultModel: '' })
    await review.providerConnected(agent.provider, agent.model)
    await review.connectChatGpt()
    assert.equal((await preferences.getNewChatWebDefaults()).model, '', 'Settings cannot seed even an empty selection')
    await review.beginReview({ expectedRevision: 5 })
    await review.commitStep({ expectedRevision: 6, step: 'welcome' })
    await review.providerConnected('grok-build', 'grok-build/fixture')
    assert.equal((await review.getAuthStatus()).provider, 'grok-build')
    assert.equal((await preferences.getNewChatWebDefaults()).model, '', 'optional setup review is not first run')

    const freshPath = join(root, 'setup', 'new-agent.json')
    const fresh = () => new OnboardingService(freshPath, preferences, createAuth(), now, undefined, async () => routes)
    const first = fresh()
    await first.commitStep({ expectedRevision: 0, step: 'welcome' })
    await first.providerConnected(agent.provider, agent.model)
    assert.equal((await preferences.getNewChatWebDefaults()).model, agent.model, 'first run seeds the entire nested model ID')
    assert.equal((await fresh().getAuthStatus()).provider, agent.provider, 'a restart before Continue recognizes the selected model provider')
    await first.providerConnected('anthropic', 'anthropic/another')
    assert.equal((await first.getAuthStatus()).provider, 'anthropic')
    assert.equal((await preferences.getNewChatWebDefaults()).model, agent.model, 'linking a second provider leaves the seed alone')

    const chatPreferences = new DevicePreferencesService(join(root, 'setup', 'chat-preferences.json'), now)
    const chatSetup = new OnboardingService(join(root, 'setup', 'chat-first.json'), chatPreferences, createAuth(), now)
    await chatSetup.commitStep({ expectedRevision: 0, step: 'welcome' })
    await chatSetup.connectChatGpt()
    assert.equal((await chatPreferences.getNewChatWebDefaults()).model, 'openai-codex/gpt-5.6-sol')
    await chatSetup.providerConnected('claude-code', 'claude-code/fixture')
    assert.equal((await chatPreferences.getNewChatWebDefaults()).model, 'openai-codex/gpt-5.6-sol')
}

function assertDeferred(snapshot: OnboardingSnapshot) {
    assert.ok(snapshot.record)
    assert.equal(snapshot.record.data.providerSkipped, true)
    assert.equal('auth' in snapshot.record.data, false, 'deferring a provider is not a connection')
}

async function reachReview(service: OnboardingService, revision: number) {
    await service.commitStep({ expectedRevision: revision, step: 'appearance', selection: appearanceSelection })
    return service.commitStep({ expectedRevision: revision + 1, step: 'projects', selection: { projectsFolder: projectsPath } })
}

async function verifyDeferredProvider() {
    const path = join(root, 'setup', 'deferred.json')
    const preferences = new DevicePreferencesService(join(root, 'setup', 'deferred-preferences.json'), now)
    let checks = 0
    const create = () => new OnboardingService(path, preferences, createAuth(), now, undefined, async () => {
        checks++
        return []
    })
    const setup = create()
    const skip = { expectedRevision: 1, step: 'connect-openai', skipProvider: true } as const
    await assert.rejects(setup.commitStep({ ...skip, expectedRevision: 0 }), /Finish the welcome/)
    await setup.commitStep({ expectedRevision: 0, step: 'welcome' })
    await assert.rejects(setup.commitStep({ ...skip, expectedRevision: 0 }), /expected revision 0, found 1/)
    await assert.rejects(setup.commitStep({ expectedRevision: 1, step: 'connect-openai' }), /Connect a model provider/)
    for (const malformed of [
        ...[false, 'true', 1, null, undefined, {}].map(skipProvider => ({ ...skip, skipProvider })),
        { ...skip, expectedRevision: '1' }, { ...skip, auth: { verified: true } }, Object.create(skip)
    ]) {
        await assert.rejects(setup.commitStep(malformed), /skip/i)
    }
    assert.equal(checks, 1, 'only ordinary Continue should have checked for a connection')
    const skipped = await setup.commitStep(skip)
    assertDeferred(skipped)
    assert.equal(skipped.record?.currentStep, 'appearance')
    assert.deepEqual(skipped.record?.completedSteps, ['welcome', 'connect-openai'])
    assert.equal(skipped.accessAllowed, false)
    assert.equal(setup.isAccessAllowed(), false)
    await assert.rejects(setup.commitStep(skip), /expected revision 1, found 2/)
    await assert.rejects(setup.navigate({ expectedRevision: 2, step: 'review' }), /in order/)
    assertDeferred(await setup.updateAppearance({ expectedRevision: 2, selection: appearanceSelection }))

    const resumed = create()
    assertDeferred(await resumed.initialize())
    const review = await reachReview(resumed, 3)
    assertDeferred(review)
    assert.equal(review.accessAllowed, false)
    const finishing = create()
    assertDeferred(await finishing.initialize())
    await assert.rejects(finishing.commitStep({ ...skip, expectedRevision: 5, step: 'review' } as CommitOnboardingStepInput), /skip/i)
    const complete = await finishing.commitStep({ expectedRevision: 5, step: 'review' })
    assertDeferred(complete)
    assert.equal(complete.accessAllowed, true)
    assert.equal(complete.showOnboarding, false)
    assert.equal(checks, 1, 'neither skip nor deferred review should probe providers')
    const stored = JSON.parse(await readFile(path, 'utf8'))
    assert.equal(stored.data.providerSkipped, true)
    assert.equal('auth' in stored.data, false)

    const reopened = create()
    assertDeferred(await reopened.initialize())
    assert.equal(reopened.isAccessAllowed(), true)
    assert.equal(reopened.shouldShowOnboarding(), false)
    assert.equal((await reopened.getAuthStatus()).verified, false, 'setup completion grants no authentication')
    assertDeferred(await reopened.beginReview({ expectedRevision: 6 }))
    const reviewing = create()
    const active = await reviewing.initialize()
    assertDeferred(active)
    assert.ok(active.accessAllowed && active.showOnboarding)
    await reviewing.commitStep({ expectedRevision: 7, step: 'welcome' })
    await assert.rejects(reviewing.commitStep({ expectedRevision: 8, step: 'connect-openai' }), /Connect a model provider/)
    assertDeferred(await reviewing.commitStep({ ...skip, expectedRevision: 8 }))
    assertDeferred(await reachReview(reviewing, 9))
    assertDeferred(await reviewing.commitStep({ expectedRevision: 11, step: 'review' }))
    await reviewing.beginReview({ expectedRevision: 12 })
    const cancelled = await create().cancelReview({ expectedRevision: 13 })
    assertDeferred(cancelled)
    assert.equal(cancelled.showOnboarding, false)
    assert.equal((await create().initialize()).accessAllowed, true)
    assert.equal((await preferences.getNewChatWebDefaults()).model, '')

    for (const data of [
        { ...stored.data, providerSkipped: undefined }, { ...stored.data, providerSkipped: 'true' },
        { ...stored.data, providerSkipped: false }, { ...stored.data, auth: null },
        { ...stored.data, auth: { method: 'chatgpt', verifiedAt: stored.updatedAt } },
        { ...stored.data, appearance: undefined }, { ...stored.data, projects: undefined }
    ]) {
        await writeFile(path, JSON.stringify({ ...stored, data }))
        const invalid = await create().initialize()
        assert.equal(invalid.accessAllowed, false)
        assert.equal(invalid.recovery?.reason, 'invalid-current-schema')
        assert.ok(invalid.recovery?.backupPath)
    }
}

async function verifyConnectionAfterSkip() {
    const path = join(root, 'setup', 'revisit.json')
    const preferences = new DevicePreferencesService(join(root, 'setup', 'revisit-preferences.json'), now)
    const agent = { provider: 'muse', label: 'Meta Muse Code', verified: false }
    const create = () => new OnboardingService(path, preferences, createAuth(), now, undefined, async () => [agent])
    const setup = create()
    await setup.commitStep({ expectedRevision: 0, step: 'welcome' })
    await setup.commitStep({ expectedRevision: 1, step: 'connect-openai', skipProvider: true })
    await setup.navigate({ expectedRevision: 2, step: 'connect-openai' })
    await assert.rejects(setup.commitStep({ expectedRevision: 3, step: 'connect-openai' }), /Connect a model provider/)
    assertDeferred(await setup.getState())
    agent.verified = true
    await setup.providerConnected(agent.provider, 'muse/family/model')
    assertDeferred(await setup.getState())
    assert.equal((await preferences.getNewChatWebDefaults()).model, '', 'a deferred checkpoint cannot seed a model')
    const verified = await setup.commitStep({ expectedRevision: 3, step: 'connect-openai' })
    assert.equal(verified.record?.data.auth?.method, 'local-agent')
    assert.equal(verified.record?.data.providerSkipped, undefined)
    await reachReview(setup, 4)
    const review = create()
    assert.equal((await review.initialize()).record?.data.providerSkipped, undefined)
    agent.verified = false
    await assert.rejects(review.commitStep({ expectedRevision: 6, step: 'review' }), /Reconnect the selected provider/)
    // A failed verification at first-run Review must still leave an explicit way to finish offline.
    await review.navigate({ expectedRevision: 6, step: 'connect-openai' })
    assertDeferred(await review.commitStep({ expectedRevision: 7, step: 'connect-openai', skipProvider: true }))
    await reachReview(review, 8)
    assertDeferred(await review.commitStep({ expectedRevision: 10, step: 'review' }))

    agent.verified = true
    await review.beginReview({ expectedRevision: 11 })
    await review.commitStep({ expectedRevision: 12, step: 'welcome' })
    await review.commitStep({ expectedRevision: 13, step: 'connect-openai' })
    await reachReview(review, 14)
    const complete = await review.commitStep({ expectedRevision: 16, step: 'review' })
    assert.equal(complete.record?.data.auth?.provider, agent.provider)
    assert.equal(complete.record?.data.providerSkipped, undefined)

    const remembered = 'anthropic/remembered'
    await preferences.updateSharedFromMain({ assistantDefaultModel: remembered })
    await review.beginReview({ expectedRevision: 17 })
    await review.commitStep({ expectedRevision: 18, step: 'welcome' })
    const kept = await review.commitStep({ expectedRevision: 19, step: 'connect-openai', skipProvider: true })
    assert.deepEqual(kept.record?.data.auth, complete.record?.data.auth, 'skip during review keeps the confirmed route')
    assert.equal(kept.record?.data.providerSkipped, undefined)
    await reachReview(review, 20)
    agent.verified = false
    await assert.rejects(create().commitStep({ expectedRevision: 22, step: 'review' }), /Reconnect the selected provider/)
    agent.verified = true
    const saved = await create().commitStep({ expectedRevision: 22, step: 'review' })
    assert.equal(saved.record?.data.auth?.provider, agent.provider)
    assert.equal((await preferences.getNewChatWebDefaults()).model, remembered)
}

try {
    await verifyOpenAiConnectionContract()
    await verifySetupRoutes()
    const preferences = new DevicePreferencesService(preferencesPath, now)
    connected = false
    await verifyDeferredProvider()
    await verifyConnectionAfterSkip()
    const harnessOnly = new OnboardingService(join(root, 'setup', 'harness-only.json'), preferences, createAuth(), now, undefined,
        async () => [{ provider: 'opencode-harness', label: 'OpenCode', verified: true }])
    await harnessOnly.commitStep({ expectedRevision: 0, step: 'welcome' })
    assert.equal((await harnessOnly.getAuthStatus()).verified, false, 'an installed Settings-only harness cannot satisfy first setup')
    const subscriptionPath = join(root, 'setup', 'subscription-onboarding.json')
    const newSubscriptionSetup = () => new OnboardingService(subscriptionPath, preferences, createAuth(), now, undefined,
        async () => [{ provider: 'claude-code', label: 'Claude subscription', verified: true }])
    const subscription = newSubscriptionSetup()
    await subscription.initialize()
    await subscription.commitStep({ expectedRevision: 0, step: 'welcome' })
    await subscription.commitStep({ expectedRevision: 1, step: 'connect-openai' })
    const restored = await newSubscriptionSetup().initialize()
    assert.equal(restored.record?.currentStep, 'appearance')
    assert.equal(restored.record?.data.auth?.method, 'claude-code', 'a subscription must not be recorded as an API key')
    connected = true
    const service = new OnboardingService(onboardingPath, preferences, createAuth(), now)
    let snapshot = await service.initialize()
    assert.equal(snapshot.accessAllowed, false)
    assert.equal(service.shouldShowOnboarding(), true)
    assert.equal(snapshot.record?.currentStep, 'welcome')
    assert.equal(snapshot.record?.revision, 0)

    await assert.rejects(
        service.navigate({ expectedRevision: 0, step: 'appearance' }),
        /Complete setup steps in order/
    )

    snapshot = await service.commitStep({ expectedRevision: 0, step: 'welcome' })
    assert.equal(snapshot.record?.currentStep, 'connect-openai')
    assert.equal(snapshot.record?.revision, 1)
    const resumedCheckpoint = await new OnboardingService(onboardingPath, preferences, createAuth(), now).initialize()
    assert.equal(resumedCheckpoint.record?.currentStep, 'connect-openai', 'a restart must resume the exact committed checkpoint')
    assert.equal(resumedCheckpoint.record?.revision, 1)
    await assert.rejects(
        service.commitStep({ expectedRevision: 0, step: 'connect-openai' }),
        /expected revision 0, found 1/
    )

    snapshot = await service.commitStep({ expectedRevision: 1, step: 'connect-openai' })
    snapshot = await service.updateAppearance({
        expectedRevision: 2,
        selection: appearanceSelection
    })
    assert.equal(snapshot.record?.currentStep, 'appearance', 'saving a theme must not advance setup')
    assert.deepEqual(snapshot.record?.data.appearance, appearanceSelection, 'the selected theme must be resumable before Continue')
    const appearanceCheckpoint = await new OnboardingService(onboardingPath, preferences, createAuth(), now).initialize()
    assert.equal(appearanceCheckpoint.record?.currentStep, 'appearance', 'saving a theme must resume on the same setup page')
    assert.deepEqual(appearanceCheckpoint.record?.data.appearance, appearanceSelection, 'a restart must retain the selected theme before Continue')
    const savedAppearance = await preferences.get({ surface: 'desktop' })
    assert.equal(savedAppearance.settings.appearanceLightTheme, appearanceSelection.appearanceLightTheme)
    assert.equal(savedAppearance.settings.appearanceDarkTheme, appearanceSelection.appearanceDarkTheme)
    snapshot = await service.commitStep({
        expectedRevision: 3,
        step: 'appearance',
        selection: appearanceSelection
    })
    snapshot = await service.commitStep({
        expectedRevision: 4,
        step: 'projects',
        selection: { projectsFolder: projectsPath }
    })
    assert.equal(snapshot.record?.currentStep, 'review')
    snapshot = await service.commitStep({ expectedRevision: 5, step: 'review' })
    assert.equal(snapshot.accessAllowed, true)
    assert.equal(snapshot.showOnboarding, false)
    assert.equal(snapshot.record?.status, 'completed')
    assert.equal(snapshot.record?.revision, 6)
    assert.equal(service.shouldShowOnboarding(), false)

    const stored = await readFile(onboardingPath, 'utf8')
    assert.equal(stored.includes('test-openai-key'), false, 'onboarding persistence must never contain a credential')
    assert.equal(stored.includes('webSearch'), false, 'web defaults must not be serialized as a setup decision')
    assert.equal((await readdir(join(root, 'setup'))).some((name) => name.includes('.tmp-')), false, 'atomic temp files must be cleaned up')

    const webDefaults = await preferences.getNewChatWebDefaults()
    assert.deepEqual(webDefaults, { webSearch: true, webFetch: true, model: '', effort: 'medium', runtimeMode: 'auto-review' }, 'new installs enable both web tools and use shared Auto review by default')
    assert.equal(await validateOnboardingProjectsFolder(projectsPath), await realpath(projectsPath))
    await assert.rejects(validateOnboardingProjectsFolder(join(root, 'missing')), /existing projects folder/)
    await assert.rejects(validateOnboardingProjectsFolder(parse(root).root), /bounded projects folder/)

    connected = false
    const restarted = new OnboardingService(onboardingPath, preferences, createAuth(), now)
    const remembered = await restarted.initialize()
    assert.equal(remembered.accessAllowed, true, 'later auth expiry must not invalidate completed onboarding')

    const review = await restarted.beginReview({ expectedRevision: 6 })
    assert.equal(review.accessAllowed, true, 'review mode must preserve completed access')
    assert.equal(review.showOnboarding, true)
    assert.equal(review.record?.reviewActive, true)
    assert.equal(restarted.shouldShowOnboarding(), true)
    const resumedReview = new OnboardingService(onboardingPath, preferences, createAuth(), now)
    assert.equal((await resumedReview.initialize()).record?.reviewActive, true, 'review progress must resume after close')
    const cancelled = await resumedReview.cancelReview({ expectedRevision: 7 })
    assert.equal(cancelled.showOnboarding, false)
    assert.equal(cancelled.record?.status, 'completed')
    assert.equal(resumedReview.shouldShowOnboarding(), false)

    await assert.rejects(
        resumedReview.beginReview({ expectedRevision: 8, invalidateCompletion: true }),
        /Explicit confirmation/
    )

    const legacyCompletedRecord = {
        schemaVersion: 1,
        flowVersion: 1,
        revision: 11,
        status: 'completed',
        currentStep: 'review',
        completedSteps: ['welcome', 'connect-openai', 'appearance', 'web-access', 'projects', 'review'],
        reviewActive: false,
        startedAt: '2026-08-14T08:00:00.000Z',
        updatedAt: '2026-08-14T09:00:00.000Z',
        completedAt: '2026-08-14T09:00:00.000Z',
        data: {
            auth: { method: 'chatgpt', verifiedAt: '2026-08-14T08:10:00.000Z' },
            appearance: appearanceSelection,
            web: { webSearch: false, webFetch: true },
            projects: { projectsFolder: projectsPath }
        }
    }
    const legacySkipPath = join(root, 'setup', 'flow-v1-invalid-skip.json')
    await writeFile(legacySkipPath, JSON.stringify({
        ...legacyCompletedRecord,
        data: { ...legacyCompletedRecord.data, auth: undefined, providerSkipped: true }
    }))
    const legacySkip = await new OnboardingService(legacySkipPath, preferences, createAuth(), now).initialize()
    assert.equal(legacySkip.recovery?.reason, 'invalid-current-schema', 'a legacy record cannot assert a decision that did not exist')
    const legacyCompletedPath = join(root, 'setup', 'flow-v1-completed.json')
    await writeFile(legacyCompletedPath, JSON.stringify(legacyCompletedRecord))
    const migratedCompleted = await new OnboardingService(legacyCompletedPath, preferences, createAuth(), now).initialize()
    assert.equal(migratedCompleted.accessAllowed, true, 'removing the web step must preserve completed devices')
    assert.equal(migratedCompleted.record?.flowVersion, 2)
    assert.equal(migratedCompleted.record?.revision, 12)
    assert.equal(migratedCompleted.record?.completedAt, legacyCompletedRecord.completedAt)
    assert.equal((migratedCompleted.record?.completedSteps as readonly string[] | undefined)?.includes('web-access'), false)
    assert.equal(JSON.parse(await readFile(legacyCompletedPath, 'utf8')).flowVersion, 2, 'flow migration must persist atomically')
    assert.equal((await new OnboardingService(legacyCompletedPath, preferences, createAuth(), now).initialize()).record?.revision, 12, 'flow migration must be idempotent after restart')

    const { appearanceLightTheme: _removedLightTheme, ...pairlessAppearance } = appearanceSelection
    const pairlessCurrentPath = join(root, 'setup', 'flow-v2-pairless.json')
    await writeFile(pairlessCurrentPath, JSON.stringify({
        ...legacyCompletedRecord,
        flowVersion: 2,
        revision: 20,
        completedSteps: ['welcome', 'connect-openai', 'appearance', 'projects', 'review'],
        data: { ...legacyCompletedRecord.data, appearance: pairlessAppearance }
    }))
    const pairlessCurrent = await new OnboardingService(pairlessCurrentPath, preferences, createAuth(), now).initialize()
    assert.equal(pairlessCurrent.accessAllowed, true, 'existing v2 records without a light half must remain completed')
    assert.equal(pairlessCurrent.record?.data.appearance?.appearanceLightTheme, 'light', 'missing light halves migrate in memory to Zyra Light')

    const invalidPairPath = join(root, 'setup', 'flow-v2-invalid-theme-pair.json')
    await writeFile(invalidPairPath, JSON.stringify({
        ...legacyCompletedRecord,
        flowVersion: 2,
        revision: 21,
        completedSteps: ['welcome', 'connect-openai', 'appearance', 'projects', 'review'],
        data: {
            ...legacyCompletedRecord.data,
            appearance: { ...appearanceSelection, appearanceLightTheme: 'forest' }
        }
    }))
    const invalidPair = await new OnboardingService(invalidPairPath, preferences, createAuth(), now).initialize()
    assert.equal(invalidPair.accessAllowed, false, 'a dark theme cannot be trusted as the saved light half')
    assert.equal(invalidPair.recovery?.reason, 'invalid-current-schema')

    const legacyWebStepPath = join(root, 'setup', 'flow-v1-web-step.json')
    await writeFile(legacyWebStepPath, JSON.stringify({
        schemaVersion: 1,
        flowVersion: 1,
        revision: 4,
        status: 'in-progress',
        currentStep: 'web-access',
        completedSteps: ['welcome', 'connect-openai', 'appearance'],
        reviewActive: false,
        startedAt: '2026-08-14T08:00:00.000Z',
        updatedAt: '2026-08-14T08:20:00.000Z',
        completedAt: null,
        data: {
            auth: { method: 'chatgpt', verifiedAt: '2026-08-14T08:10:00.000Z' },
            appearance: appearanceSelection
        }
    }))
    const migratedWebStep = await new OnboardingService(legacyWebStepPath, preferences, createAuth(), now).initialize()
    assert.equal(migratedWebStep.record?.currentStep, 'projects', 'an unfinished removed web step must resume at the next useful decision')
    assert.equal(migratedWebStep.record?.flowVersion, 2)
    assert.equal(migratedWebStep.record?.revision, 5)

    const legacyBacktrackedPath = join(root, 'setup', 'flow-v1-backtracked-web-step.json')
    await writeFile(legacyBacktrackedPath, JSON.stringify({
        ...legacyCompletedRecord,
        revision: 8,
        status: 'in-progress',
        currentStep: 'web-access',
        completedSteps: ['welcome', 'connect-openai', 'appearance', 'web-access', 'projects'],
        completedAt: null
    }))
    const migratedBacktracked = await new OnboardingService(legacyBacktrackedPath, preferences, createAuth(), now).initialize()
    assert.equal(migratedBacktracked.record?.currentStep, 'review', 'a backtracked removed step must not make the user repeat Projects')
    assert.equal(migratedBacktracked.record?.revision, 9)

    const invalidLegacyPath = join(root, 'setup', 'flow-v1-invalid-completed.json')
    await writeFile(invalidLegacyPath, JSON.stringify({
        ...legacyCompletedRecord,
        revision: 14,
        data: {
            auth: legacyCompletedRecord.data.auth,
            appearance: legacyCompletedRecord.data.appearance,
            projects: legacyCompletedRecord.data.projects
        }
    }))
    const invalidLegacy = await new OnboardingService(invalidLegacyPath, preferences, createAuth(), now).initialize()
    assert.equal(invalidLegacy.accessAllowed, false, 'an invalid v1 completion must never be relaxed into a valid v2 completion')
    assert.equal(invalidLegacy.recovery?.reason, 'invalid-current-schema')
    assert.ok(invalidLegacy.recovery?.backupPath)

    const corruptPath = join(root, 'setup', 'corrupt-onboarding.json')
    await writeFile(corruptPath, '{not json')
    const corruptService = new OnboardingService(corruptPath, preferences, createAuth(), now)
    const recovered = await corruptService.initialize()
    assert.equal(recovered.accessAllowed, false)
    assert.equal(recovered.recovery?.reason, 'corrupt')
    assert.ok(recovered.recovery?.backupPath, 'corrupt setup must be backed up instead of trusted')

    const futurePath = join(root, 'setup', 'future-onboarding.json')
    const futureContents = JSON.stringify({ schemaVersion: 99, revision: 42, status: 'completed' })
    await writeFile(futurePath, futureContents)
    const futureService = new OnboardingService(futurePath, preferences, createAuth(), now)
    const future = await futureService.initialize()
    assert.equal(future.blockedReason, 'future-schema')
    assert.equal(future.accessAllowed, false)
    assert.equal(await readFile(futurePath, 'utf8'), futureContents, 'future schema data must remain untouched')

    const futureFlowPath = join(root, 'setup', 'future-flow-onboarding.json')
    const futureFlowContents = JSON.stringify({ schemaVersion: 1, flowVersion: 7, revision: 2, status: 'in-progress' })
    await writeFile(futureFlowPath, futureFlowContents)
    const futureFlowService = new OnboardingService(futureFlowPath, preferences, createAuth(), now)
    assert.equal((await futureFlowService.initialize()).blockedReason, 'future-schema')
    assert.equal(await readFile(futureFlowPath, 'utf8'), futureFlowContents, 'future flow versions must remain untouched')

    const concurrentPath = join(root, 'setup', 'concurrent-onboarding.json')
    const concurrent = new OnboardingService(concurrentPath, preferences, createAuth(), now)
    await concurrent.initialize()
    await concurrent.commitStep({ expectedRevision: 0, step: 'welcome' })
    connected = true
    const concurrentResults = await Promise.allSettled([
        concurrent.commitStep({ expectedRevision: 1, step: 'connect-openai' }),
        concurrent.commitStep({ expectedRevision: 1, step: 'connect-openai' })
    ])
    assert.equal(concurrentResults.filter((result) => result.status === 'fulfilled').length, 1)
    assert.equal(concurrentResults.filter((result) => result.status === 'rejected').length, 1, 'serialized writes must reject a stale concurrent revision')
    assert.equal((await concurrent.getState()).record?.currentStep, 'appearance')

    connected = false
    const providerPath = join(root, 'setup', 'claude-onboarding.json')
    const additionalConnections = async () => [{ provider: 'anthropic', label: 'Claude API', verified: true }]
    const providerService = new OnboardingService(providerPath, preferences, createAuth(), now, undefined, additionalConnections)
    let providerSnapshot = await providerService.initialize()
    providerSnapshot = await providerService.commitStep({ expectedRevision: providerSnapshot.record!.revision, step: 'welcome' })
    providerSnapshot = await providerService.commitStep({ expectedRevision: providerSnapshot.record!.revision, step: 'connect-openai' })
    assert.equal(providerSnapshot.record?.data.auth?.provider, 'anthropic')
    assert.equal(providerSnapshot.record?.currentStep, 'appearance')
    const providerRestored = await new OnboardingService(providerPath, preferences, createAuth(), now, undefined, additionalConnections).initialize()
    assert.equal(providerRestored.record?.data.auth?.label, 'Claude API connected')
    console.log('onboarding state and persistence: ok')
} finally {
    await rm(root, { recursive: true, force: true })
}
