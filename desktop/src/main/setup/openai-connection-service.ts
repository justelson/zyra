import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type {
    OnboardingAuthMethod,
    OnboardingAuthStatus,
    ChatGptDeviceCode,
    ChatGptSignInMethod,
    ChatGptAccountsUpdate,
    ChatGptPoolSnapshot,
    OpenAIConnectionMethodStatus,
    OpenAIConnectionsStatus
} from '../../shared/onboarding/contracts'
import { resolveZyraRoot } from '../zyra/zyra-root'

type AuthStatusResult = { provider?: string; status?: { configured?: boolean } }
type ChatGptStatusResult = {
    provider?: string
    status?: { configured?: boolean }
    usage?: unknown
    usageError?: string
    tokenExpiresAt?: string | null
}

type ApiVerificationResult = {
    model?: unknown
}

type ZyraSdkAuthModule = {
    getChatGptAccounts?(options?: { refreshUsage?: boolean }): Promise<ChatGptPoolSnapshot>
    updateChatGptAccounts?(input: ChatGptAccountsUpdate): Promise<ChatGptPoolSnapshot>
    loginZyraAuth(provider: string, options: Record<string, unknown>): Promise<unknown>
    configureZyraOpenAIApiKey(apiKey: string, options?: Record<string, unknown>): Promise<ApiVerificationResult>
    verifyZyraOpenAIApiAuth(options?: Record<string, unknown>): Promise<ApiVerificationResult>
    getZyraAuthStatus(provider: string): Promise<AuthStatusResult>
    removeZyraAuth(method: 'subscription' | 'api', options?: Record<string, unknown>): Promise<unknown>
}

type ChatGptAccountModule = {
    buildChatGptAccountStatus(provider?: string, options?: { includeUsage?: boolean; refreshCredential?: boolean }): Promise<ChatGptStatusResult>
}

export type OpenAIConnectionServiceDependencies = {
    loadSdk?: () => Promise<ZyraSdkAuthModule>
    loadAccount?: () => Promise<ChatGptAccountModule>
    openExternal: (url: string) => Promise<unknown> | unknown
    prewarm?: () => Promise<void>
    dispose?: () => Promise<unknown> | unknown
    now?: () => Date
    onCredentialChanged?: (provider: 'openai-codex' | 'openai') => Promise<void>
}

type OpenAIProvider = OpenAIConnectionMethodStatus['provider']

function moduleUrl(relativePath: string): string {
    return pathToFileURL(join(resolveZyraRoot(), ...relativePath.split('/'))).href
}

function loadSdkModule(): Promise<ZyraSdkAuthModule> {
    return import(/* @vite-ignore */ moduleUrl('src/desktop-openai-auth.mjs')) as Promise<ZyraSdkAuthModule>
}

function loadAccountModule(): Promise<ChatGptAccountModule> {
    return import(/* @vite-ignore */ moduleUrl('src/chatgpt-account.mjs')) as Promise<ChatGptAccountModule>
}

function errorMessage(error: unknown): string {
    return error instanceof Error && error.message.trim() ? error.message : 'OpenAI connection verification failed.'
}

function nonEmptyString(value: unknown): string | null {
    return typeof value === 'string' && value.trim() ? value.trim() : null
}

function normalizeChatGptDeviceCode(value: unknown): ChatGptDeviceCode | null {
    if (!value || typeof value !== 'object') return null
    const source = value as Record<string, unknown>
    const verificationUrl = nonEmptyString(source.verificationUriComplete)
        || nonEmptyString(source.verification_uri_complete)
        || nonEmptyString(source.verificationUrl)
        || nonEmptyString(source.verificationUri)
        || nonEmptyString(source.verification_uri)
        || nonEmptyString(source.url)
    const userCode = nonEmptyString(source.userCode) || nonEmptyString(source.user_code) || nonEmptyString(source.code)
    if (!verificationUrl || !userCode) return null
    try {
        if (new URL(verificationUrl).protocol !== 'https:') return null
    } catch {
        return null
    }
    return { verificationUrl, userCode, expiresAt: nonEmptyString(source.expiresAt) || nonEmptyString(source.expires_at) }
}

