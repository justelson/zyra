import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { mock } from 'bun:test'
import { configureShortcutOverrides } from '../src/shared/keybindings'
import { createAssistantChatAndNavigate } from '../src/renderer/src/pages/assistant/create-assistant-chat-and-navigate'
import { subscribeAssistantComposerFocus } from '../src/renderer/src/pages/assistant/assistant-composer-focus'

// Execute the actual native guest input callback without booting Desktop,
// opening a page, reading a user profile, or attaching control services.
const noop = () => {}
mock.module('electron', () => ({ BaseWindow: class {}, BrowserWindow: class {}, WebContentsView: class {}, dialog: {}, nativeImage: {} }))
mock.module('electron-log', () => ({ default: { info: noop, debug: noop, warn: noop, error: noop } }))
mock.module('../src/main/ipc/trusted-ipc', () => ({ assertTrustedIpcEvent: noop, ipcMain: { handle: noop, on: noop } }))
mock.module('../src/main/agent-control', () => ({ bindTrustedBrowserTarget: noop, transferTrustedBrowserTargetOwner: noop }))
mock.module('../src/main/browser-threat-protection-service', () => ({ getBrowserThreatProtectionService: () => null }))
mock.module('../src/main/browser-extension-manager', () => ({ getBrowserExtensionManager: () => null }))
mock.module('../src/main/browser-web-store-install', () => ({ BrowserWebStoreInstall: class {} }))
mock.module('../src/main/ipc/handlers/browser-preview-handlers', () => ({ createIncognitoBrowserSession: noop, disposeIncognitoBrowserSession: noop, getGlobalBrowserSession: noop, isSafeBrowserNavigationUrl: () => true, registerBrowserPermissionTarget: noop, scheduleGlobalBrowserProfileFlush: noop, transferBrowserPermissionTargetOwner: noop }))
mock.module('../src/main/ipc/handlers/browser-preview-developer-handlers', () => ({ assertBrowserPreviewDeveloperTransferable: noop, transferBrowserPreviewDeveloperOwner: noop }))
mock.module('../src/main/browser-local-file-service', () => ({ authorizeBrowserLocalAddress: noop, chooseBrowserLocalFile: noop, getBrowserLocalFilePresentation: noop, isAuthorizedBrowserLocalFileUrl: () => false, revokeBrowserLocalFilesForTab: noop }))
const { BrowserViewManager } = await import('../src/main/browser-view-manager')
const { registerKeybindingRecording } = await import('../src/main/keybindings')
configureShortcutOverrides(() => ({}))
registerKeybindingRecording(noop, noop)
let ownerDestroyed = false
let ownerFocused = true
let viewVisible = true
let keyboardOwner = 'guest'
const sequence: string[] = []
const deliveries: unknown[] = []
const owner = { isFocused: () => ownerFocused, isVisible: () => true, isMinimized: () => false, isDestroyed: () => ownerDestroyed, isFullScreen: () => false, webContents: {
    id: 100, isDestroyed: () => ownerDestroyed,
    focus: () => { keyboardOwner = 'host'; sequence.push('focus') },
    send: (_channel: string, payload: unknown) => { sequence.push('send'); deliveries.push(payload) }
} }
const page = Object.assign(new EventEmitter(), { id: 101, session: {} })
const manager = new BrowserViewManager({} as never)
;(manager as unknown as { installPageLifecycle(record: unknown): void }).installPageLifecycle({ view: { webContents: page, getVisible: () => viewVisible }, ownerWindow: owner, tabId: 'browser:focus-fixture', sessionMode: 'normal' })
const press = (key: string, extra = {}) => {
    sequence.length = 0; deliveries.length = 0; keyboardOwner = 'guest'
    let prevented = false
    page.emit('before-input-event', { preventDefault: () => { prevented = true } }, { type: 'keyDown', key, control: process.platform !== 'darwin', meta: process.platform === 'darwin', ...extra })
    return prevented
}
// A native window can leave before the page acknowledges exit (or without
// a second event). A later audio update must not cover the toolbar again.
{
    let full = false
    let html = false
    const shell = Object.assign(new EventEmitter(), owner, {
        webContents: Object.assign(new EventEmitter(), owner.webContents),
        isFullScreen: () => full,
        setFullScreen(value: boolean) { full = value; if (!value) shell.emit('leave-full-screen') }
    })
    let muted = false
    let requestId = 0
    let cleared = false
    const video = Object.assign(new EventEmitter(), {
        id: 103, session: {}, isDestroyed: () => false, getURL: () => 'about:blank', isCurrentlyAudible: () => true, isAudioMuted: () => muted, setAudioMuted: (value: boolean) => { muted = value },
        navigationHistory: { canGoBack: () => false, canGoForward: () => false },
        findInPage: () => ++requestId,
        stopFindInPage: (action: string) => { cleared = action === 'clearSelection' },
        executeJavaScript: async (code: string) => { if (code.includes('exitFullscreen')) html = false; return html }
    })
    const record = { tabId: 'browser:video-test', revision: 1, fullscreen: false, ownerWindow: shell, sessionMode: 'normal', view: { webContents: video, getVisible: () => true } }
    const lifecycle = manager as any
    lifecycle.records.set(record.tabId,record)
    lifecycle.observeWindow(shell)
    lifecycle.installPageLifecycle(record)
    const enter = () => { html = true; video.emit('enter-html-full-screen'); assert.ok(record.fullscreen && full) }
    const exited = () => {
        video.emit('audio-state-changed')
        assert.equal((deliveries.at(-1) as any).state.fullscreen, false, 'late media updates must not restore site-only mode')
    }
    enter(); shell.setFullScreen(false); exited()
    enter(); video.emit('enter-html-full-screen'); html = false; video.emit('leave-html-full-screen'); exited()
    assert.equal(full,false,'duplicate player events preserve window ownership')
    enter(); video.emit('before-input-event',{preventDefault:noop},{type:'keyDown',key:'Escape'}); exited()
    assert.ok(!html && !full)
    full = true; enter(); video.emit('before-input-event',{preventDefault:noop},{type:'keyDown',key:'Escape'}); exited()
    assert.ok(!html && full, 'leaving media preserves pre-existing native fullscreen')
    full = false; enter(); html = false
    video.emit('before-input-event',{preventDefault:()=>assert.fail('player owns F')},{type:'keyUp',key:'f'})
    await new Promise(resolve => setTimeout(resolve,300)); exited()
    // Some players process F after the original one-shot check has already run.
    enter()
    video.emit('before-input-event',{preventDefault:()=>assert.fail('player owns F')},{type:'keyUp',key:'f'})
    await new Promise(resolve => setTimeout(resolve,240))
    assert.ok(record.fullscreen && full, 'a slow player is still in fullscreen')
    html = false
    await new Promise(resolve => setTimeout(resolve,1050))
    assert.ok(!record.fullscreen && !full, 'restore chrome even when the player leaves late without a leave event')
    exited()
    enter(); html = false
    await new Promise(resolve => setTimeout(resolve,1050))
    assert.ok(!record.fullscreen && !full, 'automatic player exit does not require a second user gesture')
    exited()
    assert.equal(full,false)
    const resolve = lifecycle.resolveSender
    lifecycle.resolveSender = () => ({window:shell})
    for (const value of [true,false]) {
        const result = await lifecycle.command({}, {type:'set-muted',tabId:record.tabId,muted:value})
        assert.equal(result.state.muted,value)
        assert.equal((deliveries.at(-1) as any).state.muted,value)
    }
    for (const token of ['first','second']) await lifecycle.command({}, {type:'find-page', tabId:record.tabId, query:'camp', token})
    const previousCount = deliveries.length
    for (const id of [1,2]) video.emit('found-in-page', {}, {requestId:id,activeMatchOrdinal:1,matches:3,finalUpdate:true})
    assert.equal(deliveries.length,previousCount+1, 'discard stale find results')
    assert.deepEqual(deliveries.at(-1), { type:'find-result',tabId:record.tabId,token:'second',current:1,total:3 })
    await lifecycle.command({}, {type:'stop-find', tabId:record.tabId})
    assert.equal(cleared,true)
    lifecycle.resolveSender = resolve
    lifecycle.records.delete(record.tabId)
}
assert.equal(press('t'), true)
assert.equal(keyboardOwner, 'host', 'Ctrl/Cmd+T from a focused guest must hand native keyboard ownership back to app chrome')
assert.deepEqual(sequence, ['focus', 'send'], 'host is focused before the new-tab request can mount/focus its input')
assert.deepEqual(deliveries, [{ sourceGuestWebContentsId: 101, action: { type: 'new-tab' } }])
assert.equal(press('f'), true)
assert.deepEqual(deliveries, [{ sourceGuestWebContentsId: 101, action: { type: 'find-page' } }], 'Ctrl+F searches the focused website, never chat')
assert.deepEqual(sequence, ['focus', 'send'])
assert.equal(press('l'), true)
assert.deepEqual(sequence, ['focus', 'send'], 'address shortcut also needs the native host, not only DOM input focus')
assert.equal(press('r'), true)
assert.deepEqual(sequence, ['send'], 'reload must leave keyboard focus in the page')
assert.equal(press('x'), false)
assert.deepEqual(sequence, [], 'unhandled page typing stays untouched')
ownerFocused = false
assert.equal(press('t'), false)
assert.deepEqual(sequence, [], 'background shortcuts cannot activate the host')
ownerFocused = true
viewVisible = false
assert.equal(press('l'), false)
assert.deepEqual(sequence, [], 'hidden guests cannot redirect keyboard focus')
viewVisible = true
const { dispatchPageInput } = await import('../src/main/browser-input-ownership')
await dispatchPageInput(page as never, async () => {
    assert.equal(press('t'), false)
    assert.deepEqual(sequence, [], 'injected input must stay in the guest')
})
assert.equal(press('t'), true, 'real shortcuts resume after automation')
ownerDestroyed = true
assert.equal(press('t'), false)
assert.deepEqual(sequence, [], 'destroyed owners cannot receive a focus or shortcut call')

