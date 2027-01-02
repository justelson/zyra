import { Worker, type WorkerOptions } from 'node:worker_threads'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { desktopTerminalEnvironment } from '../assistant/agent-server-namespace'
import { resolveZyraRoot } from '../zyra/zyra-root'
import { CLAUDE_CODE_PROVIDER_ID, type ChatGptAccountsUpdate, type ClaudeCodeConnectInput, type ClaudeCodeDetection, type LocalAgentId, type ModelProviderConnection } from '../../shared/onboarding/contracts'

// The CLI has a five-minute browser login deadline followed by a status check.
const CLAUDE_CODE_LOGIN_TIMEOUT_MS = 6 * 60_000

function requestTimeout(operation: string): number {
    switch (operation) {
        // The login owners handle deadlines and send a targeted cancel before releasing the slot.
        case 'loginZyraAuth': case 'connectClaudeCode': case 'connectLocalAgent': return 0
        case 'connectModelProvider': case 'connectHarness': return 60_000
        // Version and status checks each have their own 15-second CLI deadline.
        case 'detectClaudeCode': case 'listModelProviders': return 45_000
        case 'warm': return 30_000
        default: return 20_000
    }
}

type WorkerCallbacks = {
    onAuth?: (info: unknown) => unknown
    onDeviceCode?: (info: unknown) => unknown
    onProgress?: (progress: unknown) => void
    signal?: AbortSignal
}

type PendingRequest = WorkerCallbacks & {
    resolve: (value: unknown) => void
    reject: (error: Error) => void
    timeout: NodeJS.Timeout | null
    abortHandler?: () => void
    operation: string
}

type WorkerResponse = {
    type?: 'auth' | 'deviceCode' | 'progress' | 'result' | 'error'
    id?: number
    info?: unknown
    progress?: unknown
    result?: unknown
    error?: string
    code?: string
}

function workerUrl(): URL {
    return pathToFileURL(join(resolveZyraRoot(), 'src', 'desktop-provider-worker.mjs'))
}

export function createDesktopProviderWorker(
    createWorker: (url: URL, options: WorkerOptions) => Worker = (url, options) => new Worker(url, options)
): Worker {
    const namespace = desktopTerminalEnvironment()
    if (!namespace.ZYRA_STATE_DIR) throw new Error('Desktop provider credential namespace is not configured.')
    return createWorker(workerUrl(), {
        env: { ...process.env, ...namespace }
    })
}

export class ProviderWorkerClient {
    private worker: Worker | null = null
    private nextRequestId = 1
    private readonly pending = new Map<number, PendingRequest>()
    private warmPromise: Promise<void> | null = null
    private readonly cliConnections = new Map<LocalAgentId | typeof CLAUDE_CODE_PROVIDER_ID, { controller: AbortController; settled: Promise<void> }>()

    constructor(private readonly createWorker: () => Worker = () => createDesktopProviderWorker()) {}

    readonly sdk = {
        getChatGptAccounts: (options?: { refreshUsage?: boolean }) => this.request({ operation: 'getChatGptAccounts', options }),
        updateChatGptAccounts: (input: ChatGptAccountsUpdate) => this.request({ operation: 'updateChatGptAccounts', input }),
        loginZyraAuth: (provider: string, options: Record<string, unknown> = {}) => this.request({
            operation: 'loginZyraAuth',
            provider,
            signInMethod: options.signInMethod,
            accountId: options.accountId
        }, {
            onAuth: typeof options.onAuth === 'function' ? options.onAuth as (info: unknown) => unknown : undefined,
            onDeviceCode: typeof options.onDeviceCode === 'function' ? options.onDeviceCode as (info: unknown) => unknown : undefined,
            onProgress: typeof options.onProgress === 'function' ? options.onProgress as (progress: unknown) => void : undefined,
            signal: options.signal instanceof AbortSignal ? options.signal : undefined
        }),
        configureZyraOpenAIApiKey: (apiKey: string) => this.request({ operation: 'configureZyraOpenAIApiKey', apiKey }),
        verifyZyraOpenAIApiAuth: () => this.request({ operation: 'verifyZyraOpenAIApiAuth' }),
        getZyraAuthStatus: (provider: string) => this.request({ operation: 'getZyraAuthStatus', provider }),
        removeZyraAuth: (method: 'subscription' | 'api') => this.request({ operation: 'removeZyraAuth', method })
    }

