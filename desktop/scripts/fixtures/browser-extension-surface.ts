import assert from 'node:assert/strict'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { readdir, writeFile } from 'node:fs/promises'
import { app, BrowserWindow } from 'electron'
import { BrowserProfileStore } from '../../src/main/browser-profile-store'
import { getBrowserExtensionManager } from '../../src/main/browser-extension-manager'
import { registerBrowserScope } from '../../src/main/browser-profile-scope'
import { BrowserViewManager, type BrowserViewPresentation } from '../../src/main/browser-view-manager'
import { NativeOverlayManager } from '../../src/main/native-overlay-manager'
import { registerTrustedIpcSender, ipcMain } from '../../src/main/ipc/trusted-ipc'
import { handleApproveBrowserExtensionFromWebStore, handleDiscardBrowserExtensionFromWebStore,
    handleInspectBrowserExtensionFromWebStore, listBrowserExtensionsForWindow } from '../../src/main/ipc/handlers/browser-extension-handlers'
import { BROWSER_EXTENSIONS_IPC as IPC } from '../../src/shared/browser-extensions'
import { getGlobalBrowserSession } from './accessory-browser-native-services'
import { fixtureExtension } from './signed-extension'

const root = process.env.ZYRA_SURFACE_ROOT!
app.setPath('userData', join(root, 'profile'))
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('disable-component-update')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
app.on('window-all-closed', () => {})
async function until(check: () => unknown, step: string) {
    console.log('Checking:', step)
    for (let i=0;i<160;i++) { if (await check()) return; await delay(30) }
    throw Error('Surface timed out: ' + step)
}
async function run() {
    await app.whenReady()
    const restart = process.argv.includes('restart')
    console.log('Hidden extension surface ready:', restart ? 'restart' : 'listing')
    const profiles = new BrowserProfileStore(app.getPath('userData'))
    const [local] = await profiles.list()
    assert.equal(local.name, restart ? 'Office' : 'Local')
    const manager = getBrowserExtensionManager()
    const session = getGlobalBrowserSession()
    const pack = fixtureExtension()
    const listing = `https://chromewebstore.google.com/detail/check/${pack.id}`
    const target = 'http://127.0.0.1/fixture'
    globalThis.fetch = async input => {
        assert.equal(new URL(String(input)).hostname, 'clients2.google.com')
        return new Response(new Uint8Array(pack.bytes))
    }
    const overlays = new NativeOverlayManager({ showRecoveryDialog: async () => false })
    overlays.registerIpc()
    const owners = new Map<BrowserWindow,string>()
    const pages = new Map<string, BrowserViewPresentation>()
    const views = new BrowserViewManager({ resolveOwnerId: w => owners.get(w) || null,
        popupManager: { registerGuest() {}, transferGuestOwner() {} }, canUseBrowser: () => true })
    views.registerIpc()
    views.observePresentation(p => pages.set(p.tabId,p))
    ipcMain.handle(IPC.list, event => listBrowserExtensionsForWindow(event, () => {
        const owner = BrowserWindow.fromWebContents(event.sender)
        return !!owner && owner.webContents === event.sender && views.canOpenExtensionPopup(owner)
    }))
    ipcMain.handle(IPC.approveWebStore, handleApproveBrowserExtensionFromWebStore)
    ipcMain.handle(IPC.discardWebStore, handleDiscardBrowserExtensionFromWebStore)
    ipcMain.handle(IPC.inspectWebStore, handleInspectBrowserExtensionFromWebStore)
    const mounts = new WeakSet<Electron.Session>()
    const mount = (s: Electron.Session) => {
        if (mounts.has(s)) return
        mounts.add(s)
        for (const protocol of ['https','http']) s.protocol.handle(protocol, request => {
            if (request.url !== listing && request.url !== target) return new Response('',{status:404})
            return new Response('<h1>Controlled listing</h1><button>Add to Chrome</button>', { headers:{ 'Content-Type':'text/html' } })
        })
    }
    mount(session)
    async function create(kind: 'local' | 'named' | 'private', initialUrl?: string) {
        const owner = new BrowserWindow({show:false,focusable:false,frame:false,width:420,height:500,
            webPreferences:{preload:join(root,'preload.cjs'),sandbox:true,contextIsolation:true,backgroundThrottling:false}})
        // Hidden test: simulate eligibility without focusing any application.
        owner.isVisible = owner.isFocused = () => true
        const shell = owner.webContents
        const threadId = `accessory:${kind}`, tabId = `browser:${kind}`
        owners.set(owner,threadId)
        const sessionMode = kind === 'private' ? 'incognito' : 'normal'
        registerBrowserScope(shell.id, { sessionMode, profile: kind === 'named' ? {id:'00000000-0000-4000-8000-000000000001',name:'Work'} : kind === 'local' ? local : undefined } as never)
        registerTrustedIpcSender(shell,url=>url.startsWith('file:'))
        overlays.registerOwner(owner)
        shell.setWindowOpenHandler(details => overlays.handleWindowOpen(owner,details) || { action:'deny' })
        const ui = (code:string) => shell.executeJavaScript(code,true)
        await owner.loadFile(join(root,'shell.html'),{ hash:tabId })
        const ensured = await ui(`devscope.browserView.ensure(${JSON.stringify({tabId,threadId,sessionMode,initialUrl})})`)
        assert.equal(ensured.success,true,ensured.error)
        await ui(`devscope.browserView.reportSlot(${JSON.stringify({tabId,revision:1,active:true,visible:true,bounds:{x:0,y:60,width:420,height:440}})})`)
        await until(()=>pages.get(tabId)?.visible,'visible Browser slot')
        const guest = pages.get(tabId)!.guestWebContents
        mount(guest.session)
        const request = () => ui(`devscope.requestBrowserExtensionReview(${JSON.stringify(tabId)})`)
        return { owner, shell, ui, guest, request }
    }
    const {owner,shell,ui,guest,request} = await create('local', restart ? target : listing)
    assert.equal(guest.session,session)
    const slot = () => (overlays as any).owners.get(shell.id)?.slots.interactive
    const checkList = async (id: string) => {
        const result = await ui('devscope.listBrowserExtensions()')
        assert.ok(result.success, result.error)
        assert.equal(result.profileName, 'Office')
        assert.deepEqual(result.extensions.map(item => [item.id, item.enabled, item.hasPopup]), [[id,true,true]])
        assert.equal(manager.actionPopup(id)?.session, guest.session)
    }
    if (restart) {
        const [entry] = await manager.list()
        await until(async () => await guest.executeJavaScript('document.documentElement.dataset.zyraInstalled') === entry.id,'content script on first cold Local navigation')
        assert.ok(views.canOpenExtensionPopup(owner))
        await checkList(entry.id)
        assert.ok((await ui(`devscope.browserView.command({type:'new-tab',tabId:'browser:local'})`)).success)
        await ui(`devscope.browserView.reportSlot({tabId:'browser:local',revision:2,active:true,visible:false,bounds:{x:0,y:60,width:420,height:440}})`)
        await until(()=>!pages.get('browser:local')?.visible && guest.getURL()==='about:blank','shell New Tab')
        await checkList(entry.id)
        await ui(`document.querySelector('[aria-label="Extensions"]').click()`)
        await until(()=>slot()?.visible && slot().contents.executeJavaScript(`Array.from(document.querySelectorAll('button')).some(b=>!b.disabled && b.textContent==='Zyra install check')`),'enabled extension in New Tab toolbar menu')
        console.log('PASS: renamed Local extension on New Tab after restart, enabled toolbar action in original session')
        for (const kind of ['named','private'] as const) {
            const other = await create(kind)
            assert.notEqual(other.guest.session,session)
            assert.equal((await other.ui('devscope.listBrowserExtensions()')).success, false)
            await other.guest.loadURL(listing)
            assert.equal(await other.request(),false)
            assert.equal(views.canOpenExtensionPopup(other.owner),false)
            assert.equal(await other.guest.executeJavaScript('!!document.querySelector("[data-zyra-web-store-install]")'),false)
            await other.guest.loadURL(target)
            assert.equal(await other.guest.executeJavaScript('document.documentElement.dataset.zyraInstalled'),undefined)
            assert.equal(other.guest.session.extensions.getAllExtensions().length,0)
            other.owner.destroy()
        }
        await manager.remove(entry.id)
        console.log('PASS: cold first Local BrowserViewManager navigation, named and Incognito content, review and action isolation')
    } else {
        await profiles.save({ id: local.id, name: 'Studio' })
        const waitListing = () => until(()=>guest.executeJavaScript('!!document.querySelector("[data-zyra-web-store-install]")'),'listing request button')
        const review = async (via: string) => {
            await until(()=>slot()?.visible && slot().contents.executeJavaScript('!!document.querySelector(".extension-review footer button")'),'trusted native extension review from ' + via)
            const overlay = slot().contents as Electron.WebContents
            assert.equal(owner.contentView.children.at(-1),slot().view)
            assert.equal(await overlay.executeJavaScript('typeof window.devscope'),'undefined')
            assert.equal(await guest.executeJavaScript('typeof window.devscope'),'undefined')
            assert.equal(await guest.executeJavaScript('!!document.querySelector(".extension-review")'),false)
            assert.match(await overlay.executeJavaScript('document.body.innerText'),/127\.0\.0\.1/)
            assert.match(await overlay.executeJavaScript('document.querySelector(".extension-review header").innerText'), /Studio profile/)
            assert.equal(session.extensions.getAllExtensions().length,0,'must not execute before approval')
            assert.equal(await overlay.executeJavaScript('document.querySelector("footer").getBoundingClientRect().bottom <= innerHeight'),true)
            return overlay
        }
        await waitListing()
        const dismissed = request()
        await review('menu')
        await guest.loadURL(target)
        await dismissed
        await until(()=>!slot()?.visible,'navigation cancels review')
        assert.deepEqual(await readdir(join(app.getPath('userData'),'zyra-browser-extensions')),[])
        await guest.loadURL(listing)
        await waitListing()
        const cancelled = ui(`devscope.inspectBrowserExtensionFromWebStore(${JSON.stringify(pack.id)})`)
        const settings = await review('settings')
        await settings.executeJavaScript('document.querySelector("footer button").click()')
        assert.equal((await cancelled).success,false)
        await until(()=>!slot()?.visible,'settings cancellation')
        for (const event of ['blur', 'hide'] as const) {
            const interrupted = request()
            await review(event)
            owner.emit(event)
            await interrupted
            await until(()=>!slot()?.visible, event + ' retires review')
            assert.equal(session.extensions.getAllExtensions().length, 0)
            assert.deepEqual(await readdir(join(app.getPath('userData'),'zyra-browser-extensions')), [])
        }
        console.log('PASS: blur and hide cancel pending Browser review and discard its package')
        const rect = await guest.executeJavaScript(`(()=>{const r=document.querySelector('[data-zyra-web-store-install]').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`)
        await guest.executeJavaScript(`window.clicked=false;document.addEventListener('click',event=>{
            window.clicked=event.isTrusted && event.target.hasAttribute('data-zyra-web-store-install')
        },true)`)
        let intercepted = false
        guest.once('will-navigate', (_event,url) => { intercepted = url.startsWith('zyra-extension:') })
        assert.ok(await guest.executeJavaScript(`document.elementFromPoint(${rect.x},${rect.y})?.hasAttribute('data-zyra-web-store-install')`),'hit target is the isolated listing button')
        // A hidden native view has no Viz hit-test surface. Activate its actual button with a Chromium key event.
        guest.debugger.attach('1.3')
        try {
            await guest.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true})
            const {root} = await guest.debugger.sendCommand('DOM.getDocument',{depth:-1,pierce:true})
            const listingButton = root.children.find(n=>n.nodeName==='HTML').children.find(n=>n.nodeName==='BODY')
                .children.find(n=>n.attributes?.includes('data-zyra-web-store-install')).shadowRoots[0].children.find(n=>n.nodeName==='BUTTON')
            await guest.debugger.sendCommand('DOM.focus',{nodeId:listingButton.nodeId})
            assert.ok(await guest.executeJavaScript('document.activeElement.hasAttribute("data-zyra-web-store-install")'))
            for (const type of ['keyDown','keyUp']) await guest.debugger.sendCommand('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:type==='keyDown'?'\r':''})
        } finally { guest.debugger.detach() }
        await until(()=>guest.executeJavaScript('window.clicked'),'trusted click on listing control')
        await until(()=>intercepted,'single-use install route')
        const native = await review('listing click')
        if (process.env.ZYRA_EXTENSION_REVIEW_SHOTS) {
            await native.capturePage(undefined,{stayAwake:true})
            await delay(450)
            const shot = await native.capturePage(undefined,{stayAwake:true})
            assert.ok(shot.toBitmap().some(value => value !== 0),'native review must actually paint')
            await writeFile(join(process.env.ZYRA_EXTENSION_REVIEW_SHOTS,'extension-native.png'),shot.toPNG())
        }
        await native.executeJavaScript('document.querySelector("footer button+button").click()')
        await until(async ()=>(await manager.list())[0]?.id===pack.id,'approved package registration')
        await profiles.save({ id: local.id, name: 'Office' })
        await checkList(pack.id)
        await guest.loadURL(target)
        await until(()=>guest.executeJavaScript('!!document.documentElement.dataset.zyraInstalled'),'extension content operation')
        console.log('PASS: listing click, native overlay above Browser, Settings cancellation, stale navigation cleanup and signed operation')
    }
    views.dispose()
    overlays.dispose()
    for (const owner of owners.keys()) if (!owner.isDestroyed()) owner.destroy()
}
run().then(()=>app.exit(0),error=>{ console.error(error); app.exit(1) })