function verifiedApiModel(verification: ApiVerificationResult): string | null {
    const model = typeof verification?.model === 'string' ? verification.model.trim() : ''
    return model.startsWith('openai/') && model.length <= 256 ? model : null
}

function isUsableSubscription(status: ChatGptStatusResult): boolean {
    if (status.status?.configured !== true) return false
    if (status.usage && !status.usageError) return true
    if (!status.tokenExpiresAt) return false
    const expiresAt = Date.parse(status.tokenExpiresAt)
    return Number.isFinite(expiresAt) && expiresAt > Date.now() + 60_000
}

export class OpenAIConnectionService {
    private poolOperation: Promise<ChatGptPoolSnapshot> | null = null
    private operation: Promise<OnboardingAuthStatus> | null = null
    private statusOperation: Promise<OnboardingAuthStatus> | null = null
    private verifiedCache: { status: OnboardingAuthStatus; expiresAt: number } | null = null
    private disconnectOperation: Promise<OpenAIConnectionsStatus> | null = null
    private readonly loadSdk: () => Promise<ZyraSdkAuthModule>
    private readonly loadAccount: () => Promise<ChatGptAccountModule>
    private readonly now: () => Date
    private statusProvider?: OpenAIProvider
    private chatGptDeviceCode: ChatGptDeviceCode | null = null
    private chatGptLoginController: AbortController | null = null

    constructor(private readonly dependencies: OpenAIConnectionServiceDependencies) {
        this.loadSdk = dependencies.loadSdk || loadSdkModule
        this.loadAccount = dependencies.loadAccount || loadAccountModule
        this.now = dependencies.now || (() => new Date())
    }

    prewarm(): Promise<void> {
        return this.dependencies.prewarm?.() || Promise.resolve()
    }

    async dispose(): Promise<void> {
        await this.dependencies.dispose?.()
    }

    getStatus(provider?: OpenAIProvider): Promise<OnboardingAuthStatus> {
        if (this.operation) return this.operation.then(status => !provider || status.provider === provider ? status : this.getStatus(provider))
        if (this.disconnectOperation) return this.disconnectOperation.then(() => this.getStatus(provider))
        if (this.verifiedCache && (!provider || this.verifiedCache.status.provider === provider) && this.verifiedCache.expiresAt > this.now().getTime()) {
            return Promise.resolve({ ...this.verifiedCache.status, checkedAt: this.now().toISOString() })
        }
        if (this.statusOperation && this.statusProvider === provider) return this.statusOperation
        this.statusProvider = provider
        const tracked = this.verifyConnections(provider).then(status => {
            if (this.statusOperation === tracked && !this.operation) {
                this.verifiedCache = status.verified ? { status, expiresAt: this.now().getTime() + 60_000 } : null
            }
            return status
        })
        this.statusOperation = tracked
        const clear = () => { if (this.statusOperation === tracked) this.statusOperation = null }
        void tracked.then(clear, clear)
        return tracked
    }

    async getConnectionsStatus(): Promise<OpenAIConnectionsStatus> {
        if (this.operation) await this.operation.catch(() => undefined)
        if (this.disconnectOperation) await this.disconnectOperation.catch(() => undefined)
        return this.readConnectionsStatus()
    }

    getChatGptDeviceCode(): ChatGptDeviceCode | null {
        return this.chatGptDeviceCode ? { ...this.chatGptDeviceCode } : null
    }

