import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ExtensionReview } from '../src/renderer/src/components/ExtensionReview'
import { BROWSER_EXTENSIONS_IPC } from '../src/shared/browser-extensions'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mock } from 'bun:test'
import { BrowserProfileStore, localBrowserDisplayName } from '../src/main/browser-profile-store'
import { registerBrowserScope } from '../src/main/browser-profile-scope'
import { shouldShowAssistantBrowserNativeView } from '../src/renderer/src/pages/assistant/assistant-browser-native-view-visibility'

// Simulate Electron and unrelated services. Exercise production partition selection,
// profile storage, the extension registry and the toolbar's main-process gate.
const root = await mkdtemp(join(tmpdir(), 'zyra-extension-profile-'))
const noop = () => {}
const loaded: string[] = []
const sessions = new Map<string, object>()
function fromPartition(partition: string) {
    if (!sessions.has(partition)) sessions.set(partition, {
        getUserAgent: () => '', setUserAgent: noop, isPersistent: () => true, cookies: { on: noop },
        setPermissionCheckHandler: noop, setPermissionRequestHandler: noop,
        extensions: { loadExtension: async (path: string) => {
            assert.equal(path, join(root, 'enabled'))
            loaded.push(partition)
            return { id: 'enabled', url: 'chrome-extension://enabled/', manifest: { action: { default_popup: 'panel.html' } } }
        } }
    })
    return sessions.get(partition)
}
mock.module('electron', () => ({ app: { getPath: () => root }, session: { fromPartition }, dialog: {}, shell: {}, screen: {},
    BaseWindow: class {}, BrowserWindow: class {}, WebContentsView: class {}, clipboard: {}, Menu: {}, nativeImage: {}, webContents: {} }))
mock.module('electron-log', () => ({ default: { info: noop, debug: noop, warn: noop, error: noop } }))
mock.module('../src/main/ipc/trusted-ipc', () => ({ assertTrustedIpcEvent: noop, ipcMain: { handle: noop, on: noop } }))
mock.module('../src/main/agent-control', () => ({ bindTrustedBrowserTarget: noop, transferTrustedBrowserTargetOwner: noop }))
mock.module('../src/main/browser-threat-protection-service', () => ({ getBrowserThreatProtectionService: noop }))
mock.module('../src/main/browser-site-access', () => ({ browserSiteAccess: { attach: noop } }))
mock.module('../src/main/browser-adblock-service', () => ({ getBrowserAdBlockService: noop }))
mock.module('../src/main/browser-background-service', () => ({ getBrowserBackgroundService: noop }))
mock.module('../src/main/browser-download-service', () => ({ getBrowserDownloadService: () => ({ attachSession: noop }) }))
mock.module('../src/main/protected-media-service', () => ({ getProtectedMediaStatus: noop, initializeProtectedMedia: noop }))
mock.module('../src/main/browser-local-file-service', () => ({ ensureBrowserLocalFileProtocol: noop, authorizeBrowserLocalAddress: noop, chooseBrowserLocalFile: noop, getBrowserLocalFilePresentation: noop, isAuthorizedBrowserLocalFileUrl: noop, revokeBrowserLocalFilesForTab: noop }))
mock.module('../src/main/ipc/handlers/browser-preview-developer-handlers', () => ({ assertBrowserPreviewDeveloperTransferable: noop, transferBrowserPreviewDeveloperOwner: noop, inheritBrowserPreviewPresentation: noop, openBrowserPreviewDevTools: noop }))

