import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import type { Worker } from 'node:worker_threads'
import { mock } from 'bun:test'
import { ProviderWorkerClient } from '../src/main/setup/provider-worker-client'
import { isBrowserDevscopeBridgePath } from '../src/shared/browser-assistant-bridge'
import { ONBOARDING_IPC, isLocalAgentId, type ClaudeCodeConnectInput, type LocalAgentId } from '../src/shared/onboarding/contracts'
import type { DevScopeOnboardingApi } from '../src/shared/contracts/devscope-api'

// Exercise both sides of the production worker protocol. Only the native transports,
// provider implementations and persistence are doubles. No CLI, SDK or profile is loaded.
const provider = 'claude-code'
const connection = { provider, label: 'Claude Code', model: 'claude-code/fixture', verified: true }
const status = { installed: true, signedIn: true, plan: 'pro', version: '1.2.3' }
const consent = { riskAcknowledged: true, signIn: true } as const
const requests: any[] = [], replies: any[] = []
const port = new EventEmitter()
let terminated = false
class FixtureWorker extends EventEmitter {
    unref() {}
    async terminate() { terminated = true; return 0 }
    postMessage(request: any) {
        requests.push(request)
        queueMicrotask(() => port.emit('message', structuredClone(request)))
    }
}
const worker = new FixtureWorker()
const client = new ProviderWorkerClient(() => worker as unknown as Worker)
mock.module('../src/main/setup/provider-worker-client', () => ({ getSharedProviderWorkerClient: () => client }))
mock.module('node:worker_threads', () => ({ parentPort: Object.assign(port, {
    postMessage(reply: any) {
        replies.push(reply)
        queueMicrotask(() => worker.emit('message', structuredClone(reply)))
    }
}) }))
const unexpected = () => { throw new Error('Unexpected provider operation') }
mock.module('../../src/agents/role-model-preferences.mjs', () => ({ readRoleModels: unexpected, saveRoleModel: unexpected }))
mock.module('../../src/agents/delegation-preferences.mjs', () => ({ readDelegationPreferences: unexpected, saveDelegationPreferences: unexpected, delegationSettingsSnapshot: unexpected }))
mock.module('../../src/chatgpt-pool-service.mjs', () => ({ getChatGptAccounts: unexpected, updateChatGptAccounts: unexpected }))
mock.module('../../src/oauth-login-callbacks.mjs', () => ({ waitForAutomaticBrowserCallback: unexpected }))
mock.module('../../src/chatgpt-account.mjs', () => ({ buildChatGptAccountStatus: unexpected, fetchCodexResetCredits: unexpected, resolveChatGptAccountAuth: unexpected }))
mock.module('../../src/opencode-harness.mjs', () => ({ HARNESS_PROVIDER_ID: 'opencode-harness', detectHarness: unexpected }))
let gptSignal: AbortSignal | undefined
mock.module('../../src/desktop-openai-auth.mjs', () => ({
    configureZyraOpenAIApiKey: unexpected, getZyraAuthStatus: unexpected, removeZyraAuth: unexpected, verifyZyraOpenAIApiAuth: unexpected,
    loginZyraAuth: (_provider: string, { signal }: { signal: AbortSignal }) => new Promise((_, reject) => {
        gptSignal = signal
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
}))
mock.module('../../src/claude-code/auth.mjs', () => ({
    detectClaudeCode: (...args: unknown[]) => {
        assert.deepEqual(args, [])
        return { ...status, extra: 'private metadata' }
    }
}))
const logins: { input: ClaudeCodeConnectInput; signal: AbortSignal; finish: () => void }[] = []
let connected = false
let nativeFailure: string | undefined
const labels = { 'grok-build': 'Grok Build', antigravity: 'Google Antigravity', muse: 'Meta Muse Code' }
const agentStatus = (provider: LocalAgentId) => ({ provider, label: labels[provider], model: `${provider}/family/model`,
    verified: true, accountVerified: provider === 'antigravity', verifiedAt: '2026-12-01T00:00:00.000Z' })
const agents = new Set<LocalAgentId>()
const probes: { provider: LocalAgentId; signal: AbortSignal }[] = []
let holdProbe: Promise<void> | undefined
let badProbe: 'error' | 'unverified' | 'mismatch' | undefined
mock.module('../../src/provider-connections.mjs', () => ({
    connectHarnessProvider: () => ({ provider: 'opencode-harness', model: 'opencode-harness/fixture', verified: true }),
    disconnectHarnessProvider: unexpected,
    connectLocalAgentProvider: async (provider: LocalAgentId, options: { signal: AbortSignal }) => {
        const { signal } = options
        assert.deepEqual(Object.keys(options), ['signal'])
        assert.ok(signal instanceof AbortSignal)
        probes.push({ provider, signal })
        await holdProbe
        if (badProbe === 'error') throw new Error('private diagnostic')
        if (badProbe === 'unverified') return { ...agentStatus(provider), verified: false, accountVerified: true }
        if (badProbe === 'mismatch') return { ...agentStatus(provider), model: 'other/model' }
        if (!signal.aborted) agents.add(provider)
        return { ...agentStatus(provider), extra: 'private metadata' }
    },
    disconnectModelProvider: (id: LocalAgentId) => {
        assert.ok(agents.delete(id))
        return { provider: id, extra: 'private metadata' }
    },
    connectModelProvider: (input: { provider: string }) => {
        assert.equal(input.provider, 'anthropic')
        return { provider: 'anthropic', label: 'Claude API', model: 'anthropic/fixture', verified: true }
    },
    listModelProviders: () => [...(connected ? [connection] : []), ...Array.from(agents, id => ({ ...agentStatus(id), extra: 'private metadata' }))],
    connectClaudeCodeProvider: async (input: ClaudeCodeConnectInput, options: { signal: AbortSignal }) => {
        assert.deepEqual(Object.keys(options), ['signal'])
        const { signal } = options
        assert.ok(signal instanceof AbortSignal)
        if (nativeFailure) throw Object.assign(new Error('private diagnostic'), { code: nativeFailure })
        // Deliberately finish late after abort, to exercise both cancellation fences.
        if (input.signIn) await new Promise<void>(finish => logins.push({ input, signal, finish }))
        if (!signal.aborted) connected = true
        return { ...connection, extra: 'private metadata' }
    },
    disconnectClaudeCodeProvider: (...args: unknown[]) => {
        assert.deepEqual(args, [])
        connected = false
        return { provider }
    }
}))
await import('../../src/desktop-provider-worker.mjs')

const handlers = new Map<string, (...args: any[]) => unknown>()
function renderer(id: number) {
    return Object.assign(new EventEmitter(), { id, mainFrame: { url: 'file:///fixture/index.html' }, isDestroyed: () => false })
}
let sender = renderer(1)
const accessory = renderer(2)
const window = Object.assign(new EventEmitter(), { webContents: sender, isDestroyed: () => false })
const invoke = async (channel: string, ...args: unknown[]) => handlers.get(channel)!({ sender, senderFrame: sender.mainFrame }, ...args)
mock.module('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, ipcRenderer: { invoke }, ipcMain: {
    handle(channel: string, handler: (...args: any[]) => unknown) { assert.ok(!handlers.has(channel)); handlers.set(channel, handler) }
} }))
const refreshes: string[] = [], defaults: unknown[] = []
mock.module('../src/main/assistant', () => ({ peekAssistantService: () => ({
    refreshProviderCatalog: async (id: string) => { refreshes.push(id) }
}) }))
const { registerTrustedIpcSender } = await import('../src/main/ipc/trusted-ipc')
const { registerSetupIpcHandlers } = await import('../src/main/ipc/handlers/setup-handlers')
const { createSetupAdapter } = await import('../src/preload/adapters/setup-adapter')
const onboarding: DevScopeOnboardingApi = createSetupAdapter().onboarding
let accessAllowed = false, currentStep = 'welcome'
let savingDefault: Promise<void> | undefined
const subscribe = () => () => {}
const snapshots = new EventEmitter()
registerSetupIpcHandlers({
    onboarding: {
        subscribe: (listen: () => void) => { snapshots.on('changed', listen); return () => snapshots.off('changed', listen) },
        isAccessAllowed: () => accessAllowed,
        getState: async () => ({ record: { currentStep } }),
        providerConnected: async (id: string, model: string) => {
            assert.ok(model.startsWith(`${id}/`))
            if (!accessAllowed) { defaults.push({ assistantDefaultModel: model }); await savingDefault }
        }
    }, analytics: { subscribeStatus: subscribe },
    preferences: { subscribe, updateSharedFromMain: unexpected }
} as any, () => window as any)
const flush = () => new Promise<void>(resolve => setImmediate(resolve))
const lastLogin = () => logins.at(-1)!
const cancelled = { success: false, error: 'Claude Code authentication was cancelled.', code: 'ZYRA_CLAUDE_CODE_CANCELLED' }
async function verifyLocalAgents() {
    const channel = ONBOARDING_IPC.connectLocalAgent
    const requestCount = requests.length
    const refreshCount = refreshes.length
    const defaultCount = defaults.length
    const other = { sender: accessory, senderFrame: accessory.mainFrame }
    const connect = handlers.get(channel)!
    assert.throws(() => connect({ sender, senderFrame: { ...sender.mainFrame } }, 'muse'), /non-main-frame/)
    assert.equal((await connect(other, 'muse') as any).success, false)
    assert.equal((await handlers.get(ONBOARDING_IPC.disconnectModelProvider)!(other, 'muse') as any).success, false)
    for (const invalid of [undefined, null, 1, ['muse'], { provider: 'muse', command: 'muse' }, new String('muse'),
        'grok', 'agy', 'Muse', 'muse ', 'muse/model', '/fixture/muse', 'opencode-harness', 'claude-code', '__proto__']) {
        assert.equal(isLocalAgentId(invalid), false)
        assert.equal((await onboarding.connectLocalAgent(invalid as LocalAgentId)).success, false)
        assert.equal((await invoke(channel, invalid) as any).success, false)
    }
    for (const option of [{ command: 'muse' }, { path: '/fixture' }, { args: [] }, { env: {} }]) {
        assert.equal((await Reflect.apply(onboarding.connectLocalAgent, null, ['muse', option])).success, false)
        assert.equal((await invoke(channel, 'muse', option) as any).success, false)
        assert.equal((await invoke(ONBOARDING_IPC.disconnectModelProvider, 'muse', option) as any).success, false)
    }
    assert.equal((await invoke(ONBOARDING_IPC.disconnectModelProvider, 'muse --help') as any).success, false)
    assert.equal((await invoke(ONBOARDING_IPC.connectModelProvider, { provider: 'muse' }) as any).success, false)
    accessAllowed = false
    for (currentStep of ['welcome', 'appearance', 'projects', 'review']) {
        assert.equal((await onboarding.connectLocalAgent('muse') as any).code, 'ONBOARDING_REQUIRED')
        assert.equal((await onboarding.listModelProviders() as any).code, 'ONBOARDING_REQUIRED')
        assert.equal((await onboarding.getAuthStatus() as any).code, 'ONBOARDING_REQUIRED')
    }
    currentStep = 'connect-openai'
    assert.equal((await onboarding.connectHarness({}) as any).code, 'ONBOARDING_REQUIRED')
    assert.equal((await onboarding.detectHarness() as any).code, 'ONBOARDING_REQUIRED')
    assert.equal((await onboarding.disconnectModelProvider('muse') as any).code, 'ONBOARDING_REQUIRED')
    assert.equal(requests.length, requestCount, 'no rejected IPC input or ownership reaches the worker')
    for (const payload of [{ provider: 'unknown' }, { provider: 'muse', args: [] }]) {
        port.emit('message', { id: 9000, operation: 'connectLocalAgent', ...payload })
        await flush()
        assert.equal(replies.at(-1).type, 'error')
    }
    assert.equal(probes.length, 0)
    for (const id of ['muse', 'grok-build', 'antigravity'] as const) {
        assert.ok(isLocalAgentId(id))
        assert.deepEqual(await onboarding.connectLocalAgent(id), { success: true, connection: agentStatus(id) })
        assert.deepEqual(requests.at(-1), { id: requests.at(-1).id, operation: 'connectLocalAgent', provider: id })
        assert.deepEqual(await onboarding.listModelProviders(), { success: true, connections: [connection, agentStatus(id)] })
        accessAllowed = true
        assert.deepEqual(await onboarding.disconnectModelProvider(id), { success: true, provider: id })
        assert.deepEqual(await onboarding.listModelProviders(), { success: true, connections: [connection] })
    }
    assert.equal((await onboarding.connectHarness({})).success, true)
    assert.deepEqual(defaults.slice(defaultCount), [{ assistantDefaultModel: agentStatus('muse').model }], 'only first setup receives a seed')
    assert.deepEqual(refreshes.slice(refreshCount), ['muse', 'muse', 'grok-build', 'grok-build', 'antigravity', 'antigravity', 'opencode-harness'])
    for (badProbe of ['error', 'unverified', 'mismatch'] as const) {
        const failure = await onboarding.connectLocalAgent('muse')
        assert.ok(!failure.success)
        assert.doesNotMatch(failure.error, /private diagnostic/)
    }
    badProbe = undefined
    for (const cancel of [() => sender.emit('did-start-navigation', { isMainFrame: true }), () => window.emit('close'),
        () => sender.emit('render-process-gone'), () => snapshots.emit('changed', { accessAllowed: false, record: { currentStep: 'welcome' } })]) {
        const pending = Promise.withResolvers<void>()
        holdProbe = pending.promise
        const linking = onboarding.connectLocalAgent('muse')
        await flush()
        const { signal } = probes.at(-1)!
        const targetId = requests.at(-1).id
        sender.emit('did-start-navigation', { isMainFrame: false })
        assert.equal(signal.aborted, false)
        assert.equal((await onboarding.disconnectModelProvider('muse')).success, false)
        cancel()
        assert.equal((await linking as any).code, 'ABORT_ERR')
        assert.equal(signal.aborted, true)
        assert.deepEqual(requests.at(-1), { operation: 'cancelRequest', targetId })
        assert.equal((await onboarding.connectLocalAgent('muse')).success, false, 'no overlap while abort drains')
        pending.resolve()
        await flush()
        assert.equal(replies.at(-1).code, 'ABORT_ERR')
        assert.equal(sender.listenerCount('did-start-navigation'), 0)
        assert.equal(snapshots.listenerCount('changed'), 1)
    }
    const slow = Promise.withResolvers<void>()
    holdProbe = slow.promise
    const nativeTimeout = globalThis.setTimeout
    let expire: (() => void) | undefined
    globalThis.setTimeout = ((callback: () => void, delay: number) => {
        if (delay === 60_000) expire = callback
        return nativeTimeout(callback, delay)
    }) as typeof setTimeout
    let timed!: ReturnType<typeof onboarding.connectLocalAgent>
    try { timed = onboarding.connectLocalAgent('grok-build'); await flush() } finally { globalThis.setTimeout = nativeTimeout }
    assert.ok(expire)
    expire()
    assert.equal((await timed as any).code, 'LOCAL_AGENT_TIMEOUT')
    assert.equal(probes.at(-1)?.signal.aborted, true)
    slow.resolve()
    await flush()
    holdProbe = undefined
    assert.equal(agents.size, 0)
    assert.equal(refreshes.length, refreshCount + 7, 'no invalid, failed or cancelled action publishes a change')
}

