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
mock.module('electron', () => ({
    BaseWindow: class {}, BrowserWindow: class {}, WebContentsView: class {},
    dialog: {}, nativeImage: {}, Menu: {}, clipboard: {}, session: {}, app: {}, shell: {}, webContents: {}
}))
mock.module('electron-log', () => ({ default: { info: noop, debug: noop, warn: noop, error: noop } }))
mock.module('../src/main/ipc/trusted-ipc', () => ({ assertTrustedIpcEvent: noop, ipcMain: { handle: noop, on: noop } }))
mock.module('../src/main/agent-control', () => ({ bindTrustedBrowserTarget: noop, transferTrustedBrowserTargetOwner: noop }))
mock.module('../src/main/browser-threat-protection-service', () => ({ getBrowserThreatProtectionService: () => null }))
mock.module('../src/main/browser-extension-manager', () => ({ getBrowserExtensionManager: () => ({ loadEnabled: async () => {} }) }))
let sitePrompt = false
mock.module('../src/main/browser-site-access', () => ({ browserSiteAccess: { hide: noop, show: noop, hasPrompt: () => sitePrompt } }))
mock.module('../src/main/browser-web-store-install', () => ({ BrowserWebStoreInstall: class {} }))
mock.module('../src/main/ipc/handlers/browser-preview-handlers', () => ({ createIncognitoBrowserSession: noop, disposeIncognitoBrowserSession: noop, getGlobalBrowserSession: noop, getNamedBrowserSession: noop, profileSession: noop, isSafeBrowserNavigationUrl: () => true, registerBrowserPermissionTarget: noop, scheduleGlobalBrowserProfileFlush: noop, transferBrowserPermissionTargetOwner: noop, recordGlobalBrowserHistory: noop }))
mock.module('../src/main/ipc/handlers/browser-preview-developer-handlers', () => ({ assertBrowserPreviewDeveloperTransferable: noop, transferBrowserPreviewDeveloperOwner: noop, inheritBrowserPreviewPresentation: noop, openBrowserPreviewDevTools: noop }))
mock.module('../src/main/browser-local-file-service', () => ({ authorizeBrowserLocalAddress: noop, chooseBrowserLocalFile: noop, getBrowserLocalFilePresentation: noop, isAuthorizedBrowserLocalFileUrl: () => false, revokeBrowserLocalFilesForTab: noop }))
const { BrowserViewManager } = await import('../src/main/browser-view-manager')
const { registerKeybindingRecording } = await import('../src/main/keybindings')
configureShortcutOverrides(() => ({}))
const dispatched: string[] = []
registerKeybindingRecording(command => dispatched.push(command), command => dispatched.push(command))
let ownerDestroyed = false
let ownerFocused = true
let viewVisible = true
let keyboardOwner = 'guest'
const sequence: string[] = []
const deliveries: unknown[] = []
const owner = { isFocused: () => ownerFocused, isVisible: () => true, isMinimized: () => false, isDestroyed: () => ownerDestroyed, isFullScreen: () => false, webContents: {
    id: 100, isDestroyed: () => ownerDestroyed, isFocused: () => keyboardOwner === 'host',
    focus: () => { keyboardOwner = 'host'; sequence.push('focus') },
    send: (_channel: string, payload: unknown) => { sequence.push('send'); deliveries.push(payload) }
} }
let pageFocused = true
const page = Object.assign(new EventEmitter(), {
    id: 101, session: {}, isFocused: () => pageFocused,
    focus: () => { keyboardOwner = 'guest'; pageFocused = true }
})
const manager = new BrowserViewManager({} as never)
;(manager as unknown as { installPageLifecycle(record: unknown): void }).installPageLifecycle({ view: { webContents: page, getVisible: () => viewVisible }, ownerWindow: owner, tabId: 'browser:focus-fixture', sessionMode: 'normal' })
const press = (key: string, extra = {}) => {
    sequence.length = 0; deliveries.length = 0; keyboardOwner = 'guest'
    let prevented = false
    page.emit('before-input-event', { preventDefault: () => { prevented = true } }, { type: 'keyDown', key, control: process.platform !== 'darwin', meta: process.platform === 'darwin', ...extra })
    return prevented
}
for (const key of ['a', 'f', ' ', 'Tab', 'Enter', 'Escape', 'ArrowUp', 'ArrowDown', 'PageDown', 'Home', 'End']) {
    assert.equal(press(key, { control: false, meta: false }), false, `page owns ${key}`)
    assert.deepEqual(sequence, [])
}
for (const extra of [{isAutoRepeat:true}, {isComposing:true}, {type:'keyUp'}]) assert.equal(press('l', extra), false)
assert.equal(press('m', {alt:true}), true)
assert.deepEqual(dispatched.splice(0), ['app.composer'])
pageFocused = false
assert.equal(press('l'), false, 'an unfocused view cannot interrupt chrome or another surface')
assert.equal(press('m', {alt:true}), false)
pageFocused = true
sitePrompt = true
assert.equal(press('t'), false, 'site choice / server authentication owns the interaction')
assert.equal(press('m', {alt:true}), false)
assert.deepEqual(dispatched, [])
sitePrompt = false
const { dispatchPageInput } = await import('../src/main/browser-input-ownership')
keyboardOwner = 'host'
pageFocused = false
const mouse = (type: string) => page.emit('before-mouse-event', {}, {type, button:'left'})
mouse('mouseMove'); mouse('mouseWheel')
assert.equal(keyboardOwner, 'host', 'scrolling over the page must not take the address/composer keyboard')
await dispatchPageInput(page as never, async () => { mouse('mouseDown') })
assert.equal(keyboardOwner, 'host', 'injected clicks must never move native focus')
sitePrompt = true
mouse('mouseDown')
assert.equal(keyboardOwner, 'host', 'a pending trusted prompt prevents page focus requests')
sitePrompt = false
mouse('mouseDown')
assert.equal(keyboardOwner, 'guest', 'intentional click hands chrome input to the page')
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
        id: 103, session: {}, isFocused: () => keyboardOwner === 'guest', focus: () => { keyboardOwner = 'guest' }, isDestroyed: () => false, getURL: () => 'about:blank', isCurrentlyAudible: () => true, isAudioMuted: () => muted, setAudioMuted: (value: boolean) => { muted = value },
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
    full = true
    enter()
    video.emit('before-input-event', { preventDefault: noop }, { type: 'keyDown', key: 'Escape', isAutoRepeat: true })
    assert.ok(html && full, 'holding Escape does not unwind a second fullscreen mode')
    await lifecycle.command({}, {type:'exit-player-fullscreen', tabId: record.tabId})
    assert.ok(!record.fullscreen && !html && full, 'Escape in browser chrome leaves just the player over F11')
    video.emit('before-input-event', { preventDefault: noop }, { type: 'keyDown', key: 'Escape' })
    assert.deepEqual(deliveries.at(-1), {sourceGuestWebContentsId: video.id, action:{type:'exit-fullscreen'}}, 'Escape in a guest routes to the browser that owns F11')
    shell.setFullScreen(false)
    // An occluded renderer does not have to paint a frame after YouTube exits.
    // Supply both layouts, then send no new slot until after the native exit.
    const normal = {x:0,y:74,width:1201,height:728}
    const expanded = {x:0,y:0,width:1536,height:864}
    let actual = normal
    Object.assign(record.view, {setVisible:noop, getBounds:()=>actual, setBounds:(bounds: typeof normal)=>{ actual = bounds }})
    Object.assign(shell, {
        contentView: {children:[record.view]},
        getContentBounds: () => full ? expanded : {width:1201,height:802}
    })
    const report = (revision: number, fullscreen: boolean, bounds: typeof normal) => lifecycle.reportSlot(
        {sender:shell.webContents}, {tabId:record.tabId,active:true,visible:true,fullscreen,bounds,revision}
    )
    report(1,false,normal)
    for (const owner of ['overlay', 'host'] as const) {
        keyboardOwner = owner
        sitePrompt = owner === 'host'
        await lifecycle.command({}, {type:'focus', tabId:record.tabId})
        assert.equal(keyboardOwner, owner, 'page focus cannot bypass another native surface or approval')
    }
    sitePrompt = false
    await lifecycle.command({}, {type:'focus', tabId:record.tabId})
    assert.equal(keyboardOwner, 'guest', 'explicit return from chrome to the current page')
    let visibilityWrites = 0
    Object.assign(record.view, { setVisible: () => { visibilityWrites++ } })
    for (let i = 0; i < 5; i++) {
        report(1, false, normal)
        video.emit('audio-state-changed')
        video.emit('page-title-updated')
    }
    assert.equal(visibilityWrites, 0, 'passive reports never re-show an already visible guest')
    assert.equal(keyboardOwner, 'guest')
    enter()
    shell.emit('enter-full-screen')
    report(2,true,expanded)
    assert.deepEqual(actual,expanded)
    html = false
    video.emit('leave-html-full-screen')
    assert.deepEqual(actual,normal,'native player exit uncovers tabs and address before a renderer frame')
    report(3,true,expanded)
    assert.deepEqual(actual,normal,'delayed fullscreen slot cannot hide the toolbar again')
    const moved = {...normal,y:92,height:710}
    report(4,false,moved)
    assert.deepEqual(actual,moved,'normal layout updates resume immediately')
    full = true
    shell.emit('enter-full-screen')
    report(5,true,expanded)
    enter()
    html = false
    video.emit('leave-html-full-screen')
    assert.deepEqual(actual,expanded,'an explicit F11 session keeps its full window beneath the player')
    shell.setFullScreen(false)
    assert.deepEqual(actual,moved,'F11 exit also restores the latest normal layout before the next frame')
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
// Popups lay out their own native view. On Windows the event can arrive
// before the getter changes, and there may be no second resize afterwards.
{
    const { BrowserPopupManager } = await import('../src/main/browser-popup-manager')
    const popupManager = new BrowserPopupManager({} as never)
    let full = false
    let html = false
    let top = -1
    let reported: boolean | undefined
    let sessionMode: string | undefined
    let persistent = false
    const shell = Object.assign(new EventEmitter(), owner, {
        webContents: Object.assign(new EventEmitter(), owner.webContents, {
            send: (_channel: string, state: { fullscreen: boolean, sessionMode: string }) => {
                reported = state.fullscreen
                sessionMode = state.sessionMode
            }
        }),
        getContentBounds: () => ({ width: 1100, height: 760 }),
        setTitle: noop,
        isFullScreen: () => full,
        setFullScreen(value: boolean) {
            if (value !== full) shell.emit(value ? 'enter-full-screen' : 'leave-full-screen')
            full = value
        }
    })
    const video = Object.assign(new EventEmitter(), {
        id: 104, isDestroyed: () => false, getURL: () => 'about:blank', getTitle: () => 'Video',
        session: { isPersistent: () => persistent },
        isLoading: () => false, isCurrentlyAudible: () => false,
        navigationHistory: { canGoBack: () => false, canGoForward: () => false },
        executeJavaScript: async (script: string) => {
            if (html && script.includes('exitFullscreen')) {
                html = false
                video.emit('leave-html-full-screen')
            }
        }
    })
    const popup = {
        ownerWindow: owner, shellWindow: shell, pageContents: video, windowBeforePlayer: null, fullscreen: false,
        pageView: { setBounds: (bounds: { y: number }) => { top = bounds.y } }
    }
    ;(popupManager as any).configurePopupLifecycle(popup, page)
    const enter = () => { html = true; video.emit('enter-html-full-screen') }
    const escape = () => video.emit('before-input-event', { preventDefault: noop }, { type: 'keyDown', key: 'Escape' })
    enter()
    assert.ok(full && top === 0 && reported, 'popup player covers the chrome')
    assert.equal(sessionMode, 'incognito', 'temporary sessions stay marked Incognito')
    html = false
    video.emit('leave-html-full-screen')
    assert.ok(!full && top > 0 && !reported, 'leaving the popup player restores the toolbar')
    persistent = true
    shell.setFullScreen(true)
    assert.equal(sessionMode, 'normal', 'saved profiles are identified as persistent')
    enter()
    escape()
    assert.ok(full && !html && top === 0 && reported, 'popup preserves preexisting F11')
    escape()
    assert.ok(!full && top > 0 && !reported, 'second Escape restores the popup')
    ownerFocused = false
    enter()
    ownerFocused = true
    assert.ok(!full && !html && top > 0, 'background popup cannot activate fullscreen')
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
