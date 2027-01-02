import { strict as assert } from 'node:assert'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, WebContentsView, session, systemPreferences } from 'electron'
import { NativeOverlayManager } from '../../src/main/native-overlay-manager'
import { addNativeWindowView } from '../../src/main/native-view-layers'
import { ipcMain, registerTrustedIpcSender } from '../../src/main/ipc/trusted-ipc'
import {
    getGlobalBrowserSession, registerBrowserPermissionTarget, transferBrowserPermissionTargetOwner, getNamedBrowserSession,
    createIncognitoBrowserSession, disposeIncognitoBrowserSession, ZYRA_BROWSER_GLOBAL_PARTITION
} from '../../src/main/ipc/handlers/browser-preview-handlers'
import { browserSiteAccess as site } from '../../src/main/browser-site-access'
import { BrowserSiteRules } from '../../src/main/browser-site-rules'
import { BrowserPopupManager } from '../../src/main/browser-popup-manager'
import { BROWSER_SITE_IPC as IPC } from '../../src/shared/browser-site-access'
import { verifyTestPasskeys } from './browser-test-passkeys'
import { observeDisplayRegistration, verifyPermissionCoverage } from './browser-permission-coverage'

const root = process.env.ZYRA_PERMISSION_FIXTURE!
app.setPath('userData', join(root, 'profile'))
app.commandLine.appendSwitch('use-fake-device-for-media-stream')
app.commandLine.appendSwitch('disable-background-networking')
app.on('window-all-closed', () => {})
async function until(probe: () => unknown, description: string) {
    for (let i = 0; i < 120; i++) { if (await probe()) return; await delay(25) }
    throw new Error(`Timeout: ${description}`)
}
async function run() {
    await app.whenReady()
    console.log(`Electron ${process.versions.electron} / Chromium ${process.versions.chrome}`)
    // Use a fixed OS result for the synthetic capture devices. Hosted Windows
    // can report "denied" before the site is asked. The denial path is
    // exercised separately below, including revocation before the reply.
    if (process.platform === 'win32' || process.platform === 'darwin') {
        console.log('Host device policy:', systemPreferences.getMediaAccessStatus('microphone'), systemPreferences.getMediaAccessStatus('camera'))
        systemPreferences.getMediaAccessStatus = () => 'granted'
    }
    const restart = process.argv.includes('restart')
    const portFile = join(root, 'test-port')
    const port = restart ? Number(await readFile(portFile, 'utf8')) : 0
    let accepted = 0
    const server = createServer((request, response) => {
        response.setHeader('Content-Type', 'text/html')
        if (request.url?.startsWith('/protected/')) {
            if (request.headers.authorization !== 'Basic ' + Buffer.from('example:placeholder').toString('base64')) {
                response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Synthetic server"' })
                response.end('Denied')
                return
            }
            accepted++
            response.end('Signed in to fixture')
            return
        }
        // The two identical frames test ambiguous attribution of a single video
        // request. Do not race it with the generic iframe's automatic mic request.
        if (request.url === '/twins') {
            response.end('<!doctype html><title>Identical frame</title>')
            return
        }
        if (request.url === '/disabled') response.setHeader('Permissions-Policy', 'microphone=()')
        response.end(`<button id="mic">Use microphone</button><script>
            window.ask = constraints => navigator.mediaDevices.getUserMedia(constraints)
                .then(stream => { window.stream = stream; return stream.getTracks().map(t => t.kind+':'+t.readyState).sort().join(',') }, e => e.name)
            mic.onclick = () => window.result = ask({audio:true})
            if (top!==window) {mic.click(); window.result.then(r=>parent.postMessage(r,'*'))}
        </script>`)
    }).listen(port, '127.0.0.1')
    await once(server, 'listening')
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const other = origin.replace('127.0.0.1', 'localhost')
    if (!restart) await writeFile(portFile, new URL(origin).port)
    const owner = new BrowserWindow({ show: false, focusable: false, width: 368, height: 440, webPreferences: {
        preload: join(root, 'preload.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false
    } })
    // Model only foreground ownership. Do not show a window, focus the desktop or grant any device.
    let focused = true
    owner.isFocused = () => focused
    owner.isVisible = () => true
    const shell = owner.webContents
    registerTrustedIpcSender(shell, url => url.startsWith('file:'))
    const overlays = new NativeOverlayManager({ showRecoveryDialog: async () => false })
    overlays.registerIpc()
    overlays.registerOwner(owner)
    shell.setWindowOpenHandler(details => overlays.handleWindowOpen(owner, details) || { action: 'deny' })
    const ui = (code: string) => shell.executeJavaScript(code, true)
    const state = () => site.current(shell, 'tab')
    const prompt = () => state()?.prompt
    ipcMain.handle(IPC.current, (event, id) => site.current(event.sender, id))
    ipcMain.handle(IPC.respond, (event, reply) => site.respond(event.sender, reply))
    ipcMain.handle(IPC.reset, (event, id, rule) => site.reset(event.sender, id, rule))
    ipcMain.handle(IPC.handoff, (event, id, epoch, pause) => site.handoff(event.sender, id, epoch, pause))
    await owner.loadFile(join(root, 'index.html'), { search: restart ? 'native' : '' })
    const local = session.fromPartition(ZYRA_BROWSER_GLOBAL_PARTITION, { cache: true })
    const displayHandler = observeDisplayRegistration(local, getGlobalBrowserSession)
    const named = getNamedBrowserSession('00000000-0000-4000-8000-000000000001')
    const named2 = getNamedBrowserSession('00000000-0000-4000-8000-000000000002')
    let active: Electron.WebContents | undefined
    async function open(session: Electron.Session, url = origin, registered = true) {
        const view = new WebContentsView({ webPreferences: { session, sandbox: true, contextIsolation: true, backgroundThrottling: false } })
        addNativeWindowView(owner, view, 'browser')
        // The restart uses the real native portal over a guest. The first run also covers inline chrome.
        view.setBounds(restart ? { x: 0, y: 45, width: 368, height: 390 } : { x: 0, y: 390, width: 240, height: 40 })
        const page = view.webContents
        active = page
        if (registered) registerBrowserPermissionTarget(page, shell, { tabId: 'tab', visible: () => active === page })
        await page.loadURL(url)
        assert.equal(await page.executeJavaScript('isSecureContext'), true)
        return page
    }
    const ask = (page: Electron.WebContents) => page.executeJavaScript('mic.click(); window.result', true)
    const text = () => ui(`document.querySelector('[role=dialog]')?.innerText || ''`)
    async function click(label: string) {
        const script = `Array.from(document.querySelectorAll('button:not(:disabled)')).find(b=>b.textContent.startsWith(${JSON.stringify(label)}) || b.getAttribute('aria-label')===${JSON.stringify(label)})`
        await until(() => ui(`!!(${script})`), `enabled button ${label}`)
        await ui(`(${script}).click()`)
    }
    async function shot(name: string) {
        if (!process.env.ZYRA_PERMISSION_IMAGES) return
        await until(() => ui(`!!document.querySelector('.zyra-site-panel button:not(:disabled)')`), 'rendered dialog ready')
        await ui(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))`)
        // First read wakes the hidden compositor; do not save a stale pre-wake image.
        await shell.capturePage(undefined, {stayAwake:true})
        await delay(240)
        await writeFile(join(process.env.ZYRA_PERMISSION_IMAGES, `${name}.png`), (await shell.capturePage(undefined,{stayAwake:true})).toPNG())
    }
    const waitPrompt = () => until(() => !!prompt(), 'prompt')
    const status = (page: Electron.WebContents, name = 'microphone') => page.executeJavaScript(`navigator.permissions.query({name:'${name}'}).then(p=>p.state)`)
    if (restart) {
        const denied = await open(named)
        assert.equal(await ask(denied), 'NotAllowedError')
        assert.equal(prompt(), undefined, 'named profile block survived restart')
        const allowed = await open(local)
        assert.equal(await ask(allowed), 'audio:live', 'Local allow survived restart')
        assert.equal(await status(allowed, 'camera'), 'denied', 'once did not survive restart')
        const reload = once(allowed, 'did-finish-load')
        site.clear(local)
        await reload
        assert.equal(await status(allowed), 'denied')
        const retry = ask(allowed)
        await waitPrompt()
        const slot = () => (overlays as any).owners.get(shell.id)?.slots.interactive
        await until(() => slot()?.visible, 'native overlay above the page')
        const native = slot().contents as Electron.WebContents
        const button = `document.querySelector('.zyra-site-actions button:not(:disabled)')`
        await until(() => native.executeJavaScript(`!!${button}`), 'native allow button')
        await delay(400)
        const bounds = slot().view.getBounds()
        console.log('Native permission view size:', bounds.width, bounds.height)
        assert.ok(bounds.width >= 270 && bounds.height >= 150, 'native input must not collapse into its own viewport')
        assert.equal(owner.contentView.children.at(-1), slot().view)
        assert.equal(await native.executeJavaScript(`!!window.devscope`), false, 'child document has no chrome bridge')
        if (process.env.ZYRA_PERMISSION_IMAGES) await writeFile(join(process.env.ZYRA_PERMISSION_IMAGES,'native.png'), (await native.capturePage(undefined, { stayAwake: true })).toPNG())
        await native.executeJavaScript(`${button}.click()`)
        assert.equal(await retry, 'audio:live')
        await until(() => !slot()?.visible, 'native overlay dismissed')
        console.log('PASS: real process restart, durable/profile isolation, clear plus reload, trusted native overlay choice')
        overlays.dispose()
        owner.destroy()
        server.close()
        return
    }
    const a = await open(local)
    if (process.platform === 'win32' || process.platform === 'darwin') {
        const simulated = systemPreferences.getMediaAccessStatus
        try {
            systemPreferences.getMediaAccessStatus = () => 'denied'
            assert.equal(await ask(a), 'NotAllowedError')
            await until(() => prompt()?.kind === 'notice', 'OS denied before prompt')
            assert.equal(await ui("!!document.querySelector('.zyra-site-actions button')"), false)
            await click('Close')
            await until(() => !prompt(), 'dismiss OS notice')
        } finally { systemPreferences.getMediaAccessStatus = simulated }
    }
    const result = ask(a)
    await waitPrompt()
    const first = prompt()!
    assert.equal(first.origin, origin)
    assert.equal(site.respond(shell, { id: first.id, action: 'once' }), false, 'opening key cannot approve')
    assert.equal(site.respond(a, { id: first.id, action: 'once' }), false)
    await until(async () => (await text()).includes('microphone'), 'rendered microphone question')
    await delay(400)
    await shot('microphone-dark')
    await click('Allow once')
    assert.equal(await result, 'audio:live')
    assert.equal(await status(a), 'granted')
    assert.equal(await status(a, 'camera'), 'denied')
    assert.equal(site.respond(shell, { id: first.id, action: 'always' }), false, 'single use')
    const pageCaptured = a.isBeingCaptured()
    assert.equal(await a.executeJavaScript(`stream.getTracks()[0].stop(); stream.getTracks()[0].readyState`), 'ended')
    console.log('WebContents.isBeingCaptured during fake microphone access and after stopping:', pageCaptured, a.isBeingCaptured())
    assert.equal(await ask(a), 'audio:live', 'same-document follow up')
    const combined = a.executeJavaScript('ask({audio:true, video:true})', true)
    await waitPrompt()
    assert.deepEqual((prompt() as any).capabilities, ['camera'])
    await click('Close')
    assert.equal(await combined, 'NotAllowedError')
    const b = await open(local)
    assert.equal(await status(b), 'denied', 'document-only grants never cross tabs')
    assert.equal(await ask(a), 'NotAllowedError', 'hidden target')
    const denied = ask(b)
    await waitPrompt()
    const ended = once(a,'did-finish-load')
    await click('Block')
    assert.equal(await denied, 'NotAllowedError')
    await ended
    assert.equal(await a.executeJavaScript('typeof window.stream'), 'undefined','new block retires a live once grant for the same site pair')
    assert.equal(await ask(b), 'NotAllowedError')
    assert.equal(prompt(), undefined)
    const persisted = new BrowserSiteRules(local.storagePath)
    assert.equal(persisted.list()[0].decision, 'block')
    const rule = site.settings(local)[0]
    assert.equal(site.settings(local, rule.id).length, 0)
    const dismissed = ask(b)
    await waitPrompt()
    await click('Close')
    assert.equal(await dismissed, 'NotAllowedError')
    const approved = ask(b)
    await waitPrompt()
    await click('Always allow')
    assert.equal(await approved, 'audio:live')
    assert.equal(new BrowserSiteRules(local.storagePath).list()[0].decision, 'allow')
    const third = await open(local)
    assert.equal(await ask(third), 'audio:live')
    assert.equal(prompt(), undefined)
    const hidden = await open(local, origin, false)
    assert.equal(await ask(hidden), 'NotAllowedError', 'unregistered window')
    const separate = await open(local, other)
    assert.equal(await status(separate), 'denied')
    const next = ask(separate)
    await waitPrompt()
    const stale = prompt()!.id
    const replacement = new BrowserWindow({ show: false, focusable: false })
    transferBrowserPermissionTargetOwner(separate, replacement.webContents)
    assert.equal(await next, 'NotAllowedError')
    assert.equal(site.respond(shell, {id: stale, action:'always'}), false)
    replacement.destroy()
    const incognito = createIncognitoBrowserSession()
    for (const session of [named, named2, incognito]) {
        const page = await open(session)
        const pending = ask(page)
        await waitPrompt()
        assert.equal((prompt() as any).remember, session !== incognito)
        if (session === incognito) {
            await until(async () => (await text()).includes('Incognito'), 'private duration')
            assert.ok(!(await text()).includes('Always allow'))
        }
        await click('Block')
        assert.equal(await pending, 'NotAllowedError')
        assert.equal(await ask(page), 'NotAllowedError')
        page.close()
    }
    await disposeIncognitoBrowserSession(incognito)
    const fresh = createIncognitoBrowserSession()
    const privatePage = await open(fresh)
    const privateRequest = ask(privatePage)
    await waitPrompt()
    await disposeIncognitoBrowserSession(fresh)
    assert.equal(await privateRequest, 'NotAllowedError')
    privatePage.close()
    active = third
    const loaded = once(third, 'did-finish-load')
    assert.ok(site.reset(shell, 'tab', state()!.rules[0].id))
    await loaded
    assert.equal(await status(third), 'denied')
    assert.equal(await third.executeJavaScript('typeof window.stream'), 'undefined')
    const policy = await open(local, origin+'/disabled')
    assert.equal(await policy.executeJavaScript('document.featurePolicy.allowsFeature("microphone")'), false)
    assert.equal(await ask(policy), 'NotAllowedError')
    assert.equal(prompt(), undefined)
    const embedded = await open(local)
    const child = embedded.executeJavaScript(`new Promise(resolve=>{window.onmessage=e=>resolve(e.data);const f=document.createElement('iframe');f.allow='microphone';f.src='${other}/child';document.body.append(f)})`)
    await waitPrompt()
    assert.equal(prompt()!.origin, other)
    assert.equal(prompt()!.embedding, origin)
    await ui(`document.body.className='light'`)
    await delay(450)
    await shot('embedded-light')
    await click('Allow once')
    assert.equal(await child, 'audio:live')
    assert.equal(await status(embedded), 'denied')
    const both = embedded.executeJavaScript('ask({audio:true,video:true})', true)
    await waitPrompt()
    assert.deepEqual((prompt() as any).capabilities, ['microphone', 'camera'])
    await click('Allow once')
    assert.equal(await both, 'audio:live,video:live')
    await embedded.loadURL(origin+'/next')
    assert.equal(await status(embedded), 'denied')
    const pending = ask(embedded)
    await waitPrompt()
    focused = false
    owner.emit('blur')
    assert.equal(await pending, 'NotAllowedError')
    focused = true
    console.log('PASS: rendered prompt → fake live tracks, checks, stop, revocation, profile and document isolation, transfer, iframe and Permissions Policy')

    const race = await open(local)
    const replies: boolean[] = []
    const media = (kind: string, done: (ok: boolean) => void) => site.request(local, race, 'media', {
        isMainFrame: true, requestingUrl: race.getURL(), securityOrigin: origin, mediaTypes: [kind]
    }, done)
    media('audio', ok => { replies.push(ok); throw Error('Simulated callback invalidation') })
    media('audio', ok => replies.push(ok))
    media('video', ok => replies.push(ok))
    await waitPrompt()
    const raceId = prompt()!.id
    assert.deepEqual(replies,[false], 'a different competing request cannot amend the visible prompt')
    await click('Allow once')
    await until(() => replies.length === 3,'coalesced callbacks')
    assert.deepEqual(replies,[false,true,true])
    assert.equal(site.respond(shell, {id:raceId,action:'always'}), false)
    const video = race.executeJavaScript('ask({video:true})',true)
    await waitPrompt()
    await click('Block')
    assert.equal(await video,'NotAllowedError')
    assert.equal(await ask(race), 'audio:live')
    const blockedCamera = state()!.rules.find(r => r.capability === 'camera')!
    assert.ok(site.reset(shell,'tab',blockedCamera.id))
    if (process.platform === 'win32' || process.platform === 'darwin') {
        const original = systemPreferences.getMediaAccessStatus
        try {
            const camera = race.executeJavaScript('ask({video:true})',true)
            await waitPrompt()
            systemPreferences.getMediaAccessStatus = () => 'denied'
            await click('Always allow')
            assert.equal(await camera,'NotAllowedError')
            await until(() => prompt()?.kind === 'notice','OS denied between request and reply')
            await until(async () => (await text()).includes('system privacy settings'),'OS explanation')
            assert.equal(await ui(`document.querySelectorAll('.zyra-site-panel header').length`), 1, 'only one close action survives prompt replacement')
            assert.ok(!site.settings(local).some(r => r.capability==='camera'))
            await click('Close')
            await until(() => !prompt(),'dismiss OS notice')
        } finally { systemPreferences.getMediaAccessStatus = original }
    }
    const twin = await open(local)
    await twin.executeJavaScript(`Promise.all([0,1].map(()=>new Promise(resolve=>{const f=document.createElement('iframe'); f.onload=()=>resolve(true); f.src='${other}/twins';document.body.append(f)})))`)
    assert.deepEqual(twin.mainFrame.frames.map(frame => frame.url), [other+'/twins', other+'/twins'])
    assert.ok(!prompt(), 'no unrelated request from the duplicate frames')
    site.request(local,twin,'media',{requestingUrl:other+'/twins',securityOrigin:other,isMainFrame:false,mediaTypes:['video']}, ok => replies.push(ok))
    assert.deepEqual(replies,[false,true,true,false],'identical child URLs give no trusted identity')
    assert.ok(!prompt())
    // Exercise Chromium's actual permission requests without displaying a system notification,
    // reading the clipboard, or permitting use of location services.
    const secondary = await open(local)
    const notification = secondary.executeJavaScript('Notification.requestPermission()', true)
    await waitPrompt()
    assert.deepEqual((prompt() as any).capabilities, ['notifications'])
    await click('Block')
    assert.equal(await notification, 'denied')
    const location = secondary.executeJavaScript(`new Promise(resolve => navigator.geolocation.getCurrentPosition(()=>resolve('unexpected'),e=>resolve(e.code)))`,true)
    await waitPrompt()
    assert.deepEqual((prompt() as any).capabilities, ['geolocation'])
    await click('Block')
    assert.equal(await location, 1)
    const focusedPage = secondary.isFocused
    try {
        secondary.isFocused = () => true
        const clipboard = new Promise<boolean>(callback => site.request(local,secondary,'clipboard-read',{
            isMainFrame:true, requestingUrl:secondary.getURL()
        },callback))
        await waitPrompt()
        assert.equal((prompt() as any).remember,false)
        await click('Allow once')
        assert.equal(await clipboard,true)
        assert.equal(site.settings(local).some(r=>r.capability === 'clipboard-read'),false)
    } finally { secondary.isFocused = focusedPage }
    console.log('PASS: real notification/location denials; simulated clipboard-read is document-only')
    await verifyPermissionCoverage(() => open(local), shell, click, shot, displayHandler)
    const login = await open(local, other + '/login?code=fixture')
    assert.ok(state()?.handoff.paused)
    site.request(local, login, 'media', { isMainFrame: true, requestingUrl: login.getURL(), securityOrigin: other, mediaTypes: [] }, ok => assert.equal(ok, false))
    await until(async () => (await text()).includes('Screen sharing is paused'), 'no screen picker during manual sign-in')
    await click('Close'); await until(() => !prompt(), 'dismiss paused sharing notice')
    const old = state()!.handoff.epoch
    await login.loadURL(other+'/after')
    await ui(`document.body.classList.remove('light')`)
    assert.equal(site.handoff(shell,'tab',old,false),false)
    const microphone = ask(login)
    await waitPrompt(); await click('Allow once'); assert.equal(await microphone,'audio:live')
    await click('Manual')
    await until(async () => (await text()).includes('Return control'), 'manual control')
    assert.ok(!(await text()).includes('Finish signing in'))
    assert.ok((await text()).includes('Allowed on this page'))
    await shot('manual')
    await click('About site controls')
    await until(async () => (await text()).includes('Finish signing in'), 'manual help')
    await shot('manual-help')
    await click('About site controls')
    await until(async () => !(await text()).includes('Finish signing in'), 'manual help closes')
    await click('Return control')
    await until(() => !state()!.handoff.paused, 'manual return control')
    console.log('PASS: competing and coalesced requests, callback loss, camera block, platform denial, identical frames and manual handback')
    const rp = await open(local, other)
    assert.equal(local.listenerCount('select-webauthn-account'), 1)
    const accounts = [{name:'Tester A',credentialId:'first-id'}, {name:'Tester B',credentialId:'second-id'}]
    const selected: (string|undefined)[] = []
    const choose = (frame: Electron.WebFrameMain|null) => local.emit('select-webauthn-account', {}, { frame, relyingPartyId:'localhost', accounts }, (id?:string)=>selected.push(id))
    choose(null)
    assert.deepEqual(selected, [undefined])
    choose(rp.mainFrame)
    await waitPrompt()
    assert.ok(!JSON.stringify(state()).includes('second-id'))
    assert.equal(state()!.handoff.paused, true)
    await delay(450)
    await until(async () => (await text()).includes('Tester B'), 'rendered passkey options')
    await shot('passkey-light')
    await click('Tester B')
    await until(() => selected.length===2, 'second credential')
    assert.equal(selected[1], 'second-id')
    await until(async () => !(await text()), 'first picker dismissed')
    choose(rp.mainFrame)
    await waitPrompt()
    await until(async () => (await text()).includes('Tester B'), 'new picker rendered')
    await click('Cancel')
    await until(() => selected.length===3, 'cancel')
    assert.equal(selected[2], undefined)
    const oldEpoch = state()!.handoff.epoch
    choose(rp.mainFrame)
    await waitPrompt()
    await rp.loadURL(other+'/after')
    assert.equal(selected.length, 4)
    assert.equal(selected[3], undefined)
    assert.equal(site.handoff(shell,'tab',oldEpoch,false), false)
    await click('Manual')
    await click('Return control')
    await until(() => !state()?.handoff.paused,'explicit handback')
    choose(rp.mainFrame)
    await waitPrompt()
    rp.close()
    await until(() => selected.length===5,'picker cancelled on close')
    assert.equal(selected[4],undefined)
    console.log('PASS: Electron account event fixture → rendered second account, cancel, retry, navigation, explicit handback and close')
    const virtual = await open(local, other)
    await verifyTestPasskeys(virtual, prompt, click)
    virtual.close()
    const secure = await open(local)
    const authView = () => owner.contentView.children.find(view => view instanceof WebContentsView && view.webContents.getURL().startsWith('data:text/html')) as WebContentsView | undefined
    const challenge = secure.loadURL(origin + '/protected/fixture').catch(() => undefined)
    await until(() => !!authView(), 'scoped server authentication')
    const auth = authView()!.webContents
    await until(() => auth.executeJavaScript('!!document.querySelector("input[type=password]")'),'server form')
    assert.ok(state()?.handoff.paused)
    assert.equal(await auth.executeJavaScript('typeof window.devscope'), 'undefined')
    assert.equal(await auth.executeJavaScript('document.querySelector("bdi").textContent'),origin)
    await delay(450)
    await auth.executeJavaScript(`document.querySelector('input').value='example';document.querySelector('input[type=password]').value='placeholder';document.querySelector('form').requestSubmit()`)
    await challenge
    await until(() => !authView(),'transient credentials view disposed')
    assert.equal(accepted,1)
    assert.equal(await secure.executeJavaScript('document.body.innerText'),'Signed in to fixture')
    await local.clearAuthCache()
    const cancelledAuth = secure.loadURL(origin+'/protected/cancel').catch(() => undefined)
    await until(() => !!authView(),'second server challenge')
    owner.emit('blur')
    await cancelledAuth
    assert.ok(!authView())
    assert.equal(accepted,1)
    let proxyReplies = 0
    secure.emit('login',{preventDefault(){}},{url:origin+'/protected/fixture'},{isProxy:true,port,host:'127.0.0.1',scheme:'basic',realm:'fake'},(...args:unknown[])=>{ proxyReplies++; assert.equal(args.length,0) })
    assert.equal(proxyReplies,1)
    assert.ok(!authView())
    console.log('PASS: challenge-bound server login, teardown, focus cancellation and proxy rejection')
    const popupSession = createIncognitoBrowserSession()
    const opener = await open(popupSession)
    let popupShell: BrowserWindow | undefined
    const popups = new BrowserPopupManager({
        requestTab: () => assert.fail('the popup must keep its opener'),
        createShellWindow() {
            const win = new BrowserWindow({ show: false, focusable: false, width: 390, height: 540, webPreferences: {
                preload: join(root, 'preload.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false
            } })
            win.show = win.showInactive = () => {}
            win.isVisible = win.isFocused = () => true
            registerTrustedIpcSender(win.webContents, url => url.startsWith('file:'))
            void win.loadFile(join(root, 'index.html'), { search: 'popup' })
            popupShell = win
            return win
        }
    })
    popups.registerGuest(owner, opener, opener.id)
    assert.equal(await opener.executeJavaScript(`!!window.open('${other}/popup','fixture','popup,width=420,height=540')`, true), true)
    await until(() => popupShell && site.current(popupShell.webContents, 'popup')?.origin === other, 'real popup target')
    const popupOwner = popupShell!.webContents
    const popup = (popupShell!.contentView.children.find(child => child instanceof WebContentsView) as WebContentsView).webContents
    assert.equal(popup.session, popupSession)
    assert.equal(await popup.executeJavaScript('!!window.opener && typeof window.devscope === "undefined"'), true)
    const popupResult = ask(popup)
    const popupState = () => site.current(popupOwner, 'popup')
    await until(() => !!popupState()?.prompt, 'request isolated to popup')
    const id = popupState()!.prompt!.id
    assert.equal(site.respond(shell, { id, action:'once' }), false)
    assert.equal(prompt(), undefined)
    await until(() => popupOwner.executeJavaScript(`!!document.querySelector('.zyra-site-actions button:enabled:first-child')`), 'rendered popup choice')
    await popupOwner.executeJavaScript(`document.querySelector('.zyra-site-actions button').click()`)
    assert.equal(await popupResult, 'audio:live')
    assert.equal(await status(opener), 'denied')
    void popup.executeJavaScript('ask({video:true})', true).catch(() => {})
    await until(() => !!popupState()?.prompt, 'second popup request')
    const retired = popupState()!.prompt!.id
    popupShell!.destroy()
    await until(() => popup.isDestroyed(), 'popup teardown')
    assert.equal(site.respond(popupOwner, { id:retired, action:'once' }), false)
    opener.close()
    await disposeIncognitoBrowserSession(popupSession)
    console.log('PASS: real managed window.open, opener isolation, popup-only grant, close and stale reply')
    const saved = await open(local)
    const savedResult = ask(saved)
    await waitPrompt()
    await click('Always allow')
    assert.equal(await savedResult, 'audio:live')
    const ephemeral = saved.executeJavaScript('ask({video:true})', true)
    await waitPrompt()
    await click('Allow once')
    assert.equal(await ephemeral, 'video:live')
    overlays.dispose()
    server.close()
    owner.destroy()
}
run().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