try {
    for (const name of ['connectClaudeCode', 'detectClaudeCode', 'cancelClaudeCode', 'disconnectModelProvider', 'connectLocalAgent', 'listModelProviders']) {
        assert.equal(isBrowserDevscopeBridgePath(['onboarding', name]), false)
    }
    await assert.rejects(onboarding.connectClaudeCode(consent), /untrusted renderer/)
    await assert.rejects(onboarding.connectLocalAgent('muse'), /untrusted renderer/)
    for (const contents of [sender, accessory]) registerTrustedIpcSender(contents as any, url => url === 'file:///fixture/index.html')
    assert.equal((await onboarding.connectClaudeCode(consent) as any).code, 'ONBOARDING_REQUIRED')
    accessAllowed = true
    const connect = handlers.get(ONBOARDING_IPC.connectClaudeCode)!
    assert.throws(() => connect({ sender, senderFrame: { ...sender.mainFrame } }, consent), /non-main-frame/)
    sender.mainFrame.url = 'https://untrusted.invalid/'
    await assert.rejects(onboarding.connectClaudeCode(consent), /untrusted-location/)
    sender.mainFrame.url = 'file:///fixture/index.html'
    const other = { sender: accessory, senderFrame: accessory.mainFrame }
    assert.equal((await connect(other, consent) as any).success, false)
    for (const invalid of [undefined, null, true, [], {}, { signIn: true }, { riskAcknowledged: true },
        { ...consent, riskAcknowledged: false }, { ...consent, riskAcknowledged: 1 }, { ...consent, riskAcknowledged: 'true' },
        { ...consent, signIn: 'yes' }, { ...consent, signIn: 0 }, { ...consent, executable: '/fixture' },
        { ...consent, options: {} }, { ...consent, cli: {} }, Object.create(consent)]) {
        assert.equal((await onboarding.connectClaudeCode(invalid as ClaudeCodeConnectInput)).success, false)
    }
    assert.equal((await connect({ sender, senderFrame: sender.mainFrame }, consent, { path: '/fixture' }) as any).success, false)
    for (const channel of [ONBOARDING_IPC.detectClaudeCode, ONBOARDING_IPC.cancelClaudeCode]) {
        assert.equal((await invoke(channel, { options: {} }) as any).success, false)
    }
    assert.deepEqual(requests, [], 'rejected input and senders never reach a worker')
    assert.deepEqual(await onboarding.detectClaudeCode(), { success: true, ...status })
    assert.deepEqual(await onboarding.cancelClaudeCode(), { success: true })
    const reuse = { ...consent, signIn: false }
    assert.deepEqual(await onboarding.connectClaudeCode(reuse), { success: true, connection })
    assert.deepEqual(requests.at(-1).input, reuse)
    assert.notEqual(requests.at(-1).input, reuse, 'main rebuilds the input')
    assert.deepEqual(await onboarding.listModelProviders(), { success: true, connections: [connection] })
    assert.deepEqual(await onboarding.disconnectModelProvider(provider), { success: true, provider })
    assert.deepEqual(await onboarding.listModelProviders(), { success: true, connections: [] })
    assert.deepEqual(defaults, [], 'linking from Settings keeps the current model and billing route')
    assert.deepEqual(refreshes, [provider, provider])

    for (const [native, expected] of [['ABORT_ERR', 'ZYRA_CLAUDE_CODE_CANCELLED'], ['CLAUDE_CODE_LOGIN_TIMEOUT', 'ZYRA_CLAUDE_CODE_TIMEOUT'], ['OTHER', undefined]]) {
        nativeFailure = native
        const result = await onboarding.connectClaudeCode(consent)
        assert.ok(!result.success)
        assert.equal(result.code, expected)
        assert.doesNotMatch(result.error, /private diagnostic/)
    }
    nativeFailure = undefined
    assert.deepEqual(refreshes, [provider, provider])
    assert.equal(defaults.length, 0)
    const gpt = new AbortController()
    const chat = client.sdk.loginZyraAuth('openai-codex', { signal: gpt.signal })
    const pending = onboarding.connectClaudeCode(consent)
    await flush()
    assert.equal(logins.length, 1)
    assert.deepEqual(lastLogin().input, consent)
    const targetId = requests.at(-1).id
    assert.equal((await onboarding.connectClaudeCode(consent)).success, false)
    assert.equal((await onboarding.disconnectModelProvider(provider)).success, false)
    await assert.rejects(client.providers.disconnect(provider), /already in progress/, 'other main-process callers cannot race a login')
    assert.equal((await handlers.get(ONBOARDING_IPC.cancelClaudeCode)!(other) as any).success, false)
    assert.equal(lastLogin().signal.aborted, false)
    assert.deepEqual(await onboarding.cancelClaudeCode(), { success: true })
    assert.deepEqual(await pending, cancelled)
    assert.deepEqual(requests.at(-1), { operation: 'cancelRequest', targetId })
    assert.equal(lastLogin().signal.reason.name, 'AbortError')
    assert.equal(lastLogin().signal.reason.code, 'ABORT_ERR')
    assert.equal(gptSignal?.aborted, false)
    assert.equal((await onboarding.connectClaudeCode(consent)).success, false, 'no overlap while cancellation drains')
    lastLogin().finish()
    await flush()
    assert.deepEqual(replies.at(-1), { type: 'error', id: targetId, error: cancelled.error, code: 'ABORT_ERR' })
    gpt.abort()
    await assert.rejects(chat, { code: 'ZYRA_OAUTH_CANCELLED', message: 'ChatGPT sign-in was cancelled.' })

    for (const close of [() => window.emit('close'), () => sender.emit('destroyed'), () => sender.emit('render-process-gone'),
        () => sender.emit('did-start-navigation', { isMainFrame: true })]) {
        const login = onboarding.connectClaudeCode(consent)
        await flush()
        sender.emit('did-start-navigation', { isMainFrame: false })
        assert.equal(lastLogin().signal.aborted, false)
        close()
        assert.deepEqual(await login, cancelled)
        assert.equal(lastLogin().signal.aborted, true)
        lastLogin().finish()
        await flush()
        assert.equal(window.listenerCount('close'), 0)
        assert.equal(sender.listenerCount('render-process-gone'), 0)
        assert.equal(sender.listenerCount('did-start-navigation'), 0)
        if (!sender.listenerCount('destroyed')) {
            await assert.rejects(onboarding.connectClaudeCode(consent), /unregistered-sender/)
            sender = window.webContents = renderer(3)
            registerTrustedIpcSender(sender as any, url => url === 'file:///fixture/index.html')
        }
    }

    const nativeTimeout = globalThis.setTimeout
    let expire: (() => void) | undefined
    globalThis.setTimeout = ((callback: () => void, delay: number) => {
        if (delay >= 300_000) expire = callback
        return nativeTimeout(callback, delay)
    }) as typeof setTimeout
    let timed!: ReturnType<typeof onboarding.connectClaudeCode>
    try { timed = onboarding.connectClaudeCode(consent); await flush() } finally { globalThis.setTimeout = nativeTimeout }
    assert.ok(expire)
    expire()
    assert.equal((await timed as any).code, 'ZYRA_CLAUDE_CODE_TIMEOUT')
    assert.equal(lastLogin().signal.aborted, true)
    lastLogin().finish()
    await flush()
    assert.deepEqual(refreshes, [provider, provider], 'no cancelled or late login publishes a provider change')
    assert.equal((await onboarding.connectModelProvider({ provider: 'anthropic', apiKey: 'fixture' })).success, true)
    assert.equal(defaults.length, 0, 'Settings never changes the new chat route when linking a subscription or adding a separate API key')
    accessAllowed = false
    currentStep = 'connect-openai'
    assert.deepEqual(await onboarding.detectClaudeCode(), { success: true, ...status })
    const commit = Promise.withResolvers<void>()
    savingDefault = commit.promise
    const retry = onboarding.connectClaudeCode(consent)
    await flush()
    worker.emit('message', { type: 'result', id: targetId, result: connection })
    lastLogin().finish()
    await flush()
    assert.equal((await onboarding.cancelClaudeCode()).success, false, 'cannot report cancellation after provider commit')
    commit.resolve()
    assert.deepEqual(await retry, { success: true, connection })
    assert.deepEqual(refreshes, [provider, provider, 'anthropic', provider])
    assert.deepEqual(defaults, [{ assistantDefaultModel: connection.model }], 'first run sets the selected provider')
    accessAllowed = true

    await verifyLocalAgents()
    const discovery = Promise.withResolvers<void>()
    holdProbe = discovery.promise
    const closingAgent = onboarding.connectLocalAgent('antigravity')
    const closing = onboarding.connectClaudeCode(consent)
    await flush()
    const disposed = client.dispose()
    assert.deepEqual(await closing, cancelled)
    assert.equal((await closingAgent as any).code, 'ABORT_ERR')
    assert.equal(lastLogin().signal.aborted, true)
    assert.equal(probes.at(-1)?.signal.aborted, true)
    lastLogin().finish()
    await flush()
    assert.equal(terminated, false, 'shutdown lets both CLIs stop before terminating the thread')
    discovery.resolve()
    await disposed
    assert.equal(terminated, true)
    assert.equal(defaults.length, 2)
    console.log('Claude Code and local agent IPC: trusted Desktop, exact input, worker abort and isolation, provider refresh and cleanup: ok')
} finally {
    lastLogin()?.finish()
    await client.dispose()
}
