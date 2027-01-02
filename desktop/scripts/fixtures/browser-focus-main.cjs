// Hidden integration fixture. Never activate a window. Only the foreground / keyboard
// owner getters and transfers are simulated; the child views, IPC and DOM are real.
const { app, BrowserWindow, session } = require('electron')
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { writeFileSync, mkdirSync } = require('node:fs')
const { pathToFileURL } = require('node:url')
const { BrowserViewManager } = require('../../src/main/browser-view-manager')
const { NativeOverlayManager } = require('../../src/main/native-overlay-manager')
const { registerTrustedIpcSender, ipcMain } = require('../../src/main/ipc/trusted-ipc')
const { configureShortcutOverrides } = require('../../src/shared/keybindings')
app.setPath('userData', join(__dirname, 'profile'))
app.disableHardwareAcceleration()
app.commandLine.appendSwitch('mute-audio')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
const timer = setTimeout(() => { console.error('Focus check timed out'); app.exit(1) }, 90000)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, label) {
    for (let i = 0; i < 400; i++) { if (await check()) return; await wait(25) }
    throw Error(label)
}
const address = `document.querySelector('[aria-label="Browser address"]')`
const url = 'http://127.0.0.1/focus'
async function run() {
    configureShortcutOverrides(() => ({}))
    const isolated = session.fromPartition('fullscreen-test')
    for (const target of [session.defaultSession, isolated]) {
        target.webRequest.onBeforeRequest(({url: request}, done) => done({cancel: !/^(file:|about:|data:)/.test(request) && !(target === isolated && request.startsWith(url))}))
        target.setPermissionCheckHandler(() => false)
        target.setPermissionRequestHandler((_, _permission, done) => done(false))
    }
    let releaseLoad
    const loading = new Promise(resolve => { releaseLoad = resolve })
    isolated.protocol.handle('http', async () => {
        await loading
        return new Response('<!doctype html><title>Fixture</title><body style="height:3200px"><input style="position:fixed;top:10px;left:10px"><p style="margin-top:60px">Page</p>', {headers:{'Content-Type':'text/html'}})
    })
    const win = new BrowserWindow({show:false, focusable:false, skipTaskbar:true, width:960, height:600,
        webPreferences:{preload:join(__dirname,'preload.cjs'), sandbox:true, contextIsolation:true, backgroundThrottling:false}})
    const host = win.webContents
    const shell = code => host.executeJavaScript(code)
    let activations = 0
    for (const event of ['show','focus']) win.on(event, () => activations++)
    const local = pathToFileURL(join(__dirname, 'index.html'))
    registerTrustedIpcSender(host, value => value === local.href)
    ipcMain.handle('window:isFullScreen', () => false)
    const manager = new BrowserViewManager({resolveOwnerId: w => w === win ? 'accessory:fullscreen' : null,
        popupManager:{registerGuest(_owner, guest) {
            guest.setBackgroundThrottling(false)
            guest.on('render-process-gone', (_, details) => console.error('Guest lost', details.reason))
            guest.on('did-fail-load', (_, code) => console.error('Guest load failed', code))
        }}})
    manager.registerIpc()
    const overlays = new NativeOverlayManager({showRecoveryDialog:async () => false})
    overlays.registerIpc()
    overlays.registerOwner(win)
    // Only adopt a hidden child view. Never create a passive companion window.
    host.setWindowOpenHandler(details => details.frameName.includes('interactive')
        ? overlays.handleWindowOpen(win, details) ?? {action:'deny'} : {action:'deny'})
    const record = id => manager.records.get(id)
    const first = 'browser:1'
    const ready = id => record(id)?.view.getVisible() && record(id).status === 'ready'
    host.on('console-message', event => { if (event.level === 'error') console.error(event.message.slice(0,200)) })
    await win.loadURL(local.href)
    console.log('Shell loaded')
    await until(() => record(first) && shell(`!!${address}`), 'blank tab missing')
    await record(first).ready
    console.log('Blank guest ready')
    const submit = async destination => {
        await shell(`(() => {const input = ${address}; input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(destination)}); input.dispatchEvent(new Event('input', {bubbles:true}))})()`)
        await until(() => shell(`${address}.value === ${JSON.stringify(destination)}`), 'address not edited')
        await shell(`${address}.form.requestSubmit()`)
    }
    const page = record(first).view.webContents
    const guest = code => page.executeJavaScript(code)
    let keyboard = host
    const track = contents => {
        contents.isFocused = () => keyboard === contents
        contents.focus = () => { keyboard = contents; contents.emit('focus') }
    }
    track(host); track(page)
    const nativeFocused = win.isFocused.bind(win), nativeVisible = win.isVisible.bind(win)
    win.isFocused = win.isVisible = () => true
    await submit(url)
    await until(() => record(first).status === 'loading' && keyboard === page, 'submit did not hand off when the page became visible')
    host.focus()
    await shell(`${address}.focus(); void 0`)
    releaseLoad()
    await until(() => ready(first), 'fixture page not presented').catch(async error => {
        console.error([...manager.records.values()].map(r => [r.tabId, r.status, r.navigationGeneration, r.view.getBounds(), r.view.getVisible(), r.error]), await shell('document.body.innerText.slice(0,100)'))
        throw error
    })
    assert.ok(keyboard === host && await shell(`document.activeElement === ${address}`), 'load completion cannot reclaim chrome input')
    console.log('PASS: address submit hands off on presentation, delayed load respects later chrome input')
    const press = (key, source = page) => {
        let prevented = false
        source.emit('before-input-event', {preventDefault:()=>{prevented=true}}, {type:'keyDown',key,control:process.platform!=='darwin',meta:process.platform==='darwin'})
        assert.ok(prevented, 'shortcut handled: '+key)
    }
    const clickPage = () => {
        page.emit('before-mouse-event', {}, {type:'mouseDown',button:'left'})
        assert.ok(keyboard === page, 'click transfers chrome to the page')
    }
    clickPage()
    await guest('document.querySelector("input").focus()')
    await page.insertText('first')
    await until(() => guest('document.querySelector("input").value === "first"'), 'page insertion failed')
    page.emit('audio-state-changed')
    await guest(`document.title = 'Changed'; history.replaceState(null, '', '#passive')`)
    page.emit('update-target-url', {}, url)
    await until(() => shell('!!document.querySelector("[data-browser-link-hover]")'), 'missing hover status')
    page.emit('update-target-url', {}, '')
    await shell('Object.assign(window.devscope, window.fullscreenTest.focusTestOverlay, {setBrowserAdBlockEnabled:async () => ({success:true})}); void 0')
    const overlay = overlays.owners.get(host.id).slots.interactive
    host.send('fixture:ads', {guestWebContentsId:page.id, pageOrigin:url})
    await until(() => overlay.view?.getVisible(), 'ad notice did not appear')
    await wait(180)
    const bounds = overlay.view.getBounds()
    const autoFocused = await overlay.contents.executeJavaScript('document.activeElement?.getAttribute("aria-label")')
    console.log('Ad notice native hit area, active control:', bounds, autoFocused)
    assert.ok(bounds.width > 0 && bounds.height > 0 && bounds.width < win.getContentBounds().width && bounds.height < record(first).view.getBounds().height, 'an ad notice cannot intercept page scrolling')
    assert.equal(autoFocused, null, 'automatic ad notice cannot focus a button')
    assert.ok(keyboard === page)
    await page.insertText(' second')
    assert.equal(await guest('document.querySelector("input").value'), 'first second')
    console.log('PASS: typing across passive changes and ad notice')
    const capture = async (contents, name) => {
        if (!process.argv.includes('--screenshots')) return
        const owned = !contents.debugger.isAttached()
        if (owned) contents.debugger.attach('1.3')
        try {
            await contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled:true })
            let image
            for (let i = 0; i < 5; i++) {
                contents.invalidate()
                await wait(120)
                image = await contents.capturePage(undefined, {stayAwake:true, stayHidden:true}).catch(() => null)
                if (image && !image.isEmpty()) break
            }
            assert.ok(image && !image.isEmpty(), `Cannot capture ${name}`)
            const path = join(process.cwd(), '../docs.local/reviews/browser-focus-check')
            mkdirSync(path, {recursive:true})
            writeFileSync(join(path, name+'.png'), image.toPNG())
        } finally { if (owned) contents.debugger.detach() }
    }
    await capture(page, 'guest')
    await capture(overlay.contents, 'notice')
    await overlay.contents.executeJavaScript(`document.querySelector('[aria-label="Keep ad blocking off"]').click()`)
    await until(() => !overlay.view.getVisible(), 'ad notice did not dismiss')
    host.send('fixture:downloads', [{id:'test',filename:'sample.txt',receivedBytes:5,totalBytes:100,status:'progressing'}])
    await until(() => overlay.view.getVisible(), 'download notice did not appear')
    console.log('Download notice opened')
    await wait(180)
    assert.ok(overlay.view.getBounds().width < win.getContentBounds().width, 'download notice cannot intercept the whole window')
    await overlay.contents.executeJavaScript(`document.querySelector('[aria-label="Close downloads"]').click()`)
    await until(() => !overlay.view.getVisible(), 'download notice did not dismiss')
    await shell('window.devscope.prepareNativeOverlay = undefined')
    // Delay just the shell paint, like a busy renderer, while both IPC messages arrive.
    await shell(`window.guestClicks = 0; window.devscope.browserView.onEvent(e => {if (e.type==='focus') guestClicks++});
        window.flushPaint = (() => {
            const raf = window.requestAnimationFrame, frames = []
            window.requestAnimationFrame = fn => frames.push(fn)
            return () => { window.requestAnimationFrame = raf; frames.forEach(fn => fn(performance.now())) }
        })(); void 0`)
    press('l')
    clickPage()
    await until(() => shell('guestClicks >= 1'), 'page click not delivered')
    assert.equal(await shell(`document.activeElement === ${address}`), false, 'page click clears address')
    await shell('flushPaint()')
    assert.equal(await shell(`document.activeElement === ${address}`), false, 'an older shortcut must not recapture the address bar after a page click')
    console.log('PASS: download notice, immediate page click after Ctrl+L')
    const key = (selector, key, mod = false) => shell(`${selector}.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},ctrlKey:${mod && process.platform !== 'darwin'},metaKey:${mod && process.platform === 'darwin'},bubbles:true,cancelable:true}))`)
    press('l')
    await until(() => shell(`document.activeElement === ${address} && ${address}.selectionEnd === ${address}.value.length`), 'Ctrl+L did not select the address')
    await capture(host, 'address')
    await key(address, 'Escape')
    await until(() => keyboard === page, 'Escape from address should return to page')
    press('f')
    const find = `document.querySelector('[aria-label="Find in page"] input')`
    await until(() => shell(`document.activeElement === ${find}`), 'find field not focused')
    await key(find, 'Escape')
    await until(() => keyboard === page, 'Escape from Find should return to page')
    host.focus()
    await shell(`window.editor = document.createElement('textarea'); document.body.append(editor); editor.focus()`)
    assert.equal(await key('editor','l',true), true, 'browser must not consume composer key')
    await host.insertText('draft')
    page.emit('audio-state-changed')
    await shell('window.controller.activateTab("browser:1", {focus:false})')
    assert.ok(await shell('document.activeElement === editor && editor.value === "draft"'))
    await shell(`window.approval = document.createElement('dialog'); approval.innerHTML='<button>Review</button>'; document.body.append(approval); approval.showModal()`)
    assert.equal(await key('approval.firstChild','l',true), true, 'dialog owns keys')
    assert.ok(await shell('document.activeElement === approval.firstChild'))
    await shell('approval.close()')
    clickPage()
    press('t')
    await until(() => !record(first).view.getVisible() && keyboard === host && shell(`document.activeElement === ${address}`), 'Ctrl+T should focus the new address field')
    await shell(`${address}.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',ctrlKey:true,bubbles:true,cancelable:true}))`)
    await until(() => ready(first) && keyboard === page, 'Ctrl+Tab should restore the loaded page')
    console.log('PASS: address, Escape, Find, composer, modal protection, New Tab, Ctrl+Tab')
    // Drive only this hidden guest; no OS input or foreground activation.
    await guest('window.wheels = 0; addEventListener("wheel", () => wheels++, {passive:true})')
    page.debugger.attach('1.3')
    try {
        await page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', {enabled:true})
        await guest('new Promise(resolve => requestAnimationFrame(() => resolve()))')
        const point = {x:40, y:50}
        await page.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseMoved', ...point})
        await page.debugger.sendCommand('Input.dispatchMouseEvent', {type:'mouseWheel', ...point, deltaX:0, deltaY:120})
        await until(() => guest('scrollY > 0'), 'no scroll after wheel')
        await capture(page, 'scrolled')
        console.log('Wheel delivery:', await guest('({wheels, scrollY})'))
    } finally { page.debugger.detach() }
    assert.ok(await guest('wheels && scrollY > 0'), 'scroll input reached page')
    assert.ok(keyboard === page && !nativeFocused() && !nativeVisible() && !activations)
    console.log('PASS: guest wheel scrolling, no native activation')
    win.destroy()
}
app.whenReady().then(run).then(() => { clearTimeout(timer); app.quit() }, error => {console.error(error); app.exit(1)})