// The returned destination is authoritative; an old mounted composer must not
// consume the intent while the new route or composer is still hydrating.
let oldFocus = 0
const stopOld = subscribeAssistantComposerFocus(() => { oldFocus++; return true }, 'old-session')
let resolveCreation!: (value: { success: true; sessionId: string }) => void
const routes: string[] = []
const creation = createAssistantChatAndNavigate({ createSessionResult: () => new Promise(resolve => { resolveCreation = resolve }) }, route => routes.push(route))
assert.equal(oldFocus, 0)
assert.deepEqual(routes, [])
resolveCreation({ success: true, sessionId: 'new-session' })
assert.equal((await creation).success, true)
assert.deepEqual(routes, ['/assistant/chat/new-session'])
assert.equal(oldFocus, 0, 'the outgoing chat cannot steal the new chat focus request')
let destinationFocus = 0
const stopDisabled = subscribeAssistantComposerFocus(() => false, 'new-session')
stopDisabled()
const stopDestination = subscribeAssistantComposerFocus(() => { destinationFocus++; return true }, 'new-session')
assert.equal(destinationFocus, 1, 'new-chat shortcut retains focus until the destination composer becomes usable')
stopDestination()
const stopRemount = subscribeAssistantComposerFocus(() => { destinationFocus++; return true }, 'new-session')
assert.equal(destinationFocus, 1, 'settled focus is consumed once, not on every remount')
stopRemount(); stopOld()
let failedFocus = 0
const stopFailure = subscribeAssistantComposerFocus(() => { failedFocus++; return true })
await createAssistantChatAndNavigate({ createSessionResult: async () => ({ success: false, error: 'fixture failure' }) }, () => { throw Error('failed creation cannot navigate') })
assert.equal(failedFocus, 0, 'failed creation cannot request input focus')
stopFailure()
const indexSource = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
assert.match(indexSource, /command === 'new-chat'[\s\S]{0,100}target\.webContents\.focus\(\)/, 'main-window new-chat delivery focuses renderer contents as well as its BrowserWindow')
const composerSource = readFileSync(new URL('../src/renderer/src/pages/assistant/AssistantComposerView.tsx', import.meta.url), 'utf8')
assert.match(composerSource, /controller\.loadedSessionId/, 'real composer subscribes with the loaded destination identity')
console.log('Shortcut focus: real guest input handoff, page-focus preservation, delayed scoped chat focus and failure isolation passed')