    disconnect(method: OnboardingAuthMethod): Promise<OpenAIConnectionsStatus> {
        if (method !== 'chatgpt' && method !== 'api-key') return Promise.reject(new Error('Choose a valid OpenAI connection to disconnect.'))
        if (this.operation || this.disconnectOperation || this.poolOperation) return Promise.reject(new Error('Wait for the current OpenAI connection action to finish.'))

        this.statusOperation = null
        const tracked = this.performDisconnect(method)
        this.disconnectOperation = tracked
        const clear = () => {
            if (this.disconnectOperation === tracked) this.disconnectOperation = null
        }
        void tracked.then(clear, clear)
        return tracked
    }

    private async performDisconnect(method: OnboardingAuthMethod): Promise<OpenAIConnectionsStatus> {
        this.verifiedCache = null
        // Removing access must never pick another billing route or erase a remembered model.
        const sdk = await this.loadSdk()
        await sdk.removeZyraAuth(method === 'chatgpt' ? 'subscription' : 'api')
        await this.dependencies.onCredentialChanged?.(method === 'chatgpt' ? 'openai-codex' : 'openai')
        return this.readConnectionsStatus()
    }

    private async readConnectionsStatus(): Promise<OpenAIConnectionsStatus> {
        const [chatgpt, apiKey] = await Promise.all([
            this.readChatGptConnection(),
            this.readApiKeyConnection()
        ])
        return { chatgpt, apiKey, checkedAt: this.now().toISOString() }
    }

    async getChatGptAccounts(refreshUsage = false): Promise<ChatGptPoolSnapshot> {
        const sdk = await this.loadSdk()
        if (!sdk.getChatGptAccounts) throw new Error('ChatGPT account management is unavailable.')
        return sdk.getChatGptAccounts({ refreshUsage })
    }

    updateChatGptAccounts(input: ChatGptAccountsUpdate): Promise<ChatGptPoolSnapshot> {
        if (this.operation || this.disconnectOperation || this.poolOperation) return Promise.reject(new Error('Wait for the current account action to finish.'))
        if (input.action !== 'alias') this.statusOperation = null
        const task = (async () => {
            const sdk = await this.loadSdk()
            if (!sdk.updateChatGptAccounts) throw new Error('ChatGPT account management is unavailable.')
            if (input?.action === 'remove') {
                if (input.confirmed !== true) throw new Error('Confirm the account before disconnecting it.')
                const snapshot = await this.getChatGptAccounts()
                if (snapshot.accounts.length === 1 && snapshot.accounts[0].id === input.accountId) {
                    await this.performDisconnect('chatgpt')
                    return this.getChatGptAccounts()
                }
            }
            const snapshot = await sdk.updateChatGptAccounts(input)
            if (input.action !== 'alias') {
                this.verifiedCache = null
                await this.dependencies.onCredentialChanged?.('openai-codex')
            }
            return snapshot
        })()
        this.poolOperation = task
        const clear = () => { if (this.poolOperation === task) this.poolOperation = null }
        void task.then(clear, clear)
        return task
    }

    connectChatGpt(signInMethod: ChatGptSignInMethod = 'browser', accountId?: string): Promise<OnboardingAuthStatus> {
        // Only status reads may join a pending action. A different account or billing
        // method must not receive another connection's successful verification.
        if (this.operation || this.disconnectOperation || this.poolOperation) return Promise.reject(new Error('Wait for the current OpenAI connection action to finish.'))
        this.statusOperation = null
        this.verifiedCache = null
        const controller = new AbortController()
        this.chatGptLoginController = controller
        return this.track((async () => {
            try {
                this.chatGptDeviceCode = null
                const sdk = await this.loadSdk()
                if (controller.signal.aborted) throw controller.signal.reason
                await sdk.loginZyraAuth('openai-codex', {
                    signInMethod,
                    accountId,
                    signal: controller.signal,
                    onMessage: () => undefined,
                    onProgress: () => undefined,
                    onAuth: async (info: unknown) => {
                        if (controller.signal.aborted) return
                        const url = info && typeof info === 'object' && typeof (info as { url?: unknown }).url === 'string'
                            ? (info as { url: string }).url
                            : ''
                        if (!url) throw new Error('OpenAI did not provide a sign-in URL.')
                        await this.dependencies.openExternal(url)
                    },
                    onDeviceCode: async (info: unknown) => {
                        if (controller.signal.aborted) return
                        const deviceCode = normalizeChatGptDeviceCode(info)
                        if (!deviceCode) throw new Error('OpenAI did not provide a usable device code.')
                        this.chatGptDeviceCode = deviceCode
                        await this.dependencies.openExternal(deviceCode.verificationUrl)
                    }
                })
                this.chatGptLoginController = null
                const status = await this.verifyChatGptConnection()
                // The credentials are already saved and verified. A slow or unavailable
                // attached chat must not keep the browser sign-in action open.
                void Promise.resolve().then(() => this.dependencies.onCredentialChanged?.('openai-codex')).catch(() => {
                    console.warn('[OpenAIConnectionService] Credentials saved, but live chat authentication refresh failed.')
                })
                return status
            } finally {
                if (this.chatGptLoginController === controller) this.chatGptLoginController = null
                this.chatGptDeviceCode = null
            }
        })())
    }

