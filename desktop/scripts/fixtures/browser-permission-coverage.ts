import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { desktopCapturer, type WebContents } from 'electron'
import { browserSiteAccess as site } from '../../src/main/browser-site-access'
import { BrowserSiteRules, requestedCapabilities } from '../../src/main/browser-site-rules'
import type { SiteCapability } from '../../src/shared/browser-site-access'

type DisplayHandler = NonNullable<Parameters<Electron.Session['setDisplayMediaRequestHandler']>[0]>

// Keep the real Chromium handler for the cancellation test. Also retain it so we can
// exercise the selected-source callback without ever passing a source to the OS.
export function observeDisplayRegistration(profile: Electron.Session, configure: () => Electron.Session) {
    const register = profile.setDisplayMediaRequestHandler
    let display: DisplayHandler | undefined
    profile.setDisplayMediaRequestHandler = (handler, options) => {
        if (handler) display = handler
        register.call(profile, handler, options)
    }
    try { assert.equal(configure(), profile) } finally { profile.setDisplayMediaRequestHandler = register }
    assert.ok(display)
    return display
}

export async function verifyPermissionCoverage(open: () => Promise<WebContents>, shell: WebContents, click: (label: string) => Promise<void>, shot: (name: string) => Promise<void>, displayHandler: DisplayHandler) {
    let page = await open()
    const nextTab = async () => { page.close(); page = await open() }
    const session = page.session, origin = page.mainFrame.origin
    const state = () => site.current(shell, 'tab')!
    const ui = (code: string) => shell.executeJavaScript(code)
    const details = { isMainFrame: true, requestingUrl: page.getURL() }
    const until = async (probe: () => unknown, description: string) => {
        for (let i = 0; i < 125; i++) { if (await probe()) return; await delay(20) }
        throw new Error(`Timeout: ${description}`)
    }
    const request = (key: string, extra = {}) => new Promise<boolean>(resolve => site.request(session, page, key, { ...details, ...extra }, resolve))
    const wait = async (capability: SiteCapability) => {
        await until(() => !!state().prompt, `request for ${capability}`)
        const prompt = state().prompt!
        assert.equal(prompt.kind === 'permission' ? prompt.capabilities[0] : prompt.kind === 'chooser' ? prompt.capability : null, capability)
        return prompt
    }
    // Exercise the site's actual Web API calls while declining before any hardware, OS data or storage is touched.
    for (const [expression, capability] of [
        ['navigator.requestMIDIAccess()', 'midiSysex'], ['navigator.requestMIDIAccess({ sysex: true })', 'midiSysex'],
        ['IdleDetector.requestPermission()', 'idle-detection'], ['navigator.keyboard.lock()', 'keyboardLock'],
        ['navigator.storage.persist()', 'persistent-storage'], ['window.getScreenDetails()', 'window-management']
    ] as const) {
        // Keep the production five-prompts-per-tab rate limit in place.
        if (capability === 'persistent-storage') await nextTab()
        const result = page.executeJavaScript(`(${expression}).then(value=>value === false || value === 'denied', () => true)`, true)
        const prompt = await wait(capability)
        assert.ok(prompt.kind === 'permission' && prompt.remember === (capability === 'persistent-storage'))
        await until(() => ui(`!!document.querySelector('.zyra-site-actions button:enabled')`), 'rendered actions')
        if (capability === 'idle-detection') await shot('idle')
        await click('Close')
        assert.equal(await result, true, capability)
    }
    assert.deepEqual(requestedCapabilities('unknown'), [])
    assert.equal(await request('openExternal'), false)
    assert.equal(await request('media', {mediaTypes: ['other'], securityOrigin: origin}), false)
    const pointerResult = request('pointerLock')
    const lock = await wait('pointerLock')
    assert.equal(lock.kind === 'permission' && lock.remember, false)
    await click('Allow once')
    assert.equal(await pointerResult, true)
    assert.ok(site.check(session, page, 'pointerLock', origin, details))
    assert.equal(new BrowserSiteRules(session.storagePath).set({origin, embedding: origin}, ['pointerLock'], 'allow'), false)
    const idle = request('idle-detection')
    await wait('idle-detection'); await click('Block'); assert.equal(await idle, false)
    assert.equal(await request('idle-detection'), false)
    const block = site.settings(session).find(r=>r.capability === 'idle-detection')!
    assert.equal(block.decision, 'block'); site.settings(session, block.id)
    console.log('PASS: Chromium MIDI/SysEx, idle detection, keyboard lock, persistent storage, window management, synthetic pointer lock, denial and reset')

    const previous = desktopCapturer.getSources
    let listed = 0
    try {
        desktopCapturer.getSources = async opts => {
            listed++
            assert.equal(opts.thumbnailSize?.width, 0)
            return [{ id: 'screen:123:0', name: 'Demo screen' }, { id: 'window:456:0', name: 'Example window' }] as Electron.DesktopCapturerSource[]
        }
        const result = page.executeJavaScript('navigator.mediaDevices.getDisplayMedia({video:true, audio:true}).then(()=>false,()=>true)', true)
        const display = await wait('display-capture')
        assert.equal(display.kind, 'chooser'); assert.equal(listed, 1)
        assert.ok(!JSON.stringify(display).includes('screen:123:0'))
        await until(() => ui(`document.querySelectorAll('.zyra-site-options input').length===2`), 'screen choices')
        await delay(450)
        assert.ok(await ui('document.querySelector(".zyra-site-confirm button:last-child").disabled'))
        await shot('screen'); await click('Cancel'); assert.ok(await result)
        assert.ok(!state().rules.some(rule => rule.capability === 'display-capture'))
        await nextTab()
        const selected = new Promise<Electron.Streams>(resolve => displayHandler({
            frame: page.mainFrame, userGesture: true, securityOrigin: origin, videoRequested: true, audioRequested: true
        }, resolve))
        await wait('display-capture')
        await until(() => ui(`document.querySelectorAll('.zyra-site-options input').length===2`), 'second source request')
        await ui(`document.querySelectorAll('.zyra-site-options input')[1].click()`)
        await click('Share')
        assert.deepEqual(await selected, { video: { id: 'window:456:0', name: 'Window · Example window' } })
        assert.ok(!site.settings(session).some(rule => rule.capability === 'display-capture'))
        await click('Screen sharing allowed · Site permissions')
        const reloaded = once(page, 'did-finish-load')
        await click('Stop & reload'); await reloaded
        assert.ok(!state().rules.some(rule => rule.capability === 'display-capture'))
    } finally { desktopCapturer.getSources = previous }
    console.log('PASS: real display cancellation, explicit synthetic window selection, video-only callback and stop/reload')

    const chosen: (string | undefined)[] = []
    const deviceId = randomUUID()
    const event = { preventDefault() {} }
    const report = (value?: string) => chosen.push(value)
    await nextTab()
    const emit = () => session.emit('select-usb-device', event, {frame: page.mainFrame, deviceList:[{deviceId, productName:'Test camera'}]}, report)
    emit()
    const usb = await wait('usb'); assert.equal(usb.kind, 'chooser')
    assert.ok(!JSON.stringify(usb).includes(deviceId))
    await until(() => ui(`document.querySelector('.zyra-site-options')?.innerText.includes('Test camera')`), 'usb choice')
    await ui(`document.querySelector('.zyra-site-options input').click()`)
    await click('Connect'); await until(() => chosen.length === 1, 'USB selected')
    assert.deepEqual(chosen, [deviceId]); assert.equal(site.respond(shell,{id:usb.id,action:'select',choice:usb.options[0].choice}),false)
    assert.ok(state().rules.some(r => r.capability === 'usb' && r.decision === 'once'))
    assert.ok(!site.settings(session).some(r => r.capability === 'usb'))
    session.emit('select-hid-device', event, { frame:page.mainFrame, deviceList:[{deviceId,name:'Controller'}] }, report)
    const hid = await wait('hid'); await delay(400)
    site.respond(shell, { id: hid.id, action: 'select', choice: usb.options[0].choice })
    assert.equal(chosen.at(-1),undefined)
    session.emit('select-serial-port',event,[{portId:deviceId, displayName:'Test port'}],page,report)
    await wait('serial')
    await until(() => ui(`document.querySelector('.zyra-site-options')?.innerText.includes('Test port')`), 'serial choice replaces HID')
    await click('Cancel'); await until(() => chosen.length===3, 'serial cancellation')
    assert.equal(chosen.at(-1),'')
    page.emit('select-bluetooth-device',event,[],report)
    await wait('bluetooth')
    page.emit('select-bluetooth-device',event,[{deviceId,deviceName:'Demo headphones'}],report)
    await until(() => ui(`document.querySelector('.zyra-site-options')?.innerText.includes('Demo headphones')`), 'updated Bluetooth discovery')
    await click('Cancel'); await until(() => chosen.length===4, 'Bluetooth cancellation')
    assert.equal(chosen.at(-1),'')
    await nextTab()
    const read = request('fileSystem', {isMainFrame:false, filePath:'/fixture/private-path/test.txt', fileAccessType:'readable', isDirectory:false})
    const file = await wait('file-read'); assert.ok(!JSON.stringify(file).includes('private-path'))
    await click('Allow'); assert.ok(await read)
    const write = request('fileSystem', {filePath:'/fixture/private-path',fileAccessType:'writable',isDirectory:true})
    await wait('file-write')
    await until(() => ui(`document.querySelector('.zyra-site-panel')?.innerText.includes('Folder:')`), 'folder write replaces file read')
    await click('Cancel'); assert.ok(!await write)
    assert.equal(await request('fileSystem'),false)
    emit(); const stale = await wait('usb')
    await page.loadURL(origin+'/next')
    assert.equal(chosen.length,5); assert.equal(chosen.at(-1),undefined)
    assert.ok(!site.respond(shell,{id:stale.id,action:'select',choice:usb.options[0].choice}))
    assert.ok(!state().rules.some(r=>r.decision==='once'))
    page.close()
    console.log('PASS: synthetic USB, HID, serial, Bluetooth updates, file/folder scope, stale selection, navigation and no remembered hardware')
}
