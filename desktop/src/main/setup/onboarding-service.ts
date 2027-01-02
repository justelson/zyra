import { readFile, realpath, rename, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path'
import {
    CLAUDE_CODE_PROVIDER_ID,
    HARNESS_PROVIDER_ID,
    ONBOARDING_FLOW_VERSION,
    ONBOARDING_SCHEMA_VERSION,
    ONBOARDING_STEPS,
    getNextOnboardingStep,
    isLocalAgentId,
    isOnboardingStep,
    type BeginOnboardingReviewInput,
    type CancelOnboardingReviewInput,
    type ChatGptSignInMethod,
    type CommitOnboardingStepInput,
    type NavigateOnboardingInput,
    type OnboardingAppearanceSelection,
    type OnboardingAuthStatus,
    type OnboardingRecord,
    type OnboardingRecovery,
    type OnboardingSnapshot,
    type OnboardingStep,
    type UpdateOnboardingAppearanceInput
} from '../../shared/onboarding/contracts'
import { isDarkThemeId, isLightThemeId } from '../../shared/preferences/theme-contract'
import type { DevicePreferencesService } from './device-preferences-service'
import type { OpenAIConnectionService } from './openai-connection-service'
import { RevisionConflictError, writeJsonAtomically } from './atomic-json'
import { ensureDefaultChatWorkspace } from './default-chat-workspace'

type HydratedOnboarding =
    | { kind: 'ready'; record: OnboardingRecord }
    | { kind: 'future'; detectedVersion: number }

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function createInitialRecord(now: string): OnboardingRecord {
    return {
        schemaVersion: ONBOARDING_SCHEMA_VERSION,
        flowVersion: ONBOARDING_FLOW_VERSION,
        revision: 0,
        status: 'in-progress',
        currentStep: 'welcome',
        completedSteps: [],
        reviewActive: false,
        startedAt: now,
        updatedAt: now,
        completedAt: null,
        data: {}
    }
}

function validTimestamp(value: unknown): value is string {
    return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function sanitizeAppearanceSelection(value: unknown): OnboardingAppearanceSelection | null {
    if (!isRecord(value)) return null
    const appearanceThemeMode = value.appearanceThemeMode
    const appearanceLightTheme = value.appearanceLightTheme === undefined
        ? 'light'
        : isLightThemeId(value.appearanceLightTheme) ? value.appearanceLightTheme : null
    const appearanceDarkTheme = isDarkThemeId(value.appearanceDarkTheme) ? value.appearanceDarkTheme : null
    const appearanceUiFont = typeof value.appearanceUiFont === 'string' ? value.appearanceUiFont.trim().slice(0, 128) : ''
    const appearanceCodeFont = typeof value.appearanceCodeFont === 'string' ? value.appearanceCodeFont.trim().slice(0, 128) : ''
    if (
        (appearanceThemeMode !== 'system' && appearanceThemeMode !== 'light' && appearanceThemeMode !== 'dark')
        || appearanceLightTheme === null
        || appearanceDarkTheme === null
        || !appearanceUiFont
        || !appearanceCodeFont
        || typeof value.accessibilityReduceMotion !== 'boolean'
    ) return null
    return {
        appearanceThemeMode,
        appearanceLightTheme,
        appearanceDarkTheme,
        appearanceUiFont,
        appearanceCodeFont,
        accessibilityReduceMotion: value.accessibilityReduceMotion
    }
}

function parseRecord(value: unknown): OnboardingRecord | null {
    if (!isRecord(value)) return null
    if (value.schemaVersion !== ONBOARDING_SCHEMA_VERSION || value.flowVersion !== ONBOARDING_FLOW_VERSION) return null
    if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 0) return null
    if (value.status !== 'in-progress' && value.status !== 'completed') return null
    if (!isOnboardingStep(value.currentStep)) return null
    if (!validTimestamp(value.startedAt) || !validTimestamp(value.updatedAt)) return null
    if (!Array.isArray(value.completedSteps) || !value.completedSteps.every(isOnboardingStep)) return null
    const completedSteps = [...new Set(value.completedSteps)] as OnboardingStep[]
    const data = isRecord(value.data) ? value.data : {}
    const providerSkipped = data.providerSkipped === true
    if ('providerSkipped' in data && (!providerSkipped || 'auth' in data)) return null
    const auth: OnboardingRecord['data']['auth'] = isRecord(data.auth)
        && (data.auth.method === 'chatgpt' || data.auth.method === 'api-key' || data.auth.method === CLAUDE_CODE_PROVIDER_ID
            || (data.auth.method === 'local-agent' && isLocalAgentId(data.auth.provider)))
        && validTimestamp(data.auth.verifiedAt)
        ? { method: data.auth.method, verifiedAt: data.auth.verifiedAt, ...(typeof data.auth.provider === 'string' ? { provider: data.auth.provider.slice(0, 160) } : {}), ...(typeof data.auth.label === 'string' ? { label: data.auth.label.slice(0, 160) } : {}) }
        : undefined
    const appearance: OnboardingRecord['data']['appearance'] = isRecord(data.appearance)
        && (data.appearance.appearanceThemeMode === 'system' || data.appearance.appearanceThemeMode === 'light' || data.appearance.appearanceThemeMode === 'dark')
        && (data.appearance.appearanceLightTheme === undefined || isLightThemeId(data.appearance.appearanceLightTheme))
        && (data.appearance.appearanceDarkTheme === 'dark' || isDarkThemeId(data.appearance.appearanceDarkTheme))
        && typeof data.appearance.appearanceUiFont === 'string'
        && typeof data.appearance.appearanceCodeFont === 'string'
        && typeof data.appearance.accessibilityReduceMotion === 'boolean'
        ? {
            appearanceThemeMode: data.appearance.appearanceThemeMode as 'system' | 'light' | 'dark',
            appearanceLightTheme: data.appearance.appearanceLightTheme === undefined
                ? 'light'
                : data.appearance.appearanceLightTheme,
            appearanceDarkTheme: data.appearance.appearanceDarkTheme === 'dark' ? 'vercel' : data.appearance.appearanceDarkTheme,
            appearanceUiFont: data.appearance.appearanceUiFont.slice(0, 128),
            appearanceCodeFont: data.appearance.appearanceCodeFont.slice(0, 128),
            accessibilityReduceMotion: data.appearance.accessibilityReduceMotion
        }
        : undefined
    const web = isRecord(data.web)
        && typeof data.web.webSearch === 'boolean'
        && typeof data.web.webFetch === 'boolean'
        ? { webSearch: data.web.webSearch, webFetch: data.web.webFetch }
        : undefined
    const projects = isRecord(data.projects) && typeof data.projects.projectsFolder === 'string' && data.projects.projectsFolder.trim()
        ? { projectsFolder: data.projects.projectsFolder.trim().slice(0, 2_048) }
        : undefined
    const completedAt = value.completedAt === null || validTimestamp(value.completedAt) ? value.completedAt : null

    if (value.status === 'completed') {
        const reviewing = value.reviewActive === true
        const hasEveryStep = ONBOARDING_STEPS.every((step) => completedSteps.includes(step))
        if ((!reviewing && !hasEveryStep) || !completedAt || (!auth && !providerSkipped) || !appearance || !projects) return null
    }

    return {
        schemaVersion: ONBOARDING_SCHEMA_VERSION,
        flowVersion: ONBOARDING_FLOW_VERSION,
        revision: Number(value.revision),
        status: value.status,
        currentStep: value.currentStep,
        completedSteps,
        reviewActive: value.reviewActive === true && value.status === 'completed',
        startedAt: value.startedAt,
        updatedAt: value.updatedAt,
        completedAt,
        data: {
            ...(auth && { auth }),
            ...(providerSkipped && { providerSkipped: true as const }),
            appearance, web, projects
        }
    }
}

const FLOW_V1_STEPS = ['welcome', 'connect-openai', 'appearance', 'web-access', 'projects', 'review'] as const
type FlowV1Step = typeof FLOW_V1_STEPS[number]

function isFlowV1Step(value: unknown): value is FlowV1Step {
    return typeof value === 'string' && (FLOW_V1_STEPS as readonly string[]).includes(value)
}

function migrateFlowV1Record(value: Record<string, unknown>, now: string): OnboardingRecord | null {
    if (value.schemaVersion !== ONBOARDING_SCHEMA_VERSION || value.flowVersion !== 1) return null
    if (!Number.isSafeInteger(value.revision) || Number(value.revision) < 0 || Number(value.revision) >= Number.MAX_SAFE_INTEGER) return null
    if (value.status !== 'in-progress' && value.status !== 'completed') return null
    if (!isFlowV1Step(value.currentStep)) return null
    if (!validTimestamp(value.startedAt) || !validTimestamp(value.updatedAt)) return null
    if (!Array.isArray(value.completedSteps) || !value.completedSteps.every(isFlowV1Step)) return null

    const legacyCompletedSteps = [...new Set(value.completedSteps)] as FlowV1Step[]
    const data = isRecord(value.data) ? value.data : {}
    // Flow v1 never offered deferral; a marker cannot legitimize a missing auth checkpoint.
    if ('providerSkipped' in data) return null
    const validLegacyWebSelection = isRecord(data.web)
        && typeof data.web.webSearch === 'boolean'
        && typeof data.web.webFetch === 'boolean'
    const completedAt = value.completedAt === null || validTimestamp(value.completedAt) ? value.completedAt : null
    if (value.status === 'completed') {
        const reviewing = value.reviewActive === true
        const hasEveryLegacyStep = FLOW_V1_STEPS.every((step) => legacyCompletedSteps.includes(step))
        if ((!reviewing && !hasEveryLegacyStep) || !completedAt || !validLegacyWebSelection) return null
    }

    const completedSteps = legacyCompletedSteps.filter((step): step is OnboardingStep => step !== 'web-access')
    const currentStep: OnboardingStep = value.currentStep === 'web-access'
        ? legacyCompletedSteps.includes('projects') ? 'review' : 'projects'
        : value.currentStep
    return parseRecord({
        ...value,
        flowVersion: ONBOARDING_FLOW_VERSION,
        revision: Number(value.revision) + 1,
        currentStep,
        completedSteps,
        updatedAt: now
    })
}

function withRevision(record: OnboardingRecord, now: string, patch: Partial<OnboardingRecord>): OnboardingRecord {
    return {
        ...record,
        ...patch,
        revision: record.revision + 1,
        updatedAt: now
    }
}

function markStepCompleted(record: OnboardingRecord, step: OnboardingStep): OnboardingStep[] {
    return [...new Set([...record.completedSteps, step])]
}

function requireRevision(record: OnboardingRecord, expectedRevision: unknown): void {
    const expected = Number(expectedRevision)
    if (!Number.isSafeInteger(expected) || expected !== record.revision) {
        throw new RevisionConflictError(expected, record.revision)
    }
}

function requireCurrentStep(record: OnboardingRecord, step: OnboardingStep): void {
    if (record.currentStep !== step) {
        throw new Error(`Finish the ${record.currentStep} setup step before continuing.`)
    }
}

function sameFilesystemPath(left: string, right: string): boolean {
    return process.platform === 'win32'
        ? left.toLocaleLowerCase() === right.toLocaleLowerCase()
        : left === right
}

export async function validateOnboardingProjectsFolder(input: string): Promise<string> {
    if (!isAbsolute(input)) throw new Error('Choose an absolute projects folder.')

    let canonical: string
    try {
        canonical = await realpath(resolve(input))
        if (!(await stat(canonical)).isDirectory()) throw new Error('not-directory')
    } catch {
        throw new Error('Choose an existing projects folder.')
    }

    const filesystemRoot = parse(canonical).root
    const home = await realpath(homedir()).catch(() => resolve(homedir()))
    if (sameFilesystemPath(canonical, filesystemRoot) || sameFilesystemPath(canonical, home)) {
        throw new Error('Choose a bounded projects folder instead of an entire drive or home folder.')
    }
    return canonical
}

export class OnboardingService {
    private hydrated: HydratedOnboarding | null = null
    private hydrationPromise: Promise<HydratedOnboarding> | null = null
    private operationQueue: Promise<void> = Promise.resolve()
    private recovery: OnboardingRecovery = null
    private setupProvider: string | undefined
    private readonly listeners = new Set<(snapshot: OnboardingSnapshot) => void>()

    constructor(
        private readonly filePath: string,
        private readonly preferences: DevicePreferencesService,
        private readonly auth: OpenAIConnectionService,
        private readonly now: () => Date = () => new Date(),
        private readonly validateProjectsFolder: (path: string) => Promise<string> = validateOnboardingProjectsFolder,
        private readonly getAdditionalConnections: () => Promise<Array<{ provider: string; label: string; verified: boolean }>> = async () => []
    ) {}

    async initialize(): Promise<OnboardingSnapshot> {
        await this.hydrate()
        return this.getState()
    }

    subscribe(listener: (snapshot: OnboardingSnapshot) => void): () => void {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    isAccessAllowed(): boolean {
        return this.hydrated?.kind === 'ready' && this.hydrated.record.status === 'completed'
    }

    shouldShowOnboarding(): boolean {
        return this.hydrated?.kind === 'ready'
            && (this.hydrated.record.status !== 'completed' || this.hydrated.record.reviewActive)
    }

    async getState(): Promise<OnboardingSnapshot> {
        const hydrated = await this.hydrate()
        if (hydrated.kind === 'future') {
            return {
                hydrated: true,
                accessAllowed: false,
                showOnboarding: true,
                blockedReason: 'future-schema',
                detectedSchemaVersion: hydrated.detectedVersion,
                recovery: null,
                record: null
            }
        }
        return this.snapshot(hydrated.record)
    }

    async providerConnected(provider: string, model: string): Promise<void> {
        const record = await this.requireReadyRecord()
        if (record.currentStep !== 'connect-openai' || (record.status === 'completed' && !record.reviewActive)) return
        // The setup choice is independent of the full model ID remembered by the composer.
        this.setupProvider = provider
        if (record.status === 'in-progress' && !record.data.auth && !record.data.providerSkipped) {
            await this.preferences.seedAssistantDefaultModel(model)
        }
    }

    private async activeSetupProvider(): Promise<string | undefined> {
        const record = await this.requireReadyRecord()
        if (this.setupProvider) return this.setupProvider
        // Continue and Review must check the same route, including after a restart.
        if (record.completedSteps.includes('connect-openai') && (record.status === 'in-progress' || record.reviewActive)) {
            const auth = record.data.auth
            if (auth?.provider) return auth.provider
            // Legacy OpenAI checkpoints stored only the connection method.
            if (auth?.method === 'chatgpt') return 'openai-codex'
            if (auth?.method === 'api-key') return 'openai'
        }
        const { settings } = await this.preferences.get({ surface: 'desktop' })
        const model = settings.assistantDefaultModel
        return typeof model === 'string' && model.includes('/') ? model.split('/', 1)[0] : record.data.auth?.provider
    }

    async getAuthStatus(): Promise<OnboardingAuthStatus> {
        const provider = await this.activeSetupProvider()
        if (provider === 'openai' || provider === 'openai-codex') return this.auth.getStatus(provider)
        const discover = !provider || provider === HARNESS_PROVIDER_ID
        const status = discover ? await this.auth.getStatus() : null
        if (status?.verified) return status
        const additional = (await this.getAdditionalConnections()).find(connection => connection.verified === true
            && connection.provider !== HARNESS_PROVIDER_ID && (discover || connection.provider === provider))
        const checkedAt = this.now().toISOString()
        if (!additional) return status ?? {
            checking: false, verified: false, method: null, provider: provider ?? null,
            label: 'Provider unavailable', detail: 'Reconnect the selected provider or choose another provider in setup.', checkedAt
        }
        const method = isLocalAgentId(additional.provider) ? 'local-agent'
            : additional.provider === CLAUDE_CODE_PROVIDER_ID ? CLAUDE_CODE_PROVIDER_ID : 'api-key'
        return { checking: false, verified: true, method, provider: additional.provider, label: `${additional.label} connected`, detail: null, checkedAt }
    }

    private async withVerifiedProvider(data: OnboardingRecord['data'], fallbackError: string): Promise<OnboardingRecord['data']> {
        const status = await this.getAuthStatus()
        if (!status.verified || !status.method) throw new Error(status.detail || fallbackError)
        const { providerSkipped: _skipped, ...choices } = data
        return {
            ...choices,
            auth: { method: status.method, provider: status.provider || undefined, label: status.label, verifiedAt: status.checkedAt }
        }
    }

    async connectChatGpt(signInMethod?: ChatGptSignInMethod, accountId?: string): Promise<OnboardingAuthStatus> {
        const status = await this.auth.connectChatGpt(signInMethod, accountId)
        if (status.verified && status.provider === 'openai-codex') await this.providerConnected(status.provider, 'openai-codex/gpt-5.6-sol')
        return status
    }

    cancelChatGpt(): Promise<boolean> {
        return this.auth.cancelChatGpt()
    }

    connectApiKey(apiKey: string): Promise<OnboardingAuthStatus> {
        return this.auth.connectApiKey(apiKey, model => this.providerConnected('openai', model))
    }

    updateAppearance(input: UpdateOnboardingAppearanceInput): Promise<OnboardingSnapshot> {
        return this.enqueue(async () => {
            const record = await this.requireReadyRecord()
            requireRevision(record, input?.expectedRevision)
            requireCurrentStep(record, 'appearance')
            const selection = sanitizeAppearanceSelection(input?.selection)
            if (!selection) throw new Error('Choose a valid light and dark theme pair.')
            await this.preferences.updateSharedFromMain(selection)
            const next = withRevision(record, this.now().toISOString(), {
                data: { ...record.data, appearance: selection }
            })
            await this.persist(next)
            return this.emitSnapshot(next)
        })
    }

    commitStep(input: CommitOnboardingStepInput): Promise<OnboardingSnapshot> {
        return this.enqueue(async () => {
            const record = await this.requireReadyRecord()
            requireRevision(record, input?.expectedRevision)
            requireCurrentStep(record, input.step)
            if ('skipProvider' in input && (
                input.step !== 'connect-openai' || !Number.isSafeInteger(input.expectedRevision)
                || Object.getOwnPropertyDescriptor(input, 'skipProvider')?.value !== true
                || Reflect.ownKeys(input).length !== 3
            )) throw new Error('Only the provider step accepts an explicit skip request.')
            const now = this.now().toISOString()
            let next: OnboardingRecord

            switch (input.step) {
                case 'welcome': {
                    next = withRevision(record, now, {
                        completedSteps: markStepCompleted(record, input.step),
                        currentStep: 'connect-openai'
                    })
                    break
                }
                case 'connect-openai': {
                    let data = record.data
                    if (input.skipProvider === true) {
                        // Back can replace an unfinished choice, including one that failed final verification.
                        // Skipping during optional review keeps the completed setup's confirmed route.
                        const { auth, ...choices } = data
                        if (record.status === 'in-progress' || !auth) data = { ...choices, providerSkipped: true }
                    } else {
                        data = await this.withVerifiedProvider(data, 'Connect a model provider before continuing.')
                    }
                    next = withRevision(record, now, {
                        completedSteps: markStepCompleted(record, input.step),
                        currentStep: 'appearance',
                        data
                    })
                    break
                }
                case 'appearance': {
                    const selection = sanitizeAppearanceSelection(input.selection)
                    if (!selection) throw new Error('Choose a valid appearance before continuing.')
                    await this.preferences.updateSharedFromMain(selection)
                    next = withRevision(record, now, {
                        completedSteps: markStepCompleted(record, input.step),
                        currentStep: 'projects',
                        data: { ...record.data, appearance: selection }
                    })
                    break
                }
                case 'projects': {
                    const requestedFolder = String(input.selection?.projectsFolder || '').trim().slice(0, 2_048)
                    const selectedFolder = requestedFolder || this.preferences.getDefaultProjectsFolder()
                    if (!selectedFolder) throw new Error('Choose a chat folder before continuing.')
                    if (selectedFolder === this.preferences.getDefaultProjectsFolder()) await ensureDefaultChatWorkspace(selectedFolder)
                    const projectsFolder = await this.validateProjectsFolder(selectedFolder)
                    await this.preferences.updateSharedFromMain({ projectsFolder })
                    next = withRevision(record, now, {
                        completedSteps: markStepCompleted(record, input.step),
                        currentStep: 'review',
                        data: { ...record.data, projects: { projectsFolder } }
                    })
                    break
                }
                case 'review': {
                    const requiredSteps = ONBOARDING_STEPS.filter((step) => step !== 'review')
                    if (!requiredSteps.every((step) => record.completedSteps.includes(step))) {
                        throw new Error('Finish every setup step before opening Zyra.')
                    }
                    if (!record.data.appearance || !record.data.projects) {
                        throw new Error('Setup choices are incomplete. Go back and review them.')
                    }
                    const data = record.data.providerSkipped === true
                        ? record.data
                        : await this.withVerifiedProvider(record.data, 'A model provider must be connected when setup is completed.')
                    next = withRevision(record, now, {
                        status: 'completed',
                        currentStep: 'review',
                        completedSteps: markStepCompleted(record, 'review'),
                        reviewActive: false,
                        completedAt: now,
                        data
                    })
                    break
                }
            }

            await this.persist(next)
            return this.emitSnapshot(next)
        })
    }

    navigate(input: NavigateOnboardingInput): Promise<OnboardingSnapshot> {
        return this.enqueue(async () => {
            const record = await this.requireReadyRecord()
            requireRevision(record, input?.expectedRevision)
            if (!isOnboardingStep(input?.step)) throw new Error('That setup step does not exist.')
            const currentIndex = ONBOARDING_STEPS.indexOf(record.currentStep)
            const targetIndex = ONBOARDING_STEPS.indexOf(input.step)
            if (targetIndex > currentIndex || (targetIndex < currentIndex && !record.completedSteps.includes(input.step))) {
                throw new Error('Complete setup steps in order.')
            }
            if (input.step === record.currentStep) return this.snapshot(record)
            const next = withRevision(record, this.now().toISOString(), { currentStep: input.step })
            await this.persist(next)
            return this.emitSnapshot(next)
        })
    }

    beginReview(input: BeginOnboardingReviewInput): Promise<OnboardingSnapshot> {
        return this.enqueue(async () => {
            const record = await this.requireReadyRecord()
            requireRevision(record, input?.expectedRevision)
            if (record.status !== 'completed') throw new Error('Finish the required setup before reviewing it.')
            if (input.invalidateCompletion === true && input.confirmed !== true) {
                throw new Error('Explicit confirmation is required before making setup mandatory again.')
            }
            const now = this.now().toISOString()
            const next = withRevision(record, now, {
                status: input.invalidateCompletion === true ? 'in-progress' : 'completed',
                currentStep: 'welcome',
                completedSteps: [],
                reviewActive: input.invalidateCompletion !== true,
                completedAt: input.invalidateCompletion === true ? null : record.completedAt
            })
            await this.persist(next)
            return this.emitSnapshot(next)
        })
    }

    cancelReview(input: CancelOnboardingReviewInput): Promise<OnboardingSnapshot> {
        return this.enqueue(async () => {
            const record = await this.requireReadyRecord()
            requireRevision(record, input?.expectedRevision)
            if (record.status !== 'completed' || !record.reviewActive) return this.snapshot(record)
            const next = withRevision(record, this.now().toISOString(), {
                reviewActive: false,
                currentStep: 'review',
                completedSteps: [...ONBOARDING_STEPS]
            })
            await this.persist(next)
            return this.emitSnapshot(next)
        })
    }

    private snapshot(record: OnboardingRecord): OnboardingSnapshot {
        return {
            hydrated: true,
            accessAllowed: record.status === 'completed',
            showOnboarding: record.status !== 'completed' || record.reviewActive,
            blockedReason: null,
            detectedSchemaVersion: null,
            recovery: this.recovery,
            defaultProjectsFolder: this.preferences.getDefaultProjectsFolder(),
            record: structuredClone(record)
        }
    }

    private emitSnapshot(record: OnboardingRecord): OnboardingSnapshot {
        const snapshot = this.snapshot(record)
        for (const listener of [...this.listeners]) listener(snapshot)
        return snapshot
    }

    private async requireReadyRecord(): Promise<OnboardingRecord> {
        const hydrated = await this.hydrate()
        if (hydrated.kind === 'future') {
            throw new Error(`Setup was created by a newer Zyra schema (${hydrated.detectedVersion}). Update Zyra before continuing.`)
        }
        return hydrated.record
    }

    private hydrate(): Promise<HydratedOnboarding> {
        if (this.hydrated) return Promise.resolve(this.hydrated)
        if (!this.hydrationPromise) {
            this.hydrationPromise = this.readFromDisk().then((hydrated) => {
                this.hydrated = hydrated
                return hydrated
            })
        }
        return this.hydrationPromise
    }

    private async readFromDisk(): Promise<HydratedOnboarding> {
        const now = this.now().toISOString()
        let raw: string
        try {
            raw = await readFile(this.filePath, 'utf8')
        } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return { kind: 'ready', record: createInitialRecord(now) }
            throw error
        }

        let value: unknown
        try {
            value = JSON.parse(raw)
        } catch {
            const backupPath = await this.backupInvalidFile('corrupt')
            this.recovery = { reason: 'corrupt', backupPath }
            return { kind: 'ready', record: createInitialRecord(now) }
        }
        const schemaVersion = isRecord(value) ? Number(value.schemaVersion) : Number.NaN
        const flowVersion = isRecord(value) ? Number(value.flowVersion) : Number.NaN
        if (Number.isFinite(schemaVersion) && schemaVersion > ONBOARDING_SCHEMA_VERSION) {
            return { kind: 'future', detectedVersion: schemaVersion }
        }
        if (
            schemaVersion === ONBOARDING_SCHEMA_VERSION
            && Number.isFinite(flowVersion)
            && flowVersion > ONBOARDING_FLOW_VERSION
        ) {
            return { kind: 'future', detectedVersion: flowVersion }
        }
        if (schemaVersion === ONBOARDING_SCHEMA_VERSION && flowVersion === 1 && isRecord(value)) {
            const migrated = migrateFlowV1Record(value, now)
            if (migrated) {
                await writeJsonAtomically(this.filePath, migrated)
                return { kind: 'ready', record: migrated }
            }
        }
        const record = parseRecord(value)
        if (record) return { kind: 'ready', record }
        const backupPath = await this.backupInvalidFile('invalid')
        this.recovery = { reason: 'invalid-current-schema', backupPath }
        return { kind: 'ready', record: createInitialRecord(now) }
    }

    private async backupInvalidFile(reason: string): Promise<string | null> {
        const backupPath = join(dirname(this.filePath), `${basename(this.filePath)}.${reason}-${this.now().getTime()}.bak`)
        try {
            await rename(this.filePath, backupPath)
            return backupPath
        } catch {
            return null
        }
    }

    private async persist(record: OnboardingRecord): Promise<void> {
        await writeJsonAtomically(this.filePath, record)
        this.hydrated = { kind: 'ready', record }
        if (record.currentStep !== 'connect-openai') this.setupProvider = undefined
        this.recovery = null
    }

    private enqueue<T>(work: () => Promise<T>): Promise<T> {
        const next = this.operationQueue.then(work)
        this.operationQueue = next.then(() => undefined, () => undefined)
        return next
    }
}

export function getExpectedNextStep(record: OnboardingRecord): OnboardingStep | null {
    return getNextOnboardingStep(record.currentStep)
}
