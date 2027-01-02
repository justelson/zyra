import { resolveZyraDataRoot } from '../../zyra/zyra-data-root'
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { TrustedIpcRegistrar } from '../trusted-ipc'
import { DELETE_SAVED_MEMORY_CONFIRMATION, type MemoryPolicyResult, type ZyraMemoryPolicy, type ZyraMemoryLayer, type ZyraMemoryOverview, type ZyraMemoryJobStatus } from '../../../shared/contracts/memory-contracts'
import { resolveZyraRoot } from '../../zyra/zyra-root'

// Registered only through the trusted, onboarding-gated main facade. Paths belong to the host.
export function registerMemoryHandlers(ipcMain: TrustedIpcRegistrar, userDataPath: string) {
    ipcMain.handle('zyra:memory:getOverview', handleMemoryGetOverview)
    ipcMain.handle('zyra:memory:getJobStatus', () => handleMemoryGetJobStatus(userDataPath))
    ipcMain.handle('zyra:memory:getModelPreference', handleMemoryGetModelPreference)
    ipcMain.handle('zyra:memory:setModelPreference', (_event, preference) => handleMemorySetModelPreference(preference))
    ipcMain.handle('zyra:memory:listSavedNotes', () => handleMemoryNotes())
    ipcMain.handle('zyra:memory:changeSavedNote', (_event, ...args) => handleMemoryNotes(args.length === 1 ? args[0] ?? null : null))
    ipcMain.handle('zyra:memory:getPolicy', handleMemoryGetPolicy)
    ipcMain.handle('zyra:memory:setPolicy', (_event, patch) => handleMemorySetPolicy(patch))
    ipcMain.handle('zyra:memory:clearSavedMemory', (_event, ...args) => handleMemoryClearSavedMemory(args.length === 1 ? args[0] : null))
}

type MemoryModelPreferenceStore = {
    zyraMemoryModelPreferencesPath: (dataRoot: string) => string
    readZyraMemoryModelPreference: (file: string) => string
    saveZyraMemoryModelPreference: (preference: unknown, file: string) => Promise<string>
}

async function loadMemoryModelPreferenceStore(): Promise<MemoryModelPreferenceStore> {
    const file = join(resolveZyraRoot(), 'src', 'memory', 'zyra-memory-model-preferences.mjs')
    return import(/* @vite-ignore */ pathToFileURL(file).href) as Promise<MemoryModelPreferenceStore>
}

type MemoryPolicyStore = {
    readMemoryPolicy: (dataRoot: string) => ZyraMemoryPolicy
    saveMemoryPolicy: (dataRoot: string, patch: unknown) => Promise<ZyraMemoryPolicy>
}

async function loadMemoryPolicyStore(): Promise<MemoryPolicyStore> {
    const file = join(resolveZyraRoot(), 'src', 'memory', 'memory-policy.mjs')
    return import(/* @vite-ignore */ pathToFileURL(file).href) as Promise<MemoryPolicyStore>
}

export async function handleMemoryGetPolicy(): Promise<MemoryPolicyResult> {
    try {
        const root = resolveZyraDataRoot()
        const store = await loadMemoryPolicyStore()
        return { success: true, policy: store.readMemoryPolicy(root) }
    } catch {
        return { success: false, error: 'Memory settings could not be read.' }
    }
}

export async function handleMemorySetPolicy(patch: unknown): Promise<MemoryPolicyResult> {
    try {
        const root = resolveZyraDataRoot()
        const store = await loadMemoryPolicyStore()
        return { success: true, policy: await store.saveMemoryPolicy(root, patch) }
    } catch {
        return { success: false, error: 'Memory settings could not be saved. Check your selection and try again.' }
    }
}

export async function handleMemoryNotes(change?: unknown) {
    try {
        const root = resolveZyraDataRoot()
        const file = join(resolveZyraRoot(), 'src', 'memory', 'memory-actions.mjs')
        const { listSavedNotes, changeSavedNote } = await import(/* @vite-ignore */ pathToFileURL(file).href)
        const notes = change === undefined ? listSavedNotes(root) : await changeSavedNote(root, change)
        return { success: true as const, notes }
    } catch {
        return { success: false as const, error: change === undefined ? 'Saved notes could not be read.' : 'Could not change this note. Check the text or refresh and try again.' }
    }
}

export async function handleMemoryClearSavedMemory(confirmation: unknown) {
    if (confirmation !== DELETE_SAVED_MEMORY_CONFIRMATION) {
        return { success: false as const, error: 'Confirm deletion of saved memory first.' }
    }
    try {
        const root = resolveZyraDataRoot()
        const file = join(resolveZyraRoot(), 'src', 'memory', 'memory-actions.mjs')
        const { clearSavedMemory } = await import(/* @vite-ignore */ pathToFileURL(file).href)
        await clearSavedMemory(root)
        return { success: true as const }
    } catch {
        return { success: false as const, error: 'Could not delete saved memory. Please try again.' }
    }
}