    readonly providers = {
        delegationPreferences: () => this.request({ operation: 'readDelegationPreferences' }),
        saveDelegationPreferences: (input: unknown) => this.request({ operation: 'saveDelegationPreferences', input }),
        roleModels: () => this.request({ operation: 'readRoleModels' }),
        saveRoleModel: (input: unknown) => this.request({ operation: 'saveRoleModel', input }),
        disconnect: (provider: string) => this.request({ operation: 'disconnectModelProvider', provider }),
        connect: (input: unknown) => this.request({ operation: 'connectModelProvider', input }),
        list: () => this.request({ operation: 'listModelProviders' }),
        detectHarness: () => this.request({ operation: 'detectHarness' }),
        connectHarness: (input: unknown) => this.request({ operation: 'connectHarness', input }),
        detectClaudeCode: (): Promise<ClaudeCodeDetection> => this.request({ operation: 'detectClaudeCode' }),
        connectLocalAgent: (provider: LocalAgentId, signal: AbortSignal) => this.connectCli(provider, { operation: 'connectLocalAgent', provider }, signal),
        connectClaudeCode: (input: ClaudeCodeConnectInput) => this.connectCli(CLAUDE_CODE_PROVIDER_ID, { operation: 'connectClaudeCode', input }),
        cancelClaudeCode: () => this.cliConnections.get(CLAUDE_CODE_PROVIDER_ID)?.controller.abort(Object.assign(
            new Error('Claude Code authentication was cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' }
        ))
    }

    readonly account = {
        buildChatGptAccountStatus: (provider?: string, options?: { includeUsage?: boolean; refreshCredential?: boolean; accountId?: string }) => this.request({
            operation: 'buildChatGptAccountStatus',
            provider,
            options
        }),
        resolveChatGptAccountAuth: () => this.request({ operation: 'resolveChatGptAccountAuth' }),
        fetchCodexResetCredits: (options?: { accountId?: string }) => this.request({ operation: 'fetchCodexResetCredits', options })
    }

    warm(): Promise<void> {
        if (!this.warmPromise) {
            this.warmPromise = this.request({ operation: 'warm' })
                .then(() => undefined)
                .catch((error) => {
                    this.warmPromise = null
                    throw error
                })
        }
        return this.warmPromise
    }

