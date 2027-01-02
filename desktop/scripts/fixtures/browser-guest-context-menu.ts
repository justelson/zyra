import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { app, BrowserWindow, dialog, Menu, nativeImage, WebContentsView, type WebContents } from 'electron'
import { trustedBrowserGuests } from '../../src/main/agent-control/trusted-guest-registry'
import { configureBrowserDownloadAnalytics, getBrowserDownloadService } from '../../src/main/browser-download-service'
import { setBackgroundBrowserPage } from '../../src/main/browser-input-ownership'
import { BrowserPopupManager } from '../../src/main/browser-popup-manager'
import { pauseSensitiveBrowser } from '../../src/main/browser-sensitive-handoff'
import { createIncognitoBrowserSession, getNamedBrowserSession, registerBrowserPermissionTarget,
    transferBrowserPermissionTargetOwner } from '../../src/main/ipc/handlers/browser-preview-handlers'

function fail(error: unknown): never {
    console.error(error)
    app.exit(1)
    throw error
}
process.on('uncaughtException', fail)
process.on('unhandledRejection', fail)
app.disableHardwareAcceleration()
const root = process.env.ZYRA_MENU_FIXTURE!
assert.equal(resolve(app.getPath('userData')), resolve(root))
const downloads = join(root, 'downloads')
mkdirSync(downloads)
app.setPath('downloads', downloads)

async function until(label: string, check: () => boolean) {
    for (let i = 0; i < 300; i++) {
        if (check()) return
        await delay(30)
    }
    throw Error(`Timed out: ${label}`)
}

const windows: BrowserWindow[] = []
function shell() {
    const window = new BrowserWindow({ show: false, focusable: false, skipTaskbar: true, webPreferences: { sandbox: true } })
    window.on('show', () => fail('Fixture window was shown')).on('focus', () => fail('Fixture window took focus'))
    windows.push(window)
    return window
}

// Intercept native presentation, not the menu construction, context event or download item.
const menus: { window: Electron.BaseWindow; items: Electron.MenuItem[] }[] = []
Menu.prototype.popup = function (options) {
    assert.ok(options?.window)
    menus.push({ window: options.window, items: this.items })
}
const dialogs: { parent: Electron.BaseWindow; path?: string }[] = []
let destination: string | undefined
dialog.showSaveDialogSync = ((parent: Electron.BaseWindow, options: Electron.SaveDialogSyncOptions) => {
    dialogs.push({ parent, path: options.defaultPath })
    assert.ok(options.properties?.includes('dontAddToRecent'))
    assert.ok(options.defaultPath && dirname(options.defaultPath) === downloads && options.defaultPath.endsWith('.png'))
    assert.deepEqual(options.filters?.[0].extensions, ['png'])
    return destination
}) as typeof dialog.showSaveDialogSync
const copies: unknown[] = []
async function prepare(page: WebContents) {
    const copy = (x: number, y: number) => copies.push([page.id, x, y])
    page.copyImageAt = copy
    assert.equal(page.copyImageAt, copy)
    if (!page.debugger.isAttached()) page.debugger.attach('1.3')
    // Emulate DOM focus only. Chromium otherwise discards context requests in hidden views.
    await page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    await page.executeJavaScript(`Promise.all([...document.images].map(img => img.decode())).then(() => true)`)
    assert.equal(page.listenerCount('context-menu'), 1)
}

async function menuAt(page: WebContents, window: BrowserWindow, selector: string) {
    const { x, y } = await page.executeJavaScript(`(() => {
        const el = document.querySelector('${selector}'); const r = el.getBoundingClientRect()
        getSelection().removeAllRanges(); document.activeElement.blur()
        if (el.matches('input')) { el.focus(); el.select() }
        if (el.matches('span')) getSelection().selectAllChildren(el)
        return { x: Math.round(r.left + 8), y: Math.round(r.top + r.height/2) }
    })()`)
    const start = menus.length
    let params: Electron.ContextMenuParams | undefined
    page.once('context-menu', (_event, details) => { params = details })
    for (const type of ['mousePressed', 'mouseReleased']) {
        await page.debugger.sendCommand('Input.dispatchMouseEvent', { type, button: 'right', x, y, clickCount: 1 })
    }
    await until(`native context event and menu: ${selector}`, () => !!params && menus.length > start)
    assert.equal(menus.length, start + 1, `${selector} must create exactly one native menu`)
    const menu = menus[start]
    assert.equal(menu.window, window)
    const labels = menu.items.map(item => item.label)
    const click = (label: string) => {
        const item = menu.items.find(item => item.label === label)
        assert.ok(item?.enabled && item.click, `${label}: ${labels.join(', ')}`)
        Reflect.apply(item.click, item, [])
    }
    const search = labels.find(label => label.startsWith('Search for '))
    return { params: params!, labels, click, search }
}