function toTitle(fileName: string): string {
    return basename(fileName, '.md')
        .split(/[-_]+/g)
        .filter(Boolean)
        .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1)}`)
        .join(' ')
}

function firstMeaningfulLine(text: string): string {
    const lines = text
        .split(/\r?\n/g)
        .map((line) => line.trim())
        .filter(Boolean)
    const heading = lines.find((line) => line.startsWith('#'))
    const first = heading || lines[0] || ''
    return first.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').slice(0, 160)
}

function parseRecommendedPrompts(content: string): string[] {
    return content
        .split(/\r?\n/g)
        .map((line) => line.trim())
        .filter((line) => /^[-*]\s+/.test(line))
        .map((line) => line.replace(/^[-*]\s+/, '').trim())
        .map((line) => line.replace(/^Prompt:\s*/i, '').trim())
        .filter(Boolean)
        .slice(0, 8)
}

function readMemoryLayers(memoryDirectory: string): ZyraMemoryLayer[] {
    for (const directory of [dirname(memoryDirectory), memoryDirectory]) {
        const entry = lstatSync(directory, { throwIfNoEntry: false })
        if (!entry) return []
        if (!entry.isDirectory()) throw new Error('Invalid memory directory.')
    }

    return readdirSync(memoryDirectory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
        .map((entry) => {
            const filePath = join(memoryDirectory, entry.name)
            const stats = statSync(filePath)
            const content = readFileSync(filePath, 'utf8')
            return {
                id: basename(entry.name, '.md'),
                title: toTitle(entry.name),
                filePath,
                size: stats.size,
                updatedAt: stats.mtimeMs,
                summary: firstMeaningfulLine(content),
                content
            }
        })
        .sort((left, right) => {
            const priority = (id: string) => id === 'memory_summary' ? 0 : id === 'MEMORY' ? 1 : 2
            return priority(left.id) - priority(right.id) || left.title.localeCompare(right.title)
        })
}

export async function handleMemoryGetOverview() {
    try {
        const rootPath = resolveZyraDataRoot()
        const memoryDirectory = join(rootPath, '.zyra', 'memory')
        const sessionsDirectory = join(rootPath, '.zyra', 'sessions')
        const memoryLayers = readMemoryLayers(memoryDirectory)
        const recommendedLayer = memoryLayers.find((layer) => layer.id === 'recommended-prompts')
        const overview: ZyraMemoryOverview = {
            rootPath,
            memoryDirectory,
            sessionsDirectory,
            cliPath: join(resolveZyraRoot(), 'bin', 'zyra.mjs'),
            defaultModel: 'Automatic (provider-aware)',
            defaultThinking: 'Provider-specific',
            memoryLayers,
            recommendedPrompts: recommendedLayer ? parseRecommendedPrompts(recommendedLayer.content) : []
        }

        return { success: true as const, overview }
    } catch (error) {
        return {
            success: false as const,
            error: error instanceof Error ? error.message : 'Failed to read Zyra memory.'
        }
    }
}

export async function handleMemoryGetModelPreference() {
    try {
        const root = resolveZyraDataRoot()
        const store = await loadMemoryModelPreferenceStore()
        return { success: true as const, preference: store.readZyraMemoryModelPreference(store.zyraMemoryModelPreferencesPath(root)) }
    } catch (error) {
        return { success: false as const, error: error instanceof Error ? error.message : 'Memory model preference could not be read.' }
    }
}

export async function handleMemorySetModelPreference(preference: unknown) {
    try {
        const root = resolveZyraDataRoot()
        const store = await loadMemoryModelPreferenceStore()
        const saved = await store.saveZyraMemoryModelPreference(preference, store.zyraMemoryModelPreferencesPath(root))
        return { success: true as const, preference: saved }
    } catch (error) {
        return { success: false as const, error: error instanceof Error ? error.message : 'Memory model preference could not be saved.' }
    }
}

export function handleMemoryGetJobStatus(userDataPath: string) {
    const empty: ZyraMemoryJobStatus = { phase: 'offline', queued: 0, lastSuccessAt: null, lastCheckedAt: null, lastError: null }
    try {
        const file = join(userDataPath, 'assistant', 'agent-server', 'memory-jobs.json')
        if (!existsSync(file)) return { success: true as const, status: empty }
        const value = JSON.parse(readFileSync(file, 'utf8'))
        const timestamp = (input: unknown) => typeof input === 'number' && Number.isFinite(input) && input > 0 ? input : null
        const phase = ['running', 'waiting', 'low_quota', 'error', 'idle'].includes(value.phase) ? value.phase : 'offline'
        let alive = false
        if (Number.isSafeInteger(value.pid) && value.pid > 0) { try { process.kill(value.pid, 0); alive = true } catch {} }
        return { success: true as const, status: { phase: alive ? phase : 'offline', queued: alive ? Math.min(1000, Math.max(0, Number(value.queued) || 0)) : 0,
            lastSuccessAt: timestamp(value.lastSuccessAt), lastCheckedAt: timestamp(value.lastCheckedAt),
            lastError: value.lastError ? 'Memory could not update. Check the connected model and try again after chatting.' : null } as ZyraMemoryJobStatus }
    } catch { return { success: false as const, error: 'Memory update status could not be read.' } }
}