    async cancelChatGpt(): Promise<boolean> {
        const controller = this.chatGptLoginController
        if (!controller || controller.signal.aborted) return false
        const operation = this.operation
        const error = Object.assign(new Error('ChatGPT sign-in was cancelled.'), { code: 'ZYRA_OAUTH_CANCELLED' })
        controller.abort(error)
        try {
            await operation
            return false
        } catch (failure) {
            if (failure && typeof failure === 'object' && (failure as { code?: unknown }).code === 'ZYRA_OAUTH_CANCELLED') return true
            throw failure
        }
    }

    connectApiKey(apiKey: string, onVerifiedModel?: (model: string) => Promise<void>): Promise<OnboardingAuthStatus> {
        if (this.operation || this.disconnectOperation || this.poolOperation) return Promise.reject(new Error('Wait for the current OpenAI connection action to finish.'))
        this.statusOperation = null
        this.verifiedCache = null
        return this.track((async () => {
            const key = typeof apiKey === 'string' ? apiKey.trim() : ''
            if (!key || /\s/.test(key) || key.length > 4_096) throw new Error('Enter a valid OpenAI API key.')
            const sdk = await this.loadSdk()
            const verification = await sdk.configureZyraOpenAIApiKey(key)
            await this.dependencies.onCredentialChanged?.('openai')
            const model = verifiedApiModel(verification)
            if (!model) throw new Error('The API key is valid, but no supported GPT-5.6 API model is available to this account.')
            await onVerifiedModel?.(model)
            return {
                checking: false,
                verified: true,
                method: 'api-key',
                provider: 'openai',
                label: 'OpenAI API connected',
                detail: null,
                checkedAt: this.now().toISOString()
            }
        })())
    }

    private track(request: Promise<OnboardingAuthStatus>): Promise<OnboardingAuthStatus> {
        const tracked = request.then((status) => {
            this.verifiedCache = status.verified
                ? { status, expiresAt: this.now().getTime() + 60_000 }
                : null
            return status
        })
        this.operation = tracked
        const clear = () => {
            if (this.operation === tracked) this.operation = null
        }
        void tracked.then(clear, clear)
        return tracked
    }