    private async connectCli(
        provider: LocalAgentId | typeof CLAUDE_CODE_PROVIDER_ID,
        message: Record<string, unknown>,
        owner?: AbortSignal
    ): Promise<ModelProviderConnection> {
        const claude = provider === CLAUDE_CODE_PROVIDER_ID
        if (this.cliConnections.has(provider)) throw new Error(claude ? 'A Claude Code connection is already in progress.' : 'This agent is already connecting.')
        owner?.throwIfAborted()
        const controller = new AbortController()
        const signal = owner ? AbortSignal.any([owner, controller.signal]) : controller.signal
        const request = this.request(message, { signal })
        const timeout = setTimeout(() => controller.abort(Object.assign(
            new Error(claude ? 'Claude Code sign-in timed out. Try again.' : 'Local agent connection timed out. Try again.'),
            { code: claude ? 'CLAUDE_CODE_LOGIN_TIMEOUT' : 'LOCAL_AGENT_TIMEOUT' }
        )), claude ? CLAUDE_CODE_LOGIN_TIMEOUT_MS : 60_000)
        // Settle the caller promptly, but keep the slot until the worker has actually stopped.
        const cancelled = new Promise<never>((_, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
        const clear = () => {
            clearTimeout(timeout)
            this.cliConnections.delete(provider)
        }
        this.cliConnections.set(provider, { controller, settled: request.then(clear, clear) })
        const connection = await Promise.race([request, cancelled])
        signal.throwIfAborted()
        return connection
    }

    async dispose(): Promise<number> {
        if (this.cliConnections.size) {
            const pending = [...this.cliConnections.values()]
            for (const [provider, { controller }] of this.cliConnections) {
                if (provider === CLAUDE_CODE_PROVIDER_ID) this.providers.cancelClaudeCode()
                else controller.abort(Object.assign(new Error('Local agent connection was cancelled.'), { name: 'AbortError', code: 'ABORT_ERR' }))
            }
            // Give the worker's abort handlers time to stop their CLIs before terminating the thread.
            await new Promise<void>(resolve => {
                const timeout = setTimeout(resolve, 2_000)
                void Promise.all(pending.map(entry => entry.settled)).then(() => { clearTimeout(timeout); resolve() })
            })
        }
        const worker = this.worker
        this.worker = null
        this.warmPromise = null
        this.rejectPending(new Error('Provider connection worker stopped.'))
        return worker ? worker.terminate() : Promise.resolve(0)
    }

    private request(message: Record<string, unknown>, callbacks: WorkerCallbacks = {}): Promise<any> {
        if (callbacks.signal?.aborted) return Promise.reject(callbacks.signal.reason)
        const worker = this.ensureWorker()
        const id = this.nextRequestId++
        const operation = String(message.operation || '')
        const timeoutMs = requestTimeout(operation)
        return new Promise((resolve, reject) => {
            const timeout = timeoutMs > 0
                ? setTimeout(() => {
                    const request = this.pending.get(id)
                    if (!request) return
                    this.clearRequest(id, request)
                    reject(new Error('Connection check timed out. Try again.'))
                }, timeoutMs)
                : null
            const request: PendingRequest = { resolve, reject, timeout, operation, ...callbacks }
            this.pending.set(id, request)
            try {
                worker.postMessage({ ...message, id })
                if (callbacks.signal) {
                    request.abortHandler = () => {
                        try {
                            worker.postMessage({ operation: 'cancelRequest', targetId: id })
                        } catch (error) {
                            this.rejectRequest(id, request, error)
                        }
                    }
                    callbacks.signal.addEventListener('abort', request.abortHandler, { once: true })
                    if (callbacks.signal.aborted) request.abortHandler()
                }
            } catch (error) {
                this.clearRequest(id, request)
                reject(error instanceof Error ? error : new Error('Could not start the connection action.'))
            }
        })
    }

    private ensureWorker(): Worker {
        if (this.worker) return this.worker
        const worker = this.createWorker()
        worker.unref()
        worker.on('message', (message: WorkerResponse) => this.handleMessage(message))
        worker.on('error', (error) => {
            if (this.worker === worker) this.worker = null
            this.warmPromise = null
            this.rejectPending(error)
        })
        worker.on('exit', () => {
            const wasCurrent = this.worker === worker
            if (wasCurrent) this.worker = null
            this.warmPromise = null
            if (wasCurrent) this.rejectPending(new Error('Provider connection worker exited unexpectedly.'))
        })
        this.worker = worker
        return worker
    }

    private handleMessage(message: WorkerResponse) {
        if (!Number.isSafeInteger(message.id)) return
        const id = message.id as number
        const request = this.pending.get(id)
        if (!request) return
        if (message.type === 'auth' || message.type === 'deviceCode' || message.type === 'progress') {
            if (request.signal?.aborted) return
            try {
                if (message.type === 'auth') void Promise.resolve(request.onAuth?.(message.info)).catch((error) => this.rejectRequest(id, request, error))
                else if (message.type === 'deviceCode') void Promise.resolve(request.onDeviceCode?.(message.info)).catch((error) => this.rejectRequest(id, request, error))
                else request.onProgress?.(message.progress)
            } catch (error) {
                this.rejectRequest(id, request, error)
            }
            return
        }
        this.clearRequest(id, request)
        if (message.type === 'result') request.resolve(message.result)
        else request.reject(Object.assign(new Error(message.error || 'OpenAI connection action failed.'), { code: message.code }))
    }

    private rejectRequest(id: number, request: PendingRequest, error: unknown) {
        if (this.pending.get(id) !== request) return
        this.clearRequest(id, request)
        if (request.operation === 'loginZyraAuth') {
            try { this.worker?.postMessage({ operation: 'cancelRequest', targetId: id }) } catch { }
        }
        request.reject(error instanceof Error ? error : new Error('OpenAI connection action failed.'))
    }

    private clearRequest(id: number, request: PendingRequest) {
        this.pending.delete(id)
        if (request.timeout) clearTimeout(request.timeout)
        if (request.abortHandler) request.signal?.removeEventListener('abort', request.abortHandler)
    }

    private rejectPending(error: Error) {
        for (const [id, request] of this.pending) {
            this.clearRequest(id, request)
            request.reject(error)
        }
    }
}

let sharedProviderWorker: ProviderWorkerClient | null = null

export function getSharedProviderWorkerClient(): ProviderWorkerClient {
    if (!sharedProviderWorker) sharedProviderWorker = new ProviderWorkerClient()
    return sharedProviderWorker
}
