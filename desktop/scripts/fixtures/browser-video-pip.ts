import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { app, BaseWindow, session, WebContentsView, type WebContents } from 'electron'
import { bindBrowserVideoPip } from '../../src/main/browser-video-pip'

app.setPath('userData', join(__dirname, 'profile'))
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})

async function test() {
    await app.whenReady()
    // No WebContents, listeners or script execution should be needed for the default session.
    bindBrowserVideoPip({ session: session.defaultSession } as WebContents, () => true)()
    const profile = session.fromPartition('offline-video-pip')
    profile.setPermissionRequestHandler((_page, _permission, respond) => respond(false))
    profile.setPermissionCheckHandler(() => false)
    const source = 'data:video/mp4;base64,' + readFileSync(join(__dirname, 'bars.mp4')).toString('base64')
    const url = 'https://player.invalid/'
    profile.protocol.handle('https', ({ url: request }) => new Response(`<!doctype html>
        <style>
            body { margin:24px; background:#191b1f; height:1200px; overflow-anchor:none }
            #player { position:relative; width:512px } video { display:block; width:100%; aspect-ratio:16/9 }
            #save { position:absolute; top:8px; right:8px; height:38px; width:94px; border:none; border-radius:5px;
                background:#20252a; color:white; font:600 14px system-ui }
        </style>
        <div id="player"><video muted controls preload="auto" src="${source}"></video></div>`, { headers: {
        'Content-Type': 'text/html', 'Content-Security-Policy': "default-src 'none'; media-src data:; style-src 'unsafe-inline'",
        'Permissions-Policy': request.endsWith('deny') ? 'picture-in-picture=()' : 'picture-in-picture=(self)'
    } }))
    const host = new BaseWindow({ show: false, focusable: false, frame: false, skipTaskbar: true, width: 560, height: 336 })
    const view = new WebContentsView({ webPreferences: { session: profile, sandbox: true, nodeIntegration: false,
        contextIsolation: true, webSecurity: true, backgroundThrottling: true } })
    host.contentView.addChildView(view)
    view.setBounds({ x: 0, y: 0, width: 560, height: 336 })
    const page = view.webContents
    page.setWindowOpenHandler(() => ({ action: 'deny' }))
    let interactive = false
    const sync = bindBrowserVideoPip(page, () => interactive)
    const present = (active: boolean) => { interactive = active; sync() }
    const read = (code: string) => page.executeJavaScriptInIsolatedWorld(993, [{ code }], false)
    const site = (code: string) => page.executeJavaScript(code, false)
    const until = async (code: string) => {
        for (let i = 0; i < 80; i++) {
            if (await read(code)) return
            await wait(25)
        }
        throw Error(`Timed out: ${code}; ${JSON.stringify(await read(`({ state:globalThis.state?.(), calls:globalThis.calls, hidden:document.hidden, hover:document.querySelector('video')?.matches(':hover') })`))}`)
    }
    const mouse = (x: number, y: number, type = 'mouseMoved') => page.debugger.sendCommand('Input.dispatchMouseEvent', {
        type, x, y, ...(type === 'mouseMoved' ? {} : { button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 })
    })
    const click = async () => {
        const { x, y } = await read('state()')
        for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await mouse(x + 15, y + 15, type)
    }
    const key = async (name: string, keyCode: number) => {
        for (const type of ['keyDown', 'keyUp']) await page.debugger.sendCommand('Input.dispatchKeyEvent', {
            type, key: name, code: name, windowsVirtualKeyCode: keyCode, text: type === 'keyDown' && name === 'Enter' ? '\r' : ''
        })
    }
    const focusEmulation = (enabled: boolean) => page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled })
    const shot = async (name: string) => {
        if (!process.env.ZYRA_VIDEO_PIP_IMAGES) return
        const capture = () => page.capturePage(undefined, { stayHidden: true, stayAwake: true })
        // A hidden view can return the previous compositor frame on its first capture.
        // Keep the hidden compositor ticking through the native menu's opening animation.
        for (let i = 0; i < (name === 'native-menu' ? 8 : 1); i++) {
            await capture()
            page.invalidate()
            await wait(100)
        }
        await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))')
        const image = await capture()
        assert.ok(!image.isEmpty())
        writeFileSync(join(process.env.ZYRA_VIDEO_PIP_IMAGES, `${name}.png`), image.toPNG())
    }
    const absent = 'state() === null'
    const ready = 'state()?.x === 494 && state()?.y === 36'
    try {
        await page.loadURL(url)
        await until(`document.querySelector('video').readyState === 4`)
        assert.ok(await read('document.hidden'))
        page.debugger.attach('1.3')
        assert.equal(await read('!!globalThis.__zyraVideoPip'), false, 'parked guest')
        // Renderer-only focus emulation keeps the native host hidden and non-focusable.
        await focusEmulation(true)
        assert.ok(await read('!document.hidden'))
        const support = await read(`(async () => {
            const v = document.querySelector('video');
            const state = { enabled: document.pictureInPictureEnabled, entry: typeof v.requestPictureInPicture,
                exit: typeof document.exitPictureInPicture, activated: navigator.userActivation.isActive };
            if (!state.activated && !document.pictureInPictureElement && state.enabled) {
                try { await v.requestPictureInPicture() } catch (e) { state.noGesture = e.name }
                try { await document.exitPictureInPicture() } catch (e) { state.noElement = e.name }
            }
            return state;
        })()`)
        console.log('Electron', process.versions.electron, 'Chromium', process.versions.chrome, support)
        assert.deepEqual(support, { enabled: true, entry: 'function', exit: 'function', activated: false,
            noGesture: 'NotAllowedError', noElement: 'InvalidStateError' })

        // Only the fixture can see inside the closed root. Stop successful requests at the OS boundary.
        // First trusted call goes to Chromium with no source, which must reject without a window.
        await read(`(() => {
            const attach = Element.prototype.attachShadow;
            Element.prototype.attachShadow = function(init) { return window.shadow = attach.call(this, init) };
            window.state = () => {
                const b = window.shadow?.querySelector('button');
                if (!b?.isConnected) return null;
                const {x,y,width,height} = b.getBoundingClientRect();
                return {x,y,width,height,label:b.getAttribute('aria-label'),title:b.title,focused:shadow.activeElement === b};
            };
            window.calls = [];
            const native = HTMLVideoElement.prototype.requestPictureInPicture;
            let pip = null;
            Object.defineProperty(document, 'pictureInPictureElement', {get: () => pip});
            HTMLVideoElement.prototype.requestPictureInPicture = async function() {
                calls.push(['enter', this === document.querySelector('video'), navigator.userActivation.isActive]);
                if (calls.length === 1) {
                    const src = this.src; this.removeAttribute('src'); this.load();
                    try { if (this.readyState === 0) await native.call(this) }
                    catch (error) { window.rejection = error.name; throw error }
                    finally { this.src = src }
                } else pip = this;
            };
            document.exitPictureInPicture = async () => { calls.push(['exit', !!pip, navigator.userActivation.isActive]); pip = null };
        })()`)
        await site(`window.pageCalls = 0; HTMLVideoElement.prototype.requestPictureInPicture = () => ++pageCalls; void 0`)
        present(true)
        await until('!!globalThis.__zyraVideoPip')
        await mouse(8, 8)
        assert.ok(await read(absent))
        if (process.env.ZYRA_VIDEO_PIP_IMAGES) await wait(1100)
        await shot('non-hover')
        await mouse(210, 156)
        await until(ready)
        assert.deepEqual(await read('state()'), { x: 494, y: 36, width: 30, height: 30, label: 'Enter picture-in-picture', title: 'Enter picture-in-picture', focused: false })
        await shot('hover')
        // Inspect the actual UA shadow controls. Only click the identified overflow opener, never native PiP.
        async function checkNativeMenu() {
            type Node = { attributes?: string[]; nodeId: number; children?: Node[]; shadowRoots?: Node[] }
            const nodes = function* (node: Node): Generator<Node> {
                yield node
                for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) yield* nodes(child)
            }
            const dom = await page.debugger.sendCommand('DOM.getDocument', { pierce: true, depth: -1 })
            const controls = [...nodes(dom.root)]
            const overflow = controls.find(n => n.attributes?.includes('-internal-media-controls-overflow-button'))
            assert.ok(overflow && controls.some(n => n.attributes?.includes('-internal-media-controls-picture-in-picture-button')))
            const { model } = await page.debugger.sendCommand('DOM.getBoxModel', { nodeId: overflow.nodeId })
            for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
                await mouse(model.border[0] + model.width / 2, model.border[1] + model.height / 2, type)
            }
            await until(`document.activeElement.tagName === 'VIDEO' && ${absent}`)
            await wait(600)
            await shot('native-menu')
            await key('Escape', 27)
            await until(ready)
        }
        await mouse(509, 51)
        await wait(240)
        assert.ok(await read(`shadow.querySelector('button').matches(':hover')`))
        assert.ok(await site(`!window.__zyraVideoPip && !document.elementFromPoint(509,51).shadowRoot && typeof require === 'undefined'`))
        await read(`shadow.querySelector('button').dispatchEvent(new MouseEvent('click', {bubbles:true}))`)
        assert.deepEqual(await read('calls'), [])
        await mouse(10, 12)
        await until(absent)
        await mouse(210, 150)
        await until(ready)

        await site(`player.insertAdjacentHTML('beforeend','<button id="save">Save</button>')`)
        await until('state()?.y === 78')
        assert.equal(await site('document.elementFromPoint(506, 50).id'), 'save')
        await shot('collision')
        // Player hover chrome can disappear as soon as the pointer enters the separate button host.
        await site(`document.styleSheets[0].insertRule('#player:not(:hover) #save { display:none }'); void 0`)
        await mouse(509, 93)
        await wait(450)
        assert.ok(await read(`state()?.y === 78 && shadow.querySelector('button').matches(':hover')`), 'the relocated target must not jump away')
        await mouse(210, 150)
        await site(`save.style.cssText = 'width:170px;height:135px;pointer-events:none'; void 0`)
        await until(absent)
        await shot('blocked')
        await site('save.remove()')
        await until(ready)
        // A player can put an empty click surface and a transparent toolbar above the media.
        await site(`player.insertAdjacentHTML('beforeend', '<div id="glass" style="position:absolute;inset:0"><div id="toolbar" style="position:absolute;inset:0 0 auto;height:54px;pointer-events:none"><button id="save">Save</button></div></div>')`)
        await mouse(220, 140)
        assert.equal(await site('document.elementFromPoint(220,140).id'), 'glass')
        await until('state()?.y === 78')
        await shot('layered')
        await mouse(509, 93)
        await wait(430)
        assert.ok(await read(`shadow.querySelector('button').matches(':hover')`))
        await site(`glass.style.background = '#121212'; void 0`)
        await until(absent)
        await site(`glass.remove(); void 0`)
        await mouse(224, 156)
        await until(ready)
        await site(`player.style.width = '320px'; void 0`)
        await until('state()?.x === 302')
        await shot('narrow')
        await site(`scrollTo(0,18)`)
        await until('state()?.y === 18')
        await site(`scrollTo(0,450)`)
        await until(absent)
        await mouse(9, 8)
        await site(`scrollTo(0,0); player.style.width=''; void 0`)
        await mouse(235, 142)
        await until(ready)
        await checkNativeMenu()
        console.log('PASS hover, pointer handoff, closed root, native menu, collision, late passive overlays, resize and scroll')

        await click()
        await until(`window.rejection === 'InvalidStateError' && document.querySelector('video').readyState === 4`)
        assert.deepEqual(await read('calls'), [['enter', true, true]])
        if (process.env.ZYRA_VIDEO_PIP_IMAGES) await wait(1000) // let the native reload spinner settle
        await mouse(210, 141)
        await until(ready)
        await click()
        await until(`state()?.label === 'Return video to tab' && state().focused`)
        await shot('return')
        await mouse(9, 8)
        await until(absent)
        await mouse(213, 142)
        await until(ready)
        for (let i = 0; i < 12 && !await read('state()?.focused'); i++) await key('Tab', 9)
        assert.ok(await read(`state()?.focused && shadow.activeElement.matches(':focus-visible')`), 'keyboard reachable')
        await mouse(9, 8)
        assert.ok(await read(`state()?.focused`), 'retain keyboard focus on pointer leave')
        await key('Enter', 13)
        await until(`state()?.label === 'Enter picture-in-picture' && shadow.activeElement?.matches(':focus-visible')`)
        await shot('focus')
        assert.deepEqual(await read('calls'), [['enter', true, true], ['enter', true, true], ['exit', true, true]])
        assert.equal(await site('pageCalls'), 0)
        console.log('PASS trusted activation, native empty-source rejection, intercepted entry/keyboard return, labels and focus')

        await mouse(210, 156)
        await site(`document.querySelector('video').disablePictureInPicture = true; void 0`)
        await until(absent)
        await site(`player.replaceChildren(player.firstElementChild.cloneNode(true)); void 0`)
        await mouse(202, 145)
        await until(`document.querySelector('video').readyState >= 2`)
        assert.ok(await read(absent))
        await site(`document.querySelector('video').disablePictureInPicture = false; void 0`)
        await until(ready)
        await site(`player.style.opacity = '0'; void 0`)
        await until(absent)
        await site(`player.style.opacity = '1'; void 0`)
        await until(ready)
        await focusEmulation(false)
        await until(`document.hidden && ${absent}`)
        await focusEmulation(true)
        await mouse(200, 124)
        await until(ready)
        present(false)
        await until(`!globalThis.__zyraVideoPip && ${absent}`)
        await mouse(207, 136)
        await wait(250)
        assert.ok(await read(absent))
        await read(`HTMLVideoElement.prototype.requestPictureInPicture = async () => { throw new DOMException('Unavailable', 'NotSupportedError') }; void 0`)
        present(true)
        await until('!!globalThis.__zyraVideoPip')
        await mouse(210, 125)
        await until(ready)
        await click()
        await until(`!globalThis.__zyraVideoPip && ${absent}`)
        present(false)
        await read(`HTMLVideoElement.prototype.requestPictureInPicture = undefined; void 0`)
        present(true)
        await wait(100)
        assert.equal(await read('!!globalThis.__zyraVideoPip'), false)
        await page.loadURL(url + 'deny')
        assert.equal(await read('document.pictureInPictureEnabled || !!globalThis.__zyraVideoPip'), false)
        await page.loadURL(url + 'next')
        await until('!!globalThis.__zyraVideoPip')
        await page.loadURL('about:blank')
        assert.equal(await read('!!globalThis.__zyraVideoPip'), false)
        assert.equal(host.isVisible(), false)
        assert.equal(host.isFocused(), false)
        console.log('PASS dynamic video, disabled/hidden, teardown, unsupported, policy, navigation, session and surface guards')
    } finally {
        page.close({ waitForBeforeUnload: false })
        host.destroy()
    }
}

test().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