    private async readChatGptConnection(checkPool = true): Promise<OpenAIConnectionMethodStatus> {
        const checkedAt = this.now().toISOString()
        try {
            const sdk = checkPool ? await this.loadSdk() : null
            if (sdk?.getChatGptAccounts) {
                const pool = await sdk.getChatGptAccounts()
                const usable = pool.accounts.some(account => account.state !== 'needs-sign-in' && Date.parse(account.tokenExpiresAt || '') > this.now().getTime() + 60_000)
                if (pool.accounts.length && usable) return { method: 'chatgpt', provider: 'openai-codex', configured: true, verified: true, label: 'ChatGPT connected', detail: null, checkedAt }
            }
            const account = await this.loadAccount()
            const status = await account.buildChatGptAccountStatus('openai-codex', { includeUsage: false, refreshCredential: false })
            const configured = status.status?.configured === true
            const verified = configured && isUsableSubscription(status)
            return {
                method: 'chatgpt',
                provider: 'openai-codex',
                configured,
                verified,
                label: verified ? 'ChatGPT connected' : configured ? 'ChatGPT needs attention' : 'ChatGPT not connected',
                detail: verified ? null : status.usageError || null,
                checkedAt
            }
        } catch (error) {
            return {
                method: 'chatgpt',
                provider: 'openai-codex',
                configured: false,
                verified: false,
                label: 'ChatGPT unavailable',
                detail: errorMessage(error),
                checkedAt
            }
        }
    }

    private async readApiKeyConnection(): Promise<OpenAIConnectionMethodStatus> {
        const checkedAt = this.now().toISOString()
        let configured = false
        try {
            const sdk = await this.loadSdk()
            const status = await sdk.getZyraAuthStatus('openai')
            configured = status.status?.configured === true
            if (!configured) {
                return {
                    method: 'api-key',
                    provider: 'openai',
                    configured: false,
                    verified: false,
                    label: 'OpenAI API key not connected',
                    detail: null,
                    checkedAt
                }
            }
            const verification = await sdk.verifyZyraOpenAIApiAuth()
            const model = verifiedApiModel(verification)
            if (!model) throw new Error('The API key is valid, but no supported GPT-5.6 API model is available to this account.')
            return {
                method: 'api-key',
                provider: 'openai',
                configured: true,
                verified: true,
                label: 'OpenAI API connected',
                detail: null,
                checkedAt
            }
        } catch (error) {
            return {
                method: 'api-key',
                provider: 'openai',
                configured,
                verified: false,
                label: configured ? 'OpenAI API key needs attention' : 'OpenAI API unavailable',
                detail: errorMessage(error),
                checkedAt
            }
        }
    }

    private async verifyChatGptConnection(): Promise<OnboardingAuthStatus> {
        const checkedAt = this.now().toISOString()
        const sdk = await this.loadSdk()
        if (sdk.getChatGptAccounts) {
            const pool = await sdk.getChatGptAccounts()
            if (pool.accounts.some(account => account.state !== 'needs-sign-in' && Date.parse(account.tokenExpiresAt || '') > this.now().getTime() + 60_000)) return { checking: false, verified: true, method: 'chatgpt', provider: 'openai-codex', label: 'ChatGPT connected', detail: null, checkedAt }
        }
        const account = await this.loadAccount()
        const status = await account.buildChatGptAccountStatus('openai-codex', { includeUsage: false, refreshCredential: false })
        if (!isUsableSubscription(status)) {
            throw new Error(status.usageError || 'OpenAI sign-in completed but the ChatGPT connection could not be verified.')
        }
        return {
            checking: false,
            verified: true,
            method: 'chatgpt',
            provider: 'openai-codex',
            label: 'ChatGPT connected',
            detail: null,
            checkedAt
        }
    }

    private async verifyConnections(provider?: OpenAIProvider): Promise<OnboardingAuthStatus> {
        const checkedAt = this.now().toISOString()
        // Passive setup checks use the existing account status path, without enumerating the pool.
        const subscription = provider === 'openai' ? null : await this.readChatGptConnection(false)
        const api = provider === 'openai-codex' || subscription?.verified ? null : await this.readApiKeyConnection()
        const connection = subscription?.verified ? subscription : api
        if (connection?.verified) {
            const { method, provider, label } = connection
            return { checking: false, verified: true, method, provider, label, detail: null, checkedAt }
        }
        const detail = api?.detail || subscription?.detail || (subscription?.configured ? 'The ChatGPT connection could not be verified.' : null)
        return {
            checking: false,
            verified: false,
            method: null,
            provider: null,
            label: 'OpenAI connection required',
            detail,
            checkedAt
        }
    }
}