async function run() {
    const pixels = nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4, 255), { width: 16, height: 16 }).toPNG()
    const selection = 'Sample, 雪 & + ? # ' + 'long text '.repeat(12) + 'last'
    let imageRequests = 0
    let holdNext: ((send: (mime: string) => void) => void) | undefined
    const server = createServer((request, response) => {
        response.setHeader('Cache-Control', 'no-store')
        if (request.url === '/redirect') return response.writeHead(302, { Location: '/picture?redirect#result' }).end()
        if (request.url === '/picture' || request.url === '/picture?redirect') {
            imageRequests++
            response.setHeader('Content-Disposition', request.url === '/picture' ? 'inline; filename="ordinary.png"' : 'inline; filename="../unsafe.exe"')
            const send = (mime: string) => response.writeHead(200, { 'Content-Type': mime }).end(mime === 'image/png' ? pixels : 'not an image')
            if (holdNext) { holdNext(send); holdNext = undefined; return }
            return send('image/png')
        }
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
            <meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:; style-src 'unsafe-inline'">
            <style>span,input,img{display:block;height:36px;width:190px}span{white-space:nowrap;overflow:hidden}</style>
            <span>${selection}</span><input id="field" value="ordinary"><input id="password" type="password" value="synthetic">
            <input id="code" autocomplete="one-time-code" value="synthetic"><input id="masked" style="-webkit-text-security:disc" value="synthetic">
            <a href="/other"><img id="linked" src="/redirect"></a><img id="plain" src="/picture">
            <img id="data" src="data:image/png;base64,${pixels.toString('base64')}"><img id="blob">`)
    })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const site = `http://127.0.0.1:${address.port}`
    const prepareImages = async (page: WebContents) => {
        await page.executeJavaScript(`fetch(document.querySelector('#data').src).then(r=>r.blob()).then(b=>{
            document.querySelector('#blob').src=URL.createObjectURL(b)
        })`)
        await prepare(page)
    }
    const tabs: unknown[] = []
    const analytics: unknown[] = []
    configureBrowserDownloadAnalytics(event => analytics.push(event))
    let popupWindow: BrowserWindow | undefined
    const manager = new BrowserPopupManager({
        createShellWindow: () => (popupWindow = shell()),
        requestTab: (owner, id, url, activate) => {
            const binding = trustedBrowserGuests.findByGuestId(id)
            assert.equal(binding?.ownerWebContentsId, owner.webContents.id)
            tabs.push([owner.id, id, binding?.sessionMode, url, activate])
        }
    })
    const service = getBrowserDownloadService()
    const outcomes: string[] = []
    const createGuest = async (privateMode: boolean) => {
        const owner = shell()
        const session = privateMode ? createIncognitoBrowserSession() : getNamedBrowserSession(randomUUID())
        session.webRequest.onBeforeRequest((details, respond) => respond({
            cancel: !details.url.startsWith(`${site}/`) && !/^(blob|data):/.test(details.url)
        }))
        session.on('will-download', (event, item) => {
            if (event.defaultPrevented) { outcomes.push('prevented'); return }
            const path = item.getSavePath()
            if (!path || ![root, downloads].includes(dirname(path))) {
                event.preventDefault()
                fail('Unconfined or missing download destination')
            }
            item.once('done', (_event, state) => outcomes.push(state))
        })
        const view = new WebContentsView({ webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false } })
        owner.contentView.addChildView(view)
        view.setBounds({ x: 0, y: 0, width: 600, height: 400 })
        const page = view.webContents
        trustedBrowserGuests.register(owner.webContents.id, page)
        trustedBrowserGuests.bind(owner.webContents.id, page.id, `browser:menu-${page.id}`, 'fixture', privateMode ? 'incognito' : 'normal')
        registerBrowserPermissionTarget(page, owner.webContents, { tabId: `browser:menu-${page.id}`, visible: () => view.getVisible() })
        manager.registerGuest(owner, page, page.id)
        await page.loadURL(site)
        await prepareImages(page)
        return { page, view, owner }
    }
    const save = async (page: WebContents, window: BrowserWindow, selector: string, path?: string, blocked = false) => {
        const before = imageRequests
        const menu = await menuAt(page, window, selector)
        assert.equal(imageRequests, before, 'right-click alone never downloads')
        assert.equal(menu.params.mediaType, 'image')
        assert.ok(menu.params.hasImageContents)
        if (selector === '#linked') assert.ok(menu.labels.includes('Open link in new tab') && menu.params.linkURL !== menu.params.srcURL)
        menu.click('Copy image')
        assert.deepEqual(copies.pop(), [page.id, menu.params.x, menu.params.y])
        const start = dialogs.length
        destination = path
        menu.click('Save image as…')
        await until(`save ${selector}`, () => outcomes.length > 0)
        assert.equal(dialogs.length, start + 1)
        assert.equal(dialogs[start].parent, window)
        assert.equal(outcomes.shift(), path && !blocked ? 'completed' : 'prevented')
        if (path && !blocked) assert.deepEqual(readFileSync(path), pixels)
    }
    const { page, view, owner } = await createGuest(false)
    const plain = await menuAt(page, owner, 'span')
    assert.equal(plain.params.isEditable, false)
    assert.equal(plain.params.selectionText, selection)
    assert.ok(plain.search && plain.search.endsWith('…”') && !plain.search.includes('last'))
    assert.equal(tabs.length, 0)
    const expected = `https://www.google.com/search?${new URLSearchParams({ q: selection })}`
    plain.click(plain.search)
    assert.deepEqual(tabs.pop(), [owner.id, page.id, 'normal', expected, true])
    assert.equal((await menuAt(page, owner, '#field')).search, 'Search for “ordinary”')
    for (const selector of ['#password', '#code', '#masked']) {
        assert.equal((await menuAt(page, owner, selector)).search, undefined)
    }
    plain.click(plain.search)
    assert.equal(tabs.length, 0, 'superseded menus cannot act')
    console.log('PASS real selection, full query, editable, password, OTP and masked fields; no automatic search')

    await save(page, owner, '#plain')
    await save(page, owner, '#plain', join(downloads, 'blocked.exe'), true)
    assert.deepEqual(readdirSync(downloads), [])
    assert.deepEqual(service.list(), [])
    await save(page, owner, '#linked', join(downloads, 'chosen.png'))
    assert.deepEqual(service.list().map(row => [row.filename, row.status, row.canRetry]), [['chosen.png', 'completed', false]])
    await save(page, owner, '#data', join(root, 'outside.png'))
    if (process.platform === 'win32') await until('Internet zone', () => {
        try { return readFileSync(join(root, 'outside.png:Zone.Identifier'), 'utf8').includes('ZoneId=3') } catch { return false }
    })
    assert.equal(service.list().length, 1, 'arbitrary picker paths stay outside history')
    console.log('PASS linked HTTP redirect, native image-copy coordinates, cancel, unsafe extension, data PNG and zone policy')

    const stale = await menuAt(page, owner, 'span')
    const nextOwner = shell()
    owner.contentView.removeChildView(view)
    nextOwner.contentView.addChildView(view)
    trustedBrowserGuests.transferOwner(page.id, owner.webContents.id, nextOwner.webContents.id)
    transferBrowserPermissionTargetOwner(page, nextOwner.webContents)
    manager.transferGuestOwner(page.id, owner, nextOwner)
    stale.click(stale.search!)
    assert.equal(tabs.length, 0)
    const moved = await menuAt(page, nextOwner, 'span')
    moved.click(moved.search!)
    assert.deepEqual(tabs.pop(), [nextOwner.id, page.id, 'normal', expected, true])
    await page.loadURL(site)
    moved.click(moved.search!)
    assert.equal(tabs.length, 0, 'same-URL reload invalidates old actions')
    console.log('PASS live guest transfer and same-URL reload')

    const analyticsCount = analytics.length
    const incognito = await createGuest(true)
    setBackgroundBrowserPage(incognito.page, true)
    await incognito.page.executeJavaScript(`void open('/popup','example','popup,width=580,height=450')`, true)
    await until('managed popup', () => !!popupWindow?.contentView.children.length)
    const popup = (popupWindow!.contentView.children[0] as WebContentsView).webContents
    assert.equal(popup.session, incognito.page.session)
    assert.equal(popup.session.isPersistent(), false)
    await until('popup page load', () => popup.getURL() === `${site}/popup` && !popup.isLoading())
    setBackgroundBrowserPage(popup, false)
    setBackgroundBrowserPage(incognito.page, false)
    await prepareImages(popup)
    const popupSelection = await menuAt(popup, popupWindow!, 'span')
    assert.deepEqual(popupSelection.labels, plain.labels)
    popupSelection.click(popupSelection.search!)
    assert.deepEqual(tabs.pop(), [incognito.owner.id, incognito.page.id, 'incognito', expected, true])
    await save(popup, popupWindow!, '#blob', join(downloads, 'private.png'))
    assert.equal(analytics.length, analyticsCount)
    assert.equal(service.list().length, 1)
    const history = readFileSync(join(root, 'browser-preview', 'downloads-v1.json'), 'utf8')
    assert.doesNotMatch(history, /private\.png|outside\.png|zyra-save-image|blob:|data:image/)
    const sensitive = await menuAt(popup, popupWindow!, 'span')
    pauseSensitiveBrowser(popup)
    sensitive.click(sensitive.search!)
    assert.equal(tabs.length, 0)
    assert.equal((await menuAt(popup, popupWindow!, 'span')).search, undefined)
    assert.ok(!(await menuAt(popup, popupWindow!, '#linked')).labels.includes('Save image as…'))
    console.log('PASS managed private popup, opener identity, blob PNG, handoff privacy')

    // Hold only the synthetic HTTP response. The real session must distinguish two
    // requests for the same resource and reject a late or non-image response.
    await prepareImages(page)
    for (const scenario of ['concurrent', 'stale', 'bad-mime']) {
        const menu = await menuAt(page, nextOwner, '#plain')
        const start = dialogs.length
        destination = join(root, `${scenario}.png`)
        const held = new Promise<(mime: string) => void>(resolve => { holdNext = resolve })
        menu.click('Save image as…')
        await until('image request reached server', () => !holdNext)
        const release = await held
        if (scenario === 'concurrent') {
            page.downloadURL(menu.params.srcURL)
            await until('ordinary same-URL download', () => !!outcomes.length)
            assert.equal(outcomes.shift(), 'completed')
            assert.deepEqual(readFileSync(join(downloads, 'ordinary.png')), pixels)
            assert.equal(dialogs.length, start)
        } else if (scenario === 'stale') view.setVisible(false)
        release(scenario === 'bad-mime' ? 'text/html' : 'image/png')
        await until(scenario, () => !!outcomes.length)
        view.setVisible(true)
        assert.equal(outcomes.shift(), scenario === 'concurrent' ? 'completed' : 'prevented')
        assert.equal(dialogs.length, start + (scenario === 'concurrent' ? 1 : 0))
        if (scenario === 'concurrent') assert.deepEqual(readFileSync(destination), pixels)
        else assert.ok(!readdirSync(root).includes(`${scenario}.png`))
    }
    for (const window of windows) assert.ok(!window.isVisible() && !window.isFocused() && !window.isFocusable())
    console.log(`PASS concurrent and stale downloads, MIME refusal; Electron ${process.versions.electron}, ${menus.length} hidden native menus`)
    server.close()
}
app.whenReady().then(run).then(() => app.exit(0), fail)
