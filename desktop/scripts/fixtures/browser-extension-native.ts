import assert from 'node:assert/strict';
import { app, BrowserWindow, ipcMain, session } from 'electron';

import { readFile, writeFile, stat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { BrowserExtensionManager } from '../../src/main/browser-extension-manager';
import { promptExtension } from '../../src/main/browser-extension-prompt'
import { BROWSER_EXTENSIONS_IPC } from '../../src/shared/browser-extensions'
import { prepareBrowserExtensionPopup, handleDiscardBrowserExtensionFromWebStore, handleApproveBrowserExtensionFromWebStore } from '../../src/main/ipc/handlers/browser-extension-handlers';
import { fixtureExtension } from './signed-extension';
if (process.env.ZYRA_EXTENSION_REVIEW_SHOTS) app.disableHardwareAcceleration()
app.setPath('userData', process.env.ZYRA_EXTENSION_TEST_PROFILE!);
let window: BrowserWindow | undefined;
const html = '<!doctype html><html><head><title>Extension check</title></head><body style="background:white;color:black;padding:50px;font:20px sans-serif"><h1>Browser extension check</h1><p>This isolated page verifies extension content scripts.</p></body></html>'
app.on("window-all-closed", () => {})
app.on('web-contents-created', (_event, contents) => contents.setWindowOpenHandler(() => ({ action: 'deny' })));
const deadline = setTimeout(() => { console.error('Extension native fixture timed out'); app.exit(1); }, 40000);
app.whenReady().then(async () => {
    const profile = app.getPath('userData'), browserSession = session.fromPartition('persist:extension-install-test');
    if (process.env.ZYRA_EXTENSION_TEST_CRX)
        browserSession.serviceWorkers.on('console-message', (_event, details) => console.log('Extension worker:', details));
    const manager = new BrowserExtensionManager(browserSession), restart = process.env.ZYRA_EXTENSION_TEST_RESTART === '1', live = process.env.ZYRA_EXTENSION_TEST_CRX;
    if (!restart && !live) await reviewSurface()
    let id: string;
    if (restart) {
        id = JSON.parse(await readFile(join(profile, 'fixture-receipt.json'), 'utf8')).id;
        await manager.loadEnabled();
    }
    else {
        const pack = live ? { bytes: await readFile(live), id: process.env.ZYRA_EXTENSION_TEST_ID! } : fixtureExtension();
        id = pack.id;
        assert.match(id, /^[a-p]{32}$/);
        const fetch = globalThis.fetch;
        globalThis.fetch = async (input, init) => { const url = new URL(String(input)); if (url.hostname === 'clients2.google.com' && url.pathname === '/service/update2/crx')
            return new Response(new Uint8Array(pack.bytes)); return fetch(input, init); };
        if ('repack' in pack) {
            const original = pack.bytes;
            pack.bytes = pack.repack({ 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Compatibility review', version: '1', optional_permissions: ['contextMenus', 'proxy'] }) }).bytes;
            const cancelled = await manager.inspectWebStore(id);
            assert.ok(cancelled.warnings.some(warning => warning.includes('contextMenus')));
            assert.ok(cancelled.warnings.some(warning => warning.includes('Chrome proxy API')));
            assert.ok(cancelled.warnings.some(warning => warning.includes('Optional permission prompts')));
            await manager.discardWebStore(cancelled.reviewId!);
            assert.equal((await manager.list()).length, 0);
            assert.equal(browserSession.extensions.getAllExtensions().length, 0, 'cancelled review never executes');
            pack.bytes = original;
        }
        const review = await manager.inspectWebStore(id);
        assert.equal(review.id, id);
        assert.equal(browserSession.extensions.getAllExtensions().length, 0, 'review cannot execute the extension');
        const installed = await manager.approveWebStore(review.reviewId!, () => true);
        assert.equal(installed.id, id, 'runtime identity matches the requested store extension');
        if (!live) assert.ok((await manager.list())[0].requiredAccess?.some(value => value.includes('127.0.0.1')), 'installed details retain content script access')
        await writeFile(join(profile, 'fixture-receipt.json'), JSON.stringify({ id }));
        if ('repack' in pack)
            pack.bytes = pack.repack({ 'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Zyra install check', version: '2.0.0', action: { default_popup: 'action.html' }, content_scripts: [{ matches: ['http://127.0.0.1/*'], js: ['content.js'] }] }), 'action.html': '<style>body{margin:0;width:440px;height:240px}</style><button>Fixture action</button>', 'content.js': 'document.documentElement.dataset.zyraInstalled=chrome.runtime.id;document.documentElement.dataset.zyraVersion="2";' }).bytes;
        const previousPath = installed.path;
        if (!live) {
            const packageRoot = join(profile, 'zyra-browser-extensions')
            const before = await readdir(packageRoot)
            const cancelledUpdate = await manager.inspectWebStore(id)
            const valid = () => browserSession.extensions.getAllExtensions()[0]?.version !== '2.0.0'
            await assert.rejects(manager.approveWebStore(cancelledUpdate.reviewId!, valid), /cancelled/)
            assert.equal(browserSession.extensions.getAllExtensions()[0]?.version, '1.0.0', 'retire the replacement and restore the approved version')
            assert.equal((await manager.list())[0]?.path, previousPath)
            assert.deepEqual(await readdir(packageRoot), before, 'discard replaced staging folder')
            console.log('PASS: stale approval during real registration restores prior version and removes staged files')
        }
        const again = await manager.inspectWebStore(id);
        assert.ok(again.previousVersion && again.newAccess)
        await assert.rejects(manager.approveWebStore(review.reviewId!, () => true), /expired/)
        const reinstalled = await manager.approveWebStore(again.reviewId!, () => true);
        assert.equal(reinstalled.id, id);
        assert.equal((await manager.list()).length, 1, 'reinstall is idempotent');
        await assert.rejects(stat(previousPath), { code: 'ENOENT' }, 'approved update retires the old package');
        if (!live)
            assert.equal(browserSession.extensions.getAllExtensions()[0]?.version, '2.0.0', 'the approved update replaces the running version immediately');
    }
    assert.equal(browserSession.extensions.getAllExtensions()[0]?.id, id);
    browserSession.protocol.handle('http', () => new Response(html, { headers: { 'content-type': 'text/html' } }))
    window = new BrowserWindow({ show: false, focusable: false, width: 900, height: 600, webPreferences: { session: browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    await window.loadURL(`http://127.0.0.1/`);
    const liveProbes: Record<string, string> = { 'eimadpbcbfnmbkopoojfekhnkhdbieeh': `document.documentElement.getAttribute('data-darkreader-scheme')==='dark'`, 'fmkadmapgofadopljbjfkapdkoienihi': `typeof window.__REACT_DEVTOOLS_GLOBAL_HOOK__?.inject==='function'` };
    if (live)
        assert.ok(liveProbes[id], 'A live canary must have an explicit operation check');
    const applied = async () => window!.webContents.executeJavaScript(live ? liveProbes[id] : `document.documentElement.dataset.zyraInstalled===${JSON.stringify(id)}`);
    for (let i = 0; i < 120 && !await applied(); i++)
        await new Promise(resolve => setTimeout(resolve, 50));
    if (live && !await applied()) {
        console.log('Live canary: initial navigation preceded dynamic script registration; checking after website reload');
        await window.loadURL(`http://127.0.0.1/second`);
        await new Promise(resolve => setTimeout(resolve, 1500));
    }
    assert.equal(await applied(), true, 'installed extension actually operates on the Browser page');
    if (!live) {
        const action = manager.actionPopup(id)
        assert.ok(action && action.session === browserSession)
        assert.equal(action.url.href, `chrome-extension://${id}/action.html`)
        const popup = await prepareBrowserExtensionPopup(window, action)
        try {
            assert.equal(await popup.webContents.executeJavaScript("document.querySelector('button').textContent"), 'Fixture action')
            assert.equal(await popup.webContents.executeJavaScript('chrome.runtime.id'), id, 'the popup runs in the installed extension context')
            const fits = () => popup.webContents.executeJavaScript('document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight')
            for (let i = 0; i < 40 && !await fits(); i++) await new Promise(resolve => setTimeout(resolve, 25))
            assert.equal(await fits(), true, 'the extension document fits without unnecessary scrollbars')
        } finally { popup.destroy() }
    }
    if (!restart) {
        await manager.setEnabled(id, false);
        assert.equal(manager.actionPopup(id), null);
        await window.webContents.reload();
        await new Promise(resolve => setTimeout(resolve, 150));
        if (!live)
            assert.equal(await applied(), false);
        if (!live) {
            const path = join((await manager.list())[0].path, 'content.js')
            const reviewed = await readFile(path)
            await writeFile(path, 'throw Error("unreviewed fixture")')
            await assert.rejects(manager.setEnabled(id, true), /changed/)
            assert.equal(browserSession.extensions.getAllExtensions().length,0)
            await writeFile(path, reviewed)
            await manager.setEnabled(id, true)
            await writeFile(path, 'throw Error("unreviewed fixture")')
            await assert.rejects(manager.reload(id), /changed/)
            const restarted = new BrowserExtensionManager(browserSession)
            await restarted.loadEnabled()
            assert.equal(browserSession.extensions.getAllExtensions().length,0,'a changed installed script never loads on restart')
            assert.match((await restarted.list())[0].loadError || '', /not running/i)
            await writeFile(path, reviewed)
            console.log('PASS: changed script blocked at enable, reload and cold registration')
        } else await manager.setEnabled(id, true)
        await manager.reload(id);
    }
    else {
        await manager.remove(id);
        assert.equal((await manager.list()).length, 0);
        assert.equal(browserSession.extensions.getAllExtensions().length, 0);
    }
    assert.equal(window.isVisible(), false);
    assert.equal(window.isFocused(), false);
    console.log('PASS: ' + (restart ? 'actual process restart, extension operation and removal' : 'permission staging, signed install, stable ID, reinstall, content scripts, disable/enable and reload') + (live ? ' (real signed Store package ' + id + ')' : ''));
    clearTimeout(deadline);
    window.destroy();
    app.quit();
}).catch(error => { console.error(error); clearTimeout(deadline);  window?.destroy(); app.exit(1); });

async function reviewSurface() {
    const host = new BrowserWindow({ show: false, focusable: false, frame: false, width: 760, height: 740, webPreferences: { offscreen: true, preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false } })
    try {
        const page = host.webContents
        host.isVisible = () => true
        host.isFocused = () => true
        let frame: Buffer | undefined
        page.on("paint", (_event, _dirty, image) => { frame = image.toPNG() })
        await page.loadURL('data:text/html,<body></body>')
        await page.insertCSS(`* {box-sizing:border-box} body{font:14px system-ui;--color-card:white;--color-text:black;--accent-primary:#3567cd;--surface-divider:#8884} body.dark{--color-card:#232426;--color-text:#eee;background:#333}` + await readFile(join(__dirname, 'review.css'), 'utf8'))
        await page.executeJavaScript(await readFile(join(__dirname, 'review.js'), 'utf8'))
        for (const mode of ['wide', 'narrow', 'error']) {
            if (mode === 'narrow') host.setContentSize(320, 420)
            await page.executeJavaScript(`document.body.className='${mode === 'wide' ? '' : 'dark'}';render('${mode}')`)
            page.invalidate()
            if (process.env.ZYRA_EXTENSION_REVIEW_SHOTS) for (let i = 0; !frame && i < 40; i++) await new Promise(resolve => setTimeout(resolve, 50))
            await new Promise(resolve => setTimeout(resolve, 220))
            const text = await page.executeJavaScript('document.body.innerText')
            if (mode !== 'error') {
                for (const phrase of ['Save preferences', 'youtube.com/exclude', 'optional.test', 'proxy protection are unavailable']) assert.ok(text.includes(phrase), text)
                assert.equal(await page.executeJavaScript('document.activeElement.innerText'), 'Cancel')
            } else assert.match(text, /Invalid package/)
            assert.equal(await page.executeJavaScript(`document.querySelector('footer').getBoundingClientRect().bottom <= innerHeight && document.body.scrollWidth <= innerWidth`), true)
            if (process.env.ZYRA_EXTENSION_REVIEW_SHOTS) await writeFile(join(process.env.ZYRA_EXTENSION_REVIEW_SHOTS, `extension-${mode}.png`), frame!)
            await page.executeJavaScript(mode === 'wide' ? `document.querySelector('button+button').click();document.querySelector('button+button').click()` : `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`)
        }
        assert.deepEqual(await page.executeJavaScript('decisions'), [true, false, false])
        ipcMain.handle(BROWSER_EXTENSIONS_IPC.approveWebStore, handleApproveBrowserExtensionFromWebStore)
        ipcMain.handle(BROWSER_EXTENSIONS_IPC.discardWebStore, handleDiscardBrowserExtensionFromWebStore)
        await page.executeJavaScript('listen()')
        await new Promise(resolve => setTimeout(resolve, 200))
        const extension = { id: 'a'.repeat(32), name: 'IPC check', version: '1', enabled: false, path: '', permissions: [], hostPermissions: [], warnings: [] }
        for (const action of ['approve', 'cancel', 'blur', 'stale']) {
            const decision = promptExtension(host, { extension }, () => true)
            for (let i = 0; i < 60 && !await page.executeJavaScript(`document.body.innerText.includes('IPC check')`); i++) await new Promise(resolve => setTimeout(resolve, 25))
            assert.match(await page.executeJavaScript('document.body.innerText'), /IPC check/)
            assert.equal(await page.executeJavaScript(`devscope.approveBrowserExtensionFromWebStore('wrong').then(r=>r.success)`), false)
            if (action === 'stale') host.destroy()
            else if (action === 'blur') host.emit('blur')
            else await page.executeJavaScript(`document.querySelector('${action === 'approve' ? 'button+button' : 'button'}').click()`)
            assert.equal(await decision, action === 'approve')
            if (!host.isDestroyed()) await new Promise(resolve => setTimeout(resolve, 100))
        }
        console.log('PASS: broker through preload and review host, forged request rejected, approve/cancel and owner loss')
        console.log('PASS: rendered review, narrow/dark, wide/light, error, Cancel focus, Escape, duplicate Add')
    } finally { if (!host.isDestroyed()) host.destroy() }
}