try {
    const { BrowserViewManager } = await import('../src/main/browser-view-manager')
    const { getBrowserExtensionManager } = await import('../src/main/browser-extension-manager')
    const { handleGetBrowserPreviewConfig, profileSession, ZYRA_BROWSER_GLOBAL_PARTITION } = await import('../src/main/ipc/handlers/browser-preview-handlers')
    const { handleListBrowserExtensions, listBrowserExtensionsForWindow } = await import('../src/main/ipc/handlers/browser-extension-handlers')
    const { promptExtension, replyExtension } = await import('../src/main/browser-extension-prompt')
    const profiles = new BrowserProfileStore(root)
    assert.equal(await localBrowserDisplayName(root), 'Local', 'Legacy profiles have no display metadata')
    const [local] = await profiles.list()
    const sender = Object.assign(new EventEmitter(), { id: 1, mainFrame: {}, isDestroyed: () => false,
        send: (channel: string, value: unknown): boolean => sender.emit(channel, value) })
    const owner = Object.assign(new EventEmitter(), { webContents: sender, isFocused: () => true, isVisible: () => true, isDestroyed: () => false, isMinimized: () => false })
    const event = { sender, senderFrame: sender.mainFrame } as unknown as Electron.IpcMainInvokeEvent
    const scope = (profile = local, sessionMode = 'normal', chooseProfile = false) => registerBrowserScope(1, { profile, sessionMode, chooseProfile } as never)
    scope()
    const session = profileSession(event)
    const manager = getBrowserExtensionManager()
    const config = join(root, 'browser-extensions.json')
    const entries = ['enabled', 'disabled'].map(id => ({ id, path: join(root, id), name: id, version: '1', enabled: id === 'enabled' }))
    for (const entry of entries) {
        await mkdir(entry.path)
        await writeFile(join(entry.path, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: entry.name, version: '1' }))
    }
    await writeFile(config, JSON.stringify(entries))
    await manager.loadEnabled()
    const renamed = await profiles.save({ id: local.id, name: 'Studio' })
    const [reopened] = await new BrowserProfileStore(root).list()
    assert.deepEqual(reopened, { id: 'local', name: 'Studio' })
    assert.deepEqual(renamed, reopened)
    scope(reopened)
    const preview = await handleGetBrowserPreviewConfig(event)
    assert.ok(preview.success)
    assert.equal(preview.partition, ZYRA_BROWSER_GLOBAL_PARTITION)
    assert.equal(profileSession(event), session)
    assert.equal(manager.actionPopup('enabled')?.session, session)
    assert.deepEqual(loaded, [ZYRA_BROWSER_GLOBAL_PARTITION])
    assert.equal(await readFile(config, 'utf8'), JSON.stringify(entries))

    const views = new BrowserViewManager({ resolveOwnerId: () => 'accessory:browser' } as never)
    const window = owner as unknown as Electron.BrowserWindow
    const canOpen = () => views.canOpenExtensionPopup(window)
    const tabId = 'browser:fixture'
    const guest = { getURL: (): string => record.url || 'about:blank', isDestroyed: () => false, session }
    const record = { ownerWindow: owner, tabId, sessionMode: 'normal', status: 'idle', url: '', disposed: false, view: { webContents: guest } }
    const slot = { active: true, visible: shouldShowAssistantBrowserNativeView({ hasPage: false, requestedVisible: false }), bounds: { x: 0, y: 50, width: 640, height: 400 } }
    const state = views as unknown as { records: Map<string, typeof record>; slotsByOwner: Map<number, Map<string, typeof slot>>; pendingTransfers: Map<string, object> }
    state.records.set(tabId, record)
    state.slotsByOwner.set(1, new Map([[tabId, slot]]))
    const list = () => listBrowserExtensionsForWindow(event, canOpen)
    const result = await list()
    assert.ok(result.success, 'Renamed Local must be able to list extensions on New Tab')
    assert.equal(result.profileName, 'Studio')
    assert.deepEqual(result.extensions.filter(item => item.enabled).map(item => [item.name, item.hasPopup]), [['enabled', true]])
    assert.ok(!('profileName' in await handleListBrowserExtensions(event)), 'The agent receives no display name')
    scope(local)
    assert.ok(canOpen(), 'Original Local works too')
    scope(reopened)
    const pending = list()
    slot.active = false
    assert.equal((await pending).success, false, 'Lost eligibility while reading the list')
    slot.active = true
    record.disposed = true
    assert.equal(canOpen(), false)
    record.disposed = false
    owner.isFocused = () => false
    assert.equal(canOpen(), false)
    owner.isFocused = () => true
    slot.active = false
    assert.equal(canOpen(), false)
    slot.active = true
    state.pendingTransfers.set(tabId, {})
    assert.equal(canOpen(), false)
    state.pendingTransfers.clear()
    record.url = 'https://example.test/'
    record.status = 'ready'
    assert.equal(canOpen(), false, 'A hidden non-blank page is not New Tab')
    slot.visible = true
    assert.ok(canOpen())
    const sent = once(sender, BROWSER_EXTENSIONS_IPC.review, { signal: AbortSignal.timeout(2_000) })
    const review = promptExtension(window, { extension: result.extensions[0] }, canOpen)
    const [prompt] = await sent
    replyExtension(event, prompt.request, false)
    assert.equal(await review, false)
    assert.equal(prompt.profileName, 'Studio')
    assert.match(renderToStaticMarkup(createElement(ExtensionReview, { prompt, respond: noop })), /<bdi>Studio<\/bdi> profile/)
    const cancelled = promptExtension(window, { extension: result.extensions[0] }, canOpen)
    owner.emit('blur')
    assert.equal(await cancelled, false, 'Owner loss while resolving the label cancels review')
    const named = await profiles.save({ name: 'Work' })
    for (const visible of [true, false]) {
        slot.visible = visible
        if (!visible) { record.url = ''; record.status = 'idle' }
        scope({ ...named, name: 'Local' })
        assert.notEqual(profileSession(event), session)
        assert.equal((await list()).success, false)
        scope(local, 'incognito')
        assert.equal((await list()).success, false)
        scope(local, 'normal', true)
        assert.equal(canOpen(), false)
        scope(reopened)
        record.sessionMode = 'incognito'
        assert.equal(canOpen(), false)
        record.sessionMode = 'normal'
    }
    const metadata = join(root, 'browser-preview', 'local-display-v1.json')
    await writeFile(metadata, JSON.stringify([named]))
    assert.equal(await localBrowserDisplayName(root), 'Local', 'A named profile cannot supply the built-in label')
    await assert.rejects(new BrowserProfileStore(root).list(), /Invalid Browser profile/)
    assert.equal(await readFile(metadata, 'utf8'), JSON.stringify([named]), 'Fallback must not migrate or rewrite invalid metadata')
    assert.equal(await readFile(config, 'utf8'), JSON.stringify(entries))
    console.log('PASS: Local rename, cold reopen, original partition, enabled popup and profile boundaries')
} finally {
    await rm(root, { recursive: true, force: true })
}
