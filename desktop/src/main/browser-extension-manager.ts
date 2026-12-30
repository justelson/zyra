import { extensionAccess, asStringArray, type AccessManifest } from './browser-extension-access'
import { extensionSnapshot } from './browser-extension-snapshot'
import { extensionIdFromPublicKey } from './browser-extension-package'
import { app, dialog, type BrowserWindow, type Extension, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, realpath, stat, rm, writeFile } from 'node:fs/promises'
import { existsSync, renameSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import log from 'electron-log'
import { getGlobalBrowserSession } from './ipc/handlers/browser-preview-handlers'
import type { BrowserExtensionRecord } from '../shared/browser-extensions'
import { downloadChromeWebStoreCrx, extractCrxToDirectory } from './browser-extension-crx'
import { chromeWebStoreIdFromUrl } from '../shared/browser-web-store'

type StoredExtension = Omit<BrowserExtensionRecord, 'warnings'> & { warnings?: string[]; packageDigest?: string }
type ExtensionManifest = AccessManifest & {
    manifest_version?: number
    name?: string
    version?: string
    description?: string
    icons?: Record<string, unknown>
    default_locale?: string
    key?: string
}

const STORE_DIRECTORY = 'zyra-browser-extensions'
const STORE_FILE = 'browser-extensions.json'

function extensionStorageRoot(): string {
    return join(app.getPath('userData'), STORE_DIRECTORY)
}

// Only retire package copies created here, never a folder chosen by the user.
// The original unpacked installer used 24 hexadecimal characters for its copies.
function managedPackage(path: string): boolean {
    return dirname(resolve(path)) === resolve(extensionStorageRoot())
        && /^(?:[a-f0-9]{24}|\.(?:local|pending-[a-p]{32})-[a-f0-9-]{36})$/.test(basename(path))
}

function extensionConfigPath(): string {
    return join(app.getPath('userData'), STORE_FILE)
}

async function readManifest(root: string): Promise<ExtensionManifest & { name: string; version: string }> {
    let raw: string
    try {
        raw = await readFile(join(root, 'manifest.json'), 'utf8')
    } catch {
        throw new Error('The selected folder does not contain a readable manifest.json file.')
    }
    if (raw.length > 512 * 1024) throw new Error('The extension manifest is too large.')
    let manifest: ExtensionManifest
    try { manifest = JSON.parse(raw) as ExtensionManifest } catch { throw new Error('The extension manifest is not valid JSON.') }
    if (manifest.manifest_version !== 3) throw new Error('Only Manifest V3 extensions are supported in Zyra Browser.')
    if (typeof manifest.name !== 'string' || !manifest.name.trim()) throw new Error('The extension manifest has no valid name.')
    if (typeof manifest.version !== 'string' || !manifest.version.trim()) throw new Error('The extension manifest has no valid version.')
    if (typeof manifest.default_locale === 'string' && /^[a-z0-9_-]+$/i.test(manifest.default_locale)) {
        try {
            const messages = JSON.parse(await readFile(join(root, '_locales', manifest.default_locale, 'messages.json'), 'utf8'))
            for (const field of ['name', 'description'] as const) {
                const key = /^__MSG_([a-z0-9_@]+)__$/i.exec(manifest[field] || '')?.[1]
                if (key && typeof messages[key]?.message === 'string') manifest[field] = messages[key].message
            }
        } catch { /* Malformed translations leave the manifest fallback intact. */ }
    }
    return manifest as ExtensionManifest & { name: string; version: string }
}

async function readStored(): Promise<StoredExtension[]> {
    try {
        const raw = await readFile(extensionConfigPath(), 'utf8')
        const value = JSON.parse(raw) as unknown
        if (!Array.isArray(value)) return []
        return value.filter((item): item is StoredExtension => Boolean(item && typeof item === 'object' && typeof (item as StoredExtension).id === 'string' && typeof (item as StoredExtension).path === 'string'))
    } catch { return [] }
}

async function writeStored(entries: StoredExtension[], valid?: () => boolean): Promise<void> {
    const file = extensionConfigPath()
    const temp = `${file}.${randomUUID()}.tmp`
    try {
        await writeFile(temp, `${JSON.stringify(entries, null, 2)}\n`, { flag: 'wx', flush: true })
        // Commit immediately after the final owner check; don't race a navigation during an async write.
        if (valid && !valid()) throw new Error('Extension installation cancelled.')
        renameSync(temp, file)
    } catch (error) {
        await rm(temp, { force: true }).catch(() => undefined)
        throw error
    }
}

async function readExtensionIcon(root: string, icons?: Record<string, unknown>): Promise<string | undefined> {
    if (!icons || typeof icons !== 'object') return
    const sizes = Object.keys(icons).filter(size => /^\d+$/.test(size)).sort((a, b) => Math.abs(Number(a) - 32) - Math.abs(Number(b) - 32))
    const icon = sizes.map(size => icons[size]).find((value): value is string => typeof value === 'string' && /\.png$/i.test(value))
    if (!icon || isAbsolute(icon)) return
    const directory = await realpath(root)
    const file = await realpath(resolve(directory, icon))
    const inside = relative(directory, file)
    if (!inside || inside.startsWith('..') || isAbsolute(inside)) return
    const info = await stat(file)
    if (!info.isFile() || info.size > 128 * 1024) return
    const bytes = await readFile(file)
    if (bytes.length < 24 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.readUInt32BE(4) !== 0x0d0a1a0a || bytes.readUInt32BE(16) > 1024 || bytes.readUInt32BE(20) > 1024) return
    return `data:image/png;base64,${bytes.toString('base64')}`
}

function displayRecord({ packageDigest: _, ...entry }: StoredExtension): BrowserExtensionRecord {
    return { ...entry, warnings: Array.isArray(entry.warnings) ? entry.warnings : [] }
}

function parseChromeWebStoreId(value: string): string {
    const input = String(value || '').trim()
    const id = /^[a-p]{32}$/.test(input) ? input : chromeWebStoreIdFromUrl(input)
    if (!id) throw new Error('Enter a Chrome Web Store URL or its 32-character extension ID.')
    return id
}

export class BrowserExtensionManager {
    private browserSession: Session | undefined
    private readonly loaded = new Map<string, Extension>()
    private readonly pending = new Map<string, { reviewId: string; digest: string; folder?: string; previous?: string; destination: string; manifest: ExtensionManifest & { name: string; version: string }; metadata: Pick<StoredExtension, 'source' | 'storeUrl' | 'sha256' | 'folder'> }>()
    private operation: Promise<unknown> = Promise.resolve()
    private startup?: Promise<void>

    constructor(session?: Session) {
        this.browserSession = session
    }

    private get session(): Session {
        return this.browserSession ??= getGlobalBrowserSession()
    }

    async list(): Promise<BrowserExtensionRecord[]> {
        await this.startup
        return Promise.all((await readStored()).map(async entry => {
            const record = displayRecord(entry)
            const manifest = await readManifest(entry.path).catch(() => null)
            const iconDataUrl = manifest ? await readExtensionIcon(entry.path, manifest.icons).catch(() => undefined) : undefined
            if (manifest && !entry.requiredAccess) {
                // Older installations did not store the review summary.
                try { Object.assign(record, extensionAccess(manifest)) } catch { /* Keep legacy declarations. */ }
            }
            const loadError = entry.enabled && this.startup && !this.loaded.has(entry.id)
                ? 'Not running. Check the files and review the extension again.' : undefined
            return { ...record, iconDataUrl, loadError, hasPopup: Boolean(this.actionPopup(entry.id)) }
        }))
    }

    actionPopup(id: string): { url: URL; session: Session } | null {
        const extension = this.loaded.get(id)
        const path = extension?.manifest?.action?.default_popup
        if (!extension || typeof path !== 'string' || !path) return null
        try {
            const url = new URL(path, extension.url)
            if (url.protocol === 'chrome-extension:' && url.host === extension.id) return { url, session: this.session }
        } catch { /* Invalid action path. */ }
        return null
    }

    private async loadReviewed(entry: StoredExtension) {
        if (entry.packageDigest && await extensionSnapshot(entry.path) !== entry.packageDigest) {
            throw new Error('The installed extension has changed. Review it again before loading it.')
        }
        const extension = await this.session.extensions.loadExtension(entry.path, { allowFileAccess: false })
        if (extension.id !== entry.id) {
            this.session.extensions.removeExtension(extension.id)
            throw new Error('The installed extension identity has changed.')
        }
        return extension
    }

    loadEnabled(): Promise<void> {
        // Startup and every first Local navigation share exactly one registration barrier.
        return this.startup ??= this.runExclusive(async () => {
            for (const entry of await readStored()) {
                if (!entry.enabled || this.loaded.has(entry.id)) continue
                if (!existsSync(join(entry.path, 'manifest.json'))) {
                    log.warn(`[BrowserExtensions] Missing extension files for ${entry.name}`)
                    continue
                }
                try {
                    this.loaded.set(entry.id, await this.loadReviewed(entry))
                } catch (error) {
                    log.warn(`[BrowserExtensions] Could not load ${entry.name}`, error)
                }
            }
        })
    }

    async chooseAndInstall(window: BrowserWindow): Promise<BrowserExtensionRecord> {
        const result = await dialog.showOpenDialog(window, { title: 'Choose an unpacked Chrome extension', properties: ['openDirectory'] })
        if (result.canceled || !result.filePaths[0]) throw new Error('Extension installation cancelled.')
        return this.install(result.filePaths[0])
    }

    async install(sourcePath: string): Promise<BrowserExtensionRecord> {
        return this.runExclusive(async () => {
            const folder = await realpath(sourcePath)
            const digest = await extensionSnapshot(folder, true)
            const destination = join(extensionStorageRoot(), `.local-${randomUUID()}`)
            try {
                await cp(folder, destination, { recursive: true, filter: path => basename(path) !== 'node_modules' })
                const manifest = await readManifest(destination)
                const existing = (await readStored()).find(entry => entry.source === 'local' && entry.folder === folder)
                const id = manifest.key ? extensionIdFromPublicKey(Buffer.from(manifest.key, 'base64')) : existing?.id ?? randomUUID()
                return await this.stage(id, destination, manifest, { source: 'local', folder }, folder, digest)
            } catch (error) {
                await rm(destination, { recursive: true, force: true })
                throw error
            }
        })
    }

    private async stage(id: string, destination: string, manifest: Awaited<ReturnType<typeof readManifest>>,
        metadata: Pick<StoredExtension, 'source' | 'storeUrl' | 'sha256' | 'folder'>, folder?: string, original?: string): Promise<BrowserExtensionRecord> {
        if (this.pending.has(id)) throw new Error('This extension is already awaiting permission review.')
        const digest = await extensionSnapshot(destination)
        if (original && original !== digest) throw new Error('The extension folder changed. Select it again.')
        const stored = await readStored()
        const previous = stored.find(entry => entry.id === id)
        if (folder && [...this.pending.values()].some(other => other.folder === folder)) throw new Error('This folder is already awaiting review.')
        if (folder && previous?.source === 'chrome-web-store') throw new Error('An unpacked folder cannot replace a Store extension.')
        const access = extensionAccess(manifest)
        const prior = previous?.requiredAccess
            ? { requiredAccess: previous.requiredAccess, optionalAccess: previous.optionalAccess ?? [] }
            : previous && await readManifest(previous.path).then(extensionAccess).catch(() => undefined)
        const newAccess = previous ? [
            ...access.requiredAccess.filter(item => !prior?.requiredAccess.includes(item)),
            ...access.optionalAccess.filter(item => !prior?.optionalAccess.includes(item)).map(item => `Optional: ${item}`)
        ] : undefined
        const reviewId = randomUUID()
        this.pending.set(id, { destination, manifest, metadata, reviewId, digest, folder, previous: previous?.path })
        return {
            id, reviewId, folder, previousVersion: previous?.version, newAccess, ...access, ...metadata,
            name: manifest.name, version: manifest.version, description: '', path: '', enabled: false, pending: true,
            permissions: asStringArray(manifest.permissions), hostPermissions: asStringArray(manifest.host_permissions)
        }
    }

    async inspectWebStore(urlOrId: string): Promise<BrowserExtensionRecord> {
        return this.runExclusive(async () => {
            const id = parseChromeWebStoreId(urlOrId)
            if (this.pending.has(id)) throw new Error('This extension is already awaiting permission review.')
            const downloaded = await downloadChromeWebStoreCrx(id)
            const destination = join(extensionStorageRoot(), `.pending-${id}-${randomUUID()}`)
            await mkdir(extensionStorageRoot(), { recursive: true })
            let manifest: ExtensionManifest & { name: string; version: string }
            try {
                await extractCrxToDirectory(downloaded.bytes, destination, id)
                manifest = await readManifest(destination)
                return await this.stage(id, destination, manifest, { source: 'chrome-web-store', storeUrl: `https://chromewebstore.google.com/detail/${id}`, sha256: downloaded.sha256 })
            } catch (error) {
                await rm(destination, { recursive: true, force: true })
                throw error
            }
        })
    }

    async approveWebStore(reviewId: string, valid: () => boolean): Promise<BrowserExtensionRecord> {
        return this.runExclusive(async () => {
            const match = [...this.pending].find(([, value]) => value.reviewId === reviewId)
            if (!match) throw new Error('The extension review expired. Try again.')
            const [id, pending] = match
            this.pending.delete(id)
            const { destination, digest, folder } = pending
            try {
                const stored = await readStored()
                if (stored.find(entry => entry.id === id)?.path !== pending.previous ||
                    (folder && await extensionSnapshot(folder, true) !== digest) || await extensionSnapshot(destination) !== digest) {
                    throw new Error('The extension changed. Review it again.')
                }
                if (!valid()) throw new Error('Extension installation cancelled.')
                return await this.registerInstalled(destination, pending.manifest, pending.metadata, stored, valid, digest, pending.previous)
            } catch (error) {
                await rm(destination, { recursive: true, force: true })
                throw error
            }
        })
    }

    async discardWebStore(reviewId: string): Promise<void> {
        return this.runExclusive(async () => {
            const match = [...this.pending].find(([, value]) => value.reviewId === reviewId)
            if (!match) return
            this.pending.delete(match[0])
            await rm(match[1].destination, { recursive: true, force: true })
        })
    }

    private async registerInstalled(destination: string, manifest: ExtensionManifest & { name: string; version: string }, metadata: Pick<StoredExtension, 'source' | 'storeUrl' | 'sha256' | 'folder'>,
        stored: StoredExtension[], valid: () => boolean, digest: string, previousPath?: string): Promise<BrowserExtensionRecord> {
        let extension: Extension
        try { extension = await this.session.extensions.loadExtension(destination, { allowFileAccess: false }) } catch (error) {
            throw new Error(`Electron could not load this extension: ${error instanceof Error ? error.message : 'unknown loading error'}`)
        }
        const entries = stored.filter(entry => entry.id !== extension.id && entry.path !== previousPath)
        const record: StoredExtension = {
            id: extension.id,
            name: manifest.name.trim().slice(0, 256),
            version: manifest.version.trim().slice(0, 64),
            description: typeof manifest.description === 'string' ? manifest.description.trim().slice(0, 1_024) : '',
            path: destination,
            enabled: true,
            permissions: asStringArray(manifest.permissions),
            hostPermissions: asStringArray(manifest.host_permissions),
            ...extensionAccess(manifest),
            packageDigest: digest,
            ...metadata
        }
        entries.push(record)
        try {
            if (!valid()) throw new Error('Extension installation cancelled.')
            await writeStored(entries, valid)
        } catch (error) {
            // Electron may already have replaced the old version while loading. Undo only this registration.
            this.session.extensions.removeExtension(extension.id)
            this.loaded.delete(extension.id)
            const prior = stored.find(entry => entry.id === extension.id && entry.enabled)
            if (prior) this.loaded.set(prior.id, await this.loadReviewed(prior))
            throw error
        }
        this.loaded.set(extension.id, extension)
        // Retire only our old package after the new version is loaded and saved.
        for (const previous of stored) {
            if (previous.path !== previousPath || previous.path === destination || !managedPackage(previous.path)) continue
            if (previous.id !== extension.id && this.loaded.has(previous.id)) {
                this.session.extensions.removeExtension(previous.id)
                this.loaded.delete(previous.id)
            }
            await rm(previous.path, { recursive: true, force: true }).catch(error => log.warn('[BrowserExtensions] Could not retire previous package', error))
        }
        return displayRecord(record)
    }

    async setEnabled(id: string, enabled: boolean): Promise<BrowserExtensionRecord> {
        return this.runExclusive(async () => {
            const entries = await readStored()
            const entry = entries.find(candidate => candidate.id === id)
            if (!entry) throw new Error('Extension not found.')
            if (enabled) {
                if (!existsSync(join(entry.path, 'manifest.json'))) throw new Error('The extension files are missing. Remove and install it again.')
                if (!this.loaded.has(id)) this.loaded.set(id, await this.loadReviewed(entry))
            } else if (this.loaded.has(id)) {
                this.session.extensions.removeExtension(id)
                this.loaded.delete(id)
            }
            entry.enabled = enabled
            await writeStored(entries)
            return displayRecord(entry)
        })
    }

    async remove(id: string): Promise<void> {
        await this.runExclusive(async () => {
            const entries = await readStored()
            const entry = entries.find(candidate => candidate.id === id)
            if (!entry) return
            if (this.loaded.has(id)) this.session.extensions.removeExtension(id)
            this.loaded.delete(id)
            await writeStored(entries.filter(candidate => candidate.id !== id))
            if (managedPackage(entry.path)) await rm(entry.path, { recursive: true, force: true })
        })
    }

    async reload(id: string): Promise<BrowserExtensionRecord> {
        return this.runExclusive(async () => {
            const entries = await readStored()
            const entry = entries.find(candidate => candidate.id === id)
            if (!entry) throw new Error('Extension not found.')
            if (this.loaded.has(id)) {
                this.session.extensions.removeExtension(id)
                this.loaded.delete(id)
            }
            if (entry.enabled) this.loaded.set(id, await this.loadReviewed(entry))
            return displayRecord(entry)
        })
    }

    private async runExclusive<T>(work: () => Promise<T>): Promise<T> {
        const previous = this.operation
        let release!: () => void
        this.operation = new Promise<void>(resolve => { release = resolve })
        await previous
        try { return await work() } finally { release() }
    }
}

let manager: BrowserExtensionManager | null = null
export function getBrowserExtensionManager(): BrowserExtensionManager {
    return manager ??= new BrowserExtensionManager()
}
